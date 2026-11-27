import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../common/audit.service';
import { EmailService } from '../email/email.service';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { RecoveryRequest } from '../entities/recovery-request.entity';
import { TrustedPerson } from '../entities/trusted-person.entity';
import { User } from '../entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class RecoveryService {
  constructor(
    @InjectRepository(RecoveryRequest) private readonly recoveries: Repository<RecoveryRequest>,
    @InjectRepository(ProtectionSettings) private readonly settingsRepo: Repository<ProtectionSettings>,
    @InjectRepository(TrustedPerson) private readonly trustedRepo: Repository<TrustedPerson>,
    @InjectRepository(User) private readonly usersRepo: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly audit: AuditService,
  ) {}

  get cooldownHours(): number {
    const h = Number(this.config.get<string>('RECOVERY_COOLDOWN_HOURS') ?? 24);
    return Number.isFinite(h) && h > 0 ? h : 24;
  }

  async status(userId: string) {
    const latest = await this.recoveries.findOne({
      where: { userId },
      order: { initiatedAt: 'DESC' },
    });
    if (!latest) {
      return {
        cooldownHours: this.cooldownHours,
        activeRequest: null,
      };
    }
    const now = Date.now();
    const remainingSeconds =
      latest.status === 'pending'
        ? Math.max(0, Math.ceil((latest.availableAt.getTime() - now) / 1000))
        : 0;
    return {
      cooldownHours: this.cooldownHours,
      activeRequest: {
        id: latest.id,
        status: latest.status,
        initiatedAt: latest.initiatedAt.toISOString(),
        availableAt: latest.availableAt.toISOString(),
        completedAt: latest.completedAt?.toISOString() ?? null,
        cancelledAt: latest.cancelledAt?.toISOString() ?? null,
        remainingSeconds,
        canComplete: latest.status === 'pending' && remainingSeconds === 0,
      },
    };
  }

  async initiate(userId: string, deviceId?: string | null) {
    const [settings, existingPending] = await Promise.all([
      this.settingsRepo.findOne({ where: { userId } }),
      this.recoveries.findOne({ where: { userId, status: 'pending' }, order: { initiatedAt: 'DESC' } }),
    ]);

    if (!settings?.protectionActive) {
      throw new BadRequestException('Locked protection is not currently active');
    }
    if (existingPending) {
      return this.status(userId);
    }

    const availableAt = new Date(Date.now() + this.cooldownHours * 3600_000);
    await this.recoveries.save(
      this.recoveries.create({
        userId,
        status: 'pending',
        availableAt,
      }),
    );

    const [user, trusted] = await Promise.all([
      this.usersRepo.findOne({ where: { id: userId } }),
      this.trustedRepo.findOne({ where: { userId, verified: true } }),
    ]);

    await this.notifications.create(
      userId,
      'recovery_initiated',
      'Owner recovery initiated',
      `Protection removal recovery starts after cooldown (${availableAt.toLocaleString()}).`,
    );

    if (trusted && user && typeof this.email.sendRecoveryInitiatedEmail === 'function') {
      await this.email
        .sendRecoveryInitiatedEmail({
          to: trusted.email,
          trustedPersonName: trusted.name,
          requesterName: user.name,
          availableAtIso: availableAt.toISOString(),
        })
        .catch(() => ({ delivered: false }));
    }

    await this.audit.log({
      userId,
      deviceId: deviceId ?? null,
      action: 'recovery_initiated',
      outcome: 'success',
      context: { availableAt: availableAt.toISOString(), cooldownHours: this.cooldownHours },
    });

    return this.status(userId);
  }

  async cancel(userId: string, deviceId?: string | null) {
    const pending = await this.recoveries.findOne({
      where: { userId, status: 'pending' },
      order: { initiatedAt: 'DESC' },
    });
    if (!pending) throw new BadRequestException('No pending recovery request to cancel');

    pending.status = 'cancelled';
    pending.cancelledAt = new Date();
    await this.recoveries.save(pending);

    await this.audit.log({
      userId,
      deviceId: deviceId ?? null,
      action: 'recovery_cancelled',
      outcome: 'success',
      context: { recoveryId: pending.id },
    });

    return this.status(userId);
  }

  async complete(userId: string, deviceId?: string | null) {
    const result = await this.dataSource.transaction(async (manager) => {
      const pending = await manager.findOne(RecoveryRequest, {
        where: { userId, status: 'pending' },
        order: { initiatedAt: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pending) {
        throw new BadRequestException('No pending emergency recovery found');
      }
      const now = Date.now();
      if (now < pending.availableAt.getTime()) {
        const waitMin = Math.ceil((pending.availableAt.getTime() - now) / 60_000);
        throw new ForbiddenException(
          `Emergency recovery cooldown still active (${waitMin} minutes remaining). Cancel or ask your trusted person for immediate OTP removal.`,
        );
      }

      pending.status = 'completed';
      pending.completedAt = new Date();
      await manager.save(pending);

      const settings = await manager.findOne(ProtectionSettings, {
        where: { userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (settings) {
        settings.protectionActive = false;
        settings.pornBlocking = false;
        settings.appBlocking = false;
        settings.safeSearchEnabled = false;
        settings.vpnConnected = false;
        settings.policyVersion = (settings.policyVersion ?? 1) + 1;
        settings.lastSync = new Date();
        await manager.save(settings);
      }

      return pending;
    });

    await this.notifications.create(
      userId,
      'recovery_completed',
      'Owner recovery completed',
      'MindLock protection has been disabled following the emergency recovery cooldown.',
    );

    await this.audit.log({
      userId,
      deviceId: deviceId ?? null,
      action: 'recovery_completed',
      outcome: 'success',
      context: { recoveryId: result.id },
    });

    return this.status(userId);
  }
}
