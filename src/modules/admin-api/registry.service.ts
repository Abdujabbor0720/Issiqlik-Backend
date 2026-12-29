import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  AuditAction,
  type DeviceType,
  FuelType,
} from '../../common/constants/enums';
import { Boiler } from '../../database/entities/boiler.entity';
import {
  BoilerBrand,
  Organization,
} from '../../database/entities/catalog.entities';
import { DevicePassport } from '../../database/entities/device-passport.entity';
import { Device } from '../../database/entities/device.entity';
import { isUniqueViolation } from '../../helpers/db-errors.helper';
import {
  FUEL_LABEL,
  type PassportField,
  type PassportFieldError,
  type PassportPatch,
  parsePassportPatch,
} from '../../helpers/device-passport.helper';
import {
  matchInstitution,
  normalizeInstitutionName,
  sanitizeReportedText,
} from '../../helpers/device-profile.helper';
import { AuditService } from '../audit/audit.service';
import {
  DevicePassportService,
  type PassportContext,
  type PassportView,
  mirrorsBoiler,
} from '../devices/device-passport.service';
import { DistrictDirectoryService } from '../geo/district-directory.service';
import { ObjectTypeDirectoryService } from '../geo/object-type-directory.service';

/** Kim o'zgartiryapti — auditda va «qo'lda» bayrog'ida ko'rinadi. */
export interface RegistryActor {
  /** «Sozlar bot: Ali Valiyev (@ali, id 123)». */
  label: string;
}

export interface KeyName {
  key: string;
  name: string;
}

export interface DeviceListItem {
  device_id: string;
  name: string | null;
  kind: DeviceType;
  last_seen: Date | null;
}

export interface UnassignedDevice extends DeviceListItem {
  /** Amaldagi tuman kaliti, bo'lmasa plata aytgani. */
  district: string | null;
  reported_institution: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNASSIGNED_LIMIT = 50;

/**
 * REYESTR (ADMIN QATLAMI) — sozlar boti va `/api/admin/*` uchun BITTA joy.
 *
 * ⚠️⚠️ BOT BAZAGA O'ZI YOZMAYDI: u ham, HTTP ham shu metodlarni chaqiradi.
 * Tekshiruv, «qo'lda kiritilgan» bayrog'i va audit shu yerda — chetlab
 * o'tiladigan ikkinchi yo'l yo'q.
 *
 * ⚠️⚠️ TEGILMAYDIGAN NARSALAR: `device_id`, `device_type`, tokenlar,
 * `reported_*`, o'lchovlar va OTA jadvallari. Bu servis ularni faqat o'qiydi.
 */
@Injectable()
export class RegistryService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly passports: DevicePassportService,
    private readonly districtDirectory: DistrictDirectoryService,
    private readonly typeDirectory: ObjectTypeDirectoryService,
    private readonly audit: AuditService,
  ) {}

  // ═══════════════════════ Ma'lumotnomalar ═══════════════════════

  async districts(): Promise<Array<{ id: string } & KeyName>> {
    return (await this.districtDirectory.all())
      .map(({ id, key, name }) => ({ id, key, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async objectTypes(): Promise<KeyName[]> {
    return (
      (await this.typeDirectory.all())
        .map(({ code, name }) => ({ key: code, name }))
        // ⚠️ «Boshqa» — har doim oxirida.
        .sort(
          (a, b) =>
            Number(a.key === 'other') - Number(b.key === 'other') ||
            a.name.localeCompare(b.name),
        )
    );
  }

  fuelTypes(): KeyName[] {
    return Object.values(FuelType).map((key) => ({
      key,
      name: FUEL_LABEL[key],
    }));
  }

  async boilerBrands(): Promise<Array<{ id: string; name: string }>> {
    return this.dataSource.getRepository(BoilerBrand).find({
      where: { isArchived: false },
      select: { id: true, name: true },
      order: { name: 'ASC' },
    });
  }

  // ═══════════════════════ Muassasalar ═══════════════════════

  async institutions(
    districtKey: unknown,
    typeKey: unknown,
  ): Promise<Array<{ id: string; name: string }>> {
    const { district, type } = await this.resolvePlace(districtKey, typeKey);
    const rows = await this.dataSource.getRepository(Organization).find({
      where: {
        districtKey: district.key,
        objectTypeId: type.id,
        isArchived: false,
      },
      select: { id: true, name: true },
    });
    // ⚠️ «2-maktab» «10-maktab» dan oldin tursin — sonli tartib.
    return rows
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }),
      );
  }

  /**
   * MUASSASA QO'SHISH. Shu tumanda AYNI nom bo'lsa (harf kattaligi va tutuq
   * belgisi farqi hisobga olinmaydi) yangisi YARATILMAYDI — mavjudi qaytadi.
   * Turi ko'rsatilmagan mavjud yozuvga tanlangan tur yoziladi, aks holda u
   * bot ro'yxatida hech qachon ko'rinmasdi.
   */
  async createInstitution(
    raw: { district?: unknown; type?: unknown; name?: unknown },
    actor: RegistryActor,
  ): Promise<{ id: string; name: string; created: boolean }> {
    const { district, type } = await this.resolvePlace(raw.district, raw.type);
    const { value, errors } = parsePassportPatch({ org_name: raw.name ?? '' });
    if (errors.length > 0) {
      throw this.invalid([
        {
          field: 'name',
          message: 'Muassasa nomi: 2–180 belgili matn kiriting',
        },
      ]);
    }
    const name = value.org_name as string;
    const repo = this.dataSource.getRepository(Organization);
    const typeId = await this.typeDirectory.forInstitution(name, type.id);

    const reuse = async () => {
      const { status, match } = matchInstitution(
        await repo.find({ where: { districtKey: district.key } }),
        name,
      );
      if (!match) return null;
      if (status === 'archived') {
        throw new ConflictException(
          `«${match.name}» arxivlangan — uni panel katalogida tiklang`,
        );
      }
      if (match.objectTypeId && match.objectTypeId !== typeId) {
        const other = await this.typeDirectory.byId(match.objectTypeId);
        throw new ConflictException(
          `«${match.name}» bu tumanda boshqa turda mavjud: ${other?.name ?? 'noma‘lum tur'}`,
        );
      }
      if (!match.objectTypeId) {
        await repo.update(match.id, { objectTypeId: typeId });
        await this.audit.log({
          actorLabel: actor.label,
          action: AuditAction.UPDATE,
          entityName: 'Organization',
          entityId: match.id,
          summary: `Muassasa turi belgilandi: ${match.name}`.slice(0, 300),
          before: { objectTypeId: null },
          after: { objectTypeId: typeId },
        });
      }
      return { id: match.id, name: match.name, created: false };
    };

    const existing = await reuse();
    if (existing) return existing;
    try {
      const saved = await repo.save(
        repo.create({
          name,
          districtKey: district.key,
          objectTypeId: typeId,
          note: 'Sozlar boti orqali qo‘shildi',
          phone: null,
          isArchived: false,
        }),
      );
      await this.audit.log({
        actorLabel: actor.label,
        action: AuditAction.CREATE,
        entityName: 'Organization',
        entityId: saved.id,
        summary: `Muassasa qo‘shildi: ${name} (${district.name})`.slice(0, 300),
        after: { name, district: district.key, type: type.code },
      });
      return { id: saved.id, name, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await reuse();
      if (raced) return raced;
      throw new ConflictException(`«${name}» muassasasi allaqachon mavjud`);
    }
  }

  // ═══════════════════════ Qurilmalar ═══════════════════════

  async devicesOf(institutionId: unknown): Promise<DeviceListItem[]> {
    const organization = await this.findInstitution(institutionId);
    const rows = await this.deviceQuery()
      .where(`${EFFECTIVE_ORG} = :organizationId`, {
        organizationId: organization.id,
      })
      .orderBy('device.device_id', 'ASC')
      .getRawMany<DeviceRaw>();
    return rows.map(toListItem);
  }

  /**
   * MUASSASASI YO'Q QURILMALAR.
   *
   * ⚠️ `district` berilsa — shu tumandagilar va tumani HALI NOMA'LUM
   * bo'lganlar: boshqa tumanga biriktirilgan qurilma ro'yxatni to'ldirmasin,
   * tumansizi esa yo'qolib ham qolmasin.
   */
  async unassigned(
    query: unknown,
    districtKey?: unknown,
  ): Promise<UnassignedDevice[]> {
    const qb = this.deviceQuery()
      .addSelect(
        'COALESCE(district.key, device.reported_district)',
        'district_key',
      )
      .addSelect('device.reported_institution', 'reported_institution')
      .where(`${EFFECTIVE_ORG} IS NULL`);
    const text = typeof query === 'string' ? query.trim().slice(0, 64) : '';
    if (text) {
      qb.andWhere('device.device_id ILIKE :query', {
        // ⚠️ `%` va `_` — qidiruv belgisi emas, oddiy matn.
        query: `%${text.replace(/[\\%_]/g, '\\$&')}%`,
      });
    }
    if (typeof districtKey === 'string' && districtKey) {
      qb.andWhere(
        '(district.key = :districtKey OR (district.key IS NULL AND ' +
          '(device.reported_district = :districtKey OR NOT EXISTS (' +
          'SELECT 1 FROM districts known WHERE known.key = device.reported_district))))',
        { districtKey },
      );
    }
    const rows = await qb
      .orderBy('device.last_seen_at', 'DESC', 'NULLS LAST')
      .addOrderBy('device.device_id', 'ASC')
      .limit(UNASSIGNED_LIMIT)
      .getRawMany<
        DeviceRaw & {
          district_key: string | null;
          reported_institution: string | null;
        }
      >();
    return rows.map((row) => ({
      ...toListItem(row),
      district: row.district_key,
      reported_institution: row.reported_institution,
    }));
  }

  device(deviceId: string): Promise<PassportView> {
    return this.passports.view(deviceId);
  }

  /**
   * MUASSASAGA BIRIKTIRISH — faqat hali muassasasi YO'Q qurilma.
   *
   * ⚠️ Boshqa muassasaga biriktirilganini ko'chirish — 409: adashib bosilgan
   * tugma ishlab turgan qurilmani boshqa maktabga «ko'chirib» yubormasin.
   * Ko'chirish panelda qilinadi. AYNI muassasa — muvaffaqiyat (takror bosish).
   */
  async assign(
    deviceId: string,
    institutionId: unknown,
    actor: RegistryActor,
  ): Promise<PassportView> {
    const organization = await this.findInstitution(institutionId);
    const target = await this.districtDirectory.byKey(organization.districtKey);

    const changed = await this.dataSource.transaction(async (manager) => {
      const ctx = await this.passports.context(deviceId, manager, true);
      if (ctx.organization?.id === organization.id) return null;
      if (ctx.organization) {
        throw new ConflictException(
          `Qurilma allaqachon biriktirilgan: «${ctx.organization.name}». Ko‘chirish — panelda`,
        );
      }
      const districtId = ctx.boiler?.districtId ?? ctx.device.districtId;
      if (districtId && target && districtId !== target.id) {
        const current = await this.districtDirectory.byId(districtId);
        throw new ConflictException(
          `Qurilma boshqa hududga tegishli: ${current?.name ?? 'noma‘lum'}. Avval panelda hududini to‘g‘rilang`,
        );
      }
      if (ctx.boiler) {
        /*
         * ⚠️ Kotyolga ulangan modulning joyi KOTYOLDAN olinadi (panel, XAVF,
         * xarita) — muassasa kotyolning bo'sh maydoniga yoziladi. Shartli
         * yozuv: panelda parallel tanlangan muassasa bosib ketilmaydi.
         */
        const result = await manager
          .createQueryBuilder()
          .update(Boiler)
          .set({ organizationId: organization.id })
          .where('id = :id AND organization_id IS NULL', { id: ctx.boiler.id })
          .execute();
        if (!result.affected) {
          throw new ConflictException(
            'Kotyolga hozirgina boshqa muassasa biriktirildi — qaytadan oching',
          );
        }
      } else {
        await manager.update(Device, ctx.device.id, {
          organizationId: organization.id,
          ...(target ? { districtId: target.id } : {}),
        });
      }
      await this.savePassport(manager, ctx, {}, ['institution'], actor);
      return ctx.device.id;
    });

    if (changed) {
      await this.audit.log({
        actorLabel: actor.label,
        action: AuditAction.UPDATE,
        entityName: 'Device',
        entityId: changed,
        summary:
          `Qurilma ${deviceId} muassasaga biriktirildi: ${organization.name}`.slice(
            0,
            300,
          ),
        after: {
          organizationId: organization.id,
          districtId: target?.id ?? null,
        },
      });
    }
    return this.passports.view(deviceId);
  }

  /**
   * PASPORTNI YANGILASH. `raw` — xom qiymatlar; tekshiruv SHU YERDA.
   *
   * ⚠️⚠️ Natijada mas'ul shaxs VA telefoni bo'lmasa — hech narsa saqlanmaydi
   * (biznes talabi), qaysi maydon o'zgarayotganidan qat'i nazar.
   */
  async patch(
    deviceId: string,
    raw: unknown,
    actor: RegistryActor,
  ): Promise<PassportView> {
    const { value: patch, errors } = parsePassportPatch(raw);
    if (errors.length > 0) throw this.invalid(errors);

    const saved = await this.dataSource
      .transaction(async (manager) => {
        const ctx = await this.passports.context(deviceId, manager, true);
        const before = this.passports.effective(ctx);
        const missing = (
          ['responsible_name', 'responsible_phone'] as const
        ).filter((field) => !(patch[field] ?? before[field]));
        if (missing.length > 0) {
          throw this.invalid(
            missing.map((field) => ({
              field,
              message:
                field === 'responsible_name'
                  ? 'Mas‘ul shaxs (direktor yoki zavxoz) majburiy'
                  : 'Mas‘ul shaxs telefoni majburiy',
            })),
          );
        }

        if (patch.boiler_brand) {
          patch.boiler_brand = await this.canonicalBrand(
            manager,
            patch.boiler_brand,
          );
        }
        if (patch.org_name && patch.org_name !== before.org_name) {
          await this.renameInstitution(manager, ctx, patch.org_name);
        }
        await this.savePassport(manager, ctx, patch, Object.keys(patch), actor);
        await this.mirrorToBoiler(manager, ctx, patch);
        return { id: ctx.device.id, before };
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw new ConflictException(
            'Bunday nomli muassasa bu hududda allaqachon bor',
          );
        }
        throw error;
      });

    const fields = Object.keys(patch) as PassportField[];
    await this.audit.log({
      actorLabel: actor.label,
      action: AuditAction.UPDATE,
      entityName: 'Device',
      entityId: saved.id,
      summary: `Qurilma ${deviceId} pasporti: ${fields.join(', ')}`.slice(
        0,
        300,
      ),
      before: Object.fromEntries(fields.map((f) => [f, saved.before[f]])),
      after: { ...patch },
    });
    return this.passports.view(deviceId);
  }

  // ═══════════════════════ Yordamchilar ═══════════════════════

  private deviceQuery() {
    return this.dataSource
      .getRepository(Device)
      .createQueryBuilder('device')
      .leftJoin('device.boiler', 'boiler')
      .leftJoin(DevicePassport, 'passport', 'passport.device_id = device.id')
      .leftJoin(
        'districts',
        'district',
        'district.id = COALESCE(boiler.district_id, device.district_id)',
      )
      .select('device.device_id', 'device_id')
      .addSelect('device.name', 'name')
      .addSelect('COALESCE(passport.device_kind, device.device_type)', 'kind')
      .addSelect('device.last_seen_at', 'last_seen');
  }

  private async resolvePlace(districtKey: unknown, typeKey: unknown) {
    const [district, type] = await Promise.all([
      this.districtDirectory.byKey(
        typeof districtKey === 'string' ? districtKey : null,
      ),
      this.typeDirectory.resolve(typeKey),
    ]);
    if (district && type) return { district, type };
    throw this.invalid([
      ...(district
        ? []
        : [
            {
              field: 'district',
              message:
                'district — hudud kaliti (/api/admin/districts), masalan asaka',
            },
          ]),
      ...(type
        ? []
        : [
            {
              field: 'type',
              message:
                'type — obyekt turi kaliti (/api/admin/object-types), masalan school',
            },
          ]),
    ]);
  }

  private async findInstitution(id: unknown): Promise<Organization> {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw this.invalid([
        {
          field: 'institution_id',
          message: 'institution_id — muassasa identifikatori (UUID)',
        },
      ]);
    }
    const organization = await this.dataSource
      .getRepository(Organization)
      .findOne({ where: { id } });
    if (!organization) throw new NotFoundException('Muassasa topilmadi');
    if (organization.isArchived) {
      throw new ConflictException(
        `«${organization.name}» arxivlangan — uni panel katalogida tiklang`,
      );
    }
    return organization;
  }

  /**
   * MARKA — katalogdagi yozuvda. Katalogda yo'q bo'lsa qo'shiladi.
   * ⚠️ `ON CONFLICT DO NOTHING`: tranzaksiya ichida unique xatosi butun
   * saqlashni bekor qilardi.
   */
  private async canonicalBrand(
    manager: EntityManager,
    name: string,
  ): Promise<string> {
    const wanted = normalizeInstitutionName(name);
    const find = async () => {
      const rows = await manager.find(BoilerBrand, {
        select: { id: true, name: true },
      });
      return rows.find((row) => normalizeInstitutionName(row.name) === wanted);
    };
    const existing = await find();
    if (existing) return existing.name;
    await manager
      .createQueryBuilder()
      .insert()
      .into(BoilerBrand)
      .values({ name, note: 'Sozlar boti orqali qo‘shildi' })
      .orIgnore()
      .execute();
    return name;
  }

  /**
   * TASHKILOT NOMI — KATALOG yozuvida o'zgaradi, chunki panel (xarita,
   * dashboard, XAVF, hisobot) nomni faqat o'sha yerdan oladi. Demak shu
   * muassasadagi HAMMA qurilmada ko'rinadi — bot buni oldindan aytadi.
   * Plata yuborgan nom (`reported_institution`) o'z holicha qoladi.
   */
  private async renameInstitution(
    manager: EntityManager,
    ctx: PassportContext,
    name: string,
  ): Promise<void> {
    const organization = ctx.organization;
    if (!organization) {
      throw new ConflictException(
        'Qurilma muassasaga biriktirilmagan — avval biriktiring, keyin nomini o‘zgartiring',
      );
    }
    if (organization.districtKey) {
      const others = await manager.find(Organization, {
        where: { districtKey: organization.districtKey },
        select: { id: true, name: true, isArchived: true },
      });
      const { match } = matchInstitution(
        others.filter((row) => row.id !== organization.id),
        name,
      );
      if (match) {
        throw new ConflictException(
          `Bu hududda «${match.name}» allaqachon bor — nomini o‘zgartirish o‘rniga qurilmani o‘sha muassasaga biriktiring`,
        );
      }
    }
    await manager.update(Organization, organization.id, { name });
  }

  private async savePassport(
    manager: EntityManager,
    ctx: PassportContext,
    patch: PassportPatch,
    marked: string[],
    actor: RegistryActor,
  ): Promise<void> {
    const row =
      ctx.passport ??
      manager.create(DevicePassport, {
        deviceId: ctx.device.id,
        manualFields: {},
      });
    const at = new Date().toISOString();
    row.manualFields = {
      ...row.manualFields,
      ...Object.fromEntries(
        marked.map((field) => [field, { at, by: actor.label }]),
      ),
    };
    if (patch.boiler_brand !== undefined) row.boilerBrand = patch.boiler_brand;
    if (patch.fuel_type !== undefined) row.fuelType = patch.fuel_type;
    if (patch.address !== undefined) row.address = patch.address;
    if (patch.lat !== undefined) row.lat = patch.lat;
    if (patch.lng !== undefined) row.lng = patch.lng;
    if (patch.power_kw !== undefined) row.powerKw = patch.power_kw;
    if (patch.install_year !== undefined) row.installYear = patch.install_year;
    if (patch.responsible_name !== undefined)
      row.responsibleName = patch.responsible_name;
    if (patch.responsible_phone !== undefined)
      row.responsiblePhone = patch.responsible_phone;
    if (patch.device_kind !== undefined) row.deviceKind = patch.device_kind;
    await manager.save(DevicePassport, row);
  }

  /**
   * KOTYOL YOZUVINI YANGILASH — modul kotyolga ulangan bo'lsa. Xarita nuqtasi,
   * kotyol kartasi va Excel `boilers` dan o'qiydi: pasport alohida qolsa,
   * panelning bir joyida yangi, boshqasida eski telefon turardi.
   *
   * ⚠️ Tur SHU saqlashda «xona» ga o'zgarsa — kotyolga yozilmaydi.
   */
  private async mirrorToBoiler(
    manager: EntityManager,
    ctx: PassportContext,
    patch: PassportPatch,
  ): Promise<void> {
    const kind = patch.device_kind ?? ctx.passport?.deviceKind ?? null;
    if (!ctx.boiler || !mirrorsBoiler(ctx.boiler, ctx.device, kind)) return;
    const set: Partial<
      Pick<
        Boiler,
        | 'brandId'
        | 'fuelType'
        | 'address'
        | 'lat'
        | 'lng'
        | 'capacityKw'
        | 'installedYear'
        | 'responsibleName'
        | 'responsiblePhone'
      >
    > = {};
    if (patch.boiler_brand !== undefined) {
      set.brandId = patch.boiler_brand
        ? ((
            await manager.findOne(BoilerBrand, {
              where: { name: patch.boiler_brand },
              select: { id: true },
            })
          )?.id ?? null)
        : null;
    }
    if (patch.fuel_type) set.fuelType = patch.fuel_type;
    if (patch.address !== undefined) set.address = patch.address;
    if (patch.lat !== undefined) set.lat = patch.lat;
    if (patch.lng !== undefined) set.lng = patch.lng;
    if (patch.power_kw !== undefined) set.capacityKw = patch.power_kw;
    if (patch.install_year !== undefined)
      set.installedYear = patch.install_year;
    if (patch.responsible_name) set.responsibleName = patch.responsible_name;
    if (patch.responsible_phone) set.responsiblePhone = patch.responsible_phone;
    if (Object.keys(set).length > 0) {
      await manager.update(Boiler, ctx.boiler.id, set);
    }
  }

  private invalid(errors: PassportFieldError[]): UnprocessableEntityException {
    return new UnprocessableEntityException({
      code: 'VALIDATION_ERROR',
      message: errors.map((e) => e.message),
      fields: errors,
    });
  }
}

const EFFECTIVE_ORG =
  'COALESCE(boiler.organization_id, device.organization_id)';

interface DeviceRaw {
  device_id: string;
  name: string | null;
  kind: DeviceType;
  last_seen: Date | null;
}

function toListItem(row: DeviceRaw): DeviceListItem {
  return {
    device_id: row.device_id,
    name: row.name,
    kind: row.kind,
    last_seen: row.last_seen,
  };
}

/** Audit va bayroq yozuvi uchun bir qatorli, xavfsiz matn. */
export function actorLabel(raw: string): string {
  return sanitizeReportedText(raw, 160) ?? 'Admin API';
}
