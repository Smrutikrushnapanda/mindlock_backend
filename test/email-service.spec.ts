import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'net';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailService } from '../src/email/email.service';

interface CapturedSmtpTransaction {
  authPayloads: string[];
  mailFrom: string;
  rcptTo: string[];
  rawData: string;
}

function startMockSmtpServer(options?: {
  rejectAuthWith?: string;
  rejectRcptWith?: string;
}): Promise<{
  port: number;
  transactions: CapturedSmtpTransaction[];
  close: () => Promise<void>;
}> {
  const transactions: CapturedSmtpTransaction[] = [];

  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let awaitingAuthLoginUser = false;
    let awaitingAuthLoginPass = false;
    const current: CapturedSmtpTransaction = {
      authPayloads: [],
      mailFrom: '',
      rcptTo: [],
      rawData: '',
    };

    socket.write('220 localhost ESMTP MindLockTest\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');

      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) break;
          current.rawData = buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          transactions.push({
            authPayloads: [...current.authPayloads],
            mailFrom: current.mailFrom,
            rcptTo: [...current.rcptTo],
            rawData: current.rawData,
          });
          current.mailFrom = '';
          current.rcptTo = [];
          current.rawData = '';
          socket.write('250 2.0.0 OK queued as test-smtp-msg-001\r\n');
          continue;
        }

        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd === -1) break;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        const upper = line.toUpperCase();

        if (awaitingAuthLoginUser) {
          awaitingAuthLoginUser = false;
          current.authPayloads.push(Buffer.from(line, 'base64').toString('utf8'));
          awaitingAuthLoginPass = true;
          socket.write('334 UGFzc3dvcmQ6\r\n');
          continue;
        }

        if (awaitingAuthLoginPass) {
          awaitingAuthLoginPass = false;
          current.authPayloads.push(Buffer.from(line, 'base64').toString('utf8'));
          if (options?.rejectAuthWith) {
            socket.write(`${options.rejectAuthWith}\r\n`);
          } else {
            socket.write('235 2.7.0 Accepted\r\n');
          }
          continue;
        }

        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          socket.write('250-localhost\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (upper.startsWith('AUTH PLAIN')) {
          const payload = line.slice('AUTH PLAIN'.length).trim();
          current.authPayloads.push(Buffer.from(payload, 'base64').toString('utf8'));
          if (options?.rejectAuthWith) {
            socket.write(`${options.rejectAuthWith}\r\n`);
          } else {
            socket.write('235 2.7.0 Accepted\r\n');
          }
        } else if (upper.startsWith('AUTH LOGIN')) {
          awaitingAuthLoginUser = true;
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          current.mailFrom = line.slice('MAIL FROM:'.length).trim();
          socket.write('250 2.1.0 OK\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          current.rcptTo.push(line.slice('RCPT TO:'.length).trim());
          if (options?.rejectRcptWith) {
            socket.write(`${options.rejectRcptWith}\r\n`);
          } else {
            socket.write('250 2.1.5 OK\r\n');
          }
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
          return;
        } else {
          socket.write('250 OK\r\n');
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        transactions,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get<T = unknown>(key: string): T | undefined {
      return values[key] as T | undefined;
    },
  } as unknown as ConfigService;
}

test('EmailService handles missing config, invalid recipients, and redacts credentials/OTPs from logs', async () => {
  const logs: string[] = [];
  const origLog = Logger.prototype.log;
  const origError = Logger.prototype.error;
  Logger.prototype.log = function (msg: unknown) {
    logs.push(String(msg));
  };
  Logger.prototype.error = function (msg: unknown) {
    logs.push(String(msg));
  };

  try {
    const unconfigured = new EmailService(makeConfig({}));
    unconfigured.onModuleInit();

    const verifyMissing = await unconfigured.verifyConnection();
    assert.equal(verifyMissing.ok, false);
    assert.match(verifyMissing.error ?? '', /not configured/i);

    const missingResult = await unconfigured.send({
      to: 'trusted@example.com',
      subject: 'Test',
      html: '<p>Hi</p>',
    });
    assert.equal(missingResult.delivered, false);
    assert.match(missingResult.error ?? '', /not configured/i);
    unconfigured.onModuleDestroy();

    // Test credential redaction and empty recipient rejection against failing mock SMTP
    const secretUser = 'sender-secret@gmail.com';
    const secretPassWithSpaces = 'abcd efgh ijkl mnop';
    const normalizedPass = 'abcdefghijklmnop';

    const failingSmtp = await startMockSmtpServer({
      rejectAuthWith: `535 5.7.8 Auth failed for ${secretUser} pass ${normalizedPass}`,
    });

    try {
      const localFailingService = new EmailService(
        makeConfig({
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: String(failingSmtp.port),
          SMTP_SECURE: 'false',
          SMTP_USER: secretUser,
          SMTP_PASS: normalizedPass,
          SMTP_FROM_NAME: 'MindLock',
          SMTP_FROM: secretUser,
        }),
      );
      localFailingService.onModuleInit();

      const emptyTo = await localFailingService.send({
        to: '   ',
        subject: 'Empty',
        html: '<p>Empty</p>',
      });
      assert.equal(emptyTo.delivered, false);
      assert.match(emptyTo.error ?? '', /required/i);

      const secretOtp = '492817';
      const failedOtpResult = await localFailingService.sendOtpEmail({
        to: 'trusted@example.com',
        code: secretOtp,
        trustedPersonName: 'Alex',
        requesterName: 'Owner',
        isNomination: true,
      });

      assert.equal(failedOtpResult.delivered, false);
      assert.ok(!(failedOtpResult.error ?? '').includes(normalizedPass), 'Password leaked in error');
      assert.ok(!(failedOtpResult.error ?? '').includes(secretUser), 'SMTP user leaked in error');

      const combinedLogs = logs.join('\n');
      assert.ok(!combinedLogs.includes(normalizedPass), 'Password leaked in logs');
      assert.ok(!combinedLogs.includes(secretPassWithSpaces), 'Raw password leaked in logs');
      assert.ok(!combinedLogs.includes(secretUser), 'SMTP user leaked in logs');
      assert.ok(!combinedLogs.includes(secretOtp), 'OTP code leaked in logs');
      assert.ok(!combinedLogs.includes('trusted@example.com'), 'Recipient email leaked in logs');

      localFailingService.onModuleDestroy();
    } finally {
      await failingSmtp.close();
    }
  } finally {
    Logger.prototype.log = origLog;
    Logger.prototype.error = origError;
  }
});

test('EmailService delivers nomination, unlock, remove-protection, VPN-stop, alert & recovery emails via SMTP', async () => {
  const logs: string[] = [];
  const origLog = Logger.prototype.log;
  const origError = Logger.prototype.error;
  Logger.prototype.log = function (msg: unknown) {
    logs.push(String(msg));
  };
  Logger.prototype.error = function (msg: unknown) {
    logs.push(String(msg));
  };

  const smtp = await startMockSmtpServer();
  const smtpUser = 'sender-smtp@gmail.com';
  const smtpPass = 'testapppassword16';

  try {
    const service = new EmailService(
      makeConfig({
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(smtp.port),
        SMTP_SECURE: 'false',
        SMTP_USER: smtpUser,
        SMTP_PASS: smtpPass,
        SMTP_FROM_NAME: 'MindLock',
        SMTP_FROM: smtpUser,
      }),
    );
    service.onModuleInit();

    const verify = await service.verifyConnection();
    assert.equal(verify.ok, true, `Expected mock SMTP verify ok, got ${verify.error}`);

    const otpCodes = ['111222', '333444', '555666', '777888', '999000'];

    const nomination = await service.sendOtpEmail({
      to: 'tp@example.com',
      code: otpCodes[0],
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      purpose: 'confirm nomination as your trusted person in MindLock',
      isNomination: true,
    });
    assert.equal(nomination.delivered, true);

    const tempUnlock = await service.sendOtpEmail({
      to: 'tp@example.com',
      code: otpCodes[1],
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      actionSummary: 'Temporary access to com.example.app (15 minutes)',
      reason: 'Work call',
      durationMin: 15,
    });
    assert.equal(tempUnlock.delivered, true);

    const stopVpn = await service.sendOtpEmail({
      to: 'tp@example.com',
      code: otpCodes[2],
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      actionSummary: 'Stop local filtering VPN tunnel',
      reason: 'ISP troubleshooting',
    });
    assert.equal(stopVpn.delivered, true);

    const removeProtection = await service.sendOtpEmail({
      to: 'tp@example.com',
      code: otpCodes[3],
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      actionSummary: 'PERMANENT REMOVAL of all MindLock locked protections',
      reason: 'Reset device',
    });
    assert.equal(removeProtection.delivered, true);

    const replacement = await service.sendOtpEmail({
      to: 'tp@example.com',
      code: otpCodes[4],
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      purpose: 'authorize replacing your trusted person in MindLock',
      actionSummary: 'Change / replace trusted person',
    });
    assert.equal(replacement.delivered, true);

    const degraded = await service.sendDegradedAlertEmail({
      to: 'tp@example.com',
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      reasons: ['vpn_stopped'],
    });
    assert.equal(degraded.delivered, true);

    const recovery = await service.sendRecoveryInitiatedEmail({
      to: 'tp@example.com',
      trustedPersonName: 'Sam',
      requesterName: 'Jordan',
      availableAtIso: '2026-11-28T17:00:00.000Z',
    });
    assert.equal(recovery.delivered, true);

    const unwrap = (raw: string) =>
      raw
        .replace(/\r?\n /g, '')
        .replace(/\?=\s*=\?UTF-8\?Q\?/gi, '')
        .replace(/=\r?\n([^M])/g, '$1')
        .replace(/=\?UTF-8\?Q\?([^?]+)\?=/gi, (_, q: string) => q.replace(/_/g, ' '));

    assert.equal(smtp.transactions.length, 7);
    assert.match(unwrap(smtp.transactions[0].rawData), /From: MindLock <sender-smtp@gmail\.com>/);
    assert.match(unwrap(smtp.transactions[0].rawData), /Trusted Person Nomination/);
    assert.match(unwrap(smtp.transactions[0].rawData), new RegExp(otpCodes[0]));
    assert.match(unwrap(smtp.transactions[1].rawData), /Temporary access to com\.example\.app/);
    assert.match(unwrap(smtp.transactions[2].rawData), /Stop local filtering VPN tunnel/);
    assert.match(unwrap(smtp.transactions[3].rawData), /PERMANENT REMOVAL/);
    assert.match(unwrap(smtp.transactions[4].rawData), /Change \/ replace trusted person/);
    assert.match(unwrap(smtp.transactions[5].rawData), /vpn_stopped/);
    assert.match(unwrap(smtp.transactions[6].rawData), /2026-11-28T17:00:00\.000Z/);

    const combinedLogs = logs.join('\n');
    assert.ok(!combinedLogs.includes(smtpPass), 'SMTP password must never appear in logs');
    assert.ok(!combinedLogs.includes(smtpUser), 'SMTP user must never appear in logs');
    assert.ok(!combinedLogs.includes('tp@example.com'), 'Recipient email must never appear in logs');
    for (const code of otpCodes) {
      assert.ok(!combinedLogs.includes(code), `OTP ${code} must never appear in logs`);
    }

    service.onModuleDestroy();
  } finally {
    await smtp.close();
    Logger.prototype.log = origLog;
    Logger.prototype.error = origError;
  }
});

test('EmailService supports HTTPS transports (Brevo, Resend, Webhook) and redacts secrets/recipients', async (t) => {
  const logs: string[] = [];
  const origLog = Logger.prototype.log;
  const origError = Logger.prototype.error;
  Logger.prototype.log = function (msg: unknown) {
    logs.push(String(msg));
  };
  Logger.prototype.error = function (msg: unknown) {
    logs.push(String(msg));
  };

  try {
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    let nextResponse: { status: number; body: Record<string, unknown> } = {
      status: 201,
      body: { messageId: 'brevo-msg-1' },
    };

    t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
      requests.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(JSON.stringify(nextResponse.body), {
        status: nextResponse.status,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const brevo = new EmailService(
      makeConfig({
        BREVO_API_KEY: 'xkeysib-secret-token',
        SMTP_FROM_NAME: 'MindLock',
        SMTP_FROM: 'sender@gmail.com',
      }),
    );
    brevo.onModuleInit();
    assert.equal((await brevo.verifyConnection()).ok, true);
    const brevoRes = await brevo.sendOtpEmail({
      to: 'tp-brevo@example.com',
      code: '123456',
      trustedPersonName: 'Sam',
      isNomination: true,
    });
    assert.equal(brevoRes.delivered, true);
    assert.equal(brevoRes.messageId, 'brevo-msg-1');
    assert.equal(requests[0].url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(requests[0].headers['api-key'], 'xkeysib-secret-token');

    nextResponse = {
      status: 401,
      body: { message: 'Invalid key xkeysib-secret-token for tp-brevo@example.com' },
    };
    const brevoFail = await brevo.send({ to: 'tp-brevo@example.com', subject: 'T', html: '<p>x</p>' });
    assert.equal(brevoFail.delivered, false);
    assert.ok(!brevoFail.error?.includes('xkeysib-secret-token'));
    assert.ok(!brevoFail.error?.includes('tp-brevo@example.com'));

    nextResponse = { status: 200, body: { id: 'resend-msg-1' } };
    const resend = new EmailService(
      makeConfig({
        RESEND_API_KEY: 're_secret_123',
        RESEND_FROM_EMAIL: 'MindLock <noreply@example.com>',
      }),
    );
    resend.onModuleInit();
    const resendRes = await resend.send({ to: 'tp-resend@example.com', subject: 'Hi', html: '<p>Hi</p>' });
    assert.equal(resendRes.delivered, true);
    assert.equal(resendRes.messageId, 'resend-msg-1');
    assert.equal(requests[2].url, 'https://api.resend.com/emails');

    nextResponse = { status: 200, body: { id: 'hook-msg-1' } };
    const hook = new EmailService(
      makeConfig({
        EMAIL_WEBHOOK_URL: 'https://hook.example.com/send',
        EMAIL_WEBHOOK_SECRET: 'hook-secret-xyz',
        SMTP_FROM: 'sender@gmail.com',
      }),
    );
    hook.onModuleInit();
    const hookRes = await hook.send({ to: 'tp-hook@example.com', subject: 'Hook', html: '<p>Hook</p>' });
    assert.equal(hookRes.delivered, true);
    assert.equal(requests[3].url, 'https://hook.example.com/send');
    assert.equal(requests[3].headers['x-webhook-secret'], 'hook-secret-xyz');

    const combinedLogs = logs.join('\n');
    for (const secret of ['xkeysib-secret-token', 're_secret_123', 'hook-secret-xyz', '123456', 'tp-brevo@example.com', 'tp-resend@example.com', 'tp-hook@example.com']) {
      assert.ok(!combinedLogs.includes(secret), `Secret or PII leaked in logs: ${secret}`);
    }
  } finally {
    Logger.prototype.log = origLog;
    Logger.prototype.error = origError;
  }
});
