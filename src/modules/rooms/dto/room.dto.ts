import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { DeviceType } from '../../../common/constants/enums';
import {
  PaginationDto,
  type PaginationMeta,
} from '../../../common/dto/pagination.dto';
import { toBoolean, toNumber, trim } from '../../../common/dto/transforms';
import type { RoomCondition } from '../../../helpers/room-reading.helper';

/**
 * XONANI TAHRIRLASH.
 *
 * ⚠️ `sensorKey` BU YERDA YO'Q va bu ataylab: kalit — datchikning
 * jismoniy manzili. Uni kabinetdan o'zgartirish mumkin bo'lsa, xona
 * boshqa datchikka «ko'chib», tarixi esa eski datchikniki bo'lib
 * qolardi — grafikda bitta chiziq ikki xil xonani ko'rsatardi.
 */
export class UpdateRoomDto {
  @ApiPropertyOptional({ example: '1-sinf' })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Xona nomi bo‘sh bo‘lmasligi kerak' })
  @MaxLength(120)
  @IsOptional()
  name?: string;

  @ApiPropertyOptional({ example: '2-qavat, chap tomon' })
  @Transform(trim)
  @IsString()
  @MaxLength(400)
  @IsOptional()
  note?: string;

  @ApiPropertyOptional({ example: 1 })
  @Transform(toNumber)
  @IsInt()
  @Min(0)
  @Max(10_000)
  @IsOptional()
  sortOrder?: number;

  /**
   * `false` — xona ko'rinadi, lekin o'rtachaga va ogohlantirishga
   * KIRMAYDI (qozonxona xonasi, ta'mirdagi xona).
   */
  @ApiPropertyOptional({ example: true })
  @Transform(toBoolean)
  @IsBoolean()
  @IsOptional()
  isMonitored?: boolean;
}

export class RoomHistoryQueryDto {
  /**
   * ⚠️ Yuqori chegara 31 kun: tarix 10 daqiqada bitta, ya'ni 10 xona
   * × 31 kun ≈ 45 000 nuqta. Undan ko'pi brauzerda grafikni qotirib
   * qo'yardi va baribir ekranga sig'masdi.
   */
  @ApiPropertyOptional({ example: 24, description: 'Necha soatlik, 1…744' })
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(744)
  @IsOptional()
  hours?: number;
}

export class RoomSummaryQueryDto {
  @ApiPropertyOptional({ description: 'Tuman bo‘yicha cheklash' })
  @IsUUID('4')
  @IsOptional()
  districtId?: string;
}

/**
 * RO'YXATDAGI QATOR HOLATI — har qator AYNAN BITTASIDA.
 *
 * `unbound` — xona moduli bor, lekin hech qaysi binoga biriktirilmagan;
 * `stale`   — biriktirilgan, dolzarb o'lchov yo'q (aloqa uzilgan yoki hali
 *             birinchi signal kelmagan);
 * `off`     — nazoratdan chiqarilgan xona.
 */
export const ROOM_LIST_STATES = [
  'cold',
  'cool',
  'normal',
  'stale',
  'off',
  'unbound',
] as const;
export type RoomListState = (typeof ROOM_LIST_STATES)[number];

/** «Xona harorati» bo'limi ro'yxati. */
export class RoomListQueryDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Tuman bo‘yicha cheklash' })
  @IsUUID('4')
  @IsOptional()
  districtId?: string;

  @ApiPropertyOptional({ enum: ROOM_LIST_STATES })
  @IsIn(ROOM_LIST_STATES)
  @IsOptional()
  state?: RoomListState;
}

/** XONAGA O'RNATILGAN MODULNI BIRIKTIRISH: qaysi bino, qaysi xona. */
export class BindRoomModuleDto {
  @ApiProperty({ description: 'Bino — uning qozonxonasi (kotyol)' })
  @IsUUID('4', { message: 'Binoni tanlang' })
  boilerId!: string;

  @ApiProperty({ example: '5-sinf' })
  @Transform(trim)
  @IsString({ message: 'Xona nomini kiriting' })
  @MinLength(1, { message: 'Xona nomini kiriting' })
  @MaxLength(120)
  roomName!: string;

  /** Berilmasa — tegilmaydi, bo'sh satr — tozalanadi. */
  @ApiPropertyOptional({ example: '2-qavat, chap tomon' })
  @Transform(trim)
  @IsString()
  @MaxLength(400)
  @IsOptional()
  note?: string;
}

/**
 * «XONA HARORATI» RO'YXATINING QATORI: xona, uning moduli yoki ikkalasi.
 * Biriktirilmagan modulda `roomId` va `boiler` — `null`; xonasi bor, moduli
 * olib qo'yilgan qatorda `module` — `null`.
 */
export interface RoomListRow {
  /** Ro'yxat kaliti: xona yoki (xonasiz bo'lsa) modul identifikatori. */
  key: string;
  state: RoomListState;
  roomId: string | null;
  name: string | null;
  note: string | null;
  isAutoCreated: boolean;
  isMonitored: boolean;
  temperature: number | null;
  /** Faqat xona modulida (qurilma yuborsa). */
  humidity: number | null;
  lastReadingAt: string | null;
  isFresh: boolean;
  condition: RoomCondition | null;
  /**
   * Moduli yo'q xona — unga yangi modul qo'yish mumkin. `module: null` va bu
   * `false` bo'lsa, xonani kotyol modulining qo'shimcha datchigi o'lchayapti.
   */
  canTakeModule: boolean;
  boiler: { id: string; lotNumber: string | null } | null;
  district: { id: string; name: string; shortName: string } | null;
  institution: string | null;
  /** Biriktirilmagan modulda plata aytgan, hali tasdiqlanmagan joy. */
  reported: { district: string | null; institution: string | null };
  module: {
    id: string;
    deviceId: string;
    seqNo: number | null;
    deviceType: DeviceType;
    name: string | null;
    online: boolean;
  } | null;
}

export interface RoomListMeta extends PaginationMeta {
  /** Holatlar bo'yicha soni — holat filtridan MUSTAQIL (qolganlari bilan). */
  counts: Record<RoomListState, number>;
  thresholds: { minC: number; normC: number };
}

/** Kabinetga qaytadigan xona ko'rinishi. */
export interface RoomView {
  id: string;
  boilerId: string;
  sensorKey: string;
  name: string;
  note: string | null;
  sortOrder: number;
  isAutoCreated: boolean;
  isMonitored: boolean;
  temperature: number | null;
  lastReadingAt: string | null;
  /** O'lchov `offlineAfterMinutes` dan yangi. */
  isFresh: boolean;
  /** Faqat dolzarb o'lchovda; aks holda `null` (holat NOMA'LUM). */
  condition: RoomCondition | null;
}

export interface BoilerRoomsView {
  thresholds: { minC: number; normC: number };
  rooms: RoomView[];
}

export interface RoomHistorySeries {
  roomId: string;
  name: string;
  points: Array<{ t: number; at: string }>;
}

/** Dashboard kartasi — butun viloyat (yoki tuman) bo'yicha. */
export interface RoomsSummary {
  /** Nazoratdagi, dolzarb o'lchovi bor xonalar. */
  measured: number;
  /** Nazoratdagi, lekin o'lchovi ESKIRGAN xonalar. */
  stale: number;
  avg: number | null;
  min: number | null;
  cold: number;
  cool: number;
  normal: number;
  /** Kamida bitta sovuq xonasi bor binolar. */
  buildingsWithCold: number;
  minC: number;
  normC: number;
  coldest: Array<{
    roomId: string;
    roomName: string;
    temperature: number;
    boilerId: string;
    lotNumber: string | null;
    organizationName: string | null;
    districtName: string;
  }>;
}
