import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { CreateScheduleDto, UpdateScheduleDto } from './dto';
import { SchedulesService } from './schedules.service';

@Controller('schedules')
@UseGuards(JwtAuthGuard)
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser) {
    return this.schedules.findAll(user.id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateScheduleDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.schedules.create(user.id, dto, deviceId);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateScheduleDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.schedules.update(user.id, id, dto, deviceId);
  }

  @Patch(':id/toggle')
  toggle(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body?: { grantId?: string },
    @Query('grantId') queryGrantId?: string,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.schedules.toggle(user.id, id, body?.grantId ?? queryGrantId, deviceId);
  }

  @Delete(':id')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query('grantId') grantId?: string,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.schedules.remove(user.id, id, grantId, deviceId);
  }
}
