import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccessGrantsService } from '../common/access-grants.service';
import { AuditService } from '../common/audit.service';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { Schedule } from '../entities/schedule.entity';
import { CreateScheduleDto, UpdateScheduleDto } from './dto';
import {
  evaluateRuleAt,
  isScheduleEditStrictlyNonWeakening,
  isValidTimeZone,
  parseHHMM,
  previewNextTransitions,
} from './schedule-evaluator';

@Injectable()
export class SchedulesService {
  constructor(
    @InjectRepository(Schedule) private readonly schedules: Repository<Schedule>,
    @InjectRepository(ProtectionSettings)
    private readonly protectionSettings: Repository<ProtectionSettings>,
    private readonly grants: AccessGrantsService,
    private readonly audit: AuditService,
  ) {}

  async findAll(userId: string) {
    const rows = await this.schedules.find({
      where: { userId },
      order: { createdAt: 'ASC' },
    });
    return rows.map((s) => this.withPreview(s));
  }

  async create(userId: string, dto: CreateScheduleDto, deviceId?: string) {
    const normalized = this.normalizeAndValidateCreate(dto);
    const settings = await this.protectionSettings.findOne({ where: { userId } });
    if (settings?.protectionActive && normalized.ruleType === 'allow') {
      if (dto.grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId: dto.grantId,
          expectedActions: ['weaken_rule', 'weaken_settings'],
          expectedTarget: dto.targetPackages?.[0] ?? undefined,
          deviceId: deviceId ?? null,
        });
      } else {
        throw new ForbiddenException(
          'Trusted-person OTP approval is required to create an allow-only rule while protection is active',
        );
      }
    }

    const schedule = this.schedules.create({ userId, ...normalized });
    const saved = await this.schedules.save(schedule);
    await this.bumpPolicyVersion(userId);
    return this.withPreview(saved);
  }

  async update(userId: string, id: string, dto: UpdateScheduleDto, deviceId?: string) {
    const existing = await this.findOneOwned(userId, id);
    const candidate = this.mergeAndValidateUpdate(existing, dto);

    const settings = await this.protectionSettings.findOne({ where: { userId } });
    if (settings?.protectionActive && !isScheduleEditStrictlyNonWeakening(existing, candidate)) {
      if (dto.grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId: dto.grantId,
          expectedActions: ['weaken_rule'],
          expectedTarget: id,
          deviceId: deviceId ?? null,
        });
      } else {
        await this.audit.log({
          userId,
          deviceId: deviceId ?? null,
          action: 'schedule_weaken_blocked',
          outcome: 'blocked',
          context: { scheduleId: id },
        });
        throw new ForbiddenException(
          'Protection is active. Trusted-person OTP approval is required to shorten, pause, or weaken this schedule.',
        );
      }
    }

    Object.assign(existing, candidate);
    const saved = await this.schedules.save(existing);
    await this.bumpPolicyVersion(userId);
    return this.withPreview(saved);
  }

  async toggle(userId: string, id: string, grantId?: string, deviceId?: string) {
    const existing = await this.findOneOwned(userId, id);
    const nextIsActive = !existing.isActive;
    const settings = await this.protectionSettings.findOne({ where: { userId } });

    const beforeEval = evaluateRuleAt(existing, new Date());
    if (settings?.protectionActive && existing.isActive && !nextIsActive && !beforeEval.expired) {
      if (grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId,
          expectedActions: ['weaken_rule'],
          expectedTarget: id,
          deviceId: deviceId ?? null,
        });
      } else {
        await this.audit.log({
          userId,
          deviceId: deviceId ?? null,
          action: 'schedule_pause_blocked',
          outcome: 'blocked',
          context: { scheduleId: id },
        });
        throw new ForbiddenException(
          'Protection is active. Trusted-person OTP approval is required to pause or disable an active schedule.',
        );
      }
    }

    existing.isActive = nextIsActive;
    const saved = await this.schedules.save(existing);
    await this.bumpPolicyVersion(userId);
    return this.withPreview(saved);
  }

  async remove(userId: string, id: string, grantId?: string, deviceId?: string) {
    const existing = await this.findOneOwned(userId, id);
    const settings = await this.protectionSettings.findOne({ where: { userId } });
    const beforeEval = evaluateRuleAt(existing, new Date());

    if (settings?.protectionActive && existing.isActive && !beforeEval.expired) {
      if (grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId,
          expectedActions: ['delete_rule', 'weaken_rule'],
          expectedTarget: id,
          deviceId: deviceId ?? null,
        });
      } else {
        await this.audit.log({
          userId,
          deviceId: deviceId ?? null,
          action: 'schedule_delete_blocked',
          outcome: 'blocked',
          context: { scheduleId: id },
        });
        throw new ForbiddenException(
          'Protection is active. Trusted-person OTP approval is required to delete an active schedule.',
        );
      }
    }

    await this.schedules.remove(existing);
    await this.bumpPolicyVersion(userId);
    return { message: 'Schedule deleted' };
  }

  /** Internal helper used after OTP authorization in Phase 7/8. */
  async applyAuthorizedAction(
    userId: string,
    id: string,
    op: 'delete' | 'pause' | 'update',
    dto?: UpdateScheduleDto,
  ) {
    const existing = await this.findOneOwned(userId, id);
    if (op === 'delete') {
      await this.schedules.remove(existing);
      await this.bumpPolicyVersion(userId);
      return { message: 'Schedule deleted' };
    }
    if (op === 'pause') {
      existing.isActive = false;
      const saved = await this.schedules.save(existing);
      await this.bumpPolicyVersion(userId);
      return this.withPreview(saved);
    }
    const candidate = this.mergeAndValidateUpdate(existing, dto ?? {});
    Object.assign(existing, candidate);
    const saved = await this.schedules.save(existing);
    await this.bumpPolicyVersion(userId);
    return this.withPreview(saved);
  }

  private async bumpPolicyVersion(userId: string) {
    const settings = await this.protectionSettings.findOne({ where: { userId } });
    if (settings) {
      settings.policyVersion = (settings.policyVersion ?? 1) + 1;
      settings.lastSync = new Date();
      await this.protectionSettings.save(settings);
    }
  }

  private async findOneOwned(userId: string, id: string) {
    const schedule = await this.schedules.findOne({ where: { id, userId } });
    if (!schedule) {
      throw new NotFoundException('Schedule not found');
    }
    return schedule;
  }

  private normalizeAndValidateCreate(dto: CreateScheduleDto): Partial<Schedule> {
    const mode = dto.mode ?? 'recurring';
    const ruleType = dto.ruleType ?? 'block';
    const timezone = dto.timezone?.trim() || 'UTC';
    if (!isValidTimeZone(timezone)) {
      throw new BadRequestException(`Invalid IANA timezone: ${timezone}`);
    }

    const targetPackages = Array.from(
      new Set((dto.targetPackages ?? []).map((p) => p.trim()).filter(Boolean)),
    );

    if (mode === 'duration') {
      const mins = dto.durationMinutes;
      if (!mins || mins < 1) {
        throw new BadRequestException('durationMinutes is required for duration mode');
      }
      const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date();
      if (Number.isNaN(startsAt.getTime())) {
        throw new BadRequestException('Invalid startsAt timestamp');
      }
      const endsAt = new Date(startsAt.getTime() + mins * 60_000);
      return {
        name: dto.name.trim(),
        mode,
        ruleType: 'block',
        targetPackages,
        days: [],
        startTime: null,
        endTime: null,
        startsAt,
        endsAt,
        durationMinutes: mins,
        timezone,
        blockPorn: dto.blockPorn ?? true,
        blockApps: dto.blockApps ?? true,
        isActive: dto.isActive ?? true,
      };
    }

    if (mode === 'until_date') {
      if (!dto.endsAt) {
        throw new BadRequestException('endsAt is required for until_date mode');
      }
      const startsAt = dto.startsAt ? new Date(dto.startsAt) : new Date();
      const endsAt = new Date(dto.endsAt);
      if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
        throw new BadRequestException('Invalid startsAt or endsAt timestamp');
      }
      if (endsAt.getTime() <= Math.max(Date.now(), startsAt.getTime())) {
        throw new BadRequestException('Target end date/time must be in the future');
      }
      return {
        name: dto.name.trim(),
        mode,
        ruleType: 'block',
        targetPackages,
        days: [],
        startTime: null,
        endTime: null,
        startsAt,
        endsAt,
        durationMinutes: null,
        timezone,
        blockPorn: dto.blockPorn ?? true,
        blockApps: dto.blockApps ?? true,
        isActive: dto.isActive ?? true,
      };
    }

    // Recurring mode
    const days = Array.from(new Set(dto.days ?? []));
    if (days.length === 0) {
      throw new BadRequestException('Pick at least one weekday for recurring schedules');
    }
    const startMin = parseHHMM(dto.startTime);
    const endMin = parseHHMM(dto.endTime);
    if (startMin === null || endMin === null) {
      throw new BadRequestException('startTime and endTime (HH:MM) are required for recurring schedules');
    }
    if (startMin === endMin) {
      throw new BadRequestException('startTime and endTime cannot be identical');
    }

    return {
      name: dto.name.trim(),
      mode: 'recurring',
      ruleType,
      targetPackages,
      days,
      startTime: dto.startTime!,
      endTime: dto.endTime!,
      startsAt: null,
      endsAt: null,
      durationMinutes: null,
      timezone,
      blockPorn: dto.blockPorn ?? true,
      blockApps: dto.blockApps ?? true,
      isActive: dto.isActive ?? true,
    };
  }

  private mergeAndValidateUpdate(existing: Schedule, dto: UpdateScheduleDto): Schedule {
    const merged: Schedule = {
      ...existing,
      name: dto.name !== undefined ? dto.name.trim() : existing.name,
      mode: dto.mode ?? existing.mode,
      ruleType: dto.ruleType ?? existing.ruleType,
      targetPackages:
        dto.targetPackages !== undefined
          ? Array.from(new Set(dto.targetPackages.map((p) => p.trim()).filter(Boolean)))
          : existing.targetPackages,
      days: dto.days !== undefined ? Array.from(new Set(dto.days)) : existing.days,
      startTime: dto.startTime !== undefined ? dto.startTime : existing.startTime,
      endTime: dto.endTime !== undefined ? dto.endTime : existing.endTime,
      durationMinutes:
        dto.durationMinutes !== undefined ? dto.durationMinutes : existing.durationMinutes,
      startsAt: dto.startsAt !== undefined ? new Date(dto.startsAt) : existing.startsAt,
      endsAt: dto.endsAt !== undefined ? new Date(dto.endsAt) : existing.endsAt,
      timezone: dto.timezone !== undefined ? dto.timezone.trim() : existing.timezone,
      blockPorn: dto.blockPorn ?? existing.blockPorn,
      blockApps: dto.blockApps ?? existing.blockApps,
      isActive: dto.isActive ?? existing.isActive,
    };

    if (!isValidTimeZone(merged.timezone || 'UTC')) {
      throw new BadRequestException(`Invalid IANA timezone: ${merged.timezone}`);
    }

    if (merged.mode === 'duration') {
      if (dto.durationMinutes !== undefined && merged.startsAt) {
        merged.endsAt = new Date(merged.startsAt.getTime() + dto.durationMinutes * 60_000);
      }
      if (!merged.endsAt || Number.isNaN(merged.endsAt.getTime())) {
        throw new BadRequestException('Invalid endsAt timestamp');
      }
    } else if (merged.mode === 'until_date') {
      if (!merged.endsAt || Number.isNaN(merged.endsAt.getTime())) {
        throw new BadRequestException('endsAt is required for until_date mode');
      }
      if (merged.startsAt && merged.endsAt.getTime() <= merged.startsAt.getTime()) {
        throw new BadRequestException('endsAt must be after startsAt');
      }
    } else {
      if (!merged.days.length) {
        throw new BadRequestException('Pick at least one weekday');
      }
      const s = parseHHMM(merged.startTime);
      const e = parseHHMM(merged.endTime);
      if (s === null || e === null || s === e) {
        throw new BadRequestException('startTime and endTime must be valid and distinct');
      }
    }

    return merged;
  }

  private withPreview(schedule: Schedule) {
    const preview = previewNextTransitions(schedule);
    return {
      ...schedule,
      preview,
    };
  }
}
