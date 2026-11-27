import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { AccessGrant, UnlockAction } from '../entities/access-grant.entity';
import { AuditService } from './audit.service';
import { PolicySigningService } from './policy-signing.service';

export interface IssueGrantInput {
  userId: string;
  unlockRequestId: string;
  deviceId: string | null;
  action: UnlockAction;
  target: string | null;
  startsAt: Date;
  endsAt: Date | null;
  consumed?: boolean;
}

@Injectable()
export class AccessGrantsService {
  constructor(
    @InjectRepository(AccessGrant) private readonly grants: Repository<AccessGrant>,
    private readonly dataSource: DataSource,
    private readonly signing: PolicySigningService,
    private readonly audit: AuditService,
  ) {}

  canonicalPayload(input: {
    id: string;
    userId: string;
    deviceId: string | null;
    action: string;
    target: string | null;
    startsAtMs: number;
    endsAtMs: number | null;
  }): string {
    return `${input.id}|${input.userId}|${input.deviceId ?? ''}|${input.action}|${input.target ?? ''}|${input.startsAtMs}|${input.endsAtMs ?? ''}`;
  }

  serialize(grant: AccessGrant) {
    const startsAtMs = grant.startsAt.getTime();
    const endsAtMs = grant.endsAt ? grant.endsAt.getTime() : null;
    const now = Date.now();
    const isActive =
      !grant.consumed &&
      !grant.revokedAt &&
      (endsAtMs === null || endsAtMs > now);

    return {
      id: grant.id,
      unlockRequestId: grant.unlockRequestId,
      userId: grant.userId,
      deviceId: grant.deviceId,
      action: grant.action,
      target: grant.target,
      startsAt: grant.startsAt.toISOString(),
      endsAt: grant.endsAt ? grant.endsAt.toISOString() : null,
      startsAtMs,
      endsAtMs,
      signature: grant.signedToken,
      consumed: grant.consumed,
      revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
      isActive,
      createdAt: grant.createdAt,
    };
  }

  async issueInTransaction(
    manager: EntityManager,
    input: IssueGrantInput,
  ): Promise<AccessGrant> {
    const id = crypto.randomUUID();
    const startsAtMs = input.startsAt.getTime();
    const endsAtMs = input.endsAt ? input.endsAt.getTime() : null;
    const canonical = this.canonicalPayload({
      id,
      userId: input.userId,
      deviceId: input.deviceId,
      action: input.action,
      target: input.target,
      startsAtMs,
      endsAtMs,
    });
    const signedToken = this.signing.hasSigningKey()
      ? this.signing.signCanonicalPayload(canonical)
      : '';

    const entity = manager.create(AccessGrant, {
      id,
      userId: input.userId,
      unlockRequestId: input.unlockRequestId,
      deviceId: input.deviceId,
      action: input.action,
      target: input.target,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      signedToken,
      consumed: input.consumed ?? false,
      revokedAt: null,
    });
    return manager.save(entity);
  }

  async listForUser(userId: string) {
    const rows = await this.grants.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: 50,
    });
    return rows.map((g) => this.serialize(g));
  }

  async listActiveTemporaryForUser(userId: string) {
    const now = Date.now();
    const rows = await this.grants.find({
      where: { userId, consumed: false, revokedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    return rows
      .filter((g) => {
        if (!['temp_app_access', 'temp_adult_filter', 'allow_domain_exception'].includes(g.action)) {
          return false;
        }
        return g.endsAt !== null && g.endsAt.getTime() > now;
      })
      .map((g) => this.serialize(g));
  }

  async revoke(userId: string, grantId: string, deviceId?: string | null) {
    const grant = await this.grants.findOne({ where: { id: grantId, userId } });
    if (!grant) throw new NotFoundException('Access grant not found');
    if (!grant.revokedAt) {
      grant.revokedAt = new Date();
      await this.grants.save(grant);
      await this.audit.log({
        userId,
        deviceId: deviceId ?? grant.deviceId,
        action: 'grant_revoked',
        outcome: 'success',
        context: { grantId, action: grant.action, target: grant.target },
      });
    }
    return this.serialize(grant);
  }

  async consumeGrant(input: {
    userId: string;
    grantId: string;
    expectedActions: UnlockAction[];
    expectedTarget?: string | null;
    deviceId?: string | null;
  }): Promise<AccessGrant> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const grant = await manager.findOne(AccessGrant, {
        where: { id: input.grantId, userId: input.userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!grant) {
        throw new ForbiddenException('Access grant not found for this user');
      }
      if (grant.revokedAt) {
        throw new ForbiddenException('Access grant has been revoked');
      }
      if (grant.consumed) {
        throw new ForbiddenException('Access grant has already been used');
      }
      if (grant.endsAt && grant.endsAt.getTime() <= Date.now()) {
        throw new ForbiddenException('Access grant has expired');
      }
      if (!input.expectedActions.includes(grant.action)) {
        throw new ForbiddenException('Access grant action does not permit this operation');
      }
      if (grant.deviceId && input.deviceId && grant.deviceId !== input.deviceId) {
        throw new ForbiddenException('Access grant is bound to a different device');
      }
      if (grant.target && input.expectedTarget !== undefined && grant.target !== input.expectedTarget) {
        throw new ForbiddenException('Access grant target does not match requested resource');
      }
      if (grant.target && input.expectedTarget === undefined) {
        throw new ForbiddenException('Scoped grant target validation failed');
      }

      grant.consumed = true;
      return manager.save(grant);
    });

    await this.audit.log({
      userId: input.userId,
      deviceId: input.deviceId ?? saved.deviceId,
      action: 'access_grant_consumed',
      outcome: 'success',
      context: { grantId: saved.id, scopedAction: saved.action, target: saved.target },
    });

    return saved;
  }
}
