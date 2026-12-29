import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { trim } from '../../../common/dto/transforms';

/**
 * ⚠️ `/` bilan boshlanmaydi: Telegram uni BUYRUQ deb biladi va bunday kodni
 * hech kim kirita olmasdi. Bo'shliq ham yo'q — telefonda ko'rinmay xato
 * kiritiladi.
 */
export class SetAccessCodeDto {
  @ApiProperty({ example: 'andijon-2026' })
  @Transform(trim)
  @IsString()
  @Length(6, 64, { message: 'Kirish kodi 6–64 belgi bo‘lishi kerak' })
  @Matches(/^[^\s/]\S*$/, {
    message: 'Kirish kodida bo‘shliq bo‘lmasin va u «/» bilan boshlanmasin',
  })
  code!: string;
}

/** Telegram `user_id` — musbat butun son (matn ko'rinishida). */
const USER_ID = /^[1-9]\d{0,17}$/;
const USER_ID_MESSAGE = 'Telegram ID faqat raqamlardan iborat (@username emas)';

export class AddBotUserDto {
  @ApiProperty({ example: '123456789' })
  @Transform(trim)
  @Matches(USER_ID, { message: USER_ID_MESSAGE })
  userId!: string;

  @ApiPropertyOptional({ example: 'Ali Valiyev' })
  @Transform(trim)
  @IsString()
  @MaxLength(128)
  @IsOptional()
  label?: string;
}

export class BotUserParamDto {
  @Matches(USER_ID, { message: USER_ID_MESSAGE })
  userId!: string;
}
