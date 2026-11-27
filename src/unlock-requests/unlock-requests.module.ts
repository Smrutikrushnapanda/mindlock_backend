import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BlockedApp } from '../entities/blocked-app.entity';
import { Otp } from '../entities/otp.entity';
import { ProtectionSettings } from '../entities/protection-settings.entity';
import { Schedule } from '../entities/schedule.entity';
import { TrustedPerson } from '../entities/trusted-person.entity';
import { UnlockRequest } from '../entities/unlock-request.entity';
import { User } from '../entities/user.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { AccessGrantsController } from './access-grants.controller';
import { UnlockRequestsController } from './unlock-requests.controller';
import { UnlockRequestsService } from './unlock-requests.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      UnlockRequest,
      Otp,
      TrustedPerson,
      User,
      ProtectionSettings,
      Schedule,
      BlockedApp,
    ]),
    NotificationsModule,
  ],
  controllers: [UnlockRequestsController, AccessGrantsController],
  providers: [UnlockRequestsService],
})
export class UnlockRequestsModule {}
