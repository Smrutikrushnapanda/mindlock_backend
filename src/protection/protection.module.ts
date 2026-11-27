import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BlockedDomain } from '../entities/blocked-domain.entity';
import { FalsePositiveReport } from '../entities/false-positive-report.entity';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { RecoveryRequest } from '../entities/recovery-request.entity';
import { TrustedPerson } from '../entities/trusted-person.entity';
import { User } from '../entities/user.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProtectionController } from './protection.controller';
import { HageziSyncService } from './hagezi-sync.service';
import { ProtectionService } from './protection.service';
import { RecoveryController } from './recovery.controller';
import { RecoveryService } from './recovery.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProtectionSettings,
      BlockedDomain,
      FalsePositiveReport,
      RecoveryRequest,
      TrustedPerson,
      User,
    ]),
    NotificationsModule,
  ],
  controllers: [ProtectionController, RecoveryController],
  providers: [ProtectionService, RecoveryService, HageziSyncService],
  exports: [ProtectionService, RecoveryService],
})
export class ProtectionModule {}
