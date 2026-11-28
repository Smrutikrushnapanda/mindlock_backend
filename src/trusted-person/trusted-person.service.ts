import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../common/audit.service';
import { OtpSecurityService } from '../common/otp-security.service';
import { EmailService } from '../email/email.service';
import { InviteOtp } from '../entities/invite-otp.entity';
import { TrustedPerson } from '../entities/trusted-person.entity';
import { User } from '../entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CompleteReplacementDto,
  InviteTrustedPersonDto,
  UpdateTrustedPersonDto,
  VerifyTrustedPersonOtpDto,
} from './dto';

const REPLACEMENT_TOKEN_TTL_MS = 15 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;

export interface RequestContextMeta {
  deviceId: string | null;
  ip: string;
}

@Injectable()
export class TrustedPersonService {
  private readonly logger = new Logger(TrustedPersonService.name);

  constructor(
    @InjectRepository(TrustedPerson) private readonly persons: Repository<TrustedPerson>,
    @InjectRepository(InviteOtp) private readonly inviteOtps: Repository<InviteOtp>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly email: EmailService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly otpSecurity: OtpSecurityService,
    private readonly audit: AuditService,
  ) {}

  async invite(
    userId: string,
    dto: InviteTrustedPersonDto,
    meta: RequestContextMeta = { deviceId: null, ip: 'unknown' },
    allowReplaceVerified = false,
  ) {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const displayName = dto.name?.trim() || 'Trusted Person';
    const relationship = dto.relationship ?? 'other';

    const requester = await this.users.findOne({ where: { id: userId } });
    if (requester && requester.email.toLowerCase() === normalizedEmail) {
      throw new BadRequestException('Trusted person email must differ from your own account email');
    }

    let person = await this.persons.findOne({ where: { userId } });
    if (person?.verified && !allowReplaceVerified) {
      await this.audit.log({
        userId,
        deviceId: meta.deviceId,
        action: 'trusted_person_invite',
        outcome: 'blocked',
        context: { reason: 'already_verified' },
      });
      throw new ForbiddenException(
        'Existing verified trusted person must approve replacement before assigning a new one',
      );
    }

    const existingOtp = await this.inviteOtps.findOne({ where: { userId, purpose: 'invite' } });
    if (
      existingOtp &&
      existingOtp.email === normalizedEmail &&
      existingOtp.status === 'pending' &&
      existingOtp.lastSentAt
    ) {
      this.assertResendCooldown(existingOtp.lastSentAt);
    }

    this.enforceSendRateLimits(userId, normalizedEmail, meta);

    if (person) {
      person.name = displayName;
      person.email = normalizedEmail;
      person.relationship = relationship;
      person.verified = false;
      person.verifiedAt = null;
      person.status = 'pending';
      person.verificationFailureReason = null;
    } else {
      person = this.persons.create({
        userId,
        name: displayName,
        email: normalizedEmail,
        relationship,
        verified: false,
        status: 'pending',
      });
    }

    const code = this.otpSecurity.generateCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.otpSecurity.ttlMs);
    const deviceScope = meta.deviceId ?? null;
    const context = this.buildOtpContext(userId, normalizedEmail, 'invite', deviceScope);
    const codeHash = this.otpSecurity.hashCode(code, context);

    const otp = existingOtp ?? this.inviteOtps.create({ userId, purpose: 'invite' });
    otp.email = normalizedEmail;
    otp.code = codeHash;
    otp.expiresAt = expiresAt;
    otp.attempts = 0;
    otp.verified = false;
    otp.status = 'pending';
    otp.deviceId = deviceScope;
    otp.lastSentAt = now;
    otp.lastError = null;
    await this.inviteOtps.save(otp);

    const emailResult = await this.email
      .sendOtpEmail({
        to: normalizedEmail,
        code,
        trustedPersonName: displayName,
        requesterName: requester?.name ?? 'A MindLock user',
        purpose: 'confirm nomination as your trusted person in MindLock',
        ttlMinutes: Math.max(1, Math.round(this.otpSecurity.ttlMs / 60_000)),
        isNomination: true,
      })
      .catch((err) => ({
        delivered: false as const,
        error: err instanceof Error ? err.message : String(err),
      }));

    person.lastSentAt = now;
    person.lastDeliveryStatus = emailResult.delivered ? 'delivered' : 'failed';
    person.lastDeliveryError = emailResult.delivered ? null : emailResult.error ?? 'Delivery failed';
    if (!emailResult.delivered) {
      otp.lastError = person.lastDeliveryError;
      await this.inviteOtps.save(otp);
    }
    const saved = await this.persons.save(person);

    await this.notifications.create(
      userId,
      'trusted_invite',
      'Trusted person invited',
      `${displayName} has been invited as your trusted person (${relationship})`,
    );

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'trusted_person_invite',
      outcome: emailResult.delivered ? 'success' : 'failure',
      context: {
        maskedEmail: this.otpSecurity.maskEmail(normalizedEmail),
        emailDelivered: emailResult.delivered,
      },
    });

    return this.formatPersonResponse(saved, otp, emailResult.delivered, person.lastDeliveryError);
  }

  async resendInviteOtp(
    userId: string,
    meta: RequestContextMeta = { deviceId: null, ip: 'unknown' },
  ) {
    const person = await this.persons.findOne({ where: { userId } });
    if (!person) {
      throw new NotFoundException('No trusted person invited yet');
    }
    if (person.verified) {
      throw new BadRequestException('Trusted person is already verified');
    }

    const existingOtp = await this.inviteOtps.findOne({ where: { userId, purpose: 'invite' } });
    if (existingOtp?.lastSentAt) {
      this.assertResendCooldown(existingOtp.lastSentAt);
    }

    this.enforceSendRateLimits(userId, person.email, meta);

    const requester = await this.users.findOne({ where: { id: userId } });
    const code = this.otpSecurity.generateCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.otpSecurity.ttlMs);
    const deviceScope = meta.deviceId ?? null;
    const context = this.buildOtpContext(userId, person.email, 'invite', deviceScope);

    const otp = existingOtp ?? this.inviteOtps.create({ userId, purpose: 'invite' });
    otp.email = person.email;
    otp.code = this.otpSecurity.hashCode(code, context);
    otp.expiresAt = expiresAt;
    otp.attempts = 0;
    otp.verified = false;
    otp.status = 'pending';
    otp.deviceId = deviceScope;
    otp.lastSentAt = now;
    otp.lastError = null;
    await this.inviteOtps.save(otp);

    const emailResult = await this.email
      .sendOtpEmail({
        to: person.email,
        code,
        trustedPersonName: person.name,
        requesterName: requester?.name ?? 'A MindLock user',
        purpose: 'confirm nomination as your trusted person in MindLock',
        ttlMinutes: Math.max(1, Math.round(this.otpSecurity.ttlMs / 60_000)),
        isNomination: true,
      })
      .catch((err) => ({
        delivered: false as const,
        error: err instanceof Error ? err.message : String(err),
      }));

    person.status = 'pending';
    person.verificationFailureReason = null;
    person.lastSentAt = now;
    person.lastDeliveryStatus = emailResult.delivered ? 'delivered' : 'failed';
    person.lastDeliveryError = emailResult.delivered ? null : emailResult.error ?? 'Delivery failed';
    if (!emailResult.delivered) {
      otp.lastError = person.lastDeliveryError;
      await this.inviteOtps.save(otp);
    }
    await this.persons.save(person);

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'trusted_person_resend_otp',
      outcome: emailResult.delivered ? 'success' : 'failure',
      context: { maskedEmail: this.otpSecurity.maskEmail(person.email) },
    });

    return this.formatPersonResponse(person, otp, emailResult.delivered, person.lastDeliveryError);
  }

  async findForUser(userId: string) {
    const person = await this.persons.findOne({ where: { userId } });
    if (!person) return null;
    const otp = await this.inviteOtps.findOne({ where: { userId, purpose: 'invite' } });
    return this.formatPersonResponse(
      person,
      otp,
      person.lastDeliveryStatus === 'delivered',
      person.lastDeliveryError,
    );
  }

  async update(userId: string, dto: UpdateTrustedPersonDto) {
    const person = await this.persons.findOne({ where: { userId } });
    if (!person) throw new NotFoundException('No trusted person set');
    if (person.verified) {
      throw new ForbiddenException(
        'Verified trusted person cannot be modified directly — use the replacement verification flow',
      );
    }
    if (dto.name !== undefined) person.name = dto.name.trim() || 'Trusted Person';
    if (dto.email !== undefined) person.email = dto.email.trim().toLowerCase();
    if (dto.relationship !== undefined) person.relationship = dto.relationship;
    person.verified = false;
    person.verifiedAt = null;
    person.status = 'pending';
    const saved = await this.persons.save(person);
    return this.formatPersonResponse(saved, null, saved.lastDeliveryStatus === 'delivered', saved.lastDeliveryError);
  }

  async verifyOtp(
    userId: string,
    dto: VerifyTrustedPersonOtpDto,
    meta: RequestContextMeta = { deviceId: null, ip: 'unknown' },
  ) {
    this.otpSecurity.checkAndRecordRateLimit([
      { key: `verify:user:${userId}`, limit: 20, windowMs: RATE_WINDOW_MS },
      { key: `verify:ip:${meta.ip}`, limit: 30, windowMs: RATE_WINDOW_MS },
    ]);

    const maxAttempts = this.otpSecurity.maxAttempts;

    const result = await this.dataSource.transaction(async (manager) => {
      const person = await manager.findOne(TrustedPerson, {
        where: { userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!person) {
        throw new NotFoundException('No trusted person set — invite them first');
      }

      const otp = await manager.findOne(InviteOtp, {
        where: { userId, purpose: 'invite' },
        lock: { mode: 'pessimistic_write' },
      });

      if (!otp || otp.verified || otp.status === 'verified' || otp.status === 'superseded') {
        throw new BadRequestException('No active verification code — invite or resend again');
      }
      if (otp.email !== person.email) {
        throw new BadRequestException('Verification code does not match the current trusted person email');
      }
      if (otp.deviceId && meta.deviceId && otp.deviceId !== meta.deviceId) {
        await this.audit.log({
          userId,
          deviceId: meta.deviceId,
          action: 'trusted_person_verify_otp',
          outcome: 'blocked',
          context: { reason: 'device_mismatch' },
        });
        throw new BadRequestException('Verification must be completed on the requesting device');
      }
      if (otp.expiresAt.getTime() <= Date.now()) {
        otp.status = 'expired';
        person.status = 'failed';
        person.verificationFailureReason = 'Verification code expired';
        await manager.save(otp);
        await manager.save(person);
        return { kind: 'error' as const, message: 'Verification code has expired — request a new code' };
      }
      if (otp.attempts >= maxAttempts) {
        otp.status = 'failed';
        person.status = 'failed';
        person.verificationFailureReason = 'Too many failed verification attempts';
        await manager.save(otp);
        await manager.save(person);
        return { kind: 'error' as const, message: 'Too many failed attempts — request a new code' };
      }

      const context = this.buildOtpContext(userId, otp.email, 'invite', otp.deviceId);
      const matches = this.otpSecurity.verifyCode(dto.code, otp.code, context);
      if (!matches) {
        otp.attempts += 1;
        const remaining = maxAttempts - otp.attempts;
        if (remaining <= 0) {
          otp.status = 'failed';
          person.status = 'failed';
          person.verificationFailureReason = 'Too many failed verification attempts';
        }
        await manager.save(otp);
        await manager.save(person);
        return {
          kind: 'error' as const,
          message:
            remaining <= 0
              ? 'Too many failed attempts — request a new code'
              : `Incorrect code — ${remaining} attempts remaining`,
        };
      }

      otp.verified = true;
      otp.status = 'verified';
      await manager.save(otp);

      person.verified = true;
      person.status = 'verified';
      person.verificationFailureReason = null;
      person.verifiedAt = new Date();
      const saved = await manager.save(person);
      return { kind: 'ok' as const, person: saved, otp };
    });

    if (result.kind === 'error') {
      await this.audit.log({
        userId,
        deviceId: meta.deviceId,
        action: 'trusted_person_verify_otp',
        outcome: 'failure',
        context: { reason: result.message },
      });
      throw new BadRequestException(result.message);
    }

    await this.notifications.create(
      userId,
      'trusted_invite',
      'Trusted person verified',
      `${result.person.name} confirmed your invite and can now approve protection changes`,
    );

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'trusted_person_verify_otp',
      outcome: 'success',
      context: { maskedEmail: this.otpSecurity.maskEmail(result.person.email) },
    });

    return this.formatPersonResponse(
      result.person,
      result.otp,
      result.person.lastDeliveryStatus === 'delivered',
      result.person.lastDeliveryError,
    );
  }

  async requestReplacement(
    userId: string,
    meta: RequestContextMeta = { deviceId: null, ip: 'unknown' },
  ) {
    const person = await this.persons.findOne({ where: { userId } });
    if (!person) {
      throw new NotFoundException('No trusted person set');
    }
    if (!person.verified) {
      throw new BadRequestException('Current trusted person is not verified — cannot replace via OTP');
    }

    const existing = await this.inviteOtps.findOne({ where: { userId, purpose: 'replacement' } });
    if (existing?.lastSentAt && existing.status === 'pending') {
      this.assertResendCooldown(existing.lastSentAt);
    }

    this.enforceSendRateLimits(userId, person.email, meta);

    const requester = await this.users.findOne({ where: { id: userId } });
    const code = this.otpSecurity.generateCode();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.otpSecurity.ttlMs);
    const deviceScope = meta.deviceId ?? null;
    const context = this.buildOtpContext(userId, person.email, 'replacement', deviceScope);

    const otp = existing ?? this.inviteOtps.create({ userId, email: person.email, purpose: 'replacement' });
    otp.email = person.email;
    otp.code = this.otpSecurity.hashCode(code, context);
    otp.expiresAt = expiresAt;
    otp.attempts = 0;
    otp.verified = false;
    otp.status = 'pending';
    otp.deviceId = deviceScope;
    otp.lastSentAt = now;
    otp.lastError = null;
    await this.inviteOtps.save(otp);

    const emailResult = await this.email
      .sendOtpEmail({
        to: person.email,
        code,
        trustedPersonName: person.name,
        requesterName: requester?.name ?? 'A MindLock user',
        purpose: 'authorize replacing your trusted person in MindLock',
        actionSummary: 'Change / replace trusted person',
        ttlMinutes: Math.max(1, Math.round(this.otpSecurity.ttlMs / 60_000)),
      })
      .catch((err) => ({
        delivered: false as const,
        error: err instanceof Error ? err.message : String(err),
      }));

    if (!emailResult.delivered) {
      otp.lastError = emailResult.error ?? 'Delivery failed';
      await this.inviteOtps.save(otp);
    }

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'trusted_person_replacement_request',
      outcome: emailResult.delivered ? 'success' : 'failure',
      context: { maskedEmail: this.otpSecurity.maskEmail(person.email) },
    });

    return {
      email: person.email,
      maskedEmail: this.otpSecurity.maskEmail(person.email),
      name: person.name,
      emailDelivered: emailResult.delivered,
      deliveryError: emailResult.delivered ? null : (emailResult.error ?? 'Delivery failed'),
      expiresAt,
      resendAvailableAt: new Date(now.getTime() + this.otpSecurity.resendCooldownMs),
    };
  }

  async verifyReplacement(
    userId: string,
    dto: VerifyTrustedPersonOtpDto,
    meta: RequestContextMeta = { deviceId: null, ip: 'unknown' },
  ) {
    this.otpSecurity.checkAndRecordRateLimit([
      { key: `verify:user:${userId}`, limit: 20, windowMs: RATE_WINDOW_MS },
      { key: `verify:ip:${meta.ip}`, limit: 30, windowMs: RATE_WINDOW_MS },
    ]);

    const maxAttempts = this.otpSecurity.maxAttempts;

    const outcome = await this.dataSource.transaction(async (manager) => {
      const person = await manager.findOne(TrustedPerson, {
        where: { userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!person || !person.verified) {
        throw new NotFoundException('No verified trusted person found');
      }

      const otp = await manager.findOne(InviteOtp, {
        where: { userId, purpose: 'replacement' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!otp || otp.verified || otp.status !== 'pending') {
        throw new BadRequestException('No active verification code — request a new one');
      }
      if (otp.deviceId && meta.deviceId && otp.deviceId !== meta.deviceId) {
        throw new BadRequestException('Verification must be completed on the requesting device');
      }
      if (otp.expiresAt.getTime() <= Date.now()) {
        otp.status = 'expired';
        await manager.save(otp);
        return { kind: 'error' as const, message: 'Verification code has expired — request a new one' };
      }
      if (otp.attempts >= maxAttempts) {
        otp.status = 'failed';
        await manager.save(otp);
        return { kind: 'error' as const, message: 'Too many failed attempts — request a new one' };
      }

      const context = this.buildOtpContext(userId, otp.email, 'replacement', otp.deviceId);
      if (!this.otpSecurity.verifyCode(dto.code, otp.code, context)) {
        otp.attempts += 1;
        if (otp.attempts >= maxAttempts) otp.status = 'failed';
        await manager.save(otp);
        const remaining = maxAttempts - otp.attempts;
        return {
          kind: 'error' as const,
          message:
            remaining <= 0
              ? 'Too many failed attempts — request a new one'
              : `Incorrect code — ${remaining} attempts remaining`,
        };
      }

      otp.verified = true;
      otp.status = 'verified';
      await manager.save(otp);
      return { kind: 'ok' as const, person, otpId: otp.id };
    });

    if (outcome.kind === 'error') {
      await this.audit.log({
        userId,
        deviceId: meta.deviceId,
        action: 'trusted_person_replacement_verify',
        outcome: 'failure',
        context: { reason: outcome.message },
      });
      throw new BadRequestException(outcome.message);
    }

    const replacementSecret = this.config.get<string>('JWT_INVITE_SECRET');
    const token = await this.jwt.signAsync(
      {
        sub: userId,
        type: 'trusted-person-replacement',
        personId: outcome.person.id,
        otpId: outcome.otpId,
        exp: Math.floor(Date.now() / 1000) + Math.floor(REPLACEMENT_TOKEN_TTL_MS / 1000),
      },
      { secret: replacementSecret },
    );

    await this.audit.log({
      userId,
      deviceId: meta.deviceId,
      action: 'trusted_person_replacement_verify',
      outcome: 'success',
    });

    return { replacementToken: token };
  }

  async completeReplacement(
    userId: string,
    dto: CompleteReplacementDto,
    meta: RequestContextMeta = { deviceId: null, ip: 'unknown' },
  ) {
    let payload: { sub: string; type: string; personId: string; otpId?: string };
    try {
      payload = await this.jwt.verifyAsync(dto.replacementToken, {
        secret: this.config.get<string>('JWT_INVITE_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired replacement authorization');
    }

    if (payload.type !== 'trusted-person-replacement' || payload.sub !== userId) {
      throw new UnauthorizedException('Invalid replacement authorization');
    }

    await this.dataSource.transaction(async (manager) => {
      const currentPerson = await manager.findOne(TrustedPerson, {
        where: { userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!currentPerson || currentPerson.id !== payload.personId) {
        throw new UnauthorizedException('Replacement authorization does not match current trusted person');
      }

      const replacementOtp = await manager.findOne(InviteOtp, {
        where: { userId, purpose: 'replacement' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!replacementOtp || replacementOtp.status !== 'verified' || (payload.otpId && replacementOtp.id !== payload.otpId)) {
        throw new UnauthorizedException('Replacement authorization has already been consumed or invalidated');
      }
      replacementOtp.status = 'consumed';
      await manager.save(replacementOtp);
    });

    const person = await this.invite(userId, dto, meta, true);

    await this.notifications.create(
      userId,
      'trusted_invite',
      'Trusted person replaced',
      `${person.name} has been invited to replace your previous trusted person`,
    );

    return person;
  }

  private assertResendCooldown(lastSentAt: Date): void {
    const elapsed = Date.now() - lastSentAt.getTime();
    const cooldownMs = this.otpSecurity.resendCooldownMs;
    if (elapsed < cooldownMs) {
      const waitSec = Math.max(1, Math.ceil((cooldownMs - elapsed) / 1000));
      throw new BadRequestException(`Please wait ${waitSec}s before resending a code`);
    }
  }

  private enforceSendRateLimits(userId: string, email: string, meta: RequestContextMeta): void {
    this.otpSecurity.checkAndRecordRateLimit([
      { key: `tp-send:user:${userId}`, limit: 6, windowMs: RATE_WINDOW_MS },
      { key: `tp-send:email:${email}`, limit: 6, windowMs: RATE_WINDOW_MS },
      ...(meta.deviceId
        ? [{ key: `tp-send:device:${meta.deviceId}`, limit: 6, windowMs: RATE_WINDOW_MS }]
        : []),
      { key: `tp-send:ip:${meta.ip}`, limit: 15, windowMs: RATE_WINDOW_MS },
    ]);
  }

  private buildOtpContext(
    userId: string,
    email: string,
    purpose: string,
    deviceId: string | null,
  ): string {
    return `tp:${purpose}:${userId}:${email}:${deviceId ?? 'any'}`;
  }

  private formatPersonResponse(
    person: TrustedPerson,
    otp: InviteOtp | null,
    emailDelivered: boolean,
    deliveryError: string | null,
  ) {
    const cooldownMs = this.otpSecurity.resendCooldownMs;
    const lastSent = otp?.lastSentAt ?? person.lastSentAt;
    const resendAvailableAt = lastSent ? new Date(lastSent.getTime() + cooldownMs) : null;
    return {
      ...person,
      maskedEmail: this.otpSecurity.maskEmail(person.email),
      emailDelivered,
      deliveryError,
      expiresAt: otp?.expiresAt ?? null,
      resendAvailableAt,
      cooldownSec: Math.round(cooldownMs / 1000),
      attemptsRemaining: otp ? Math.max(0, this.otpSecurity.maxAttempts - otp.attempts) : this.otpSecurity.maxAttempts,
    };
  }
}
