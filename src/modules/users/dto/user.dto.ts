import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { UserRole } from '../../../common/constants/enums';
import { PaginationDto } from '../../../common/dto/pagination.dto';
import {
  toNullable,
  toOptionalBoolean,
  trim,
  trimLower,
} from '../../../common/dto/transforms';

export class CreateUserDto {
  @ApiProperty({ example: 'masul.asaka' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Login kiritilmagan' })
  @MinLength(3, { message: 'Login kamida 3 belgi bo‘lishi kerak' })
  @MaxLength(64)
  login!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8, { message: 'Parol kamida 8 belgi bo‘lishi kerak' })
  @MaxLength(128)
  password!: string;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'F.I.Sh kiritilmagan' })
  @MaxLength(160)
  fullName!: string;

  @ApiProperty({ enum: UserRole })
  @IsEnum(UserRole, { message: 'Rol noto‘g‘ri' })
  role!: UserRole;

  @ApiPropertyOptional({ description: 'Operator uchun — biriktirilgan tuman' })
  @IsUUID('4')
  @IsOptional()
  districtId?: string;

  @ApiPropertyOptional({
    description:
      'Tashkilot mas‘uli (`agency_officer`) uchun — biriktirilgan tashkilot/boshqarma',
  })
  @IsUUID('4')
  @IsOptional()
  agencyId?: string;

  @ApiPropertyOptional()
  @Transform(trimLower)
  @IsEmail({}, { message: 'Email formati noto‘g‘ri' })
  @IsOptional()
  email?: string;

  @ApiPropertyOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(32)
  @IsOptional()
  phone?: string;

  @ApiPropertyOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  @IsOptional()
  position?: string;

  /*
   * ⚠️ TELEGRAM — IXTIYORIY. Bo'sh bo'lsa bot raqam bo'yicha ULAMAYDI
   * (xizmat telefoniga solishtirilmaydi); xato shakl serverda
   * normallashtirishda rad etiladi (`readTelegramIdentity`).
   */
  @ApiPropertyOptional({
    example: '+998 90 123 45 67',
    description: 'Xodimning Telegram’dagi raqami (ixtiyoriy)',
  })
  @Transform(toNullable)
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(32)
  @IsOptional()
  telegramPhone?: string | null;

  @ApiPropertyOptional({
    example: '@ali_valiyev',
    description: 'Telegram username (ixtiyoriy)',
  })
  @Transform(toNullable)
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @MaxLength(64)
  @IsOptional()
  telegramUsername?: string | null;
}

/**
 * ⚠️ `password` yangilashda ALOHIDA endpoint orqali: `PartialType` ichida
 * qolsa, foydalanuvchini tahrirlash formasi tasodifan parolni ham
 * yuborib yuborardi (bo'sh satr bilan ham).
 */
export class UpdateUserDto extends PartialType(CreateUserDto) {
  @ApiPropertyOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  password?: never;
}

export class ResetPasswordDto {
  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8, { message: 'Parol kamida 8 belgi bo‘lishi kerak' })
  @MaxLength(128)
  newPassword!: string;
}

export class UserQueryDto extends PaginationDto {
  @ApiPropertyOptional({ enum: UserRole })
  @IsEnum(UserRole)
  @IsOptional()
  role?: UserRole;

  @ApiPropertyOptional()
  @IsUUID('4')
  @IsOptional()
  agencyId?: string;

  @ApiPropertyOptional()
  @IsUUID('4')
  @IsOptional()
  districtId?: string;

  @ApiPropertyOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}
