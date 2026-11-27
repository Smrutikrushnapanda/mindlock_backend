import { Body, Controller, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { BlockedAppsService } from './blocked-apps.service';
import { BulkUpdateAppsDto } from './dto';

@Controller('blocked-apps')
@UseGuards(JwtAuthGuard)
export class BlockedAppsController {
  constructor(private readonly apps: BlockedAppsService) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser) {
    return this.apps.findAll(user.id);
  }

  @Get('catalog')
  catalog() {
    return this.apps.catalog();
  }

  @Post('bulk-update')
  bulkUpdate(
    @CurrentUser() user: AuthUser,
    @Body() dto: BulkUpdateAppsDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.apps.bulkUpdate(user.id, dto, deviceId);
  }

  @Patch(':id/toggle')
  toggle(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body?: { grantId?: string },
    @Query('grantId') queryGrantId?: string,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.apps.toggle(user.id, id, body?.grantId ?? queryGrantId, deviceId);
  }
}
