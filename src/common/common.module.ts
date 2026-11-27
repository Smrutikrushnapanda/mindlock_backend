import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccessGrant } from '../entities/access-grant.entity';
import { AuditEvent } from '../entities/audit-event.entity';
import { AccessGrantsService } from './access-grants.service';
import { AuditService } from './audit.service';
import { OtpSecurityService } from './otp-security.service';
import { PolicySigningService } from './policy-signing.service';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditEvent, AccessGrant])],
  providers: [OtpSecurityService, AuditService, PolicySigningService, AccessGrantsService],
  exports: [OtpSecurityService, AuditService, PolicySigningService, AccessGrantsService],
})
export class CommonModule {}
