import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { RawResponse } from '../../common/decorators/raw-response.decorator';
import type { PassportView } from '../devices/device-passport.service';
import { AdminKeyGuard } from './admin-key.guard';
import {
  actorLabel,
  type RegistryActor,
  RegistryService,
} from './registry.service';

/**
 * ADMIN API — `/api/admin/*` (global `api/v1` prefiksidan TASHQARIDA,
 * `app.setup.ts`). Javoblar o'ramsiz (`@RawResponse`) — kelishilgan shakl.
 *
 * ⚠️ `@Public()` faqat panel JWT tekshiruvini o'chiradi; kirish `AdminKeyGuard`
 * bilan himoyalangan.
 * ⚠️ Tana DTO'siz (`unknown`) olinadi: tekshiruv `RegistryService` da va xato
 * 422 bilan qaytadi — umumiy `ValidationPipe` esa 400 berardi.
 */
@ApiTags('Admin API (sozlar boti)')
@ApiSecurity('x-admin-key')
@Public()
@RawResponse()
@UseGuards(AdminKeyGuard)
@Controller('api/admin')
export class AdminApiController {
  constructor(private readonly registry: RegistryService) {}

  @Get('districts')
  @ApiOperation({ summary: 'Tuman va shaharlar' })
  districts() {
    return this.registry.districts();
  }

  @Get('object-types')
  @ApiOperation({ summary: 'Muassasa turlari' })
  objectTypes() {
    return this.registry.objectTypes();
  }

  @Get('fuel-types')
  @ApiOperation({ summary: 'Yoqilg‘i turlari (`fuel_type` kalitlari)' })
  fuelTypes() {
    return this.registry.fuelTypes();
  }

  @Get('boiler-brands')
  @ApiOperation({ summary: 'Kotyol markalari katalogi' })
  boilerBrands() {
    return this.registry.boilerBrands();
  }

  @Get('institutions')
  @ApiOperation({ summary: 'Hudud va turdagi muassasalar' })
  institutions(
    @Query('district') district: unknown,
    @Query('type') type: unknown,
  ) {
    return this.registry.institutions(district, type);
  }

  @Post('institutions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Muassasa qo‘shish (bor bo‘lsa — mavjudi qaytadi)' })
  async createInstitution(
    @Body() body: Record<string, unknown>,
    @Headers('x-admin-actor') actor?: string,
  ) {
    const { id } = await this.registry.createInstitution(
      body ?? {},
      toActor(actor),
    );
    return { id };
  }

  @Get('devices')
  @ApiOperation({ summary: 'Muassasaga biriktirilgan qurilmalar' })
  devices(@Query('institution_id') institutionId: unknown) {
    return this.registry.devicesOf(institutionId);
  }

  // ⚠️ `devices/:deviceId` DAN OLDIN turishi shart — aks holda «unassigned»
  // qurilma identifikatori deb o'qilardi.
  @Get('devices/unassigned')
  @ApiOperation({ summary: 'Muassasasi yo‘q qurilmalar (device_id bo‘yicha)' })
  unassigned(
    @Query('query') query: unknown,
    @Query('district') district: unknown,
  ) {
    return this.registry.unassigned(query, district);
  }

  @Get('devices/:deviceId')
  @ApiOperation({ summary: 'Pasport va «qo‘lda kiritilgan» bayroqlari' })
  async device(@Param('deviceId') deviceId: string) {
    return present(await this.registry.device(deviceId));
  }

  @Post('devices/:deviceId/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Qurilmani muassasaga biriktirish' })
  async assign(
    @Param('deviceId') deviceId: string,
    @Body() body: Record<string, unknown>,
    @Headers('x-admin-actor') actor?: string,
  ) {
    return present(
      await this.registry.assign(
        deviceId,
        body?.institution_id,
        toActor(actor),
      ),
    );
  }

  @Patch('devices/:deviceId')
  @ApiOperation({ summary: 'Pasportni yangilash (faqat admin-metadata)' })
  async patch(
    @Param('deviceId') deviceId: string,
    @Body() body: Record<string, unknown>,
    @Headers('x-admin-actor') actor?: string,
  ) {
    return present(await this.registry.patch(deviceId, body, toActor(actor)));
  }
}

/**
 * `X-Admin-Actor` — IXTIYORIY: bot boshqa serverda ishlasa, tahrir qilgan
 * odamni (`user_id`) shu yerda yuboradi va u auditga tushadi.
 */
function toActor(raw: string | undefined): RegistryActor {
  return { label: actorLabel(raw ? `Admin API: ${raw}` : 'Admin API') };
}

function present(view: PassportView) {
  return {
    device_id: view.deviceId,
    name: view.name,
    kind: view.values.device_kind,
    last_seen: view.lastSeenAt,
    institution: view.institution && {
      id: view.institution.id,
      name: view.institution.name,
    },
    district: view.district,
    object_type: view.objectType,
    metadata: view.values,
    // ⚠️ Har maydon uchun aniq `true/false` — mijoz «yo'q kalit»ni o'zicha talqin qilmasin.
    manual: Object.fromEntries(
      Object.keys(view.values).map((field) => [field, field in view.manual]),
    ),
    manual_marks: view.manual,
    reported: {
      district: view.reported.district,
      object_type: view.reported.objectType,
      institution_name: view.reported.institution,
      device_type: view.hardwareKind,
    },
  };
}
