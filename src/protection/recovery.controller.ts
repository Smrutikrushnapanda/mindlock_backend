import { Controller, Get, Headers, Post, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RecoveryService } from './recovery.service';

@Controller('recovery')
@UseGuards(JwtAuthGuard)
export class RecoveryController {
  constructor(private readonly recovery: RecoveryService) {}

  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    return this.recovery.status(user.id);
  }

  @Post('initiate')
  initiate(@CurrentUser() user: AuthUser, @Headers('x-device-id') deviceId?: string) {
    return this.recovery.initiate(user.id, deviceId ?? null);
  }

  @Post('cancel')
  cancel(@CurrentUser() user: AuthUser, @Headers('x-device-id') deviceId?: string) {
    return this.recovery.cancel(user.id, deviceId ?? null);
  }

  @Post('complete')
  complete(@CurrentUser() user: AuthUser, @Headers('x-device-id') deviceId?: string) {
    return this.recovery.complete(user.id, deviceId ?? null);
  }
}
