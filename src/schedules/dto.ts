import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';

export const WEEK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export const SCHEDULE_MODES = ['recurring', 'duration', 'until_date'] as const;
export const RULE_TYPES = ['block', 'allow'] as const;
export const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export class CreateScheduleDto {
  @IsString()
  @MinLength(1)
  name: string;

  @IsOptional()
  @IsIn(SCHEDULE_MODES)
  mode?: 'recurring' | 'duration' | 'until_date';

  @IsOptional()
  @IsIn(RULE_TYPES)
  ruleType?: 'block' | 'allow';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  targetPackages?: string[];

  @IsOptional()
  @IsArray()
  @IsIn(WEEK_DAYS, { each: true })
  days?: string[];

  @IsOptional()
  @IsString()
  @Matches(TIME_REGEX, { message: 'startTime must be in HH:MM format' })
  startTime?: string;

  @IsOptional()
  @IsString()
  @Matches(TIME_REGEX, { message: 'endTime must be in HH:MM format' })
  endTime?: string;

  @IsOptional()
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  @IsInt()
  @Min(1)
  @Max(525600)
  durationMinutes?: number;

  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @IsOptional()
  @IsISO8601()
  endsAt?: string;

  @IsOptional()
  @IsString()
  timezone?: string;

  @IsOptional()
  @IsBoolean()
  blockPorn?: boolean;

  @IsOptional()
  @IsBoolean()
  blockApps?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  grantId?: string;
}

export class UpdateScheduleDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsIn(SCHEDULE_MODES)
  mode?: 'recurring' | 'duration' | 'until_date';

  @IsOptional()
  @IsIn(RULE_TYPES)
  ruleType?: 'block' | 'allow';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  targetPackages?: string[];

  @IsOptional()
  @IsArray()
  @IsIn(WEEK_DAYS, { each: true })
  days?: string[];

  @IsOptional()
  @IsString()
  @Matches(TIME_REGEX, { message: 'startTime must be in HH:MM format' })
  startTime?: string;

  @IsOptional()
  @IsString()
  @Matches(TIME_REGEX, { message: 'endTime must be in HH:MM format' })
  endTime?: string;

  @IsOptional()
  @Transform(({ value }) => (value !== undefined ? Number(value) : undefined))
  @IsInt()
  @Min(1)
  @Max(525600)
  durationMinutes?: number;

  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @IsOptional()
  @IsISO8601()
  endsAt?: string;

  @IsOptional()
  @IsString()
  timezone?: string;

  @IsOptional()
  @IsBoolean()
  blockPorn?: boolean;

  @IsOptional()
  @IsBoolean()
  blockApps?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  grantId?: string;
}
