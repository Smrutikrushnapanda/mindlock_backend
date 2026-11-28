import { Body, Controller, Get, Patch, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import { AcceptConsentDto, UpdateMeDto } from './dto';
import { UsersService } from './users.service';

@Controller(['users', 'user'])
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.users.findMe(user.id);
  }

  @Patch('me')
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto) {
    return this.users.updateMe(user.id, dto);
  }

  @Post('consent')
  acceptConsent(@CurrentUser() user: AuthUser, @Body() dto: AcceptConsentDto) {
    return this.users.acceptConsent(user.id, dto);
  }
}
