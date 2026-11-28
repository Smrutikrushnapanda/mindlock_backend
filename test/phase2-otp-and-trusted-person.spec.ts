import 'reflect-metadata';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { CommonModule } from '../src/common/common.module';
import { OtpSecurityService } from '../src/common/otp-security.service';
import { EmailService } from '../src/email/email.service';
import { TrustedPerson } from '../src/entities/trusted-person.entity';
import { InviteOtp } from '../src/entities/invite-otp.entity';
import { AuditEvent } from '../src/entities/audit-event.entity';

const capturedEmails: Array<{ to: string; code: string; subject: string; text: string }> = [];
let forceEmailFailure = false;

const mockEmailService = {
  onModuleInit: () => {},
  send: async () => ({ delivered: !forceEmailFailure }),
  sendOtpEmail: async (input: {
    to: string;
    code: string;
    trustedPersonName: string;
    requesterName?: string;
    purpose?: string;
    isNomination?: boolean;
  }) => {
    capturedEmails.push({
      to: input.to,
      code: input.code,
      subject: input.isNomination ? 'Nomination' : 'Approval',
      text: `${input.requesterName ?? ''} ${input.purpose ?? ''}`,
    });
    if (forceEmailFailure) {
      return { delivered: false, error: 'Simulated SMTP failure' };
    }
    return { delivered: true, messageId: 'test-msg-id' };
  },
};

test('OtpSecurityService unit tests', async () => {
  const mod = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true })],
    providers: [OtpSecurityService],
  }).compile();

  const sec = mod.get(OtpSecurityService);
  const code = sec.generateCode();
  assert.match(code, /^\d{6}$/);

  const ctx = 'tp:invite:user1:a@b.com:dev1';
  const hash = sec.hashCode(code, ctx);
  assert.notEqual(hash, code);
  assert.equal(hash.length, 64);
  assert.equal(sec.verifyCode(code, hash, ctx), true);
  assert.equal(sec.verifyCode('000000' === code ? '111111' : '000000', hash, ctx), false);
  assert.equal(sec.verifyCode(code, hash, 'tp:invite:user1:a@b.com:dev2'), false);
  assert.equal(sec.verifyCode(code, hash, 'tp:replacement:user1:a@b.com:dev1'), false);
  assert.equal(sec.maskEmail('alex@example.com'), 'al***@example.com');
  assert.equal(sec.maskEmail('a@b.com'), 'a***@b.com');

  sec.resetRateLimitsForTest();
  for (let i = 0; i < 3; i += 1) {
    sec.checkAndRecordRateLimit([{ key: 'unit-test-k', limit: 3, windowMs: 60_000 }]);
  }
  assert.throws(
    () => sec.checkAndRecordRateLimit([{ key: 'unit-test-k', limit: 3, windowMs: 60_000 }]),
    /Too many OTP requests/,
  );
  await mod.close();
});

test('Phase 2 Trusted Person & OTP Security Integration Tests', async (t) => {
  let app: INestApplication;
  let baseUrl: string;
  let dataSource: DataSource;
  let otpSecurity: OtpSecurityService;
  const createdUserIds: string[] = [];

  before(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailService)
      .useValue(mockEmailService)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    await app.listen(0);
    const addr = app.getHttpServer().address();
    const port = typeof addr === 'object' && addr ? addr.port : 5001;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
    dataSource = app.get(DataSource);
    otpSecurity = app.get(OtpSecurityService);
  });

  after(async () => {
    if (dataSource && createdUserIds.length > 0) {
      await dataSource.query('DELETE FROM audit_events WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await dataSource.query(
        'DELETE FROM otps WHERE unlock_request_id IN (SELECT id FROM unlock_requests WHERE user_id = ANY($1::uuid[]))',
        [createdUserIds],
      );
      for (const tbl of [
        'unlock_requests',
        'notifications',
        'devices',
        'trusted_persons',
        'blocked_apps',
        'schedules',
        'protection_settings',
      ]) {
        await dataSource.query(`DELETE FROM ${tbl} WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
      }
      await dataSource.query(`DELETE FROM invite_otps WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
      await dataSource.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    if (app) await app.close();
  });

  async function apiCall(
    path: string,
    opts: { method?: string; token?: string; body?: unknown; deviceId?: string } = {},
  ) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts.deviceId) headers['x-device-id'] = opts.deviceId;
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, data: json };
  }

  const uniqueSuffix = crypto.randomBytes(4).toString('hex');
  const userEmail = `phase2-${uniqueSuffix}@example.com`;
  const tpEmail1 = `tp1-${uniqueSuffix}@example.com`;
  const tpEmail2 = `tp2-${uniqueSuffix}@example.com`;
  let accessToken = '';
  let userId = '';

  await t.test('Register user and confirm activation blocked until consent + verified trusted person', async () => {
    const reg = await apiCall('/auth/register', {
      method: 'POST',
      body: { name: 'Phase Two', email: userEmail, password: 'Password123!' },
    });
    assert.equal(reg.status, 201);
    accessToken = reg.data.accessToken;
    userId = reg.data.user.id;
    createdUserIds.push(userId);

    const actNoConsent = await apiCall('/protection/activate', {
      method: 'POST',
      token: accessToken,
      body: { appBlocking: true, pornBlocking: false },
    });
    assert.equal(actNoConsent.status, 400);
    assert.match(actNoConsent.data.message, /privacy disclosures/i);

    const rejectedConsent = await apiCall('/user/consent', {
      method: 'POST',
      token: accessToken,
      body: { accepted: false, version: '2026-11', appBlocking: true, pornBlocking: false },
    });
    assert.equal(rejectedConsent.status, 400);

    const singularConsentRes = await apiCall('/user/consent', {
      method: 'POST',
      token: accessToken,
      body: { accepted: true, version: '2026-11', appBlocking: true, pornBlocking: false },
    });
    assert.equal(singularConsentRes.status, 201);
    assert.ok(singularConsentRes.data.privacyConsentAcceptedAt);

    const consentRes = await apiCall('/users/consent', {
      method: 'POST',
      token: accessToken,
      body: { accepted: true, version: '2026-11', appBlocking: true, pornBlocking: false },
    });
    assert.equal(consentRes.status, 201);
    assert.ok(consentRes.data.privacyConsentAcceptedAt);

    const actNoTp = await apiCall('/protection/activate', {
      method: 'POST',
      token: accessToken,
      body: { appBlocking: true },
    });
    assert.equal(actNoTp.status, 400);
    assert.match(actNoTp.data.message, /Trusted person email verification/i);
  });

  await t.test('Invite with optional name, email failure handling, cooldown, and OTP invalidation on resend', async () => {
    otpSecurity.resetRateLimitsForTest();
    forceEmailFailure = true;
    const invFail = await apiCall('/trusted-person/invite', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { email: tpEmail1 },
    });
    assert.equal(invFail.status, 201);
    assert.equal(invFail.data.name, 'Trusted Person');
    assert.equal(invFail.data.emailDelivered, false);
    assert.equal(invFail.data.status, 'pending');
    assert.equal(invFail.data.verified, false);
    assert.equal((invFail.data as any).code, undefined);

    const firstCode = capturedEmails[capturedEmails.length - 1].code;

    // Verify stored hash is keyed HMAC, not plaintext
    const storedOtp = await dataSource.getRepository(InviteOtp).findOneByOrFail({ userId, purpose: 'invite' });
    assert.notEqual(storedOtp.code, firstCode);
    assert.match(storedOtp.code, /^[0-9a-f]{64}$/);

    // Activation must still fail while pending
    const actPending = await apiCall('/protection/activate', {
      method: 'POST',
      token: accessToken,
      body: {},
    });
    assert.equal(actPending.status, 400);

    // Resend immediately hits 60s cooldown
    const resendSoon = await apiCall('/trusted-person/resend-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: {},
    });
    assert.equal(resendSoon.status, 400);
    assert.match(resendSoon.data.message, /Please wait \d+s/);

    // Simulate cooldown elapsed while email still fails -> verify resend updates lastError & lastDeliveryError
    await dataSource.query(
      `UPDATE invite_otps SET last_sent_at = NOW() - INTERVAL '65 seconds' WHERE user_id = $1 AND purpose = 'invite'`,
      [userId],
    );

    const resendStillFail = await apiCall('/trusted-person/resend-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: {},
    });
    assert.equal(resendStillFail.status, 201);
    assert.equal(resendStillFail.data.emailDelivered, false);
    assert.equal(resendStillFail.data.deliveryError, 'Simulated SMTP failure');
    const failedOtpRow = await dataSource.getRepository(InviteOtp).findOneByOrFail({ userId, purpose: 'invite' });
    assert.equal(failedOtpRow.lastError, 'Simulated SMTP failure');

    // Simulate cooldown elapsed by backdating last_sent_at
    await dataSource.query(
      `UPDATE invite_otps SET last_sent_at = NOW() - INTERVAL '65 seconds' WHERE user_id = $1 AND purpose = 'invite'`,
      [userId],
    );

    forceEmailFailure = false;
    const resendOk = await apiCall('/trusted-person/resend-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: {},
    });
    assert.equal(resendOk.status, 201);
    assert.equal(resendOk.data.emailDelivered, true);
    assert.equal(resendOk.data.deliveryError, null);
    const secondCode = capturedEmails[capturedEmails.length - 1].code;

    // Old code must be invalid even if different
    if (firstCode !== secondCode) {
      const verifyOld = await apiCall('/trusted-person/verify-otp', {
        method: 'POST',
        token: accessToken,
        deviceId: 'dev-a',
        body: { code: firstCode },
      });
      assert.equal(verifyOld.status, 400);
      assert.match(verifyOld.data.message, /Incorrect code/);
    }

    // Wrong device must be rejected
    const wrongDev = await apiCall('/trusted-person/verify-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-b',
      body: { code: secondCode },
    });
    assert.equal(wrongDev.status, 400);
    assert.match(wrongDev.data.message, /requesting device/i);

    // Concurrent verification calls: at most one succeeds!
    const [r1, r2] = await Promise.all([
      apiCall('/trusted-person/verify-otp', {
        method: 'POST',
        token: accessToken,
        deviceId: 'dev-a',
        body: { code: secondCode },
      }),
      apiCall('/trusted-person/verify-otp', {
        method: 'POST',
        token: accessToken,
        deviceId: 'dev-a',
        body: { code: secondCode },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 400]);

    const tpAfter = await apiCall('/trusted-person', { token: accessToken });
    assert.equal(tpAfter.data.verified, true);
    assert.equal(tpAfter.data.status, 'verified');
  });

  await t.test('Legacy verify endpoint disabled & verified person protected from overwrite', async () => {
    const legacy = await apiCall('/trusted-person/verify', {
      method: 'POST',
      body: { token: 'anything' },
    });
    assert.equal(legacy.status, 404);

    const overwrite = await apiCall('/trusted-person/invite', {
      method: 'POST',
      token: accessToken,
      body: { email: tpEmail2 },
    });
    assert.equal(overwrite.status, 403);
  });

  await t.test('Activation succeeds after verification and blocks weakening toggles', async () => {
    const act = await apiCall('/protection/activate', {
      method: 'POST',
      token: accessToken,
      body: { appBlocking: true, pornBlocking: true },
    });
    assert.equal(act.status, 201);
    assert.equal(act.data.protectionActive, true);
    assert.equal(act.data.trustedPersonVerified, true);

    const weakenPorn = await apiCall('/protection/porn-blocking', {
      method: 'PATCH',
      token: accessToken,
      body: { enabled: false },
    });
    assert.equal(weakenPorn.status, 403);

    const weakenApps = await apiCall('/protection/app-blocking', {
      method: 'PATCH',
      token: accessToken,
      body: { enabled: false },
    });
    assert.equal(weakenApps.status, 403);
  });

  await t.test('Trusted-person replacement requires old approval + single-use token + new OTP', async () => {
    otpSecurity.resetRateLimitsForTest();
    const reqRep = await apiCall('/trusted-person/replacement/request', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: {},
    });
    assert.equal(reqRep.status, 201);
    const repCode = capturedEmails[capturedEmails.length - 1].code;

    const verRep = await apiCall('/trusted-person/replacement/verify', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { code: repCode },
    });
    assert.equal(verRep.status, 201);
    const replacementToken = verRep.data.replacementToken;
    assert.ok(replacementToken);

    const compRep = await apiCall('/trusted-person/replacement/complete', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { email: tpEmail2, name: 'New Partner', replacementToken },
    });
    assert.equal(compRep.status, 201);
    assert.equal(compRep.data.verified, false);
    assert.equal(compRep.data.status, 'pending');

    // Replay of replacementToken must fail
    const replayRep = await apiCall('/trusted-person/replacement/complete', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { email: 'evil@example.com', replacementToken },
    });
    assert.equal(replayRep.status, 401);

    // Expired OTP handling on new invite
    await dataSource.query(
      `UPDATE invite_otps SET expires_at = NOW() - INTERVAL '5 seconds' WHERE user_id = $1 AND purpose = 'invite'`,
      [userId],
    );
    const newCode = capturedEmails[capturedEmails.length - 1].code;
    const verifyExpired = await apiCall('/trusted-person/verify-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { code: newCode },
    });
    assert.equal(verifyExpired.status, 400);
    assert.match(verifyExpired.data.message, /expired/i);

    const failedTp = await apiCall('/trusted-person', { token: accessToken });
    assert.equal(failedTp.data.verified, false);
    assert.equal(failedTp.data.status, 'failed');
  });

  await t.test('Unlock request OTP security: max 5 attempts + atomic verification', async () => {
    otpSecurity.resetRateLimitsForTest();
    // First re-verify tpEmail2 cleanly
    await dataSource.query(
      `UPDATE invite_otps SET last_sent_at = NOW() - INTERVAL '65 seconds' WHERE user_id = $1 AND purpose = 'invite'`,
      [userId],
    );
    await apiCall('/trusted-person/resend-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: {},
    });
    const tpCode = capturedEmails[capturedEmails.length - 1].code;
    const tpVerified = await apiCall('/trusted-person/verify-otp', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { code: tpCode },
    });
    assert.equal(tpVerified.status, 201);

    const uReq = await apiCall('/unlock-requests', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { reason: 'Study material', durationMin: 15 },
    });
    assert.equal(uReq.status, 201);
    const unlockId = uReq.data.id;
    const unlockCode = capturedEmails[capturedEmails.length - 1].code;
    const wrongCode = unlockCode === '123456' ? '654321' : '123456';

    for (let i = 0; i < 5; i += 1) {
      const bad = await apiCall(`/unlock-requests/${unlockId}/verify-otp`, {
        method: 'POST',
        token: accessToken,
        deviceId: 'dev-a',
        body: { code: wrongCode },
      });
      assert.equal(bad.status, 400);
    }

    // Even valid code after 5 failed attempts must fail because request expired
    const afterLockout = await apiCall(`/unlock-requests/${unlockId}/verify-otp`, {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { code: unlockCode },
    });
    assert.equal(afterLockout.status, 400);

    // Create a second request and test concurrent verify-otp
    const uReq2 = await apiCall('/unlock-requests', {
      method: 'POST',
      token: accessToken,
      deviceId: 'dev-a',
      body: { reason: 'Work call', durationMin: 15 },
    });
    assert.equal(uReq2.status, 201);
    const unlockCode2 = capturedEmails[capturedEmails.length - 1].code;

    const [v1, v2] = await Promise.all([
      apiCall(`/unlock-requests/${uReq2.data.id}/verify-otp`, {
        method: 'POST',
        token: accessToken,
        deviceId: 'dev-a',
        body: { code: unlockCode2 },
      }),
      apiCall(`/unlock-requests/${uReq2.data.id}/verify-otp`, {
        method: 'POST',
        token: accessToken,
        deviceId: 'dev-a',
        body: { code: unlockCode2 },
      }),
    ]);
    assert.deepEqual([v1.status, v2.status].sort(), [201, 400]);

    // Check audit events never contain raw OTP codes
    const audits = await dataSource.getRepository(AuditEvent).find({ where: { userId } });
    assert.ok(audits.length > 0);
    const serialized = JSON.stringify(audits);
    assert.equal(serialized.includes(unlockCode2), false);
    assert.equal(serialized.includes(tpCode), false);
  });
});
