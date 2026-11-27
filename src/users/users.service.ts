import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../common/audit.service';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { User } from '../entities/user.entity';
import { AcceptConsentDto, UpdateMeDto } from './dto';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(ProtectionSettings)
    private readonly protectionSettings: Repository<ProtectionSettings>,
    private readonly audit: AuditService,
  ) {}

  async findMe(userId: string) {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');
    const { passwordHash, pinHash, ...safe } = user;
    void passwordHash;
    void pinHash;
    return {
      ...safe,
      hasPin: !!user.pinHash,
    };
  }

  async updateMe(userId: string, dto: UpdateMeDto) {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');
    Object.assign(user, dto);
    await this.users.save(user);
    return this.findMe(userId);
  }

  async acceptConsent(userId: string, dto: AcceptConsentDto) {
    if (!dto.accepted) {
      throw new BadRequestException('Privacy disclosures must be accepted before activating protection');
    }
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    user.privacyConsentAcceptedAt = new Date();
    user.privacyConsentVersion = dto.version;
    await this.users.save(user);

    let settings = await this.protectionSettings.findOne({ where: { userId } });
    if (!settings) {
      settings = this.protectionSettings.create({
        userId,
        pornBlocking: dto.pornBlocking ?? false,
        appBlocking: dto.appBlocking ?? true,
        protectionLevel: 'high',
        blockedCategories: ['adult', 'dating', 'gambling', 'drugs', 'explicit'],
        vpnConnected: false,
        protectionActive: false,
      });
      await this.protectionSettings.save(settings);
    } else if (!settings.protectionActive) {
      if (dto.appBlocking !== undefined) settings.appBlocking = dto.appBlocking;
      if (dto.pornBlocking !== undefined) settings.pornBlocking = dto.pornBlocking;
      settings.lastSync = new Date();
      await this.protectionSettings.save(settings);
    }

    await this.audit.log({
      userId,
      action: 'privacy_consent_accepted',
      outcome: 'success',
      context: { version: dto.version },
    });

    return this.findMe(userId);
  }
}
