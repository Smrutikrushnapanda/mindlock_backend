import { Body, Controller, Get, Headers, Ip, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import {
  CompleteReplacementDto,
  InviteTrustedPersonDto,
  RequestReplacementDto,
  ResendTrustedPersonOtpDto,
  UpdateTrustedPersonDto,
  VerifyTrustedPersonOtpDto,
} from './dto';
import { TrustedPersonService } from './trusted-person.service';

@Controller('trusted-person')
@UseGuards(JwtAuthGuard)
export class TrustedPersonController {
  constructor(private readonly persons: TrustedPersonService) {}

  @Post('invite')
  invite(
    @CurrentUser() user: AuthUser,
    @Body() dto: InviteTrustedPersonDto,
    @Headers('x-device-id') headerDeviceId?: string,
    @Ip() ip?: string,
  ) {
    return this.persons.invite(user.id, dto, {
      deviceId: dto.deviceId ?? headerDeviceId ?? null,
      ip: ip ?? 'unknown',
    });
  }

  @Post('resend-otp')
  resendOtp(
    @CurrentUser() user: AuthUser,
    @Body() dto: ResendTrustedPersonOtpDto,
    @Headers('x-device-id') headerDeviceId?: string,
    @Ip() ip?: string,
  ) {
    return this.persons.resendInviteOtp(user.id, {
      deviceId: dto.deviceId ?? headerDeviceId ?? null,
      ip: ip ?? 'unknown',
    });
  }

  @Get()
  findForUser(@CurrentUser() user: AuthUser) {
    return this.persons.findForUser(user.id);
  }

  @Patch()
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateTrustedPersonDto) {
    return this.persons.update(user.id, dto);
  }

  @Post('verify-otp')
  verifyOtp(
    @CurrentUser() user: AuthUser,
    @Body() dto: VerifyTrustedPersonOtpDto,
    @Headers('x-device-id') headerDeviceId?: string,
    @Ip() ip?: string,
  ) {
    return this.persons.verifyOtp(user.id, dto, {
      deviceId: dto.deviceId ?? headerDeviceId ?? null,
      ip: ip ?? 'unknown',
    });
  }

  @Post('replacement/request')
  requestReplacement(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestReplacementDto,
    @Headers('x-device-id') headerDeviceId?: string,
    @Ip() ip?: string,
  ) {
    return this.persons.requestReplacement(user.id, {
      deviceId: dto?.deviceId ?? headerDeviceId ?? null,
      ip: ip ?? 'unknown',
    });
  }

  @Post('replacement/verify')
  verifyReplacement(
    @CurrentUser() user: AuthUser,
    @Body() dto: VerifyTrustedPersonOtpDto,
    @Headers('x-device-id') headerDeviceId?: string,
    @Ip() ip?: string,
  ) {
    return this.persons.verifyReplacement(user.id, dto, {
      deviceId: dto.deviceId ?? headerDeviceId ?? null,
      ip: ip ?? 'unknown',
    });
  }

  @Post('replacement/complete')
  completeReplacement(
    @CurrentUser() user: AuthUser,
    @Body() dto: CompleteReplacementDto,
    @Headers('x-device-id') headerDeviceId?: string,
    @Ip() ip?: string,
  ) {
    return this.persons.completeReplacement(user.id, dto, {
      deviceId: dto.deviceId ?? headerDeviceId ?? null,
      ip: ip ?? 'unknown',
    });
  }
}
