import 'reflect-metadata';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import { gunzipSync } from 'node:zlib';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { PolicySigningService } from '../src/common/policy-signing.service';
import { EmailService } from '../src/email/email.service';
import { OtpSecurityService } from '../src/common/otp-security.service';

const capturedOtps: string[] = [];
const mockEmailService = {
  onModuleInit: () => {},
  send: async () => ({ delivered: true }),
  sendOtpEmail: async (input: { code: string }) => {
    capturedOtps.push(input.code);
    return { delivered: true, messageId: 'otp-ok' };
  },
};

test('Phase 6 Filter Seed, Signed Manifest & SafeSearch/Report API Tests', async (t) => {
  let app: INestApplication;
  let baseUrl: string;
  let dataSource: DataSource;
  let signing: PolicySigningService;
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
    const port = typeof addr === 'object' && addr ? addr.port : 5006;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
    dataSource = app.get(DataSource);
    signing = app.get(PolicySigningService);
    otpSecurity = app.get(OtpSecurityService);
  });

  after(async () => {
    if (createdUserIds.length > 0) {
      await dataSource
        .query('DELETE FROM invite_otps WHERE user_id = ANY($1::uuid[])', [createdUserIds])
        .catch(() => {});
      await dataSource
        .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
        .catch(() => {});
    }
    await app.close();
  });

  async function req(path: string, method = 'GET', body?: unknown, token?: string) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, encoding: res.headers.get('content-encoding'), data: await res.json().catch(() => null) };
  }

  await t.test(
    'Seed contains valid hostnames only (no broken/benign entries), manifest ECDSA signature verifies, and SafeSearch/report guards hold',
    async () => {
      otpSecurity.resetRateLimitsForTest();
      const email = `p6-${Date.now()}-${crypto.randomInt(1000, 9999)}@example.com`;
      const reg = await req('/auth/register', 'POST', {
        name: 'Phase Six',
        email,
        password: 'Password123!',
      });
      assert.equal(reg.status, 201);
      const token = reg.data.accessToken;
      createdUserIds.push(reg.data.user.id);

      const domainsRes = await req('/protection/domains', 'GET', undefined, token);
      assert.equal(domainsRes.status, 200);
      const flat: string[] = domainsRes.data.flatMap((c: { domains: string[] }) => c.domains);
      assert.ok(flat.length >= 60);
      for (const bad of ['gala bingo', 'facebook.com/dating', 'reddit.com/r/nsfw', 'imgur.com', 'patreon.com', 'tumblr.com', '4chan.org']) {
        assert.ok(!flat.includes(bad), `Unexpected invalid/benign domain: ${bad}`);
      }
      for (const d of flat) {
        assert.match(d, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      }

      const manifestRes = await req('/protection/domains/manifest', 'GET', undefined, token);
      assert.equal(manifestRes.status, 200);
      assert.equal(manifestRes.encoding, 'gzip');
      assert.equal(manifestRes.data.algorithm, 'SHA256withECDSA');
      assert.ok(manifestRes.data.signature);
      const canonical = `${manifestRes.data.version}|${manifestRes.data.generatedAt}|${manifestRes.data.domains.join(',')}`;
      assert.equal(signing.verifyCanonicalPayload(canonical, manifestRes.data.signature), true);
      assert.equal(
        signing.verifyCanonicalPayload(canonical.replace('pornhub.com', 'google.com'), manifestRes.data.signature),
        false,
      );
      const source = await fetch(`${baseUrl}/protection/domains/source`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(source.status, 200);
      assert.match(gunzipSync(Buffer.from(await source.arrayBuffer())).toString('utf8'), /^# Title:.*NSFW/m);

      // SafeSearch enable works, report-domain validates syntax and logs without auto-unblocking
      const safeOn = await req('/protection/safe-search', 'PATCH', { enabled: true }, token);
      assert.equal(safeOn.status, 200);
      assert.equal(safeOn.data.safeSearchEnabled, true);

      const badReport = await req('/protection/report-domain', 'POST', { domain: 'not a domain' }, token);
      assert.equal(badReport.status, 400);

      const report = await req(
        '/protection/report-domain',
        'POST',
        { domain: 'https://Example.com/test', reason: 'Educational site' },
        token,
      );
      assert.equal(report.status, 201);
      assert.equal(report.data.domain, 'example.com');
      assert.equal(report.data.status, 'pending');
      assert.equal(report.data.currentlyListed, false);
      const listed = await req('/protection/report-domain', 'POST', {
        domain: 'https://media.pornhub.com/path', reason: 'Test suffix match',
      }, token);
      assert.equal(listed.status, 201);
      assert.equal(listed.data.domain, 'media.pornhub.com');
      assert.equal(listed.data.currentlyListed, true);

      // Activate protection -> disabling SafeSearch must be blocked (403) without OTP
      await req('/users/consent', 'POST', { accepted: true, version: '2026-11-26' }, token);
      capturedOtps.length = 0;
      await req('/trusted-person/invite', 'POST', { email: `tp-${Date.now()}@example.com` }, token);
      await req('/trusted-person/verify-otp', 'POST', { code: capturedOtps.pop()! }, token);
      const act = await req('/protection/activate', 'POST', { appBlocking: true, pornBlocking: true }, token);
      assert.equal(act.status, 201);

      const safeOffBlocked = await req('/protection/safe-search', 'PATCH', { enabled: false }, token);
      assert.equal(safeOffBlocked.status, 403);

      const request = await req('/unlock-requests', 'POST', {
        action: 'weaken_settings',
        target: 'safe_search',
        reason: 'Settings adjustment',
        durationMin: 15,
      }, token);
      assert.equal(request.status, 201);
      const approval = await req(`/unlock-requests/${request.data.id}/verify-otp`, 'POST', {
        code: capturedOtps.pop()!,
      }, token);
      assert.equal(approval.status, 201);
      const safeOff = await req('/protection/safe-search', 'PATCH', {
        enabled: false,
        grantId: approval.data.grant.id,
      }, token);
      assert.equal(safeOff.status, 200);
      assert.equal(safeOff.data.safeSearchEnabled, false);
      assert.equal((await req('/protection/safe-search', 'PATCH', { enabled: true }, token)).status, 200);
      assert.equal((await req('/protection/safe-search', 'PATCH', {
        enabled: false,
        grantId: approval.data.grant.id,
      }, token)).status, 403);

      otpSecurity.resetRateLimitsForTest();
      const exception = await req('/unlock-requests', 'POST', {
        action: 'allow_domain_exception',
        target: 'https://Specific.Example.com/private/path',
        reason: 'False positive test',
        durationMin: 1,
      }, token);
      assert.equal(exception.status, 201);
      assert.equal(exception.data.target, 'specific.example.com');
      const approvedException = await req(`/unlock-requests/${exception.data.id}/verify-otp`, 'POST', {
        code: capturedOtps.pop()!,
      }, token);
      assert.equal(approvedException.status, 201);
      const { id, userId, deviceId, action, target, startsAtMs, endsAtMs, signature } = approvedException.data.grant;
      assert.equal(action, 'allow_domain_exception');
      assert.equal(target, 'specific.example.com');
      assert.equal(endsAtMs - startsAtMs, 60_000);
      assert.equal(signing.verifyCanonicalPayload(
        [id, userId, deviceId ?? '', action, target, startsAtMs, endsAtMs].join('|'),
        signature,
      ), true);
    },
  );
});
