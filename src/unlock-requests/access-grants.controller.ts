import { Controller, Get, Headers, Param, Post, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AccessGrantsService } from '../common/access-grants.service';

@Controller('access-grants')
@UseGuards(JwtAuthGuard)
export class AccessGrantsController {
  constructor(private readonly grants: AccessGrantsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.grants.listForUser(user.id);
  }

  @Get('active')
  active(@CurrentUser() user: AuthUser) {
    return this.grants.listActiveTemporaryForUser(user.id);
  }

  @Post(':id/revoke')
  revoke(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.grants.revoke(user.id, id, deviceId ?? null);
  }
}
