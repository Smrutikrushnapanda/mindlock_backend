import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AccessGrantsService } from '../common/access-grants.service';
import { AuditService } from '../common/audit.service';
import { OtpSecurityService } from '../common/otp-security.service';
import { EmailService } from '../email/email.service';
import { UnlockAction } from '../entities/access-grant.entity';
import { Otp } from '../entities/otp.entity';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { TrustedPerson } from '../entities/trusted-person.entity';
import { UnlockRequest } from '../entities/unlock-request.entity';
import { User } from '../entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { normalizeDomainInput } from '../protection/domain-names';
import { CreateUnlockRequestDto, VerifyOtpDto } from './dto';

const RATE_WINDOW_MS = 15 * 60 * 1000;

export interface RequestMeta {
  deviceId: string | null;
  ip: string;
}

@Injectable()
export class UnlockRequestsService {
  private readonly logger = new Logger(UnlockRequestsService.name);

  constructor(
    @InjectRepository(UnlockRequest) private readonly requests: Repository<UnlockRequest>,
    @InjectRepository(Otp) private readonly otps: Repository<Otp>,
    @InjectRepository(TrustedPerson) private readonly persons: Repository<TrustedPerson>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly otpSecurity: OtpSecurityService,
    private readonly grants: AccessGrantsService,
    private readonly audit: AuditService,
  ) {}

  async create(
    userId: string,
    dto: CreateUnlockRequestDto,
    meta: RequestMeta = { deviceId: null, ip: 'unknown' },
  ) {
    const trustedPerson = await this.persons.findOne({ where: { userId, verified: true } });
    if (!trustedPerson) {
      throw new BadRequestException(
        'A verified trusted person is required to request an unlock',
      );
    }

    const action: UnlockAction = dto.action ?? 'temp_app_access';
    let target = dto.target?.trim() || null;

    if (action === 'allow_domain_exception') {
      if (!target) {
        throw new BadRequestException('A target domain is required for domain exceptions');
      }
      const cleaned = normalizeDomainInput(target);
      if (!cleaned) {
        throw new BadRequestException('Invalid target domain format');
      }
      target = cleaned;
    } else if ((action === 'delete_rule' || action === 'weaken_rule') && !target) {
      throw new BadRequestException('Target schedule ID is required for schedule changes');
    } else if (action === 'stop_vpn' || action === 'disable_adult_filter') {
      target = target ?? 'porn_blocking';
    } else if (action === 'disable_app_blocking') {
      target = target ?? 'app_blocking';
    } else if (action === 'remove_protection') {
      target = target ?? 'protection';
    }

    this.enforceSendRateLimits(userId, trustedPerson.email, meta);

    const request = await this.requests.save(
      this.requests.create({
        userId,
        reason: dto.reason,
        customMessage: dto.customMessage ?? null,
        durationMin: dto.durationMin,
        action,
        target,
        deviceId: meta.deviceId ?? null,
        proposedChange: dto.proposedChange ?? null,
        status: 'pending',
      }),
    );

    const delivery = await this.createOtpAndEmail(request, trustedPerson, meta.deviceId, false);
    return {
      ...request,
      maskedEmail: this.otpSecurity.maskEmail(trustedPerson.email),
      emailDelivered: delivery.delivered,
      deliveryError: delivery.error,
      expiresAt: delivery.expiresAt,
      resendAvailableAt: delivery.resendAvailableAt,
    };
  }

  async findAll(userId: string) {
    return this.requests.find({ where: { userId }, order: { requestedAt: 'DESC' } });
  }

  async findOne(userId: string, id: string) {
    const request = await this.requests.findOne({
      where: { id, userId },
      relations: { otp: false },
    });
    if (!request) throw new NotFoundException('Unlock request not found');
    return request;
  }

  async verifyOtp(
    userId: string,
    id: string,
    dto: VerifyOtpDto,
    meta: RequestMeta = { deviceId: null, ip: 'unknown' },
  ) {
    this.otpSecurity.checkAndRecordRateLimit([
      { key: `unlock-verify:user:${userId}`, limit: 20, windowMs: RATE_WINDOW_MS },
      { key: `unlock-verify:ip:${meta.ip}`, limit: 30, windowMs: RATE_WINDOW_MS },
    ]);

    const maxAttempts = this.otpSecurity.maxAttempts;

    const outcome = await this.dataSource.transaction(async (manager) => {
      const request = await manager.findOne(UnlockRequest, {
        where: { id, userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!request) throw new NotFoundException('Unlock request not found');
      if (request.status !== 'pending') {
        throw new BadRequestException(`Request is already ${request.status}`);
      }

      const otp = await manager.findOne(Otp, {
        where: { unlockRequestId: id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!otp || otp.verified || otp.status !== 'pending') {
        throw new BadRequestException('No active OTP for this request');
      }
      if (otp.deviceId && meta.deviceId && otp.deviceId !== meta.deviceId) {
        throw new BadRequestException('Verification must be completed on the requesting device');
      }
      if (otp.expiresAt.getTime() <= Date.now()) {
        otp.status = 'expired';
        request.status = 'expired';
        request.respondedAt = new Date();
        await manager.save(otp);
        await manager.save(request);
        return { kind: 'expired' as const, request, message: 'OTP has expired' };
      }
      if (otp.attempts >= maxAttempts) {
        otp.status = 'failed';
        request.status = 'expired';
        request.respondedAt = new Date();
        await manager.save(otp);
        await manager.save(request);
        return { kind: 'expired' as const, request, message: 'Too many failed attempts — request expired' };
      }

      const context = this.buildOtpContext(userId, request.id, otp.purpose, otp.deviceId);
      if (!this.otpSecurity.verifyCode(dto.code, otp.code, context)) {
        otp.attempts += 1;
        const remaining = maxAttempts - otp.attempts;
        if (remaining <= 0) {
          otp.status = 'failed';
          request.status = 'expired';
          request.respondedAt = new Date();
        }
        await manager.save(otp);
        await manager.save(request);
        return {
          kind: remaining <= 0 ? ('expired' as const) : ('wrong' as const),
          request,
          message:
            remaining <= 0
              ? 'Too many failed attempts — request expired'
              : `Incorrect code — ${remaining} attempts remaining`,
        };
      }

      otp.verified = true;
      otp.status = 'verified';
      await manager.save(otp);

      const now = new Date();
      const action = (request.action as UnlockAction) || 'temp_app_access';
      const isTemporary =
        action === 'temp_app_access' ||
        action === 'temp_adult_filter' ||
        action === 'allow_domain_exception';
      const isImmediateSettingsAction =
        action === 'remove_protection' ||
        action === 'disable_adult_filter' ||
        action === 'disable_app_blocking' ||
        action === 'stop_vpn';

      const endsAt = isTemporary
        ? new Date(now.getTime() + request.durationMin * 60 * 1000)
        : new Date(now.getTime() + 15 * 60 * 1000);

      request.status = 'approved';
      request.respondedAt = now;
      request.unlockedUntil = isTemporary ? endsAt : null;
      const saved = await manager.save(request);

      let immediateApplied = false;
      if (isImmediateSettingsAction) {
        const settings = await manager.findOne(ProtectionSettings, {
          where: { userId },
          lock: { mode: 'pessimistic_write' },
        });
        if (settings) {
          if (action === 'remove_protection') {
            settings.protectionActive = false;
            settings.pornBlocking = false;
            settings.appBlocking = false;
            settings.safeSearchEnabled = false;
            settings.vpnConnected = false;
          } else if (action === 'disable_adult_filter' || action === 'stop_vpn') {
            settings.pornBlocking = false;
            settings.vpnConnected = false;
          } else if (action === 'disable_app_blocking') {
            settings.appBlocking = false;
          }
          settings.policyVersion = (settings.policyVersion ?? 1) + 1;
          settings.lastSync = now;
          await manager.save(settings);
          immediateApplied = true;
        }
      }

      const grant = await this.grants.issueInTransaction(manager, {
        userId,
        unlockRequestId: saved.id,
        deviceId: request.deviceId ?? meta.deviceId ?? null,
        action,
        target: request.target,
        startsAt: now,
        endsAt,
        consumed: isImmediateSettingsAction,
      });

      return { kind: 'ok' as const, request: saved, grant, immediateApplied };
    });

    if (outcome.kind === 'expired') {
      await this.notifications.create(
        userId,
        'unlock_denied',
        'Unlock request expired',
        `Your unlock request for "${outcome.request.reason}" expired without approval`,
      );
      await this.audit.log({
        userId,
        deviceId: meta.deviceId,
        action: 'unlock_verify_otp',
        outcome: 'failure',
        context: { requestId: id, reason: outcome.message },
      });
      throw new BadRequestException(outcome.message);
    }

    if (outcome.kind === 'wrong') {
      await this.audit.log({
        userId,
        deviceId: meta.deviceId,
        action: 'unlock_verify_otp',
        outcome: 'failure',
        context: { requestId: id, reason: outcome.message },
      });
      throw new BadRequestException(outcome.message);
    }

    await this.notifications.create(
      userId,
      'unlock_approved',
      'Approval granted',
      this.formatActionSummary(
        (outcome.request.action as UnlockAction) || 'temp_app_access',
        outcome.request.target,
        outcome.request.durationMin,
      ),
    );

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'unlock_verify_otp',
      outcome: 'success',
      context: {
        requestId: id,
        grantId: outcome.grant.id,
        scopedAction: outcome.request.action,
        target: outcome.request.target,
        durationMin: outcome.request.durationMin,
      },
    });

    return {
      ...outcome.request,
      grant: this.grants.serialize(outcome.grant),
      applied: outcome.immediateApplied,
    };
  }

  async resendOtp(
    userId: string,
    id: string,
    meta: RequestMeta = { deviceId: null, ip: 'unknown' },
  ) {
    const request = await this.requests.findOne({ where: { id, userId } });
    if (!request) throw new NotFoundException('Unlock request not found');
    if (request.status !== 'pending') {
      throw new BadRequestException(`Request is already ${request.status}`);
    }

    const existingOtp = await this.otps.findOne({ where: { unlockRequestId: id } });
    if (existingOtp?.lastSentAt) {
      const elapsed = Date.now() - existingOtp.lastSentAt.getTime();
      const cooldownMs = this.otpSecurity.resendCooldownMs;
      if (elapsed < cooldownMs) {
        const waitSec = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
        throw new BadRequestException(`Please wait ${waitSec}s before resending`);
      }
    }

    const trustedPerson = await this.persons.findOne({
      where: { userId, verified: true },
    });
    if (!trustedPerson) {
      throw new BadRequestException('No verified trusted person found');
    }

    this.enforceSendRateLimits(userId, trustedPerson.email, meta);
    const delivery = await this.createOtpAndEmail(request, trustedPerson, meta.deviceId, true);

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'unlock_resend_otp',
      outcome: delivery.delivered ? 'success' : 'failure',
      context: { requestId: id },
    });

    return {
      message: delivery.delivered ? 'OTP resent' : 'OTP regenerated, email delivery failed',
      emailDelivered: delivery.delivered,
      deliveryError: delivery.error,
      maskedEmail: this.otpSecurity.maskEmail(trustedPerson.email),
      expiresAt: delivery.expiresAt,
      resendAvailableAt: delivery.resendAvailableAt,
    };
  }

  async cancel(userId: string, id: string) {
    const request = await this.requests.findOne({ where: { id, userId } });
    if (!request) throw new NotFoundException('Unlock request not found');
    if (request.status !== 'pending') {
      throw new BadRequestException(`Request is already ${request.status}`);
    }
    request.status = 'cancelled';
    request.respondedAt = new Date();
    await this.requests.save(request);
    await this.otps.delete({ unlockRequestId: id });
    return request;
  }

  private async createOtpAndEmail(
    request: UnlockRequest,
    trustedPerson: TrustedPerson,
    deviceId: string | null,
    resetAttempts: boolean,
  ) {
    const requester = await this.users.findOne({ where: { id: request.userId } });
    const code = this.otpSecurity.generateCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.otpSecurity.ttlMs);
    const purpose = 'unlock';
    const context = this.buildOtpContext(request.userId, request.id, purpose, deviceId);

    const otp =
      (await this.otps.findOne({ where: { unlockRequestId: request.id } })) ??
      this.otps.create({ unlockRequestId: request.id });
    otp.code = this.otpSecurity.hashCode(code, context);
    otp.expiresAt = expiresAt;
    if (resetAttempts) otp.attempts = 0;
    otp.verified = false;
    otp.purpose = purpose;
    otp.status = 'pending';
    otp.deviceId = deviceId;
    otp.lastSentAt = now;
    await this.otps.save(otp);

    const action = (request.action as UnlockAction) || 'temp_app_access';
    const isTemporary =
      action === 'temp_app_access' ||
      action === 'temp_adult_filter' ||
      action === 'allow_domain_exception';

    const actionSummary = this.formatActionSummary(
      action,
      request.target,
      request.durationMin,
    );

    const emailResult = await this.email
      .sendOtpEmail({
        to: trustedPerson.email,
        code,
        trustedPersonName: trustedPerson.name,
        requesterName: requester?.name ?? 'A MindLock user',
        purpose: 'change MindLock protection settings',
        actionSummary,
        reason: request.reason,
        durationMin: isTemporary ? request.durationMin : undefined,
        ttlMinutes: Math.max(1, Math.round(this.otpSecurity.ttlMs / 60_000)),
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Failed to send unlock OTP: ${msg}`);
        return { delivered: false as const, error: msg };
      });

    return {
      delivered: emailResult.delivered,
      error: emailResult.delivered ? null : (emailResult.error ?? 'Delivery failed'),
      expiresAt,
      resendAvailableAt: new Date(now.getTime() + this.otpSecurity.resendCooldownMs),
    };
  }

  private enforceSendRateLimits(userId: string, email: string, meta: RequestMeta): void {
    this.otpSecurity.checkAndRecordRateLimit([
      { key: `unlock-send:user:${userId}`, limit: 6, windowMs: RATE_WINDOW_MS },
      { key: `unlock-send:email:${email}`, limit: 6, windowMs: RATE_WINDOW_MS },
      ...(meta.deviceId
        ? [{ key: `unlock-send:device:${meta.deviceId}`, limit: 6, windowMs: RATE_WINDOW_MS }]
        : []),
      { key: `unlock-send:ip:${meta.ip}`, limit: 15, windowMs: RATE_WINDOW_MS },
    ]);
  }

  private buildOtpContext(
    userId: string,
    requestId: string,
    purpose: string,
    deviceId: string | null,
  ): string {
    return `unlock:${purpose}:${userId}:${requestId}:${deviceId ?? 'any'}`;
  }

  private formatActionSummary(action: UnlockAction, target: string | null, durationMin: number): string {
    switch (action) {
      case 'temp_app_access':
        return target
          ? `Temporary access to ${target} (${durationMin} minutes)`
          : `Temporary app access (${durationMin} minutes)`;
      case 'temp_adult_filter':
        return `Temporary pause of adult-content filter (${durationMin} minutes)`;
      case 'allow_domain_exception':
        return `Temporary domain exception for ${target ?? 'domain'} (${durationMin} minutes)`;
      case 'disable_adult_filter':
        return 'Disable adult-content blocking';
      case 'stop_vpn':
        return 'Stop local filtering VPN tunnel';
      case 'disable_app_blocking':
        return 'Disable app blocking protection';
      case 'remove_protection':
        return 'PERMANENT REMOVAL of all MindLock locked protections';
      case 'weaken_rule':
        return `Edit or pause schedule rule (${target ?? 'schedule'})`;
      case 'delete_rule':
        return `Delete active schedule rule (${target ?? 'schedule'})`;
      case 'weaken_settings':
        return `Modify protection setting (${target ?? 'settings'})`;
      default:
        return `MindLock protection change (${durationMin} minutes)`;
    }
  }
}
