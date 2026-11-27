import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccessGrantsService } from '../common/access-grants.service';
import { AuditService } from '../common/audit.service';
import { PolicySigningService } from '../common/policy-signing.service';
import { EmailService } from '../email/email.service';
import { BlockedDomain } from '../entities/blocked-domain.entity';
import { FalsePositiveReport } from '../entities/false-positive-report.entity';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { TrustedPerson } from '../entities/trusted-person.entity';
import { User } from '../entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { ActivateProtectionDto, HealthReportDto } from './dto';
import { groupBlockedDomains } from './hagezi-list';
import { domainSuffixes, normalizeDomainInput } from './domain-names';
import { HageziSyncService } from './hagezi-sync.service';

const DEGRADED_EMAIL_COOLDOWN_MS = 60 * 60 * 1000;

@Injectable()
export class ProtectionService {
  constructor(
    @InjectRepository(ProtectionSettings)
    private readonly settings: Repository<ProtectionSettings>,
    @InjectRepository(BlockedDomain)
    private readonly domainRepo: Repository<BlockedDomain>,
    @InjectRepository(FalsePositiveReport)
    private readonly falsePositiveRepo: Repository<FalsePositiveReport>,
    @InjectRepository(TrustedPerson)
    private readonly trustedPersons: Repository<TrustedPerson>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly audit: AuditService,
    private readonly grants: AccessGrantsService,
    private readonly signing: PolicySigningService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly hagezi: HageziSyncService,
  ) {}

  async ensureForUser(userId: string): Promise<ProtectionSettings> {
    const existing = await this.settings.findOne({ where: { userId } });
    if (existing) return existing;
    return this.settings.save(
      this.settings.create({
        userId,
        pornBlocking: true,
        appBlocking: true,
        protectionLevel: 'high',
        blockedCategories: ['adult', 'dating', 'gambling', 'drugs', 'explicit'],
        vpnConnected: false,
        protectionActive: false,
      }),
    );
  }

  async status(userId: string) {
    const [settings, trustedPerson, user] = await Promise.all([
      this.ensureForUser(userId),
      this.trustedPersons.findOne({ where: { userId } }),
      this.users.findOne({ where: { id: userId } }),
    ]);
    const { user: _ignored, ...safe } = settings;
    void _ignored;
    return {
      ...safe,
      trustedPersonVerified: trustedPerson?.verified === true,
      trustedPersonStatus: trustedPerson?.status ?? null,
      consentAccepted: user?.privacyConsentAcceptedAt != null,
    };
  }

  async activate(userId: string, dto: ActivateProtectionDto = {}) {
    const [user, trustedPerson, settings] = await Promise.all([
      this.users.findOne({ where: { id: userId } }),
      this.trustedPersons.findOne({ where: { userId } }),
      this.ensureForUser(userId),
    ]);

    if (!user || !user.privacyConsentAcceptedAt) {
      await this.audit.log({
        userId,
        action: 'protection_activate',
        outcome: 'blocked',
        context: { reason: 'missing_privacy_consent' },
      });
      throw new BadRequestException(
        'Accept privacy disclosures before activating protection',
      );
    }

    if (!trustedPerson || !trustedPerson.verified) {
      await this.audit.log({
        userId,
        action: 'protection_activate',
        outcome: 'blocked',
        context: { reason: 'trusted_person_not_verified' },
      });
      throw new BadRequestException(
        'Trusted person email verification must be completed before activating locked protection',
      );
    }

    if (dto.appBlocking !== undefined) {
      settings.appBlocking = dto.appBlocking;
    }
    if (settings.protectionActive && settings.pornBlocking && dto.pornBlocking === false) {
      throw new ForbiddenException('Trusted-person approval is required to turn off adult-content protection.');
    }
    if (dto.pornBlocking !== undefined) {
      settings.pornBlocking = dto.pornBlocking;
    }
    if (!settings.appBlocking && !settings.pornBlocking) {
      throw new BadRequestException('Select at least one protection feature before activating');
    }

    if (!settings.activatedAt && settings.pornBlocking) settings.safeSearchEnabled = true;
    settings.protectionActive = true;
    settings.activatedAt = settings.activatedAt ?? new Date();
    settings.policyVersion = (settings.policyVersion ?? 1) + 1;
    settings.lastSync = new Date();
    const saved = await this.settings.save(settings);

    await this.notifications.create(
      userId,
      'protection_activated',
      'Protection activated',
      'Locked protection is now active. Weakening changes require trusted-person OTP approval.',
    );

    await this.audit.log({
      userId,
      action: 'protection_activate',
      outcome: 'success',
      context: {
        appBlocking: saved.appBlocking,
        pornBlocking: saved.pornBlocking,
        policyVersion: saved.policyVersion,
      },
    });

    return this.status(userId);
  }

  async setPornBlocking(userId: string, enabled: boolean, grantId?: string, deviceId?: string) {
    const settings = await this.ensureForUser(userId);
    if (settings.protectionActive && !enabled) {
      if (grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId,
          expectedActions: ['disable_adult_filter', 'stop_vpn', 'weaken_settings'],
          expectedTarget: 'porn_blocking',
          deviceId: deviceId ?? null,
        });
      } else {
        await this.audit.log({
          userId,
          deviceId: deviceId ?? null,
          action: 'disable_porn_blocking',
          outcome: 'blocked',
          context: { reason: 'protection_active_requires_otp' },
        });
        throw new ForbiddenException(
          'Protection is active. Trusted-person OTP approval is required to turn off adult-content protection.',
        );
      }
    }
    settings.pornBlocking = enabled;
    settings.policyVersion = (settings.policyVersion ?? 1) + 1;
    settings.lastSync = new Date();
    await this.settings.save(settings);
    return this.status(userId);
  }

  async setAppBlocking(userId: string, enabled: boolean, grantId?: string, deviceId?: string) {
    const settings = await this.ensureForUser(userId);
    if (settings.protectionActive && !enabled) {
      if (grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId,
          expectedActions: ['disable_app_blocking', 'weaken_settings'],
          expectedTarget: 'app_blocking',
          deviceId: deviceId ?? null,
        });
      } else {
        await this.audit.log({
          userId,
          deviceId: deviceId ?? null,
          action: 'disable_app_blocking',
          outcome: 'blocked',
          context: { reason: 'protection_active_requires_otp' },
        });
        throw new ForbiddenException(
          'Protection is active. Trusted-person OTP approval is required to disable app blocking.',
        );
      }
    }
    settings.appBlocking = enabled;
    settings.policyVersion = (settings.policyVersion ?? 1) + 1;
    settings.lastSync = new Date();
    await this.settings.save(settings);
    return this.status(userId);
  }

  async setVpnConnected(userId: string, connected: boolean) {
    const settings = await this.ensureForUser(userId);
    settings.vpnConnected = connected;
    settings.lastSync = new Date();
    await this.settings.save(settings);
    return this.status(userId);
  }

  async setDegradedAlerts(userId: string, enabled: boolean) {
    const settings = await this.ensureForUser(userId);
    settings.notifyOnDegraded = enabled;
    settings.lastSync = new Date();
    await this.settings.save(settings);
    await this.audit.log({
      userId,
      action: 'set_degraded_alerts',
      outcome: 'success',
      context: { enabled },
    });
    return this.status(userId);
  }

  async reportHealth(userId: string, dto: HealthReportDto, deviceId: string | null) {
    const settings = await this.ensureForUser(userId);
    const previousStatus = settings.lastHealthStatus;
    const reasons = (dto.degradedReasons ?? []).filter(Boolean).slice(0, 12);

    settings.vpnConnected = dto.vpnActive;
    settings.lastHealthStatus = dto.overallStatus;
    settings.lastHealthReasons = reasons;
    settings.lastHealthReportedAt = new Date();
    settings.lastSync = new Date();

    let trustedPersonNotified = false;
    const transitionedToDegraded =
      dto.overallStatus === 'degraded' && previousStatus !== 'degraded';

    if (settings.protectionActive && transitionedToDegraded) {
      await this.notifications.create(
        userId,
        'protection_degraded',
        'Protection degraded',
        reasons.length
          ? `Native protection needs attention: ${reasons.join(', ')}`
          : 'A required Android permission or service is unavailable.',
      );

      await this.audit.log({
        userId,
        deviceId,
        action: 'protection_degraded',
        outcome: 'failure',
        context: { reasons },
      });

      if (settings.notifyOnDegraded) {
        const cooldownElapsed =
          !settings.lastDegradedNotifiedAt ||
          Date.now() - settings.lastDegradedNotifiedAt.getTime() >= DEGRADED_EMAIL_COOLDOWN_MS;
        if (cooldownElapsed) {
          const [trustedPerson, user] = await Promise.all([
            this.trustedPersons.findOne({ where: { userId, verified: true } }),
            this.users.findOne({ where: { id: userId } }),
          ]);
          if (trustedPerson && user) {
            const res = await this.email
              .sendDegradedAlertEmail({
                to: trustedPerson.email,
                trustedPersonName: trustedPerson.name,
                requesterName: user.name,
                reasons,
              })
              .catch(() => ({ delivered: false }));
            if (res.delivered) {
              settings.lastDegradedNotifiedAt = new Date();
              trustedPersonNotified = true;
            }
          }
        }
      }
    }

    await this.settings.save(settings);
    return {
      ...(await this.status(userId)),
      trustedPersonNotified,
    };
  }

  async coverage(userId: string) {
    const [settings, trustedPerson, user] = await Promise.all([
      this.ensureForUser(userId),
      this.trustedPersons.findOne({ where: { userId } }),
      this.users.findOne({ where: { id: userId } }),
    ]);
    let percent = 0;
    if (settings.pornBlocking) percent += 40;
    if (settings.appBlocking) percent += 40;
    if (settings.protectionLevel === 'high') percent += 20;
    else if (settings.protectionLevel === 'medium') percent += 10;
    return {
      coveragePercent: Math.min(percent, 100),
      pornBlocking: settings.pornBlocking,
      appBlocking: settings.appBlocking,
      protectionLevel: settings.protectionLevel,
      blockedCategories: settings.blockedCategories,
      vpnConnected: settings.vpnConnected,
      protectionActive: settings.protectionActive,
      activatedAt: settings.activatedAt,
      policyVersion: settings.policyVersion,
      notifyOnDegraded: settings.notifyOnDegraded,
      lastHealthStatus: settings.lastHealthStatus,
      lastHealthReasons: settings.lastHealthReasons ?? [],
      lastHealthReportedAt: settings.lastHealthReportedAt,
      safeSearchEnabled: settings.safeSearchEnabled ?? false,
      trustedPersonVerified: trustedPerson?.verified === true,
      consentAccepted: user?.privacyConsentAcceptedAt != null,
      lastSync: settings.lastSync,
    };
  }

  async setSafeSearch(userId: string, enabled: boolean, grantId?: string, deviceId?: string) {
    const settings = await this.ensureForUser(userId);
    if (settings.safeSearchEnabled && !enabled) {
      if (grantId) {
        await this.grants.consumeGrant({
          userId,
          grantId,
          expectedActions: ['weaken_settings'],
          expectedTarget: 'safe_search',
          deviceId: deviceId ?? null,
        });
      } else {
        await this.audit.log({
          userId,
          deviceId: deviceId ?? null,
          action: 'disable_safe_search',
          outcome: 'blocked',
          context: { reason: 'trusted_person_approval_required' },
        });
        throw new ForbiddenException(
          'Trusted-person approval is required to turn off SafeSearch enforcement.',
        );
      }
    }
    settings.safeSearchEnabled = enabled;
    settings.policyVersion = (settings.policyVersion ?? 1) + 1;
    settings.lastSync = new Date();
    await this.settings.save(settings);
    await this.audit.log({
      userId,
      deviceId: deviceId ?? null,
      action: 'set_safe_search',
      outcome: 'success',
      context: { enabled },
    });
    return this.status(userId);
  }

  async reportFalsePositive(userId: string, rawDomain: string, reason?: string) {
    const cleaned = normalizeDomainInput(rawDomain);
    if (!cleaned) {
      throw new BadRequestException('Enter a valid domain name (e.g. example.com)');
    }
    const [settings, rows] = await Promise.all([
      this.ensureForUser(userId),
      this.domainRepo.find({ where: { isActive: true } }),
    ]);
    const suffixes = new Set(domainSuffixes(cleaned));
    const categories = new Set((settings.blockedCategories ?? []).map((category) => category.trim().toLowerCase()));
    const includeNsfw = !categories.size || categories.has('adult') || categories.has('explicit');
    const source = this.hagezi.read().domains;
    const currentlyListed = (includeNsfw && [...suffixes].some((domain) => source.has(domain)))
      || groupBlockedDomains(rows, new Set(), categories)
        .some((group) => group.domains.some((domain) => suffixes.has(domain)));
    const report = await this.falsePositiveRepo.save(
      this.falsePositiveRepo.create({
        userId,
        domain: cleaned,
        reason: reason?.trim().slice(0, 300) || null,
        status: 'pending',
      }),
    );
    await this.audit.log({
      userId,
      action: 'report_false_positive_domain',
      outcome: 'success',
      context: { currentlyListed },
    });
    return {
      id: report.id,
      domain: report.domain,
      status: report.status,
      currentlyListed,
      message: 'Report submitted for review. Active filter rules remain enforced until reviewed or approved by your trusted person.',
    };
  }

  async domains() {
    const rows = await this.domainRepo.find({ where: { isActive: true } });
    return groupBlockedDomains(rows, this.hagezi.read().domains);
  }

  async signedDomainManifest(userId: string) {
    const [settings, rows] = await Promise.all([
      this.ensureForUser(userId),
      this.domainRepo.find({ where: { isActive: true } }),
    ]);

    const allowedCats = new Set((settings.blockedCategories ?? []).map((c) => c.trim().toLowerCase()));
    const source = this.hagezi.read();
    const categories = groupBlockedDomains(rows, source.domains, allowedCats);
    const domains = Array.from(new Set(categories.flatMap((group) => group.domains))).sort();
    const version = 3;
    const generatedAt = new Date().toISOString();
    const canonical = `${version}|${generatedAt}|${domains.join(',')}`;
    const signature = this.signing.hasSigningKey()
      ? this.signing.signCanonicalPayload(canonical)
      : '';

    return {
      version,
      algorithm: 'SHA256withECDSA',
      generatedAt,
      sourceModifiedAt: source.modifiedAt,
      sourceRevision: source.revision,
      sourceUpdateDue: source.updateDue,
      syncIntervalHours: this.hagezi.intervalHours,
      count: domains.length,
      safeSearchEnabled: settings.safeSearchEnabled ?? false,
      domains,
      categories,
      signature,
    };
  }

  async findBlockedDomainByName(domain: string) {
    return this.domainRepo.findOne({ where: { domain: domain.toLowerCase() } });
  }
}
