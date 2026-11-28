import 'reflect-metadata';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { OtpSecurityService } from '../src/common/otp-security.service';
import { PolicySigningService } from '../src/common/policy-signing.service';
import { EmailService } from '../src/email/email.service';
import { AccessGrant } from '../src/entities/access-grant.entity';

const capturedOtps: string[] = [];
const mockEmailService = {
  onModuleInit: () => {},
  send: async () => ({ delivered: true }),
  sendOtpEmail: async (input: { code: string }) => {
    capturedOtps.push(input.code);
    return { delivered: true, messageId: 'otp-ok' };
  },
  sendRecoveryInitiatedEmail: async () => ({ delivered: true, messageId: 'rec-ok' }),
};

test('Phase 7 Scoped Grants, Replay/Scope Guards & Recovery Tests', async (t) => {
  let app: INestApplication;
  let baseUrl: string;
  let dataSource: DataSource;
  let otpSecurity: OtpSecurityService;
  let signing: PolicySigningService;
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
    const port = typeof addr === 'object' && addr ? addr.port : 5007;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
    dataSource = app.get(DataSource);
    otpSecurity = app.get(OtpSecurityService);
    signing = app.get(PolicySigningService);
  });

  after(async () => {
    if (createdUserIds.length > 0) {
      await dataSource
        .query('DELETE FROM invite_otps WHERE user_id = ANY($1::text[])', [createdUserIds])
        .catch(() => {});
      await dataSource
        .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
        .catch(() => {});
    }
    await app.close();
  });

  async function req(
    path: string,
    method = 'GET',
    body?: unknown,
    token?: string,
    deviceId = 'dev-p7-1',
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-device-id': deviceId,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  }

  await t.test('Maps the unlock request UUID and cascading foreign key from the migration', () => {
    const metadata = dataSource.getMetadata(AccessGrant);
    const column = metadata.findColumnWithPropertyName('unlockRequestId');
    assert.ok(column);
    assert.equal(dataSource.driver.normalizeType(column), 'uuid');
    assert.equal(column.isNullable, false);
    const foreignKey = metadata.foreignKeys.find((key) => key.columns.includes(column));
    assert.equal(foreignKey?.referencedEntityMetadata.tableName, 'unlock_requests');
    assert.equal(foreignKey?.onDelete, 'CASCADE');
    assert.equal(foreignKey?.name, 'access_grants_unlock_request_id_fkey');
  });

  await t.test(
    'Enforces scoped AccessGrants (wrong target/action/device/replay), concurrent OTP protection & owner recovery',
    async () => {
      otpSecurity.resetRateLimitsForTest();
      const email = `p7-${Date.now()}-${crypto.randomInt(1000, 9999)}@example.com`;
      const reg = await req('/auth/register', 'POST', {
        name: 'Phase Seven',
        email,
        password: 'Password123!',
      });
      assert.equal(reg.status, 201);
      const token = reg.data.accessToken;
      createdUserIds.push(reg.data.user.id);

      await req('/users/consent', 'POST', { accepted: true, version: '2026-11-26' }, token);
      capturedOtps.length = 0;
      await req('/trusted-person/invite', 'POST', { email: `tp-${Date.now()}@example.com` }, token);
      await req('/trusted-person/verify-otp', 'POST', { code: capturedOtps.pop()! }, token);

      // Block 2 apps & create 2 schedule rules before activating protection
      await req(
        '/blocked-apps/bulk-update',
        'POST',
        {
          apps: [
            { packageName: 'com.instagram.android', appName: 'Instagram', isBlocked: true },
            { packageName: 'com.zhiliaoapp.musically', appName: 'TikTok', isBlocked: true },
          ],
        },
        token,
      );
      const schedA = await req(
        '/schedules',
        'POST',
        {
          name: 'Work A',
          mode: 'recurring',
          ruleType: 'block',
          days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
          startTime: '09:00',
          endTime: '17:00',
          timezone: 'UTC',
        },
        token,
      );
      const schedB = await req(
        '/schedules',
        'POST',
        {
          name: 'Work B',
          mode: 'recurring',
          ruleType: 'block',
          days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
          startTime: '18:00',
          endTime: '22:00',
          timezone: 'UTC',
        },
        token,
      );
      await req('/protection/safe-search', 'PATCH', { enabled: true }, token);
      const act = await req('/protection/activate', 'POST', { appBlocking: true, pornBlocking: true }, token);
      assert.equal(act.status, 201);

      // Direct unblocking while protected must fail (403)
      const listApps = await req('/blocked-apps', 'GET', undefined, token);
      const igApp = listApps.data.find((a: { packageName: string }) => a.packageName === 'com.instagram.android');
      const unblockDirect = await req(`/blocked-apps/${igApp.id}/toggle`, 'PATCH', {}, token);
      assert.equal(unblockDirect.status, 403);

      // Request temp_app_access for Instagram & verify signed ECDSA grant + single-consume concurrency on delete_rule
      capturedOtps.length = 0;
      const tempReq = await req(
        '/unlock-requests',
        'POST',
        {
          reason: 'Work post check',
          durationMin: 15,
          action: 'temp_app_access',
          target: 'com.instagram.android',
        },
        token,
      );
      assert.equal(tempReq.status, 201);
      const tempCode = capturedOtps.pop()!;

      // Concurrent OTP verification: exactly one 201 and one 400
      const [v1, v2] = await Promise.all([
        req(`/unlock-requests/${tempReq.data.id}/verify-otp`, 'POST', { code: tempCode }, token),
        req(`/unlock-requests/${tempReq.data.id}/verify-otp`, 'POST', { code: tempCode }, token),
      ]);
      const statuses = [v1.status, v2.status].sort();
      assert.deepEqual(statuses, [201, 400]);
      const okVerify = v1.status === 201 ? v1.data : v2.data;
      assert.ok(okVerify.grant);
      assert.equal(okVerify.grant.action, 'temp_app_access');
      assert.equal(okVerify.grant.target, 'com.instagram.android');
      const canonical = `${okVerify.grant.id}|${okVerify.grant.userId}|${okVerify.grant.deviceId ?? ''}|${okVerify.grant.action}|${okVerify.grant.target ?? ''}|${okVerify.grant.startsAtMs}|${okVerify.grant.endsAtMs}`;
      assert.equal(signing.verifyCanonicalPayload(canonical, okVerify.grant.signature), true);

      // Trying to use temp_app_access grant to delete schedA MUST FAIL (wrong action!)
      const wrongAction = await req(
        `/schedules/${schedA.data.id}?grantId=${okVerify.grant.id}`,
        'DELETE',
        undefined,
        token,
      );
      assert.equal(wrongAction.status, 403);

      // Request delete_rule for schedA specifically
      otpSecurity.resetRateLimitsForTest();
      capturedOtps.length = 0;
      const delReq = await req(
        '/unlock-requests',
        'POST',
        {
          reason: 'Remove obsolete block',
          durationMin: 15,
          action: 'delete_rule',
          target: schedA.data.id,
        },
        token,
      );
      assert.equal(delReq.status, 201);
      const delOtp = await req(
        `/unlock-requests/${delReq.data.id}/verify-otp`,
        'POST',
        { code: capturedOtps.pop()! },
        token,
      );
      assert.equal(delOtp.status, 201);
      const delGrantId = delOtp.data.grant.id;

      // Wrong device fails (403)
      const wrongDev = await req(
        `/schedules/${schedA.data.id}?grantId=${delGrantId}`,
        'DELETE',
        undefined,
        token,
        'dev-OTHER',
      );
      assert.equal(wrongDev.status, 403);

      // Wrong target (schedB instead of schedA) fails (403)
      const wrongTarget = await req(
        `/schedules/${schedB.data.id}?grantId=${delGrantId}`,
        'DELETE',
        undefined,
        token,
      );
      assert.equal(wrongTarget.status, 403);

      // Matching target & device succeeds once, then replay is rejected (403)
      const okDel = await req(
        `/schedules/${schedA.data.id}?grantId=${delGrantId}`,
        'DELETE',
        undefined,
        token,
      );
      assert.equal(okDel.status, 200);
      const replayDel = await req(
        `/schedules/${schedB.data.id}?grantId=${delGrantId}`,
        'DELETE',
        undefined,
        token,
      );
      assert.equal(replayDel.status, 403);

      // Owner Emergency Recovery: initiated -> blocked before cooldown -> completes after availableAt
      const initRec = await req('/recovery/initiate', 'POST', {}, token);
      assert.equal(initRec.status, 201);
      assert.equal(initRec.data.activeRequest.status, 'pending');

      const earlyComplete = await req('/recovery/complete', 'POST', {}, token);
      assert.equal(earlyComplete.status, 403);

      // Simulate cooldown elapsed in DB and complete recovery cleanly
      await dataSource.query(
        `UPDATE recovery_requests SET available_at = now() - interval '1 minute' WHERE id = $1`,
        [initRec.data.activeRequest.id],
      );
      const doneRec = await req('/recovery/complete', 'POST', {}, token);
      assert.equal(doneRec.status, 201);
      assert.equal(doneRec.data.activeRequest.status, 'completed');

      const postCov = await req('/protection/coverage', 'GET', undefined, token);
      assert.equal(postCov.data.protectionActive, false);
    },
  );
});
