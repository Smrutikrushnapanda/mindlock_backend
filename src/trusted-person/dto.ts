import { IsEmail, IsIn, IsOptional, IsString, Matches, MinLength } from 'class-validator';

export const RELATIONSHIPS = ['parent', 'partner', 'friend', 'mentor', 'other'] as const;

export class InviteTrustedPersonDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsEmail()
  email: string;

  @IsOptional()
  @IsIn(RELATIONSHIPS)
  relationship?: string;

  @IsOptional()
  @IsString()
  deviceId?: string;
}

export class UpdateTrustedPersonDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsIn(RELATIONSHIPS)
  relationship?: string;
}

export class VerifyTrustedPersonOtpDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit number' })
  code: string;

  @IsOptional()
  @IsString()
  deviceId?: string;
}

export class ResendTrustedPersonOtpDto {
  @IsOptional()
  @IsString()
  deviceId?: string;
}

export class RequestReplacementDto {
  @IsOptional()
  @IsString()
  deviceId?: string;
}

export class CompleteReplacementDto extends InviteTrustedPersonDto {
  @IsString()
  replacementToken: string;
}
