/**
 * ANDIJON TUMANI: 11 BOG'CHA + 19 MAKTAB — QO'LDA BOSHQARISHGA.
 *
 * Nomlar ikki fayldan olingan:
 *   • «2.8.0 bog'chalar.xlsx» — Andijon tumani MMTB, bog'chalar ro'yxati;
 *   • «Қозонхонада Wi-Fi ишлаши.xlsx» — Andijon tumani MMTB maktablari.
 *
 * Bitta yadro, ikki chaqiruvchi: «Qo'lda boshqarish» sahifasidagi tugma
 * (`SimulationService`) va `npm run seed:andijon` (`run-seed-andijon.ts`).
 *
 * ⚠️⚠️ MUASSASA VA QOZONXONA EXCEL IMPORT KABI YOZILADI: aynan
 * `buildImportPlan` + `applyImportPlan` (`boiler-import.core.ts`). Ikkinchi
 * yozuvchi bo'lsa, bir kuni bu obyektlar paneldan import qilinganlardan
 * farq qilib qolardi. Mavjud muassasa qayta yaratilmaydi.
 *
 * ⚠️⚠️ HAQIQIY PLATASI BOR KOTYOLGA TEGILMAYDI va tarixi bor kotyolga
 * sun'iy tarix YOZILMAYDI: aks holda haqiqiy graduslar soxtasi bilan bitta
 * grafikda aralashardi.
 */
import { randomBytes, createHash } from 'node:crypto';
import { In, type DataSource, type EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  AuditAction,
  BoilerStatus,
  DeviceType,
  ProbeKind,
} from '../../common/constants/enums';
import { AuditLog } from '../../database/entities/audit-log.entity';
import { Boiler } from '../../database/entities/boiler.entity';
import { BoilerSimulation } from '../../database/entities/boiler-simulation.entity';
import { Organization } from '../../database/entities/catalog.entities';
import { Device } from '../../database/entities/device.entity';
import { District } from '../../database/entities/district.entity';
import { SystemSetting } from '../../database/entities/system-setting.entity';
import { TelemetryReading } from '../../database/entities/telemetry-reading.entity';
import {
  resolveBoilerStatus,
  type StatusThresholds,
} from '../../helpers/boiler-status.helper';
import {
  pointInGeometry,
  type GeoJsonGeometry,
} from '../../helpers/geo.helpers';
import {
  applyImportPlan,
  buildImportPlan,
  type ImportActor,
  type ImportPlan,
  type ParsedSheet,
} from '../boilers/import/boiler-import.core';
import {
  approach,
  naturalDelta,
  naturalStatuses,
  randomOutletFor,
  round2,
  sampleReading,
  targetFor,
  type Random,
  type SimulationTarget,
  type SimulationThresholds,
} from './simulation.math';

export const ANDIJON_DISTRICT_KEY = 'andijon';
export const SIM_DEVICE_PREFIX = 'demo-andijon-';

type Kind = 'school' | 'kindergarten';

interface AndijonObject {
  /** Fayldagi asl nom (kirillcha). */
  source: string;
  /** Tizimdagi nom; tuman qo'shimchasini («(Andijon)») import qo'shadi. */
  baseName: string;
  kind: Kind;
  /** Sun'iy plata identifikatori (prefikssiz). */
  code: string;
  /**
   * Xaritadagi hudud: bog'chalar faylidagi «ETK bo'linmasi» ustunidan
   * («Куйган» — tumanning g'arbi, «Анд» — sharqi). Maktablarda yo'q.
   */
  area?: Area;
}

type Area = 'kuygan' | 'andijon' | 'yangi-andijon';

const kg = (
  source: string,
  baseName: string,
  code: string,
  area: Area,
): AndijonObject => ({
  source,
  baseName,
  kind: 'kindergarten',
  code,
  area,
});

const school = (
  no: number,
  extra?: { source: string; name: string },
): AndijonObject => ({
  source: `${no}-сонли мактаб${extra ? ` (${extra.source})` : ''}`,
  baseName: `${no}-maktab${extra ? `, ${extra.name}` : ''}`,
  kind: 'school',
  code: `m${String(no).padStart(2, '0')}`,
});

/** 11 TA BOG'CHA — ro'yxatdan aralash (ikkala ETK bo'linmasidan). */
const KINDERGARTENS: AndijonObject[] = [
  kg('Янги Андижон 1-ДМТТ', 'Yangi Andijon 1-DMTT', 'd-ya01', 'yangi-andijon'),
  kg('2-МТМ', '2-MTM', 'd02', 'kuygan'),
  kg('5-МТМ', '5-MTM', 'd05', 'kuygan'),
  kg('8-МТМ', '8-MTM', 'd08', 'andijon'),
  kg('11-МТМ', '11-MTM', 'd11', 'kuygan'),
  kg('14-МТМ', '14-MTM', 'd14', 'andijon'),
  kg('19-МТМ', '19-MTM', 'd19', 'andijon'),
  kg('23-МТМ', '23-MTM', 'd23', 'kuygan'),
  kg('27-МТМ', '27-MTM', 'd27', 'andijon'),
  kg('31-МТМ', '31-MTM', 'd31', 'kuygan'),
  kg('35-МТМ', '35-MTM', 'd35', 'kuygan'),
];

/** 19 TA MAKTAB — Wi-Fi ro'yxatidagi 16 ta + 19-, 22- va 1-maktab. */
const SCHOOLS: AndijonObject[] = [
  school(8),
  school(14),
  school(16),
  school(20),
  school(25),
  school(26),
  school(35),
  school(37),
  school(38),
  school(40),
  school(43),
  school(44),
  school(45),
  school(49),
  school(56, { source: '10 -ДИМИ', name: '10-DIMI' }),
  school(57),
  school(19),
  school(22),
  school(1),
];

/**
 * ANDIJON TUMANI AHOLI PUNKTLARI (OpenStreetMap, ODbL; 2026-12-07,
 * tuman chegarasi ichidagilari). Excel fayllarda manzil ham, koordinata
 * ham yo'q — muassasa shu punktlardan birining atrofiga qo'yiladi.
 *
 * ⚠️ Joy TAXMINIY: haqiqiy koordinata ma'lum bo'lsa, kotyol kartasida
 * to'g'rilanadi. Mavjud koordinataga bu yerda hech qachon tegilmaydi.
 */
const SETTLEMENTS: Array<{
  name: string;
  lat: number;
  lng: number;
  town?: boolean;
}> = [
  { name: 'Kuyganyor', lat: 40.85677, lng: 72.31353, town: true },
  { name: 'Xartum', lat: 40.74413, lng: 72.40783, town: true },
  { name: 'Gumbaz', lat: 40.7181, lng: 72.33457, town: true },
  { name: 'Zavrak', lat: 40.72468, lng: 72.43595, town: true },
  { name: 'Yangi Andijon', lat: 40.79869, lng: 72.44273, town: true },
  { name: 'Akyar', lat: 40.83215, lng: 72.33142 },
  { name: 'Aral', lat: 40.87725, lng: 72.5016 },
  { name: 'Atchapar', lat: 40.7873, lng: 72.51007 },
  { name: 'Ayranchi', lat: 40.81761, lng: 72.29137 },
  { name: 'Ayrilish', lat: 40.81001, lng: 72.36995 },
  { name: 'Butakara', lat: 40.8467, lng: 72.42583 },
  { name: 'Chem', lat: 40.72546, lng: 72.34349 },
  { name: 'Chilanmazar', lat: 40.74438, lng: 72.49152 },
  { name: 'Chilan', lat: 40.73803, lng: 72.51789 },
  { name: 'Chumbagish', lat: 40.85463, lng: 72.3642 },
  { name: 'Dungkishlak', lat: 40.77252, lng: 72.41478 },
  { name: 'Ekintikin', lat: 40.79579, lng: 72.38729 },
  { name: 'Gulistan', lat: 40.7583, lng: 72.46131 },
  { name: 'Jevachi', lat: 40.75348, lng: 72.42722 },
  { name: 'Karakalpak', lat: 40.86406, lng: 72.35459 },
  { name: 'Karatut', lat: 40.73832, lng: 72.33757 },
  { name: 'Kusharyk', lat: 40.82049, lng: 72.32467 },
  { name: 'Qurama', lat: 40.72864, lng: 72.38002 },
  { name: 'Quruqqayrag‘och', lat: 40.86551, lng: 72.50557 },
  { name: 'Ravvat', lat: 40.8493, lng: 72.44852 },
  { name: 'Talmazar', lat: 40.81647, lng: 72.30545 },
  { name: 'Yangiabad', lat: 40.87805, lng: 72.40118 },
];

/** «Куйган» ETK hududi — tumanning g'arbi (Kuyganyor tomoni). */
const KUYGAN_MAX_LNG = 72.39;

const GROUPS = [
  {
    fileName: '2.8.0 bog‘chalar.xlsx',
    tag: 'demo:andijon:bogchalar',
    items: KINDERGARTENS,
  },
  {
    fileName: 'Қозонхонада Wi-Fi ишлаши.xlsx',
    tag: 'demo:andijon:maktablar',
    items: SCHOOLS,
  },
];

/** Grafik uchun tarix: so'nggi 48 soat, har daqiqada (haqiqiy plata kabi). */
const HISTORY_HOURS = 48;
const STEP_MS = 60_000;
const INSERT_BATCH = 2000;

const markerOf = (tag: string): string => `[import:${tag}]`;

const sha256 = (value: string): string =>
  createHash('sha256').update(value.trim()).digest('hex');

function sheetOf(items: AndijonObject[]): ParsedSheet {
  return {
    date: null,
    rows: items.map((item, index) => ({
      excelRow: index + 1,
      rawName: item.source,
      key: `${item.kind === 'school' ? 'M' : 'D'}:${item.baseName}`,
      baseName: item.baseName,
      kind: item.kind,
      houses: 1,
      boilers: 1,
      central: false,
      remark: null,
    })),
  };
}

/** Toshkent kunining boshi (UTC instant). */
function tashkentMidnight(now: Date): Date {
  const local = new Date(now.getTime() + 5 * 3_600_000);
  return new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) -
      5 * 3_600_000,
  );
}

async function loadContext(ds: DataSource): Promise<{
  district: District;
  status: StatusThresholds;
  sim: SimulationThresholds;
}> {
  const district = await ds
    .getRepository(District)
    .findOne({ where: { key: ANDIJON_DISTRICT_KEY } });
  if (!district) {
    throw new Error(`«${ANDIJON_DISTRICT_KEY}» tumani bazada yo‘q`);
  }
  const setting = await ds
    .getRepository(SystemSetting)
    .findOne({ where: { scope: 'default' } });
  if (!setting)
    throw new Error('Tizim sozlamalari yo‘q — avval `npm run seed`');
  return {
    district,
    status: {
      activeMinC: setting.activeMinC,
      mediumMinC: setting.mediumMinC,
      criticalMinC: setting.criticalMinC,
      offlineAfterMinutes: setting.offlineAfterMinutes,
    },
    sim: {
      activeMinC: setting.activeMinC,
      mediumMinC: setting.mediumMinC,
      criticalMinC: setting.criticalMinC,
      overheatC: setting.overheatC,
      minDeltaC: setting.minDeltaC,
    },
  };
}

// ───────────────────────── Reja (oldindan ko'rish) ─────────────────────────

export type AndijonRowState =
  /** Muassasa ham, qozonxona ham yangi yaratiladi. */
  | 'new'
  /** Qozonxona bor, sun'iy plata ulanadi. */
  | 'attach'
  /** Allaqachon qo'lda boshqariladi — tegilmaydi. */
  | 'simulated'
  /** Haqiqiy plata ulangan — tegilmaydi. */
  | 'real_device'
  /** Muassasa bor, lekin qozonxonasi yo'q — import yaratadi. */
  | 'new_boiler';

export interface AndijonPreview {
  district: string;
  rows: Array<{ name: string; kind: Kind; state: AndijonRowState }>;
  totals: Record<AndijonRowState, number>;
}

/** Bazaga HECH NARSA yozmaydi. */
export async function previewAndijon(ds: DataSource): Promise<AndijonPreview> {
  const { district } = await loadContext(ds);
  const rows: AndijonPreview['rows'] = [];
  for (const group of GROUPS) {
    const plan = await buildImportPlan(ds.manager, {
      sheet: sheetOf(group.items),
      serials: new Map(),
      district,
      fileName: group.fileName,
      tag: group.tag,
    });
    for (const [index, item] of group.items.entries()) {
      const row = plan.rows[index];
      const boiler = await findBoiler(ds, row.name, district.key);
      rows.push({
        name: row.name,
        kind: item.kind,
        state: boiler
          ? await stateOf(ds, boiler.id, item)
          : row.organizationId
            ? 'new_boiler'
            : 'new',
      });
    }
  }
  const totals: Record<AndijonRowState, number> = {
    new: 0,
    attach: 0,
    simulated: 0,
    real_device: 0,
    new_boiler: 0,
  };
  rows.forEach((row) => (totals[row.state] += 1));
  return { district: district.name, rows, totals };
}

async function findBoiler(
  ds: DataSource,
  name: string,
  districtKey: string,
): Promise<Boiler | null> {
  const org = await ds
    .getRepository(Organization)
    .createQueryBuilder('o')
    .where('o.district_key = :districtKey', { districtKey })
    .andWhere('LOWER(o.name) = LOWER(:name)', { name })
    .getOne();
  if (!org) return null;
  return ds.getRepository(Boiler).findOne({
    where: { organizationId: org.id, isArchived: false },
    order: { createdAt: 'ASC' },
  });
}

async function stateOf(
  ds: DataSource,
  boilerId: string,
  item: AndijonObject,
): Promise<AndijonRowState> {
  if (await ds.getRepository(BoilerSimulation).exist({ where: { boilerId } })) {
    return 'simulated';
  }
  const devices = await ds
    .getRepository(Device)
    .find({ where: { boilerId }, select: { id: true, deviceId: true } });
  const real = devices.some(
    (device) => device.deviceId !== `${SIM_DEVICE_PREFIX}${item.code}`,
  );
  return real ? 'real_device' : 'attach';
}

// ───────────────────────── Yozish ─────────────────────────

export interface AndijonReport {
  organizationsCreated: number;
  boilersCreated: number;
  /** Qo'lda boshqarishga qo'shilgan kotyollar, holati bilan. */
  simulated: Array<{ name: string; status: BoilerStatus }>;
  skipped: Array<{ name: string; reason: string }>;
  /** Xaritaga joylashtirilgan (koordinatasi yo'q edi) kotyollar soni. */
  placed: number;
}

/**
 * QO'SHISH — qayta chaqirish xavfsiz (bori o'tkazib yuboriladi).
 *
 * ⚠️ Holatlar TASODIFIY va tabiiy ulushda (`naturalStatuses`): ko'pchilik
 * faol, qolgani o'rta / ishlamayapti / aloqa yo'q, maktab va bog'chalar
 * orasida aralash.
 */
export async function applyAndijon(
  ds: DataSource,
  actor: ImportActor,
  options: { now?: Date; rnd?: Random } = {},
): Promise<AndijonReport> {
  const rnd = options.rnd ?? Math.random;
  const now = options.now ?? new Date();
  const ctx = await loadContext(ds);
  const report: AndijonReport = {
    organizationsCreated: 0,
    boilersCreated: 0,
    simulated: [],
    skipped: [],
    placed: 0,
  };

  // ─── 1. Muassasa + qozonxona: AYNAN Excel import yo'li ───
  const plans: Array<{ plan: ImportPlan; items: AndijonObject[] }> = [];
  for (const group of GROUPS) {
    const plan = await buildImportPlan(ds.manager, {
      sheet: sheetOf(group.items),
      serials: new Map(),
      district: ctx.district,
      fileName: group.fileName,
      tag: group.tag,
    });
    const result = await applyImportPlan(ds, plan, actor);
    report.organizationsCreated += result.organizationsCreated;
    report.boilersCreated += result.boilersCreated;
    plans.push({ plan, items: group.items });
  }

  // ─── 2. Qaysi kotyollar qo'lda boshqarishga o'tadi ───
  const eligible: Array<{ name: string; item: AndijonObject; boiler: Boiler }> =
    [];
  // Xaritaga qo'yiladiganlar — qo'lda boshqariladigan HAMMA (yangi va bori).
  const placeable: Array<{ item: AndijonObject; boiler: Boiler }> = [];
  for (const { plan, items } of plans) {
    for (const [index, item] of items.entries()) {
      const name = plan.rows[index].name;
      const boiler = await findBoiler(ds, name, ctx.district.key);
      if (!boiler) {
        report.skipped.push({ name, reason: 'qozonxona topilmadi' });
        continue;
      }
      const state = await stateOf(ds, boiler.id, item);
      if (state === 'simulated') {
        report.skipped.push({ name, reason: 'allaqachon qo‘lda boshqariladi' });
        placeable.push({ item, boiler });
        continue;
      }
      if (state === 'real_device') {
        report.skipped.push({ name, reason: 'haqiqiy plata ulangan' });
        continue;
      }
      eligible.push({ name, item, boiler });
      placeable.push({ item, boiler });
    }
  }

  // ─── 3. Tasodifiy, tabiiy taqsimot + sun'iy plata + tarix ───
  const statuses = naturalStatuses(eligible.length, rnd);
  for (const [index, entry] of eligible.entries()) {
    const status = statuses[index];
    const target = targetFor(status, ctx.sim, rnd);
    await attachSimulation(ds, {
      ...entry,
      status,
      target,
      ctx,
      now,
      rnd,
      actorLabel: actor.label,
    });
    report.simulated.push({ name: entry.name, status });
  }

  // ─── 4. Xaritaga: koordinatasi YO'Q kotyollar aholi punkti atrofiga ───
  report.placed = await placeOnMap(ds, ctx.district, placeable, rnd);
  return report;
}

/**
 * KOORDINATASI YO'Q KOTYOLLARNI XARITAGA QO'YISH.
 *
 * ⚠️⚠️ Mavjud koordinataga TEGILMAYDI (qayta o'qib tekshiriladi): prodda
 * kotyolning haqiqiy joyi kiritilgan bo'lishi mumkin va uni taxminiy
 * nuqta bilan bosib ketish ma'lumotni buzardi.
 *
 * ⚠️ Nuqta tuman chegarasi ICHIDA va boshqa kotyollardan kamida 350 m
 * uzoqda — aks holda belgilar ustma-ust tushib, xaritada bitta bo'lib
 * ko'rinardi.
 *
 * @returns joylashtirilgan kotyollar soni.
 */
async function placeOnMap(
  ds: DataSource,
  district: District,
  entries: Array<{ item: AndijonObject; boiler: Boiler }>,
  rnd: Random,
): Promise<number> {
  const boilers = ds.getRepository(Boiler);
  const geometry = district.geometry as GeoJsonGeometry | null;
  const taken = (
    await boilers
      .createQueryBuilder('b')
      .select(['b.lat AS lat', 'b.lng AS lng'])
      .where('b.district_id = :id', { id: district.id })
      .andWhere('b.lat IS NOT NULL AND b.lng IS NOT NULL')
      .getRawMany<{ lat: string; lng: string }>()
  ).map((row) => ({ lat: Number(row.lat), lng: Number(row.lng) }));

  let placed = 0;
  for (const { item, boiler } of entries) {
    const current = await boilers.findOne({
      where: { id: boiler.id },
      select: { id: true, lat: true, lng: true },
    });
    if (!current || current.lat !== null || current.lng !== null) continue;
    const point = pointNearSettlement(item, geometry, taken, rnd);
    if (!point) continue;
    await boilers.update(boiler.id, point);
    taken.push(point);
    placed += 1;
  }
  return placed;
}

const METERS_PER_DEGREE = 111_320;

function distanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = (a.lat - b.lat) * METERS_PER_DEGREE;
  const dLng =
    (a.lng - b.lng) * METERS_PER_DEGREE * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

/**
 * Aholi punkti atrofida tasodifiy nuqta: bog'cha — o'z ETK hududidan,
 * maktab — butun tumandan (shaharchalarga uch baravar ko'p tushadi).
 */
function pointNearSettlement(
  item: AndijonObject,
  geometry: GeoJsonGeometry | null,
  taken: Array<{ lat: number; lng: number }>,
  rnd: Random,
): { lat: number; lng: number } | null {
  const pool = SETTLEMENTS.filter((place) =>
    item.area === 'yangi-andijon'
      ? place.name === 'Yangi Andijon'
      : item.area === 'kuygan'
        ? place.lng < KUYGAN_MAX_LNG
        : item.area === 'andijon'
          ? place.lng >= KUYGAN_MAX_LNG
          : true,
  );
  const weighted = pool.flatMap((place) =>
    place.town ? [place, place, place] : [place],
  );
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const place = weighted[Math.floor(rnd() * weighted.length)];
    // ⚠️ Kamida 150 m — nuqta aholi punkti yozuvining ustiga tushmasin.
    const radius = 150 + (place.town ? 1200 : 650) * Math.sqrt(rnd());
    const angle = rnd() * 2 * Math.PI;
    const point = {
      lat:
        Math.round(
          (place.lat + (radius * Math.cos(angle)) / METERS_PER_DEGREE) * 1e6,
        ) / 1e6,
      lng:
        Math.round(
          (place.lng +
            (radius * Math.sin(angle)) /
              (METERS_PER_DEGREE * Math.cos((place.lat * Math.PI) / 180))) *
            1e6,
        ) / 1e6,
    };
    if (geometry && !pointInGeometry(point.lng, point.lat, geometry)) continue;
    if (taken.some((other) => distanceMeters(other, point) < 350)) continue;
    return point;
  }
  return null;
}

async function attachSimulation(
  ds: DataSource,
  input: {
    name: string;
    item: AndijonObject;
    boiler: Boiler;
    status: BoilerStatus;
    target: SimulationTarget;
    ctx: Awaited<ReturnType<typeof loadContext>>;
    now: Date;
    rnd: Random;
    actorLabel: string;
  },
): Promise<void> {
  const { boiler, item, target, ctx, now, rnd } = input;
  const code = `${SIM_DEVICE_PREFIX}${item.code}`;

  await ds.transaction(async (manager) => {
    const devices = manager.getRepository(Device);
    let device = await devices.findOne({ where: { deviceId: code } });
    if (!device) {
      const apiKey = randomBytes(16).toString('hex');
      device = await devices.save(
        devices.create({
          deviceId: code,
          name: `ESP32 — ${item.baseName}`,
          note: 'Sun’iy plata — graduslar «Sozlamalar → Boshqarish» sahifasidan',
          deviceType: DeviceType.KOTYOL,
          apiKeyHash: sha256(apiKey),
          apiKeyPreview: apiKey.slice(-6),
          tokenIssuedAt: now,
          boilerId: boiler.id,
          districtId: ctx.district.id,
          organizationId: boiler.organizationId,
          isActive: true,
          allowSharedToken: false,
          firmwareVersion: '2.1.0',
        }),
      );
    } else if (device.boilerId !== boiler.id) {
      await devices.update(device.id, { boilerId: boiler.id });
    }

    /*
     * ⚠️ Tarix FAQAT o'lchovi bo'lmagan kotyolga. Kotyolda allaqachon
     * graduslar bo'lsa (masalan oldingi demo), u o'z holicha qoladi va
     * jonli oqim shu nuqtadan davom etadi.
     */
    const history = boiler.lastReadingAt
      ? null
      : buildHistory({
          boilerId: boiler.id,
          status: input.status,
          target,
          ctx,
          now,
          rnd,
        });

    if (history && history.points.length > 0) {
      const rows: Array<QueryDeepPartialEntity<TelemetryReading>> =
        history.points.map((point) => ({
          deviceId: device.id,
          boilerId: boiler.id,
          temperature: point.outlet,
          outletTemperature: point.outlet,
          inletTemperature: point.inlet,
          probe: ProbeKind.BOTH,
          status: point.status,
          recordedAt: point.at,
          measuredAt: null,
          rawPayload: {
            deviceId: code,
            inlet_temperature_c: point.inlet,
            outlet_temperature_c: point.outlet,
            source: 'simulation',
          },
        }));
      for (let start = 0; start < rows.length; start += INSERT_BATCH) {
        await manager
          .getRepository(TelemetryReading)
          .insert(rows.slice(start, start + INSERT_BATCH));
      }
      const last = history.points[history.points.length - 1];
      await devices.update(device.id, {
        lastSeenAt: last.at,
        readingsCount: String(rows.length),
      });
      await manager.getRepository(Boiler).update(boiler.id, {
        lastTemperature: last.outlet,
        lastOutletTemperature: last.outlet,
        lastInletTemperature: last.inlet,
        lastReadingAt: last.at,
        currentStatus: history.currentStatus,
        statusChangedAt: history.statusChangedAt,
        todayAvgTemperature: history.todayAvg,
      });
    } else if (!target.connected) {
      /* ⚠️ Tarixsiz kotyol — o'lchov umuman yo'q, holat o'zi «Aloqa yo'q». */
      await manager.getRepository(Boiler).update(boiler.id, {
        currentStatus: BoilerStatus.OFFLINE,
      });
    }

    await manager.getRepository(BoilerSimulation).insert({
      boilerId: boiler.id,
      deviceId: device.id,
      targetOutletC: target.outletC,
      targetInletC: target.inletC,
      currentOutletC: target.outletC,
      currentInletC: target.inletC,
      connected: target.connected,
      lastTickAt: history?.points[history.points.length - 1]?.at ?? null,
      updatedByLabel: input.actorLabel.slice(0, 160),
    });
  });
}

interface HistoryPoint {
  at: Date;
  outlet: number;
  inlet: number;
  status: BoilerStatus;
}

/**
 * 48 SOATLIK TARIX — holatga mos «hayot».
 *
 *   • faol / o'rta — maqsad atrofida, kunlik to'lqin bilan;
 *   • ishlamayapti — bir necha soat oldin faol ishlab turgan, keyin
 *     to'xtab asta soviydi (haqiqiy to'xtagan kotyol shunday ko'rinadi);
 *   • aloqa yo'q — odatdagidek ishlab turgan, bir necha soatdan beri jim.
 *
 * ⚠️ Har kotyolning o'lchov soniyasi o'zi (0–59 s siljish va ±2 s titrash):
 * hamma plata aynan :00 da yuborgan manzara tabiiy emas.
 */
function buildHistory(input: {
  boilerId: string;
  status: BoilerStatus;
  target: SimulationTarget;
  ctx: Awaited<ReturnType<typeof loadContext>>;
  now: Date;
  rnd: Random;
}): {
  points: HistoryPoint[];
  currentStatus: BoilerStatus;
  statusChangedAt: Date;
  todayAvg: number | null;
} {
  const { target, ctx, now, rnd } = input;
  const offsetMs = Math.floor(rnd() * 59_000);
  const steps = (HISTORY_HOURS * 3_600_000) / STEP_MS;
  const silentFrom =
    input.status === BoilerStatus.OFFLINE
      ? now.getTime() - (1.5 + rnd() * 28.5) * 3_600_000
      : Infinity;

  // «Ishlamayapti»: shu paytgacha faol edi, keyin soviy boshladi.
  const stoppedAt =
    input.status === BoilerStatus.INACTIVE
      ? now.getTime() - (2 + rnd() * 18) * 3_600_000
      : Infinity;
  const workingOutlet = randomOutletFor(BoilerStatus.ACTIVE, ctx.sim, rnd);
  const workingInlet = round2(
    workingOutlet - naturalDelta(workingOutlet, ctx.sim, rnd),
  );

  const points: HistoryPoint[] = [];
  for (let step = steps; step >= 1; step -= 1) {
    const at = new Date(
      now.getTime() - step * STEP_MS + offsetMs - 60_000 + (rnd() - 0.5) * 4000,
    );
    if (at.getTime() > silentFrom || at.getTime() >= now.getTime()) break;

    let baseOutlet = target.outletC;
    let baseInlet = target.inletC;
    let targetOutlet = target.outletC;
    let targetInlet = target.inletC;
    if (at.getTime() < stoppedAt) {
      if (Number.isFinite(stoppedAt)) {
        baseOutlet = targetOutlet = workingOutlet;
        baseInlet = targetInlet = workingInlet;
      }
    } else if (Number.isFinite(stoppedAt)) {
      const since = at.getTime() - stoppedAt;
      baseOutlet = approach(workingOutlet, target.outletC, since, 40 * 60_000);
      baseInlet = approach(workingInlet, target.inletC, since, 40 * 60_000);
    }

    const sample = sampleReading({
      at,
      phaseKey: input.boilerId,
      baseOutlet,
      baseInlet,
      targetOutlet,
      targetInlet,
      thresholds: ctx.sim,
      rnd,
    });
    points.push({
      at,
      outlet: sample.outlet,
      inlet: sample.inlet,
      status: resolveBoilerStatus(
        { temperature: sample.outlet, lastReadingAt: at, now: at },
        ctx.status,
      ),
    });
  }

  const last = points[points.length - 1];
  const currentStatus = last
    ? resolveBoilerStatus(
        { temperature: last.outlet, lastReadingAt: last.at, now },
        ctx.status,
      )
    : BoilerStatus.OFFLINE;

  // Holat qachondan beri shunday — o'lchovlar ketma-ketligidan.
  let statusChangedAt = points[0]?.at ?? now;
  if (currentStatus === BoilerStatus.OFFLINE && last) {
    statusChangedAt = new Date(
      last.at.getTime() + ctx.status.offlineAfterMinutes * 60_000,
    );
  } else {
    for (let i = points.length - 1; i > 0; i -= 1) {
      if (points[i - 1].status !== currentStatus) {
        statusChangedAt = points[i].at;
        break;
      }
    }
  }

  const midnight = tashkentMidnight(now).getTime();
  const today = points.filter((point) => point.at.getTime() >= midnight);
  const todayAvg = today.length
    ? round2(today.reduce((sum, point) => sum + point.outlet, 0) / today.length)
    : null;

  return { points, currentStatus, statusChangedAt, todayAvg };
}

// ───────────────────────── Olib tashlash ─────────────────────────

/**
 * Sun'iy o'lchov sikli (`SimulationService.feed`) shu qulf ostida ishlaydi.
 * Olib tashlash ham uni oladi: sikl yarmida qolgan o'lchov o'chirilayotgan
 * plataga yozilib qolmasin.
 */
export const SIMULATION_FEED_LOCK = `hashtext('simulation-feed')`;

/** Ikki nusxa (tugma + CLI, yoki ikki server) bir vaqtda o'chirmasin. */
const REMOVAL_LOCK = `hashtext('andijon-demo-remove')`;

/** Excel import bilan AYNI qulf (`boiler-import.core.ts`). */
const IMPORT_LOCK = `hashtext('import-qozonxonalar')`;

/** O'lchovlar bo'lib-bo'lib o'chiriladi — bitta ulkan DELETE jadvalni uzoq qulflardi. */
const READING_DELETE_BATCH = 5000;

export type AndijonKeptReason =
  /** Demodan OLDIN bor edi (haqiqiy) — faqat demo plata uziladi. */
  | 'existing'
  /** Demo yaratgan, lekin keyin haqiqiy plata yoki o'lchov kelgan. */
  | 'real_data';

export interface AndijonRemovalPlan {
  district: string;
  /** O'chiriladigan demo qozonxonalar — shu kod yaratgan. */
  boilersRemoved: Array<{ id: string; name: string }>;
  /** QOLADIGAN qozonxonalar: ulardan faqat demo plata uziladi. */
  boilersKept: Array<{ id: string; name: string; reason: AndijonKeptReason }>;
  organizationsRemoved: number;
  /** `demo-andijon-…` sun'iy platalar. */
  devices: number;
  /** Shu platalarning o'lchovlari (soxta graduslar). */
  readings: number;
  /** Demo graduslar ochgan XAVF hodisalari. */
  incidents: number;
  alerts: number;
  /**
   * Belgisi yoki identifikatori mos, lekin ANDIJON TUMANIDAN TASHQARIDA —
   * TEGILMAYDI. Normal holatda 0.
   */
  outsideDistrict: number;
}

export interface AndijonRemovalReport extends AndijonRemovalPlan {
  finishedAt: string;
}

interface RemovalTargets {
  plan: AndijonRemovalPlan;
  deviceIds: string[];
  /** Qulflanadigan qozonxonalar: o'chadigan + qoladigan. */
  candidateBoilerIds: string[];
  removeBoilerIds: string[];
  /**
   * Qoladigan, lekin demodan BOSHQA o'lchovi yo'q qozonxonalar: oxirgi
   * graduslari demo platanikidir va tozalanadi.
   */
  resetBoilerIds: string[];
  incidentIds: string[];
  alertIds: string[];
  organizationIds: string[];
}

async function andijonDistrict(manager: EntityManager): Promise<District> {
  const district = await manager
    .getRepository(District)
    .findOne({ where: { key: ANDIJON_DISTRICT_KEY } });
  if (!district) {
    throw new Error(`«${ANDIJON_DISTRICT_KEY}» tumani bazada yo‘q`);
  }
  return district;
}

/**
 * NIMA O'CHADI, NIMA QOLADI — bazaga hech narsa yozmaydi.
 *
 * ⚠️ Oldindan bor qozonxonada faqat demo plata ULANGANDAN KEYIN ochilgan
 * hodisa va ogohlantirish olinadi (yoki shu plata nomidan ochilgani):
 * demodan oldingi tarix — haqiqiy tarix.
 */
async function collectTargets(
  manager: EntityManager,
  district: District,
): Promise<RemovalTargets> {
  const codes = GROUPS.flatMap((group) => group.items).map(
    (item) => `${SIM_DEVICE_PREFIX}${item.code}`,
  );
  const patterns = GROUPS.map((group) => `%${markerOf(group.tag)}%`);
  let outsideDistrict = 0;

  // ─── 1. Demo platalar: aniq 30 ta identifikator, faqat Andijon tumani ───
  const devices = await manager.query<
    Array<{
      id: string;
      boiler_id: string | null;
      created_at: Date;
      ok: boolean;
    }>
  >(
    `SELECT d.id, d.boiler_id, d.created_at,
            COALESCE(COALESCE(b.district_id, d.district_id) = $2, false) AS ok
       FROM devices d
       LEFT JOIN boilers b ON b.id = d.boiler_id
      WHERE d.device_id = ANY($1)`,
    [codes, district.id],
  );
  const demo = devices.filter((device) => device.ok);
  outsideDistrict += devices.length - demo.length;
  const deviceIds = demo.map((device) => device.id);

  // Har qozonxonaga demo plata qachon ulangan (eng ertasi).
  const demoSince = new Map<string, Date>();
  for (const device of demo) {
    if (!device.boiler_id) continue;
    const prev = demoSince.get(device.boiler_id);
    if (!prev || device.created_at < prev) {
      demoSince.set(device.boiler_id, device.created_at);
    }
  }

  // ─── 2. Demo import belgisi bor qozonxonalar (faqat Andijon tumani) ───
  const marked = await manager.query<Array<{ id: string; ok: boolean }>>(
    `SELECT b.id, b.district_id = $2 AS ok
       FROM boilers b
      WHERE b.note LIKE ANY($1)`,
    [patterns, district.id],
  );
  const markedIds = new Set(
    marked.filter((row) => row.ok).map((row) => row.id),
  );
  outsideDistrict += marked.length - markedIds.size;

  // ─── 3. Har qozonxona: o'chadimi yoki qoladimi ───
  const candidateBoilerIds = [...new Set([...markedIds, ...demoSince.keys()])];
  const boilers = candidateBoilerIds.length
    ? await manager.query<
        Array<{
          id: string;
          name: string;
          other_devices: number;
          other_readings: number;
        }>
      >(
        `SELECT b.id,
                COALESCE(o.name, b.lot_number, b.address, b.id::text) AS name,
                (SELECT count(*)::int FROM devices d
                  WHERE d.boiler_id = b.id
                    AND NOT (d.id = ANY($2))) AS other_devices,
                (SELECT count(*)::int FROM (
                   SELECT 1 FROM telemetry_readings r
                    WHERE r.boiler_id = b.id
                      AND NOT (r.device_id = ANY($2))
                    LIMIT 1) x) AS other_readings
           FROM boilers b
           LEFT JOIN organizations o ON o.id = b.organization_id
          WHERE b.id = ANY($1) AND b.district_id = $3
          ORDER BY name`,
        [candidateBoilerIds, deviceIds, district.id],
      )
    : [];

  const boilersRemoved: AndijonRemovalPlan['boilersRemoved'] = [];
  const boilersKept: AndijonRemovalPlan['boilersKept'] = [];
  const resetBoilerIds: string[] = [];
  const resetSince: Date[] = [];
  for (const boiler of boilers) {
    const realData = boiler.other_devices > 0 || boiler.other_readings > 0;
    if (markedIds.has(boiler.id) && !realData) {
      boilersRemoved.push({ id: boiler.id, name: boiler.name });
      continue;
    }
    boilersKept.push({
      id: boiler.id,
      name: boiler.name,
      reason: markedIds.has(boiler.id) ? 'real_data' : 'existing',
    });
    const since = demoSince.get(boiler.id);
    if (!realData && since) {
      resetBoilerIds.push(boiler.id);
      resetSince.push(since);
    }
  }
  const removeBoilerIds = boilersRemoved.map((boiler) => boiler.id);

  // ─── 4. Hodisalar ───
  const incidents = await manager.query<Array<{ id: string }>>(
    `SELECT i.id FROM incidents i WHERE i.boiler_id = ANY($1)
     UNION
     SELECT i.id FROM incidents i WHERE i.device_id = ANY($2)
     UNION
     SELECT i.id FROM incidents i
       JOIN unnest($3::uuid[], $4::timestamptz[]) AS s(boiler_id, since)
         ON s.boiler_id = i.boiler_id
      WHERE i.created_at >= s.since`,
    [removeBoilerIds, deviceIds, resetBoilerIds, resetSince],
  );

  // ─── 5. Ogohlantirishlar (o'chadigan qozonxonaniki FK CASCADE bilan) ───
  const alerts = await manager.query<Array<{ id: string }>>(
    `SELECT a.id FROM alerts a WHERE a.boiler_id = ANY($1)
     UNION
     SELECT a.id FROM alerts a
       JOIN unnest($2::uuid[], $3::timestamptz[]) AS s(boiler_id, since)
         ON s.boiler_id = a.boiler_id
      WHERE a.created_at >= s.since`,
    [removeBoilerIds, resetBoilerIds, resetSince],
  );

  // ─── 6. Muassasalar: demo belgili, qozonxonasi qolmaydigan ───
  const orgs = await manager.query<Array<{ id: string; ok: boolean }>>(
    `SELECT o.id, o.district_key = $2 AS ok
       FROM organizations o
      WHERE o.note LIKE ANY($1)
        AND NOT EXISTS (
          SELECT 1 FROM boilers b
           WHERE b.organization_id = o.id AND NOT (b.id = ANY($3)))`,
    [patterns, district.key, removeBoilerIds],
  );
  const organizationIds = orgs.filter((org) => org.ok).map((org) => org.id);
  outsideDistrict += orgs.length - organizationIds.length;

  const [{ count: readings }] = deviceIds.length
    ? await manager.query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM telemetry_readings
          WHERE device_id = ANY($1)`,
        [deviceIds],
      )
    : [{ count: 0 }];

  return {
    plan: {
      district: district.name,
      boilersRemoved,
      boilersKept,
      organizationsRemoved: organizationIds.length,
      devices: deviceIds.length,
      readings,
      incidents: incidents.length,
      alerts: alerts.length,
      outsideDistrict,
    },
    deviceIds,
    candidateBoilerIds,
    removeBoilerIds,
    resetBoilerIds,
    incidentIds: incidents.map((row) => row.id),
    alertIds: alerts.map((row) => row.id),
    organizationIds,
  };
}

/** OLDINDAN KO'RISH — tugma bosilishidan oldin oynada ko'rsatiladi. */
export async function previewAndijonRemoval(
  ds: DataSource,
): Promise<AndijonRemovalPlan> {
  const district = await andijonDistrict(ds.manager);
  return (await collectTargets(ds.manager, district)).plan;
}

export class AndijonRemovalBusyError extends Error {
  constructor() {
    super('Demo ma’lumotlar hozir olib tashlanmoqda — kuting');
  }
}

/**
 * ANDIJON DEMO MA'LUMOTLARINI OLIB TASHLASH — «Boshqarish» sahifasidagi
 * tugma va `npm run seed:andijon -- --remove` (yadro bitta).
 *
 * Demo hisoblanadi FAQAT shu kod yozgani:
 *   • `demo-andijon-<kod>` platalari (aniq 30 ta identifikator), ularning
 *     o'lchovlari va boshqaruv qatori;
 *   • `[import:demo:andijon:…]` belgili qozonxona va muassasalar.
 *
 * ⚠️⚠️ HAQIQIY OBYEKTGA TEGILMAYDI, Andijon tumanida ham:
 *   • demo plata OLDINDAN BOR qozonxonaga ulangan bo'lsa — qozonxona
 *     QOLADI, faqat plata, uning o'lchovlari va u ochgan hodisalar
 *     olinadi, oxirgi graduslari tozalanadi;
 *   • demo yaratgan qozonxonaga keyin haqiqiy plata ulangan yoki haqiqiy
 *     o'lchov kelgan bo'lsa — u ham QOLADI.
 *
 * ⚠️⚠️ FAQAT ANDIJON TUMANI: belgi yoki identifikator mos kelsa ham,
 * boshqa tumandagi yozuv `outsideDistrict` da sanaladi va tegilmaydi.
 *
 * Tartib:
 *   1. sun'iy o'lchov to'xtatiladi (feed qulfi ostida);
 *   2. o'lchovlar bo'lib-bo'lib o'chiriladi;
 *   3. BITTA tranzaksiyada: ro'yxat qulf ostida QAYTA tuziladi, hodisalar,
 *      platalar, qozonxona va muassasalar, audit.
 * Yarmida to'xtasa — qayta bosish xavfsiz: qolgani topilib o'chiriladi.
 */
export async function removeAndijon(
  ds: DataSource,
  actor: ImportActor,
  options: { onProgress?: (readingsDeleted: number) => void } = {},
): Promise<AndijonRemovalReport> {
  const runner = ds.createQueryRunner();
  await runner.connect();
  try {
    const lock = (await runner.query(
      `SELECT pg_try_advisory_lock(${REMOVAL_LOCK}) AS locked`,
    )) as Array<{ locked: boolean }>;
    if (!lock[0]?.locked) throw new AndijonRemovalBusyError();
    try {
      return await removeLocked(ds, actor, options.onProgress);
    } finally {
      await runner.query(`SELECT pg_advisory_unlock(${REMOVAL_LOCK})`);
    }
  } finally {
    await runner.release();
  }
}

async function removeLocked(
  ds: DataSource,
  actor: ImportActor,
  onProgress?: (readingsDeleted: number) => void,
): Promise<AndijonRemovalReport> {
  const district = await andijonDistrict(ds.manager);
  const initial = await collectTargets(ds.manager, district);

  // ─── 1. Sun'iy o'lchovni to'xtatish ───
  if (initial.deviceIds.length) {
    await ds.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(${SIMULATION_FEED_LOCK})`);
      await tx.query(
        `DELETE FROM boiler_simulations WHERE device_id = ANY($1)`,
        [initial.deviceIds],
      );
      await tx.query(
        `UPDATE devices SET is_active = false WHERE id = ANY($1)`,
        [initial.deviceIds],
      );
    });
  }

  // ─── 2. O'lchovlar — bo'lib-bo'lib ───
  let readingsDeleted = 0;
  if (initial.deviceIds.length) {
    for (;;) {
      const [, count] = await ds.query<[unknown[], number]>(
        `DELETE FROM telemetry_readings
          WHERE id IN (
            SELECT id FROM telemetry_readings
             WHERE device_id = ANY($1)
             LIMIT ${READING_DELETE_BATCH})`,
        [initial.deviceIds],
      );
      readingsDeleted += count;
      onProgress?.(readingsDeleted);
      if (count < READING_DELETE_BATCH) break;
    }
  }

  // ─── 3. Qolgani — bitta tranzaksiyada ───
  return ds.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(${IMPORT_LOCK})`);
    /*
     * ⚠️ Qozonxonalar qulflanadi va ro'yxat QAYTA tuziladi: o'lchov
     * to'xtagandan beri «aloqa yo'q» hodisasi ochilgan bo'lishi mumkin,
     * u esa qozonxonani `ON DELETE RESTRICT` bilan ushlaydi.
     */
    const pre = await collectTargets(tx, district);
    if (pre.candidateBoilerIds.length) {
      await tx.query(`SELECT id FROM boilers WHERE id = ANY($1) FOR UPDATE`, [
        pre.candidateBoilerIds,
      ]);
    }
    const t = await collectTargets(tx, district);

    if (t.incidentIds.length) {
      await tx.query(
        `DELETE FROM incident_notifications WHERE incident_id = ANY($1)`,
        [t.incidentIds],
      );
      await tx.query(
        `DELETE FROM incident_events WHERE incident_id = ANY($1)`,
        [t.incidentIds],
      );
      await tx.query(`DELETE FROM incidents WHERE id = ANY($1)`, [
        t.incidentIds,
      ]);
    }
    if (t.alertIds.length) {
      await tx.query(`DELETE FROM alerts WHERE id = ANY($1)`, [t.alertIds]);
    }
    // Qolgan o'lchovlar va boshqaruv qatori plata bilan birga (FK CASCADE).
    if (t.deviceIds.length) {
      await tx.getRepository(Device).delete(t.deviceIds);
    }
    if (t.resetBoilerIds.length) {
      await tx.getRepository(Boiler).update(
        { id: In(t.resetBoilerIds) },
        {
          lastTemperature: null,
          lastOutletTemperature: null,
          lastInletTemperature: null,
          lastReadingAt: null,
          todayAvgTemperature: null,
          currentStatus: BoilerStatus.OFFLINE,
          statusChangedAt: new Date(),
        },
      );
    }
    if (t.removeBoilerIds.length) {
      await tx.getRepository(Boiler).delete(t.removeBoilerIds);
    }
    if (t.organizationIds.length) {
      await tx.getRepository(Organization).delete(t.organizationIds);
    }

    const report: AndijonRemovalReport = {
      ...t.plan,
      readings: readingsDeleted + t.plan.readings,
      finishedAt: new Date().toISOString(),
    };
    const changed =
      report.devices +
      report.readings +
      report.incidents +
      report.alerts +
      report.boilersRemoved.length +
      report.organizationsRemoved;
    if (changed > 0) {
      await tx.getRepository(AuditLog).save(
        tx.getRepository(AuditLog).create({
          userId: actor.userId,
          actorLabel: actor.label,
          action: AuditAction.DELETE,
          entityName: 'BoilerSimulation',
          entityId: null,
          summary:
            `Andijon tumani demo ma’lumotlari olib tashlandi: ` +
            `${report.boilersRemoved.length} ta demo qozonxona, ` +
            `${report.organizationsRemoved} ta muassasa, ` +
            `${report.devices} ta sun’iy plata, ${report.readings} ta o‘lchov, ` +
            `${report.incidents} ta hodisa` +
            (report.boilersKept.length
              ? `; ${report.boilersKept.length} ta haqiqiy qozonxona qoldi`
              : ''),
          after: {
            boilersRemoved: report.boilersRemoved.map((boiler) => boiler.name),
            boilersKept: report.boilersKept.map(
              (boiler) => `${boiler.name} (${boiler.reason})`,
            ),
            organizationsRemoved: report.organizationsRemoved,
            devices: report.devices,
            readings: report.readings,
            incidents: report.incidents,
            alerts: report.alerts,
            outsideDistrict: report.outsideDistrict,
          },
        }),
      );
    }
    return report;
  });
}
