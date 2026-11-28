import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface EmailResult {
  delivered: boolean;
  messageId?: string;
  error?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeSmtpPass(host: string, rawPass: string): string {
  const trimmed = rawPass.trim();
  // Google displays 16-char App Passwords in four space-separated groups; Gmail expects them without spaces.
  if (host.toLowerCase().includes('gmail')) {
    return trimmed.replace(/\s+/g, '');
  }
  return trimmed;
}

function parseSenderAddress(from: string): { name: string; email: string } {
  const match = /^(.+?)\s*<([^>]+)>$/.exec(from.trim());
  if (match) {
    return { name: match[1].trim() || 'MindLock', email: match[2].trim() };
  }
  return { name: 'MindLock', email: from.trim() };
}

@Injectable()
export class EmailService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailService.name);
  private transporter: Transporter | null = null;
  private fromAddress = 'MindLock <noreply@mindlock.local>';
  private smtpUser = '';
  private smtpPass = '';
  private brevoApiKey = '';
  private resendApiKey = '';
  private webhookUrl = '';
  private webhookSecret = '';

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    const host = (this.config.get<string>('SMTP_HOST') ?? 'smtp.gmail.com').trim() || 'smtp.gmail.com';
    const rawPort = Number(this.config.get<string>('SMTP_PORT') ?? 587);
    const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 587;
    const rawSecure = this.config.get<string>('SMTP_SECURE')?.trim().toLowerCase();
    const secure =
      rawSecure !== undefined && rawSecure !== '' ? rawSecure === 'true' : port === 465;

    const user = (
      this.config.get<string>('SMTP_USER') ??
      this.config.get<string>('GMAIL_USER') ??
      this.config.get<string>('Email') ??
      ''
    ).trim();
    const rawPass =
      this.config.get<string>('SMTP_PASS') ??
      this.config.get<string>('GMAIL_APP_PASSWORD') ??
      this.config.get<string>('password') ??
      '';
    const pass = normalizeSmtpPass(host, rawPass);

    const fromName = (this.config.get<string>('SMTP_FROM_NAME') ?? 'MindLock').trim() || 'MindLock';
    const rawFrom = (
      this.config.get<string>('SMTP_FROM') ??
      this.config.get<string>('RESEND_FROM_EMAIL') ??
      ''
    ).trim();

    this.smtpUser = user;
    this.smtpPass = pass;
    this.brevoApiKey = (this.config.get<string>('BREVO_API_KEY') ?? '').trim();
    this.resendApiKey = (this.config.get<string>('RESEND_API_KEY') ?? '').trim();
    this.webhookUrl = (this.config.get<string>('EMAIL_WEBHOOK_URL') ?? '').trim();
    this.webhookSecret = (this.config.get<string>('EMAIL_WEBHOOK_SECRET') ?? '').trim();

    if (rawFrom) {
      this.fromAddress = rawFrom.includes('<') && rawFrom.includes('>')
        ? rawFrom
        : `${fromName} <${rawFrom}>`;
    } else if (user) {
      this.fromAddress = `${fromName} <${user}>`;
    }

    if (this.webhookUrl || this.brevoApiKey || this.resendApiKey) {
      const provider = this.webhookUrl ? 'webhook' : this.brevoApiKey ? 'Brevo' : 'Resend';
      this.logger.log(`[Email] HTTPS email transport ready (${provider})`);
    }

    if (!user || !pass) {
      this.transporter = null;
      if (!this.webhookUrl && !this.brevoApiKey && !this.resendApiKey) {
        this.logger.error('[Email] Email transport is not configured — emails will fail');
      }
      return;
    }

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      requireTLS: !secure && port === 587,
      auth: { user, pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });

    this.logger.log(`[Email] SMTP transporter ready (${host}:${port}, secure=${secure})`);
  }

  onModuleDestroy() {
    this.transporter?.close();
    this.transporter = null;
  }

  async verifyConnection(): Promise<{ ok: boolean; error?: string }> {
    if (this.webhookUrl || this.brevoApiKey || this.resendApiKey) {
      return { ok: true };
    }
    if (!this.transporter) {
      return { ok: false, error: 'SMTP is not configured' };
    }
    try {
      await this.transporter.verify();
      return { ok: true };
    } catch (err) {
      const error = this.formatDeliveryError(err);
      this.logger.error(`[Email] SMTP verification failed: ${error}`);
      return { ok: false, error };
    }
  }

  async send(message: EmailMessage): Promise<EmailResult> {
    const to = message.to?.trim();
    if (!to) {
      return { delivered: false, error: 'Recipient email address is required' };
    }

    if (this.webhookUrl) {
      return this.sendViaWebhook(to, message);
    }
    if (this.brevoApiKey) {
      return this.sendViaBrevo(to, message);
    }
    if (this.resendApiKey) {
      return this.sendViaResend(to, message);
    }
    if (!this.transporter) {
      this.logger.error('[Email] Cannot send email — SMTP transporter is not configured');
      return { delivered: false, error: 'Email service is not configured' };
    }

    try {
      this.logger.log(`[Email] Sending email (${message.subject})`);
      const info = await this.transporter.sendMail({
        from: this.fromAddress,
        to,
        subject: message.subject,
        html: message.html,
        text: message.text,
      });

      this.logger.log(`[Email] SMTP accepted email (id: ${info.messageId ?? 'unknown'})`);
      return { delivered: true, messageId: info.messageId };
    } catch (err) {
      const error = this.formatDeliveryError(err, to);
      this.logger.error(`[Email] SMTP delivery failed: ${error}`);
      return { delivered: false, error };
    }
  }

  private async sendViaWebhook(to: string, message: EmailMessage): Promise<EmailResult> {
    try {
      this.logger.log(`[Email] Sending email via HTTPS webhook (${message.subject})`);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (this.webhookSecret) headers['x-webhook-secret'] = this.webhookSecret;
      const res = await fetch(this.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          from: this.fromAddress,
          to,
          subject: message.subject,
          html: message.html,
          text: message.text,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.json().catch(() => null) as { id?: string; messageId?: string; error?: string; message?: string } | null;
      if (!res.ok || body?.error) {
        const error = this.sanitizeError(body?.error ?? body?.message ?? `Webhook HTTP ${res.status}`, to);
        this.logger.error(`[Email] Webhook delivery failed: ${error}`);
        return { delivered: false, error };
      }
      return { delivered: true, messageId: body?.messageId ?? body?.id };
    } catch (err) {
      const error = this.sanitizeError(err, to);
      this.logger.error(`[Email] Webhook delivery failed: ${error}`);
      return { delivered: false, error };
    }
  }

  private async sendViaBrevo(to: string, message: EmailMessage): Promise<EmailResult> {
    try {
      this.logger.log(`[Email] Sending email via Brevo HTTPS (${message.subject})`);
      const sender = parseSenderAddress(this.fromAddress);
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': this.brevoApiKey,
        },
        body: JSON.stringify({
          sender,
          to: [{ email: to }],
          subject: message.subject,
          htmlContent: message.html,
          ...(message.text ? { textContent: message.text } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.json().catch(() => null) as { messageId?: string; message?: string } | null;
      if (!res.ok) {
        const error = this.sanitizeError(body?.message ?? `Brevo HTTP ${res.status}`, to);
        this.logger.error(`[Email] Brevo delivery failed: ${error}`);
        return { delivered: false, error };
      }
      return { delivered: true, messageId: body?.messageId };
    } catch (err) {
      const error = this.sanitizeError(err, to);
      this.logger.error(`[Email] Brevo delivery failed: ${error}`);
      return { delivered: false, error };
    }
  }

  private async sendViaResend(to: string, message: EmailMessage): Promise<EmailResult> {
    try {
      this.logger.log(`[Email] Sending email via Resend HTTPS (${message.subject})`);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.resendApiKey}`,
        },
        body: JSON.stringify({
          from: this.fromAddress,
          to: [to],
          subject: message.subject,
          html: message.html,
          ...(message.text ? { text: message.text } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.json().catch(() => null) as { id?: string; message?: string } | null;
      if (!res.ok) {
        const error = this.sanitizeError(body?.message ?? `Resend HTTP ${res.status}`, to);
        this.logger.error(`[Email] Resend delivery failed: ${error}`);
        return { delivered: false, error };
      }
      return { delivered: true, messageId: body?.id };
    } catch (err) {
      const error = this.sanitizeError(err, to);
      this.logger.error(`[Email] Resend delivery failed: ${error}`);
      return { delivered: false, error };
    }
  }

  private formatDeliveryError(err: unknown, recipient?: string): string {
    const sanitized = this.sanitizeError(err, recipient);
    if (/ETIMEDOUT|timed out/i.test(sanitized)) {
      return `${sanitized} — outbound SMTP ports 465/587 may be blocked on free cloud hosts; configure BREVO_API_KEY, RESEND_API_KEY, or EMAIL_WEBHOOK_URL for HTTPS delivery`;
    }
    return sanitized;
  }

  private sanitizeError(err: unknown, recipient?: string): string {
    let msg = err instanceof Error ? err.message : String(err);
    for (const secret of [this.smtpPass, this.smtpUser, this.brevoApiKey, this.resendApiKey, this.webhookSecret, this.webhookUrl]) {
      if (secret) {
        msg = msg.split(secret).join('[REDACTED]');
      }
    }
    if (recipient) {
      msg = msg.split(recipient).join('[RECIPIENT]');
    }
    return msg;
  }

  async sendOtpEmail(input: {
    to: string;
    code: string;
    trustedPersonName: string;
    requesterName?: string;
    purpose?: string;
    actionSummary?: string;
    reason?: string;
    durationMin?: number;
    ttlMinutes?: number;
    isNomination?: boolean;
  }): Promise<EmailResult> {
    const {
      to,
      code,
      trustedPersonName,
      requesterName = 'A MindLock user',
      purpose = 'approve a change in MindLock',
      actionSummary,
      reason,
      durationMin,
      ttlMinutes = 5,
      isNomination = false,
    } = input;

    const intro = isNomination
      ? `${requesterName} nominated you as their Trusted Person in MindLock to approve changes to their protection settings.`
      : `${requesterName} is requesting your approval in MindLock (${purpose}).`;

    const detailLines: string[] = [];
    if (actionSummary) detailLines.push(`Requested action: ${actionSummary}`);
    if (reason) detailLines.push(`Reason: ${reason}`);
    if (durationMin) detailLines.push(`Duration: ${durationMin} minutes`);
    detailLines.push(`Expires in: ${ttlMinutes} minutes`);

    const detailsHtml = detailLines
      .map(
        (line) =>
          `<li style="font-size:14px;color:#374151;margin:0 0 6px;">${escapeHtml(line)}</li>`,
      )
      .join('');

    return this.send({
      to,
      subject: isNomination
        ? 'MindLock — Trusted Person Nomination'
        : 'MindLock — Approval Verification Code',
      text: [
        `Hi ${trustedPersonName},`,
        '',
        intro,
        '',
        ...detailLines,
        '',
        `Your verification code is: ${code}`,
        '',
        'Share this code with the requester ONLY if you voluntarily consent and agree to this request.',
        'If you do not recognize or approve this request, do not share the code and you can safely ignore this email.',
      ].join('\n'),
      html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
    <div style="text-align:center;margin-bottom:24px;">
      <h1 style="font-size:20px;color:#1a1a1a;margin:0;">MindLock</h1>
    </div>
    <p style="font-size:15px;color:#374151;margin:0 0 16px;">Hi ${escapeHtml(trustedPersonName)},</p>
    <p style="font-size:15px;color:#374151;margin:0 0 16px;">${escapeHtml(intro)}</p>
    <ul style="padding-left:18px;margin:0 0 20px;">${detailsHtml}</ul>
    <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:20px;text-align:center;margin:0 0 24px;">
      <p style="font-size:13px;color:#6b7280;margin:0 0 8px;text-transform:uppercase;letter-spacing:1px;">Your verification code</p>
      <p style="font-size:32px;font-weight:bold;color:#1a1a1a;letter-spacing:6px;margin:0;">${escapeHtml(code)}</p>
    </div>
    <p style="font-size:14px;color:#6b7280;margin:0 0 12px;">Share this code with the requester <strong>only if you voluntarily consent</strong> and agree to this request.</p>
    <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;">
    <p style="font-size:12px;color:#9ca3af;margin:0;">If you did not expect this email or do not approve, do not share the code and safely ignore this message.</p>
  </div>
</body>
</html>`.trim(),
    });
  }

  async sendDegradedAlertEmail(input: {
    to: string;
    trustedPersonName: string;
    requesterName: string;
    reasons: string[];
  }): Promise<EmailResult> {
    const safeReasons = input.reasons
      .map((r) => r.replace(/[^a-z0-9_ -]/gi, ''))
      .filter(Boolean)
      .slice(0, 6);
    const summary = safeReasons.length
      ? safeReasons.join(', ')
      : 'missing permission or stopped service';

    return this.send({
      to: input.to,
      subject: 'MindLock — Protection Health Alert',
      text: [
        `Hi ${input.trustedPersonName},`,
        '',
        `${input.requesterName} enabled optional protection-health notifications for you in MindLock.`,
        `MindLock on their device is currently in a DEGRADED state (${summary}).`,
        '',
        'This alert contains service status only — no browsing history, URLs, messages, or app content are shared.',
      ].join('\n'),
      html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
    <h1 style="font-size:20px;color:#1a1a1a;margin:0 0 16px;">MindLock Protection Alert</h1>
    <p style="font-size:15px;color:#374151;margin:0 0 12px;">Hi ${escapeHtml(input.trustedPersonName)},</p>
    <p style="font-size:15px;color:#374151;margin:0 0 12px;">${escapeHtml(input.requesterName)} opted in to protection-health notifications. MindLock on their device reported a <strong>degraded</strong> state:</p>
    <p style="font-size:14px;color:#991b1b;background:#fef2f2;padding:12px;border-radius:8px;margin:0 0 16px;">${escapeHtml(summary)}</p>
    <p style="font-size:13px;color:#6b7280;margin:0;">This notice includes permission/service status only. No browsing history, URLs, or personal activity are shared.</p>
  </div>
</body>
</html>`.trim(),
    });
  }

  async sendRecoveryInitiatedEmail(input: {
    to: string;
    trustedPersonName: string;
    requesterName: string;
    availableAtIso: string;
  }): Promise<EmailResult> {
    return this.send({
      to: input.to,
      subject: 'MindLock — Emergency Owner Recovery Initiated',
      text: [
        `Hi ${input.trustedPersonName},`,
        '',
        `${input.requesterName} started time-delayed owner emergency recovery in MindLock.`,
        `If not cancelled, protection removal will become available after ${input.availableAtIso}.`,
        '',
        'This notice is for accountability transparency only. No OTP code is included.',
      ].join('\n'),
      html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:480px;margin:40px auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,0.1);">
    <h1 style="font-size:20px;color:#1a1a1a;margin:0 0 16px;">Emergency Recovery Initiated</h1>
    <p style="font-size:15px;color:#374151;margin:0 0 12px;">Hi ${escapeHtml(input.trustedPersonName)},</p>
    <p style="font-size:15px;color:#374151;margin:0 0 12px;">${escapeHtml(input.requesterName)} initiated MindLock owner emergency recovery (separate from trusted-person OTP approvals).</p>
    <p style="font-size:14px;color:#92400E;background:#FEF3C7;padding:12px;border-radius:8px;margin:0 0 16px;">Cooldown ends at: ${escapeHtml(input.availableAtIso)}</p>
    <p style="font-size:13px;color:#6b7280;margin:0;">If this was unintended, the device owner can cancel recovery in MindLock before the cooldown ends.</p>
  </div>
</body>
</html>`.trim(),
    });
  }
}
