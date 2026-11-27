import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

export interface RateLimitCheck {
  key: string;
  limit: number;
  windowMs: number;
}

@Injectable()
export class OtpSecurityService {
  private readonly windows = new Map<string, number[]>();

  constructor(private readonly config: ConfigService) {}

  get ttlMs(): number {
    const sec = Number(this.config.get<string>('OTP_TTL_SECONDS') ?? 300);
    return (Number.isFinite(sec) && sec > 0 ? sec : 300) * 1000;
  }

  get resendCooldownMs(): number {
    const sec = Number(this.config.get<string>('OTP_RESEND_COOLDOWN_SECONDS') ?? 60);
    return (Number.isFinite(sec) && sec >= 0 ? sec : 60) * 1000;
  }

  get maxAttempts(): number {
    const max = Number(this.config.get<string>('OTP_MAX_ATTEMPTS') ?? 5);
    return Number.isFinite(max) && max > 0 ? max : 5;
  }

  private get hmacSecret(): string {
    const secret =
      this.config.get<string>('OTP_HMAC_SECRET') ||
      this.config.get<string>('JWT_INVITE_SECRET');
    if (!secret) {
      throw new Error('OTP_HMAC_SECRET or JWT_INVITE_SECRET must be configured');
    }
    return secret;
  }

  generateCode(): string {
    return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  }

  hashCode(code: string, context: string): string {
    return crypto
      .createHmac('sha256', this.hmacSecret)
      .update(`${context}:${code}`)
      .digest('hex');
  }

  verifyCode(code: string, storedHash: string, context: string): boolean {
    if (!/^\d{6}$/.test(code) || !/^[0-9a-f]{64}$/i.test(storedHash)) {
      return false;
    }
    const candidate = this.hashCode(code, context);
    const a = Buffer.from(candidate, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  maskEmail(email: string): string {
    const trimmed = email.trim().toLowerCase();
    const at = trimmed.indexOf('@');
    if (at <= 0) return '***';
    const local = trimmed.slice(0, at);
    const domain = trimmed.slice(at + 1);
    const visible = local.length <= 2 ? local.charAt(0) : local.slice(0, 2);
    return `${visible}***@${domain}`;
  }

  checkAndRecordRateLimit(checks: RateLimitCheck[]): void {
    const now = Date.now();
    for (const { key, limit, windowMs } of checks) {
      if (!key) continue;
      const cutoff = now - windowMs;
      const entries = (this.windows.get(key) ?? []).filter((ts) => ts > cutoff);
      if (entries.length >= limit) {
        const retrySec = Math.max(1, Math.ceil((entries[0] + windowMs - now) / 1000));
        this.windows.set(key, entries);
        throw new HttpException(
          `Too many OTP requests. Please try again in ${retrySec}s.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    for (const { key, windowMs } of checks) {
      if (!key) continue;
      const cutoff = now - windowMs;
      const entries = (this.windows.get(key) ?? []).filter((ts) => ts > cutoff);
      entries.push(now);
      this.windows.set(key, entries);
    }
  }

  resetRateLimitsForTest(): void {
    this.windows.clear();
  }
}
