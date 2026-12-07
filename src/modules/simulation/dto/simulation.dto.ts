import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { BoilerStatus } from '../../../common/constants/enums';
import { toNumber, toOptionalBoolean } from '../../../common/dto/transforms';

/**
 * QO'LDA BOSHQARILADIGAN KOTYOLNI O'ZGARTIRISH.
 *
 * Ikki yo'l (birga yuborilsa — `preset` ustun turadi):
 *   • `preset` — holat tugmasi: graduslar shu holatga mos tabiiy qiymatdan
 *     tanlanadi («Aloqa yo'q» — faqat aloqani uzadi, graduslar qoladi);
 *   • `outletC` / `inletC` / `connected` — aniq qiymat.
 *
 * ⚠️ Oraliq — DS18B20 (-55…125 °C), haqiqiy plata ingest'i bilan AYNI:
 * sun'iy plata haqiqiysi yubora olmaydigan sonni yubormasin.
 */
export class UpdateSimulationDto {
  @ApiPropertyOptional({ enum: BoilerStatus, example: BoilerStatus.MEDIUM })
  @IsEnum(BoilerStatus)
  @IsOptional()
  preset?: BoilerStatus;

  @ApiPropertyOptional({ description: 'Chiqish harorati, °C', example: 64.5 })
  @Transform(toNumber)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-55)
  @Max(125)
  @IsOptional()
  outletC?: number;

  @ApiPropertyOptional({ description: 'Kirish harorati, °C', example: 52 })
  @Transform(toNumber)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-55)
  @Max(125)
  @IsOptional()
  inletC?: number;

  @ApiPropertyOptional({ description: 'Aloqa bor', example: true })
  @Transform(toOptionalBoolean)
  @IsBoolean()
  @IsOptional()
  connected?: boolean;
}
