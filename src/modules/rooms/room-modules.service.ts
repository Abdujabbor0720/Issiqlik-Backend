import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import {
  AuditAction,
  DeviceType,
  UserRole,
} from '../../common/constants/enums';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { PaginatedResult } from '../../common/dto/pagination.dto';
import { Boiler } from '../../database/entities/boiler.entity';
import { Device } from '../../database/entities/device.entity';
import { Room } from '../../database/entities/room.entity';
import { lotRef } from '../../helpers/boiler-label.helper';
import {
  formatDeviceNumber,
  parseDeviceNumber,
} from '../../helpers/device-number.helper';
import {
  classifyRoomTemperature,
  normalizeRoomKey,
  type RoomCondition,
} from '../../helpers/room-reading.helper';
import { isNarrowRole } from '../../helpers/scope.helper';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import {
  DEVICE_OFFLINE_AFTER_MS,
  DevicesService,
} from '../devices/devices.service';
import { DistrictDirectoryService } from '../geo/district-directory.service';
import { SettingsService } from '../settings/settings.service';
import {
  ROOM_LIST_STATES,
  type BindRoomModuleDto,
  type RoomListMeta,
  type RoomListQueryDto,
  type RoomListRow,
  type RoomListState,
} from './dto/room.dto';
import { MAX_ROOMS_PER_BOILER } from './rooms.service';

/** `list` so'rovining xom qatori (`numeric` — satr bo'lib keladi). */
interface RawRow {
  room_id: string | null;
  room_name: string | null;
  room_note: string | null;
  is_auto_created: boolean;
  is_monitored: boolean;
  temperature: string | null;
  humidity: string | null;
  reading_at: Date | null;
  boiler_id: string | null;
  lot_number: string | null;
  district_id: string | null;
  institution: string | null;
  reported_district: string | null;
  reported_institution: string | null;
  device_uuid: string | null;
  device_id: string | null;
  seq_no: number | null;
  device_type: DeviceType | null;
  device_name: string | null;
  last_seen_at: Date | null;
  /** Xona kaliti qaysidir modulniki (u hozir shu binoda bo'lmasa ham). */
  key_is_module: boolean;
  state: RoomListState;
}

/**
 * «XONA HARORATI» BO'LIMI — xonalar, ularning ESP32 modullari va
 * MODULNI XONAGA BIRIKTIRISH.
 *
 * ⚠️⚠️ «MODUL SHU XONADA» DEGAN ALOHIDA USTUN YO'Q VA QO'SHILMAYDI.
 * Bog'lanish ikki faktdan chiqadi: modul binoga ulangan
 * (`devices.boiler_id`) va xonaning datchik kaliti modul identifikatoriga
 * teng (`rooms.sensor_key = lower(device_id)`) — telemetriya ham o'lchovni
 * aynan shu kalit bilan xonaga yozadi (`TelemetryService.roomSamplesFor`).
 * Uchinchi, qo'lda yuritiladigan bog'lanish kiritilsa, ekranda bir xona,
 * o'lchov esa boshqasiga tushib qolishi mumkin edi.
 */
@Injectable()
export class RoomModulesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly devices: DevicesService,
    private readonly districts: DistrictDirectoryService,
    private readonly settings: SettingsService,
    private readonly alerts: AlertsService,
    private readonly audit: AuditService,
  ) {}

  // ════════════════════════ RO'YXAT ════════════════════════

  list(
    query: RoomListQueryDto,
    user?: AuthUser,
  ): Promise<PaginatedResult<RoomListRow> & { meta: RoomListMeta }> {
    return this.fetch(query, user);
  }

  /** @param deviceUuid — faqat shu modul qatori (amaldan keyingi javob). */
  private async fetch(
    query: Pick<
      RoomListQueryDto,
      'page' | 'limit' | 'skip' | 'districtId' | 'state' | 'search'
    >,
    user?: AuthUser,
    deviceUuid?: string,
  ): Promise<PaginatedResult<RoomListRow> & { meta: RoomListMeta }> {
    const settings = await this.settings.get();
    const thresholds = { minC: settings.roomMinC, normC: settings.roomNormC };
    const params: unknown[] = [];
    const bind = (value: unknown): string => `$${params.push(value)}`;
    const where: string[] = [];

    await this.addScope(where, bind, user);
    if (deviceUuid) where.push(`x.device_uuid = ${bind(deviceUuid)}::uuid`);
    if (query.districtId) {
      where.push(`x.district_id = ${bind(query.districtId)}::uuid`);
    }
    if (query.search) {
      const like = bind(`%${query.search}%`);
      const fields = [
        'x.room_name',
        'x.device_id',
        'x.device_name',
        'x.institution',
        'x.reported_institution',
        'x.lot_number',
      ].map((field) => `${field} ILIKE ${like}`);
      const seqNo = parseDeviceNumber(query.search);
      if (seqNo !== null) fields.push(`x.seq_no = ${bind(seqNo)}::int`);
      where.push(`(${fields.join(' OR ')})`);
    }

    const freshAfter = bind(
      new Date(Date.now() - settings.offlineAfterMinutes * 60_000),
    );
    const minC = bind(thresholds.minC);
    const normC = bind(thresholds.normC);

    /*
     * ⚠️ IKKI MANBA, TAKRORSIZ:
     *   1) `rooms` — har xona, moduli (bo'lsa) yonida;
     *   2) xonasi HALI YO'Q xona modullari — biriktirilmagan yoki hozirgina
     *      ulangan, birinchi signali kelmagan.
     * Faqat birinchisi o'qilsa, biriktirilishi kerak bo'lgan modulning o'zi
     * bu bo'limda ko'rinmasdi — holbuki bo'lim aynan shu uchun ochilgan.
     *
     * ⚠️ Arxivlangan binoga ulangan modul — «biriktirilmagan» (binosi yo'q
     * hisoblanadi): aks holda u hech qaysi ro'yxatda chiqmay, qayta
     * biriktirish yo'li yopilardi.
     */
    const cte = `
      WITH x AS (
        SELECT r.id AS room_id, r.name AS room_name, r.note AS room_note,
               r.sort_order, r.is_auto_created, r.is_monitored,
               r.last_temperature AS temperature, r.last_reading_at AS reading_at,
               b.id AS boiler_id, b.lot_number, b.district_id,
               o.name AS institution,
               NULL::text AS reported_district, NULL::text AS reported_institution,
               d.id AS device_uuid, d.device_id, d.seq_no, d.device_type,
               d.name AS device_name, d.last_seen_at, d.last_humidity AS humidity,
               EXISTS (SELECT 1 FROM devices m
                        WHERE lower(m.device_id) = r.sensor_key) AS key_is_module
          FROM rooms r
          JOIN boilers b ON b.id = r.boiler_id AND b.is_archived = false
          LEFT JOIN organizations o ON o.id = b.organization_id
          LEFT JOIN devices d
                 ON d.boiler_id = r.boiler_id AND lower(d.device_id) = r.sensor_key
        UNION ALL
        SELECT NULL, NULL, NULL, 0, false, true,
               d.last_room_temperature, d.last_room_reading_at,
               b.id, b.lot_number, COALESCE(b.district_id, d.district_id),
               COALESCE(bo.name, o.name),
               d.reported_district, d.reported_institution,
               d.id, d.device_id, d.seq_no, d.device_type,
               d.name, d.last_seen_at, d.last_humidity, true
          FROM devices d
          LEFT JOIN boilers b ON b.id = d.boiler_id AND b.is_archived = false
          LEFT JOIN organizations bo ON bo.id = b.organization_id
          LEFT JOIN organizations o ON o.id = d.organization_id
         WHERE d.device_type = '${DeviceType.XONA}'
           AND NOT EXISTS (
                 SELECT 1 FROM rooms r
                  WHERE r.boiler_id = b.id AND r.sensor_key = lower(d.device_id))
      ), s AS (
        SELECT x.*, dist.name AS district_name,
               CASE
                 WHEN x.boiler_id IS NULL THEN 'unbound'
                 WHEN NOT x.is_monitored THEN 'off'
                 WHEN x.temperature IS NULL OR x.reading_at IS NULL
                      OR x.reading_at < ${freshAfter}::timestamptz THEN 'stale'
                 WHEN x.temperature < ${minC}::numeric THEN 'cold'
                 WHEN x.temperature < ${normC}::numeric THEN 'cool'
                 ELSE 'normal'
               END AS state
          FROM x LEFT JOIN districts dist ON dist.id = x.district_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      )`;

    const counted = await this.dataSource.query<
      Array<{ state: RoomListState; n: number }>
    >(`${cte} SELECT state, COUNT(*)::int AS n FROM s GROUP BY state`, params);
    const counts = Object.fromEntries(
      ROOM_LIST_STATES.map((state) => [
        state,
        counted.find((row) => row.state === state)?.n ?? 0,
      ]),
    ) as Record<RoomListState, number>;
    const total = query.state
      ? counts[query.state]
      : Object.values(counts).reduce((sum, n) => sum + n, 0);

    const filter = query.state ? `WHERE state = ${bind(query.state)}` : '';
    /*
     * ⚠️ Biriktirilmaganlar TEPADA — ular ish kutmoqda. Qolganlari BARQAROR
     * tartibda (tuman → muassasa → xona), harorat bo'yicha emas: ro'yxat har
     * necha soniyada yangilanadi va qatorlar qo'l ostidan siljib ketardi.
     * Sovuq xonalar holat filtrida — eng sovug'idan.
     */
    const byTemperature =
      query.state === 'cold' || query.state === 'cool'
        ? 'temperature ASC, '
        : '';
    const rows = await this.dataSource.query<RawRow[]>(
      `${cte}
       SELECT * FROM s ${filter}
        ORDER BY ${byTemperature}(state = 'unbound') DESC,
                 district_name ASC NULLS LAST, institution ASC NULLS LAST,
                 boiler_id, sort_order, room_name, seq_no, device_uuid, room_id
        LIMIT ${bind(query.limit)} OFFSET ${bind(query.skip)}`,
      params,
    );

    const now = Date.now();
    const freshMs = settings.offlineAfterMinutes * 60_000;
    const items = await Promise.all(
      rows.map((row) => this.toRow(row, now, freshMs, thresholds)),
    );
    const page = new PaginatedResult(items, total, query.page, query.limit);
    return { ...page, meta: { ...page.meta, counts, thresholds } };
  }

  /**
   * TUMAN CHEGARASI — «ESP32 modullari» ro'yxati bilan AYNI qoida: mas'ul
   * o'z tumanini VA hali tumani belgilanmagan, lekin plata o'z tumanini
   * aytgan modullarni ko'radi.
   */
  private async addScope(
    where: string[],
    bind: (value: unknown) => string,
    user?: AuthUser,
  ): Promise<void> {
    if (isNarrowRole(user)) {
      throw new ForbiddenException('Bu bo‘lim sizning vakolatingizga kirmaydi');
    }
    if (user?.role !== UserRole.OPERATOR) return;
    if (!user.districtId) {
      throw new ForbiddenException(
        'Hisobingizga tuman biriktirilmagan — administratorga murojaat qiling',
      );
    }
    const district = await this.districts.byId(user.districtId);
    where.push(
      `(x.district_id = ${bind(user.districtId)}::uuid
        OR (x.district_id IS NULL AND x.reported_district = ${bind(district?.key ?? '__none__')}))`,
    );
  }

  private async toRow(
    row: RawRow,
    now: number,
    freshMs: number,
    thresholds: { minC: number; normC: number },
  ): Promise<RoomListRow> {
    const temperature =
      row.temperature === null ? null : Number(row.temperature);
    const isFresh =
      temperature !== null &&
      row.reading_at !== null &&
      now - row.reading_at.getTime() <= freshMs;
    const condition: RoomCondition | null =
      isFresh && temperature !== null
        ? classifyRoomTemperature(temperature, thresholds)
        : null;
    const [district, reportedDistrict] = await Promise.all([
      this.districts.byId(row.district_id),
      this.districts.byKey(row.reported_district),
    ]);

    return {
      key: (row.room_id ?? row.device_uuid) as string,
      state: row.state,
      roomId: row.room_id,
      name: row.room_name,
      note: row.room_note,
      isAutoCreated: row.is_auto_created,
      isMonitored: row.is_monitored,
      temperature,
      // ⚠️ Kotyol modulida namlik datchigi yo'q — eski qiymat chalg'itmasin.
      humidity:
        row.device_type === DeviceType.XONA && row.humidity !== null
          ? Number(row.humidity)
          : null,
      lastReadingAt: row.reading_at?.toISOString() ?? null,
      isFresh,
      condition,
      // ⚠️ `assertRoomFree` bilan AYNI qoida — tugma bosilganda rad etilmasin.
      canTakeModule:
        row.device_uuid === null && (row.key_is_module || !isFresh),
      boiler: row.boiler_id
        ? { id: row.boiler_id, lotNumber: row.lot_number }
        : null,
      district: district
        ? {
            id: district.id,
            name: district.name,
            shortName: district.shortName ?? district.name,
          }
        : null,
      institution: row.institution,
      reported: {
        district: district ? null : (reportedDistrict?.name ?? null),
        institution: row.institution ? null : row.reported_institution,
      },
      module: row.device_uuid
        ? {
            id: row.device_uuid,
            deviceId: row.device_id as string,
            seqNo: row.seq_no,
            deviceType: row.device_type as DeviceType,
            name: row.device_name,
            online:
              row.last_seen_at !== null &&
              now - row.last_seen_at.getTime() < DEVICE_OFFLINE_AFTER_MS,
          }
        : null,
    };
  }

  // ════════════════════════ BIRIKTIRISH ════════════════════════

  /**
   * MODULNI XONAGA BIRIKTIRISH — modul binosi va xona nomi BITTA
   * tranzaksiyada.
   *
   * ⚠️ Xona DARHOL, admin yozgan nom bilan yaratiladi. Usiz u birinchi
   * signalda «Xona N» bo'lib paydo bo'lardi va admin uni kutib, qayta
   * nomlashi kerak bo'lardi. Birinchi signal shu qatorni topadi (kalit bir
   * xil) — ikkinchi xona yaratilmaydi.
   *
   * ⚠️ Modulsiz qolgan xonaning nomi yozilsa — modul O'SHA xonaga qo'yiladi
   * (modul almashtirildi), tarixi davom etadi (`saveRoom`).
   *
   * ⚠️ Shu chaqiruvning o'zi KO'CHIRISH va QAYTA NOMLASH uchun ham: modul
   * boshqa binoda bo'lsa ko'chadi, o'sha binoda bo'lsa faqat nomi yangilanadi.
   *
   * ⚠️ Modul boshqa tumanda bo'lsa, tumani binonikiga O'ZGARADI (va o'sha
   * tumandagi navbatdagi ID raqamni oladi): bino — aniq tanlangan joy.
   * Tuman mas'ulida bunday bo'lmaydi: u faqat o'z tumanining binosini va
   * modulini ko'radi.
   */
  async bind(
    deviceUuid: string,
    dto: BindRoomModuleDto,
    actor: AuthUser,
  ): Promise<RoomListRow> {
    const device = await this.roomModule(deviceUuid, actor);
    const key = normalizeRoomKey(device.deviceId);
    if (!key) {
      throw new BadRequestException(
        'Modul identifikatori xona kaliti bo‘la olmaydi — avval uni to‘g‘rilang',
      );
    }
    await this.devices.assertBoilerAssignable(
      dto.boilerId,
      actor,
      device.id,
      null,
      DeviceType.XONA,
    );
    const boiler = await this.dataSource.manager.findOne(Boiler, {
      where: { id: dto.boilerId },
      relations: { organization: true },
      select: {
        id: true,
        districtId: true,
        lotNumber: true,
        organization: { id: true, name: true },
      },
    });
    if (!boiler) throw new NotFoundException('Bino topilmadi');

    const districtChanged = device.districtId !== boiler.districtId;
    const left = await this.dataSource.transaction(async (manager) => {
      /*
       * ⚠️ Avval BINO qatori qulflanadi: ikki kishi bir vaqtda bir binoga bir
       * xil nomli xona biriktirsa, nom tekshiruvi ikkalasida ham «bo'sh» deb
       * chiqardi. `NO KEY` — telemetriyaning xona yozuvini to'smaydi.
       */
      await manager.query(
        'SELECT id FROM boilers WHERE id = $1 FOR NO KEY UPDATE',
        [boiler.id],
      );
      const released =
        device.boilerId && device.boilerId !== boiler.id
          ? await this.releaseRoom(manager, device.boilerId, key)
          : null;
      await this.moveDevice(manager, device, {
        boilerId: boiler.id,
        districtId: boiler.districtId,
        // ⚠️ Muassasa tumanga tegishli: tuman o'zgarsa, eskisi tushadi.
        ...(districtChanged ? { organizationId: null } : {}),
      });
      await this.saveRoom(manager, boiler.id, key, dto);
      return released;
    });
    // ⚠️ Tranzaksiyadan KEYIN: bo'shagan xonaning ochiq ogohlantirishi yopiladi.
    if (left) await this.alerts.resolveRoom(left, new Date());

    await this.audit.log({
      actor,
      action: AuditAction.UPDATE,
      entityName: 'Device',
      entityId: device.id,
      summary:
        `Xona moduli biriktirildi: ${device.deviceId} — ` +
        `${lotRef(boiler.lotNumber, boiler.organization?.name)}, «${dto.roomName}»`,
      before: { boilerId: device.boilerId, districtId: device.districtId },
      after: {
        boilerId: boiler.id,
        districtId: boiler.districtId,
        roomName: dto.roomName,
      },
    });
    return this.rowOf(device.id, actor);
  }

  /**
   * MODULNI XONADAN AJRATISH — modul «biriktirilmagan» bo'ladi.
   * Xona va uning tarixi binoda QOLADI (o'lchov kelgan bo'lsa).
   */
  async detach(deviceUuid: string, actor: AuthUser): Promise<RoomListRow> {
    const device = await this.roomModule(deviceUuid, actor);
    const boilerId = device.boilerId;
    if (!boilerId) {
      throw new BadRequestException('Modul hech qaysi xonaga biriktirilmagan');
    }
    const key = normalizeRoomKey(device.deviceId);
    const left = await this.dataSource.transaction(async (manager) => {
      const released = key
        ? await this.releaseRoom(manager, boilerId, key)
        : null;
      await this.moveDevice(manager, device, {
        boilerId: null,
        // Tuman (va ID raqam) saqlanadi: modul o'sha tumanda qoladi.
        districtId: device.districtId ?? device.boiler?.districtId ?? null,
      });
      return released;
    });
    if (left) await this.alerts.resolveRoom(left, new Date());

    await this.audit.log({
      actor,
      action: AuditAction.UPDATE,
      entityName: 'Device',
      entityId: device.id,
      summary: `Xona moduli ajratildi: ${device.deviceId}`,
      before: { boilerId },
      after: { boilerId: null },
    });
    return this.rowOf(device.id, actor);
  }

  /** Ko'rinadigan (tuman chegarasi) va XONA turidagi modul. */
  private async roomModule(id: string, actor: AuthUser): Promise<Device> {
    if (isNarrowRole(actor)) {
      throw new ForbiddenException('Bu bo‘lim sizning vakolatingizga kirmaydi');
    }
    const device = await this.devices.findOneVisible(id, actor);
    if (device.deviceType !== DeviceType.XONA) {
      throw new BadRequestException(
        'Bu kotyol moduli — xonaga faqat xona moduli biriktiriladi',
      );
    }
    return device;
  }

  /**
   * Modul ketayotgan xona. O'lchovi bo'lmagan xona — biriktirishda yaratilgan
   * bo'sh o'rin: o'chiriladi (xato binoga biriktirib, darhol to'g'rilaganda
   * iz qolmasin). O'lchovi bor xona tarixi bilan qoladi — uning `id` si
   * qaytadi, chaqiruvchi ochiq ogohlantirishini yopadi.
   */
  private async releaseRoom(
    manager: EntityManager,
    boilerId: string,
    sensorKey: string,
  ): Promise<string | null> {
    await manager.delete(Room, {
      boilerId,
      sensorKey,
      lastReadingAt: IsNull(),
    });
    const room = await manager.findOne(Room, {
      where: { boilerId, sensorKey },
      select: { id: true },
    });
    return room?.id ?? null;
  }

  /**
   * ⚠️ SHARTLI yozuv: oyna ochiq turganda modulni boshqa odam ko'chirgan
   * bo'lsa, uning qarori jimgina bosib ketilmaydi — 409.
   */
  private async moveDevice(
    manager: EntityManager,
    device: Device,
    patch: Partial<Pick<Device, 'boilerId' | 'districtId' | 'organizationId'>>,
  ): Promise<void> {
    const result = await manager.update(
      Device,
      { id: device.id, boilerId: device.boilerId ?? IsNull() },
      patch,
    );
    if (!result.affected) {
      throw new ConflictException(
        'Modul hozirgina boshqa joyga biriktirildi — sahifani yangilang',
      );
    }
  }

  private async saveRoom(
    manager: EntityManager,
    boilerId: string,
    sensorKey: string,
    dto: BindRoomModuleDto,
  ): Promise<void> {
    const rooms = await manager.find(Room, {
      where: { boilerId },
      select: {
        id: true,
        name: true,
        sensorKey: true,
        sortOrder: true,
        lastReadingAt: true,
      },
    });
    const wanted = dto.roomName.toLowerCase();
    const same = rooms.find(
      (room) =>
        room.sensorKey !== sensorKey && room.name.toLowerCase() === wanted,
    );
    const existing = rooms.find((room) => room.sensorKey === sensorKey);
    const patch = {
      name: dto.roomName,
      isAutoCreated: false,
      ...(dto.note === undefined ? {} : { note: dto.note || null }),
    };

    if (same) {
      await this.assertRoomFree(manager, boilerId, same);
      /*
       * MODUL ALMASHTIRILDI: kuygan modul o'rniga yangisi qo'yildi. Xona —
       * o'sha xona, shuning uchun u yangi kalitga o'tadi va harorat tarixi
       * uzilmaydi. Yangi modulning shu binodagi bo'sh o'rni o'chiriladi;
       * unda ham tarix bo'lsa — ikkita xona, birlashtirib bo'lmaydi.
       */
      if (existing?.lastReadingAt) {
        throw new ConflictException(
          `Bu binoda «${same.name}» nomli xona bor, modulning o‘z xonasi ` +
            `(«${existing.name}») ham tarixga ega — boshqa nom yozing`,
        );
      }
      if (existing) await manager.delete(Room, existing.id);
      await manager.update(Room, same.id, { ...patch, sensorKey });
      return;
    }
    if (existing) {
      await manager.update(Room, existing.id, patch);
      return;
    }
    if (rooms.length >= MAX_ROOMS_PER_BOILER) {
      throw new ConflictException(
        `Bitta binoda ko‘pi bilan ${MAX_ROOMS_PER_BOILER} ta xona bo‘ladi`,
      );
    }
    const last = Math.max(0, ...rooms.map((room) => room.sortOrder));
    /*
     * ⚠️ `ON CONFLICT`: shu lahzada modulning birinchi signali kelib, xonani
     * «Xona N» nomi bilan yaratib ulgurishi mumkin — admin nomi yutadi.
     */
    await manager
      .createQueryBuilder()
      .insert()
      .into(Room)
      .values({
        boilerId,
        sensorKey,
        sortOrder: last + 1,
        ...patch,
      })
      .orUpdate(['name', 'is_auto_created'], ['boiler_id', 'sensor_key'])
      .execute();
  }

  /**
   * Shu nomli xonani yangi modulga berish mumkinmi — moduli hali shu binoda
   * bo'lsa yoki datchigi ishlab turgan bo'lsa YO'Q.
   *
   * ⚠️ Kaliti hech qaysi modulga to'g'ri kelmaydigan xona — kotyol
   * modulining qo'shimcha datchigi. U ishlab turganda kaliti olinsa, keyingi
   * signal o'rniga nomsiz ikkinchi xona ochardi.
   */
  private async assertRoomFree(
    manager: EntityManager,
    boilerId: string,
    room: Pick<Room, 'name' | 'sensorKey' | 'lastReadingAt'>,
  ): Promise<void> {
    const owner = await manager
      .createQueryBuilder(Device, 'device')
      .where('lower(device.device_id) = :key', { key: room.sensorKey })
      .getOne();
    if (owner?.boilerId === boilerId) {
      throw new ConflictException(
        `Bu binoda «${room.name}» nomli xona bor (moduli ` +
          `${formatDeviceNumber(owner.seqNo)}, ${owner.deviceId}) — boshqa nom ` +
          'yozing yoki avval o‘sha modulni ajrating',
      );
    }
    if (owner || !room.lastReadingAt) return;
    const { offlineAfterMinutes } = await this.settings.get();
    if (
      Date.now() - room.lastReadingAt.getTime() <=
      offlineAfterMinutes * 60_000
    ) {
      throw new ConflictException(
        `«${room.name}» xonasining boshqa datchigi hozir o‘lchov yubormoqda — ` +
          'boshqa nom yozing',
      );
    }
  }

  /** Amaldan keyingi qator — ro'yxatning AYNI so'rovidan. */
  private async rowOf(
    deviceUuid: string,
    actor: AuthUser,
  ): Promise<RoomListRow> {
    const { items } = await this.fetch(
      { page: 1, limit: 1, skip: 0 },
      actor,
      deviceUuid,
    );
    if (!items[0]) throw new NotFoundException('Modul topilmadi');
    return items[0];
  }
}
