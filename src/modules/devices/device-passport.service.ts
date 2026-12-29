import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { DeviceType } from '../../common/constants/enums';
import { Boiler } from '../../database/entities/boiler.entity';
import { Organization } from '../../database/entities/catalog.entities';
import {
  DevicePassport,
  type PassportManualMark,
} from '../../database/entities/device-passport.entity';
import { Device } from '../../database/entities/device.entity';
import {
  effectivePassport,
  type PassportValues,
} from '../../helpers/device-passport.helper';
import { DistrictDirectoryService } from '../geo/district-directory.service';
import { ObjectTypeDirectoryService } from '../geo/object-type-directory.service';

/** Pasport uchun kerakli yozuvlar — bitta qurilma bo'yicha. */
export interface PassportContext {
  device: Device;
  passport: DevicePassport | null;
  boiler: Boiler | null;
  organization: Organization | null;
  /** Kotyol yozuvi pasport bilan BIRGA yuradimi (`mirrorsBoiler`). */
  mirrorsBoiler: boolean;
}

export interface PassportView {
  deviceId: string;
  name: string | null;
  lastSeenAt: Date | null;
  /** Plata o'zi aytgan tur (OTA shu bilan ishlaydi). */
  hardwareKind: DeviceType;
  boilerId: string | null;
  institution: {
    id: string;
    name: string;
    /** Shu muassasadagi qurilmalar soni — nom o'zgarsa hammasida o'zgaradi. */
    devicesCount: number;
  } | null;
  district: { key: string; name: string } | null;
  objectType: { key: string; name: string } | null;
  values: PassportValues;
  manual: Record<string, PassportManualMark>;
  /** Plata yuborgan XOM qiymatlar — hech qachon o'zgartirilmaydi. */
  reported: {
    district: string | null;
    objectType: string | null;
    institution: string | null;
  };
}

/**
 * QURILMA PASPORTINI O'QISH — panel, admin API va sozlar boti uchun BITTA joy.
 *
 * ⚠️ Yozish faqat `RegistryService` da (validatsiya + «qo'lda» bayrog'i).
 */
@Injectable()
export class DevicePassportService {
  private readonly logger = new Logger(DevicePassportService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly districts: DistrictDirectoryService,
    private readonly objectTypes: ObjectTypeDirectoryService,
  ) {}

  /**
   * @param lock Yozishdan oldin qurilma qatori QULFLANADI: bir vaqtda ikki
   *   odam saqlasa, ikkinchisi birinchisining natijasini ko'rib ishlaydi.
   */
  async context(
    deviceId: string,
    manager: EntityManager = this.dataSource.manager,
    lock = false,
  ): Promise<PassportContext> {
    const device = await manager.findOne(Device, {
      where: { deviceId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!device) {
      throw new NotFoundException(`«${deviceId}» qurilmasi topilmadi`);
    }
    const [passport, boiler] = await Promise.all([
      manager.findOne(DevicePassport, { where: { deviceId: device.id } }),
      device.boilerId
        ? manager.findOne(Boiler, {
            where: { id: device.boilerId },
            relations: { brand: true },
          })
        : null,
    ]);
    const organizationId = boiler?.organizationId ?? device.organizationId;
    const organization = organizationId
      ? await manager.findOne(Organization, { where: { id: organizationId } })
      : null;
    return {
      device,
      passport,
      boiler,
      organization,
      mirrorsBoiler: mirrorsBoiler(
        boiler,
        device,
        passport?.deviceKind ?? null,
      ),
    };
  }

  effective(ctx: PassportContext): PassportValues {
    const { passport, boiler } = ctx;
    return effectivePassport({
      passport: passport && {
        boiler_brand: passport.boilerBrand,
        fuel_type: passport.fuelType,
        address: passport.address,
        lat: passport.lat,
        lng: passport.lng,
        power_kw: passport.powerKw,
        install_year: passport.installYear,
        responsible_name: passport.responsibleName,
        responsible_phone: passport.responsiblePhone,
        device_kind: passport.deviceKind,
      },
      boiler: boiler && {
        boiler_brand: boiler.brand?.name ?? null,
        fuel_type: boiler.fuelType,
        address: boiler.address,
        lat: boiler.lat,
        lng: boiler.lng,
        power_kw: boiler.capacityKw,
        install_year: boiler.installedYear,
        responsible_name: boiler.responsibleName,
        responsible_phone: boiler.responsiblePhone,
      },
      mirrorsBoiler: ctx.mirrorsBoiler,
      orgName: ctx.organization?.name ?? null,
      deviceKind: ctx.device.deviceType,
    });
  }

  async view(deviceId: string): Promise<PassportView> {
    const ctx = await this.context(deviceId);
    const { device, boiler, organization } = ctx;
    const [district, objectType, devicesCount] = await Promise.all([
      this.districts.byId(boiler?.districtId ?? device.districtId),
      this.objectTypes.byId(organization?.objectTypeId),
      organization ? this.devicesInInstitution(organization.id) : 0,
    ]);
    return {
      deviceId: device.deviceId,
      name: device.name,
      lastSeenAt: device.lastSeenAt,
      hardwareKind: device.deviceType,
      boilerId: device.boilerId,
      institution: organization && {
        id: organization.id,
        name: organization.name,
        devicesCount,
      },
      district: district && { key: district.key, name: district.name },
      objectType: objectType && {
        key: objectType.code,
        name: objectType.name,
      },
      values: this.effective(ctx),
      manual: ctx.passport?.manualFields ?? {},
      reported: {
        district: device.reportedDistrict,
        objectType: device.reportedObjectType,
        institution: device.reportedInstitution,
      },
    };
  }

  private devicesInInstitution(organizationId: string): Promise<number> {
    return this.dataSource
      .getRepository(Device)
      .createQueryBuilder('device')
      .leftJoin('device.boiler', 'boiler')
      .where(
        'COALESCE(boiler.organization_id, device.organization_id) = :organizationId',
        { organizationId },
      )
      .getCount();
  }

  /**
   * MODUL PANELDA KOTYOLGA ULANGANDA — kotyolning BO'SH maydonlari
   * pasportdan to'ldiriladi.
   *
   * ⚠️⚠️ Bo'lmasa, bot orqali kiritilgan manzil/nuqta/mas'ul modul kotyolga
   * ulangan zahoti xaritadan va kotyol kartasidan «yo'qolib» qolardi.
   * ⚠️ To'la maydonga TEGILMAYDI: kotyol yozuvini panelda odam kiritgan.
   * ⚠️ Xatosi yutiladi: ulash amali shu sababli orqaga qaytmasin.
   */
  async fillBoilerGaps(deviceUuid: string): Promise<void> {
    try {
      await this.dataSource.query(
        `UPDATE boilers b
            SET address = COALESCE(b.address, p.address),
                lat = CASE WHEN b.lat IS NULL OR b.lng IS NULL THEN COALESCE(p.lat, b.lat) ELSE b.lat END,
                lng = CASE WHEN b.lat IS NULL OR b.lng IS NULL THEN COALESCE(p.lng, b.lng) ELSE b.lng END,
                brand_id = COALESCE(b.brand_id,
                  (SELECT brand.id FROM boiler_brands brand WHERE brand.name = p.boiler_brand)),
                capacity_kw = COALESCE(b.capacity_kw, p.power_kw),
                installed_year = COALESCE(b.installed_year, p.install_year),
                responsible_name = COALESCE(b.responsible_name, p.responsible_name),
                responsible_phone = CASE WHEN b.responsible_name IS NULL
                  THEN COALESCE(p.responsible_phone, b.responsible_phone)
                  ELSE b.responsible_phone END,
                organization_id = COALESCE(b.organization_id,
                  (SELECT org.id FROM organizations org
                     JOIN districts dist ON dist.key = org.district_key
                    WHERE org.id = d.organization_id
                      AND dist.id = b.district_id
                      AND NOT org.is_archived
                      AND p.manual_fields ? 'institution')),
                updated_at = now()
           FROM devices d
           JOIN device_passports p ON p.device_id = d.id
          WHERE d.id = $1
            AND b.id = d.boiler_id
            AND d.device_type = 'kotyol'
            AND COALESCE(p.device_kind, 'kotyol') = 'kotyol'`,
        [deviceUuid],
      );
    } catch (error) {
      this.logger.error(
        'Pasport kotyolga ko‘chirilmadi',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}

/**
 * Pasport kotyol yozuviga ham YOZILADIMI: faqat kotyolga ulangan va ham
 * plata, ham odam «kotyol» degan modul.
 *
 * ⚠️ Xona moduli kotyolga ulangan bo'lishi mumkin (o'sha binodagi xona) —
 * uning mas'uli yoki manzili qozonxona yozuvini bosib ketmasin.
 */
export function mirrorsBoiler(
  boiler: Boiler | null,
  device: Pick<Device, 'deviceType'>,
  manualKind: DeviceType | null,
): boolean {
  return (
    boiler !== null &&
    device.deviceType === DeviceType.KOTYOL &&
    (manualKind ?? DeviceType.KOTYOL) === DeviceType.KOTYOL
  );
}
