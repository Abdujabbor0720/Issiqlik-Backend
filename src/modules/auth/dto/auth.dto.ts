import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IsSafePassword } from '../../../common/decorators/safe-password.decorator';
import { trim } from '../../../common/dto/transforms';

export class LoginDto {
  // ⚠️ Misol HAQIQIY login bo'lmasligi kerak — Swagger ommaviy ko'rinadi.
  @ApiProperty({ example: 'masul.asaka' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Login kiritilmagan' })
  @MaxLength(64)
  login!: string;

  /*
   * ⚠️ Swagger misoli HAQIQIY parol bo'lmasligi kerak: u ommaviy
   *    repozitoriyada ham, /docs sahifasida ham ko'rinadi.
   */
  @ApiProperty({ example: '••••••••' })
  @IsString()
  @IsNotEmpty({ message: 'Parol kiritilmagan' })
  @MaxLength(128)
  password!: string;
}

export class RefreshDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Refresh token yuborilmagan' })
  refreshToken!: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty({ message: 'Joriy parol kiritilmagan' })
  currentPassword!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @IsSafePassword()
  newPassword!: string;
}

export class AuthTokensDto {
  @ApiProperty()
  accessToken!: string;

  @ApiProperty()
  refreshToken!: string;

  @ApiPropertyOptional({ description: 'Access token muddati, soniya' })
  expiresIn!: number;
}
