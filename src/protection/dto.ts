import { IsArray, IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class PornBlockingDto {
  @IsBoolean()
  enabled: boolean;

  @IsOptional()
  @IsString()
  grantId?: string;
}

export class AppBlockingDto {
  @IsBoolean()
  enabled: boolean;

  @IsOptional()
  @IsString()
  grantId?: string;
}

export class VpnStatusDto {
  @IsBoolean()
  connected: boolean;
}

export class ActivateProtectionDto {
  @IsOptional()
  @IsBoolean()
  appBlocking?: boolean;

  @IsOptional()
  @IsBoolean()
  pornBlocking?: boolean;
}

export class DegradedAlertsDto {
  @IsBoolean()
  enabled: boolean;
}

export class HealthReportDto {
  @IsIn(['active', 'degraded', 'inactive'])
  overallStatus: 'active' | 'degraded' | 'inactive';

  @IsBoolean()
  vpnActive: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  degradedReasons?: string[];

  @IsOptional()
  @IsString()
  deviceId?: string;
}

export class SafeSearchDto {
  @IsBoolean()
  enabled: boolean;

  @IsOptional()
  @IsString()
  grantId?: string;
}

export class ReportDomainDto {
  @IsString()
  domain: string;

  @IsOptional()
  @IsString()
  reason?: string;
}
