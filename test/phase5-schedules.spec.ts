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
import {
  EvaluableSchedule,
  evaluatePolicyForPackage,
  evaluateRuleAt,
  isScheduleEditStrictlyNonWeakening,
} from '../src/schedules/schedule-evaluator';

const capturedOtps: string[] = [];
const mockEmailService = {
  onModuleInit: () => {},
  send: async () => ({ delivered: true }),
  sendOtpEmail: async (input: { code: string }) => {
    capturedOtps.push(input.code);
    return { delivered: true, messageId: 'otp-ok' };
  },
};

test('ScheduleEvaluator unit tests: boundaries, midnight crossing, allow-only, overlap & DST', () => {
  const overnight: EvaluableSchedule = {
    id: 'r1',
    name: 'Night Lock',
    mode: 'recurring',
    ruleType: 'block',
    targetPackages: ['com.instagram.android'],
    days: ['Fri'],
    startTime: '22:00',
    endTime: '06:00',
    startsAt: null,
    endsAt: null,
    timezone: 'UTC',
    blockPorn: true,
    blockApps: true,
    isActive: true,
  };

  // Friday 2026-11-27 21:59 UTC -> allowed; 22:00 UTC -> blocked; Saturday 05:59 UTC -> blocked; 06:00 UTC -> allowed
  assert.equal(evaluateRuleAt(overnight, new Date('2026-11-27T21:59:00Z')).blocks, false);
  assert.equal(evaluateRuleAt(overnight, new Date('2026-11-27T22:00:00Z')).blocks, true);
  assert.equal(evaluateRuleAt(overnight, new Date('2026-11-28T05:59:00Z')).blocks, true);
  assert.equal(evaluateRuleAt(overnight, new Date('2026-11-28T06:00:00Z')).blocks, false);

  // Allow-only window 19:00-20:00 America/New_York across DST spring-forward (2026-03-08)
  const allowOnly: EvaluableSchedule = {
    id: 'r2',
    name: 'Evening IG Allow',
    mode: 'recurring',
    ruleType: 'allow',
    targetPackages: ['com.instagram.android'],
    days: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    startTime: '19:00',
    endTime: '20:00',
    startsAt: null,
    endsAt: null,
    timezone: 'America/New_York',
    blockPorn: false,
    blockApps: true,
    isActive: true,
  };
  // 2026-03-08 is EDT (UTC-4) after 02:00 -> 19:00 EDT == 23:00 UTC
  assert.equal(evaluateRuleAt(allowOnly, new Date('2026-03-08T22:59:00Z')).blocks, true);
  assert.equal(evaluateRuleAt(allowOnly, new Date('2026-03-08T23:00:00Z')).blocks, false);
  assert.equal(evaluateRuleAt(allowOnly, new Date('2026-03-09T00:00:00Z')).blocks, true);

  // Overlapping conflict: blocking wins!
  const durationBlock: EvaluableSchedule = {
    id: 'r3',
    name: '4h Focus',
    mode: 'duration',
    ruleType: 'block',
    targetPackages: ['com.instagram.android'],
    days: [],
    startTime: null,
    endTime: null,
    startsAt: new Date('2026-03-08T20:00:00Z'),
    endsAt: new Date('2026-03-09T00:00:00Z'),
    timezone: 'UTC',
    blockPorn: true,
    blockApps: true,
    isActive: true,
  };
  const overlapEval = evaluatePolicyForPackage({
    packageName: 'com.instagram.android',
    appBlockingEnabled: true,
    blockedPackages: ['com.instagram.android'],
    schedules: [allowOnly, durationBlock],
    at: new Date('2026-03-08T23:30:00Z'), // inside allowOnly, ALSO inside durationBlock!
  });
  assert.equal(overlapEval.blocked, true);
  assert.equal(overlapEval.ruleName, '4h Focus');

  // Natural expiry of durationBlock -> now allowOnly governs and allows at 23:30 if durationBlock expired at 23:15
  const expiredBlock: EvaluableSchedule = { ...durationBlock, endsAt: new Date('2026-03-08T23:15:00Z') };
  const afterExpiry = evaluatePolicyForPackage({
    packageName: 'com.instagram.android',
    appBlockingEnabled: true,
    blockedPackages: ['com.instagram.android'],
    schedules: [allowOnly, expiredBlock],
    at: new Date('2026-03-08T23:30:00Z'),
  });
  assert.equal(afterExpiry.blocked, false);

  // Policy edit comparison while durationBlock is still active
  const editEvalTime = new Date('2026-03-08T21:00:00Z');
  assert.equal(
    isScheduleEditStrictlyNonWeakening(
      durationBlock,
      { ...durationBlock, endsAt: new Date('2026-03-09T02:00:00Z') },
      editEvalTime,
    ),
    true, // extending is strictly non-weakening
  );
  assert.equal(
    isScheduleEditStrictlyNonWeakening(
      durationBlock,
      { ...durationBlock, endsAt: new Date('2026-03-08T22:00:00Z') },
      editEvalTime,
    ),
    false, // shortening requires OTP
  );
  assert.equal(
    isScheduleEditStrictlyNonWeakening(
      allowOnly,
      { ...allowOnly, endTime: '21:00' },
      editEvalTime,
    ),
    false, // widening allow window requires OTP
  );
});

test('Phase 5 Schedules API Integration Tests', async (t) => {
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
    const port = typeof addr === 'object' && addr ? addr.port : 5005;
    baseUrl = `http://127.0.0.1:${port}/api/v1`;
    dataSource = app.get(DataSource);
    otpSecurity = app.get(OtpSecurityService);
  });

  after(async () => {
    try {
      if (dataSource && createdUserIds.length > 0) {
        await dataSource.query('DELETE FROM audit_events WHERE user_id = ANY($1::uuid[])', [createdUserIds]).catch(() => {});
        await dataSource.query('DELETE FROM invite_otps WHERE user_id = ANY($1::text[])', [createdUserIds]).catch(() => {});
        for (const tbl of ['notifications', 'trusted_persons', 'schedules', 'protection_settings']) {
          await dataSource.query(`DELETE FROM ${tbl} WHERE user_id = ANY($1::uuid[])`, [createdUserIds]).catch(() => {});
        }
        await dataSource.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]).catch(() => {});
      }
    } finally {
      if (app) await app.close();
    }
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

  await t.test('Validates modes, rejects invalid ranges, and guards weakening edits when protected', async () => {
    otpSecurity.resetRateLimitsForTest();
    const suffix = crypto.randomBytes(4).toString('hex');
    const reg = await apiCall('/auth/register', 'POST', undefined, {
      name: 'Phase Five',
      email: `phase5-${suffix}@example.com`,
      password: 'Password123!',
    });
    const token = reg.data.accessToken;
    createdUserIds.push(reg.data.user.id);

    // Reject identical start/end time & invalid timezone
    const badEq = await apiCall('/schedules', 'POST', token, {
      name: 'Invalid',
      mode: 'recurring',
      days: ['Mon'],
      startTime: '09:00',
      endTime: '09:00',
    });
    assert.equal(badEq.status, 400);

    const badTz = await apiCall('/schedules', 'POST', token, {
      name: 'Bad TZ',
      mode: 'recurring',
      days: ['Mon'],
      startTime: '09:00',
      endTime: '17:00',
      timezone: 'Mars/Olympus',
    });
    assert.equal(badTz.status, 400);

    // Create duration lock and until_date lock
    const dur = await apiCall('/schedules', 'POST', token, {
      name: '4h Focus',
      mode: 'duration',
      durationMinutes: 240,
      targetPackages: ['com.instagram.android'],
    });
    assert.equal(dur.status, 201);
    assert.ok(dur.data.endsAt);

    // Activate protection
    await apiCall('/users/consent', 'POST', token, { accepted: true, version: '2026-11' });
    await apiCall('/trusted-person/invite', 'POST', token, { email: `tp5-${suffix}@example.com` });
    await apiCall('/trusted-person/verify-otp', 'POST', token, {
      code: capturedOtps[capturedOtps.length - 1],
    });
    await apiCall('/protection/activate', 'POST', token, { appBlocking: true });

    // Extending duration lock while protected succeeds without OTP
    const extendedEnd = new Date(new Date(dur.data.endsAt).getTime() + 60 * 60_000).toISOString();
    const extendRes = await apiCall(`/schedules/${dur.data.id}`, 'PATCH', token, {
      endsAt: extendedEnd,
    });
    assert.equal(extendRes.status, 200);

    // Shortening duration lock while protected is blocked (403)
    const shortenedEnd = new Date(Date.now() + 10 * 60_000).toISOString();
    const shortenRes = await apiCall(`/schedules/${dur.data.id}`, 'PATCH', token, {
      endsAt: shortenedEnd,
    });
    assert.equal(shortenRes.status, 403);

    // Pausing or deleting active schedule while protected is blocked (403)
    const pauseRes = await apiCall(`/schedules/${dur.data.id}/toggle`, 'PATCH', token);
    assert.equal(pauseRes.status, 403);

    const delRes = await apiCall(`/schedules/${dur.data.id}`, 'DELETE', token);
    assert.equal(delRes.status, 403);
  });
});
