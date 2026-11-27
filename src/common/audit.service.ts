import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditEvent } from '../entities/audit-event.entity';

const FORBIDDEN_CONTEXT_KEYS = new Set([
  'code',
  'otp',
  'password',
  'pin',
  'token',
  'url',
  'dns',
  'history',
  'payload',
]);

@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(AuditEvent) private readonly events: Repository<AuditEvent>,
  ) {}

  async log(input: {
    userId: string;
    deviceId?: string | null;
    action: string;
    outcome: 'success' | 'failure' | 'blocked';
    context?: Record<string, unknown> | null;
  }): Promise<void> {
    const sanitized = this.sanitizeContext(input.context);
    await this.events.save(
      this.events.create({
        userId: input.userId,
        deviceId: input.deviceId ?? null,
        action: input.action,
        outcome: input.outcome,
        context: sanitized,
      }),
    );
  }

  async findForUser(userId: string, limit = 50): Promise<AuditEvent[]> {
    return this.events.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  private sanitizeContext(
    context?: Record<string, unknown> | null,
  ): Record<string, unknown> | null {
    if (!context) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(context)) {
      if (FORBIDDEN_CONTEXT_KEYS.has(k.toLowerCase())) continue;
      out[k] = v;
    }
    return Object.keys(out).length ? out : null;
  }
}
