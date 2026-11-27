import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

export const UNLOCK_ACTIONS = [
  'temp_app_access',
  'temp_adult_filter',
  'allow_domain_exception',
  'disable_adult_filter',
  'stop_vpn',
  'disable_app_blocking',
  'remove_protection',
  'weaken_rule',
  'delete_rule',
  'weaken_settings',
] as const;

export class CreateUnlockRequestDto {
  @IsString()
  @MinLength(3)
  reason: string;

  @IsOptional()
  @IsString()
  customMessage?: string;

  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(240)
  durationMin: number;

  @IsOptional()
  @IsIn(UNLOCK_ACTIONS)
  action?: (typeof UNLOCK_ACTIONS)[number];

  @IsOptional()
  @IsString()
  target?: string;

  @IsOptional()
  @IsObject()
  proposedChange?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  deviceId?: string;
}

export class VerifyOtpDto {
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;

  @IsOptional()
  @IsString()
  deviceId?: string;
}
