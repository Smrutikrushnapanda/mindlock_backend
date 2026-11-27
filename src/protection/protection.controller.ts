import { Body, Controller, Get, Header, Headers, Patch, Post, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthUser, CurrentUser } from '../auth/current-user.decorator';
import {
  ActivateProtectionDto,
  AppBlockingDto,
  DegradedAlertsDto,
  HealthReportDto,
  PornBlockingDto,
  ReportDomainDto,
  SafeSearchDto,
  VpnStatusDto,
} from './dto';
import { ProtectionService } from './protection.service';
import { HAGEZI_DIRECTORY } from './hagezi-list';
import { HageziSyncService } from './hagezi-sync.service';

const gzipJson = promisify(gzip);

@Controller('protection')
@UseGuards(JwtAuthGuard)
export class ProtectionController {
  constructor(private readonly protection: ProtectionService, private readonly hagezi: HageziSyncService) {}

  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    return this.protection.status(user.id);
  }

  @Post('activate')
  activate(@CurrentUser() user: AuthUser, @Body() dto: ActivateProtectionDto) {
    return this.protection.activate(user.id, dto);
  }

  @Patch('porn-blocking')
  setPornBlocking(
    @CurrentUser() user: AuthUser,
    @Body() dto: PornBlockingDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.protection.setPornBlocking(user.id, dto.enabled, dto.grantId, deviceId);
  }

  @Patch('app-blocking')
  setAppBlocking(
    @CurrentUser() user: AuthUser,
    @Body() dto: AppBlockingDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.protection.setAppBlocking(user.id, dto.enabled, dto.grantId, deviceId);
  }

  @Patch('vpn-status')
  setVpnConnected(@CurrentUser() user: AuthUser, @Body() dto: VpnStatusDto) {
    return this.protection.setVpnConnected(user.id, dto.connected);
  }

  @Patch('degraded-alerts')
  setDegradedAlerts(@CurrentUser() user: AuthUser, @Body() dto: DegradedAlertsDto) {
    return this.protection.setDegradedAlerts(user.id, dto.enabled);
  }

  @Post('health-report')
  reportHealth(
    @CurrentUser() user: AuthUser,
    @Body() dto: HealthReportDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.protection.reportHealth(user.id, dto, dto.deviceId ?? deviceId ?? null);
  }

  @Get('coverage')
  coverage(@CurrentUser() user: AuthUser) {
    return this.protection.coverage(user.id);
  }

  @Get('domains')
  domains() {
    return this.protection.domains();
  }

  @Get('domains/manifest')
  @Header('Cache-Control', 'private, no-store')
  async domainsManifest(@CurrentUser() user: AuthUser, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const manifest = await this.protection.signedDomainManifest(user.id);
    response.vary('Accept-Encoding');
    if (!request.acceptsEncodings('gzip')) return manifest;
    response.setHeader('Content-Encoding', 'gzip');
    return new StreamableFile(await gzipJson(JSON.stringify(manifest)), { type: 'application/json' });
  }

  @Get('domains/source')
  domainsSource() {
    return new StreamableFile(this.hagezi.source(), {
      type: 'application/gzip',
      disposition: 'attachment; filename="hagezi-nsfw-onlydomains.txt.gz"',
    });
  }

  @Get('domains/source/license')
  domainsSourceLicense() {
    return new StreamableFile(createReadStream(join(HAGEZI_DIRECTORY, 'GPL-3.0.txt')), { type: 'text/plain; charset=utf-8' });
  }

  @Patch('safe-search')
  setSafeSearch(
    @CurrentUser() user: AuthUser,
    @Body() dto: SafeSearchDto,
    @Headers('x-device-id') deviceId?: string,
  ) {
    return this.protection.setSafeSearch(user.id, dto.enabled, dto.grantId, deviceId);
  }

  @Post('report-domain')
  reportDomain(@CurrentUser() user: AuthUser, @Body() dto: ReportDomainDto) {
    return this.protection.reportFalsePositive(user.id, dto.domain, dto.reason);
  }
}
