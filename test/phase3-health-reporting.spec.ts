import 'reflect-metadata';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { OtpSecurityService } from '../src/common/otp-security.service';
import { EmailService } from '../src/email/email.service';
import { Notification } from '../src/entities/notification.entity';

const alertsSent: Array<{ to: string; subject: string }> = [];
const capturedOtps: string[] = [];

const mockEmailService = {
  onModuleInit: () => {},
  send: async () => ({ delivered: true }),
  sendOtpEmail: async (input: { to: string; code: string }) => {
    capturedOtps.push(input.code);
    return { delivered: true, messageId: 'otp-ok' };
  },
  sendDegradedAlertEmail: async (input: { to: string }) => {
    alertsSent.push({ to: input.to, subject: 'MindLock — Protection Health Alert' });
    return { delivered: true, messageId: 'alert-ok' };
  },
};

test('Phase 3 Health Reporting & Degraded Alert Integration Tests', async (t) => {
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
    const port = typeof addr === 'object' && addr ? addr.port : 5002;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
    dataSource = app.get(DataSource);
    otpSecurity = app.get(OtpSecurityService);
  });

  after(async () => {
    if (dataSource && createdUserIds.length > 0) {
      await dataSource.query('DELETE FROM audit_events WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      await dataSource.query('DELETE FROM invite_otps WHERE user_id = ANY($1::uuid[])', [createdUserIds]);
      for (const tbl of ['notifications', 'trusted_persons', 'protection_settings']) {
        await dataSource.query(`DELETE FROM ${tbl} WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
      }
      await dataSource.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    if (app) await app.close();
  });

  async function apiCall(path: string, method = 'GET', token?: string, body?: unknown) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }

  await t.test('Reports DEGRADED transition and sends opt-in non-sensitive trusted-person alert', async () => {
    otpSecurity.resetRateLimitsForTest();
    const suffix = crypto.randomBytes(4).toString('hex');
    const reg = await apiCall('/auth/register', 'POST', undefined, {
      name: 'Phase Three',
      email: `phase3-${suffix}@example.com`,
      password: 'Password123!',
    });
    assert.equal(reg.status, 201);
    const token = reg.data.accessToken;
    const userId = reg.data.user.id;
    createdUserIds.push(userId);

    await apiCall('/users/consent', 'POST', token, {
      accepted: true,
      version: '2026-11',
      appBlocking: true,
      pornBlocking: true,
    });

    await apiCall('/trusted-person/invite', 'POST', token, {
      email: `tp3-${suffix}@example.com`,
    });
    const code = capturedOtps[capturedOtps.length - 1];
    await apiCall('/trusted-person/verify-otp', 'POST', token, { code });
    await apiCall('/protection/activate', 'POST', token, { appBlocking: true, pornBlocking: true });

    // Transition to degraded without opt-in -> creates notification but does NOT email trusted person
    const r1 = await apiCall('/protection/health-report', 'POST', token, {
      overallStatus: 'degraded',
      vpnActive: false,
      degradedReasons: ['accessibility_missing', 'vpn_stopped'],
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.data.lastHealthStatus, 'degraded');
    assert.equal(r1.data.trustedPersonNotified, false);
    assert.equal(alertsSent.length, 0);

    // Recover to active, enable degraded alerts, then transition to degraded -> emails once
    await apiCall('/protection/degraded-alerts', 'PATCH', token, { enabled: true });
    await apiCall('/protection/health-report', 'POST', token, {
      overallStatus: 'active',
      vpnActive: true,
      degradedReasons: [],
    });
    const r2 = await apiCall('/protection/health-report', 'POST', token, {
      overallStatus: 'degraded',
      vpnActive: false,
      degradedReasons: ['filter_not_initialized'],
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.data.trustedPersonNotified, true);
    assert.equal(alertsSent.length, 1);

    const notifs = await dataSource.getRepository(Notification).find({ where: { userId } });
    assert.ok(notifs.some((n) => n.type === 'protection_degraded'));
  });
});
