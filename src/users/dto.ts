import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateMeDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  name?: string;
}

export class AcceptConsentDto {
  @IsBoolean()
  accepted: boolean;

  @IsString()
  @MinLength(1)
  version: string;

  @IsOptional()
  @IsBoolean()
  appBlocking?: boolean;

  @IsOptional()
  @IsBoolean()
  pornBlocking?: boolean;
}
