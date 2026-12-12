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
import { In, type DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  BoilerStatus,
  DeviceType,
  ProbeKind,
} from '../../common/constants/enums';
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
  rollbackImport,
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

// ───────────────────────── Olib tashlash (faqat CLI) ─────────────────────────

/**
 * ANDIJON DEMO OBYEKTLARINI OLIB TASHLASH — sun'iy platalar (o'lchovlari
 * bilan), ular ochgan XAVF hodisalari, keyin Excel importni orqaga
 * qaytarish yo'li bilan qozonxona va muassasalar.
 *
 * ⚠️ Faqat SHU demo obyektlar: boshqa ma'lumotga tegilmaydi.
 */
export async function removeAndijon(
  ds: DataSource,
  actor: ImportActor,
): Promise<string[]> {
  const log: string[] = [];
  const codes = GROUPS.flatMap((group) => group.items).map(
    (item) => `${SIM_DEVICE_PREFIX}${item.code}`,
  );
  const simDevices = await ds
    .getRepository(Device)
    .find({ where: { deviceId: In(codes) } });

  const boilerIds = new Set(
    simDevices.map((d) => d.boilerId).filter((id): id is string => !!id),
  );
  for (const group of GROUPS) {
    const marked = await ds
      .getRepository(Boiler)
      .createQueryBuilder('b')
      .select('b.id', 'id')
      .where('b.note LIKE :m', { m: `%${markerOf(group.tag)}%` })
      .getRawMany<{ id: string }>();
    marked.forEach((row) => boilerIds.add(row.id));
  }

  await ds.transaction(async (tx) => {
    /*
     * ⚠️ Sun'iy graduslar ochgan hodisalar (incidents) qozonxonani
     * `ON DELETE RESTRICT` bilan ushlaydi — avval ular olinadi.
     */
    const ids = [...boilerIds];
    if (ids.length) {
      const incidents = await tx.query<Array<{ id: string }>>(
        `SELECT id FROM incidents WHERE boiler_id = ANY($1)`,
        [ids],
      );
      const incidentIds = incidents.map((row) => row.id);
      if (incidentIds.length) {
        await tx.query(
          `DELETE FROM incident_notifications WHERE incident_id = ANY($1)`,
          [incidentIds],
        );
        await tx.query(
          `DELETE FROM incident_events WHERE incident_id = ANY($1)`,
          [incidentIds],
        );
        await tx.query(`DELETE FROM incidents WHERE id = ANY($1)`, [
          incidentIds,
        ]);
        log.push(`✔ Hodisalar o‘chirildi: ${incidentIds.length}`);
      }
    }
    // O'lchovlar va boshqaruv qatori plata bilan birga o'chadi (FK CASCADE).
    if (simDevices.length) {
      await tx.getRepository(Device).delete(simDevices.map((d) => d.id));
    }
  });
  log.push(`✔ Sun’iy platalar o‘chirildi: ${simDevices.length}`);

  for (const group of GROUPS) {
    const report = await rollbackImport(ds, markerOf(group.tag), true, actor);
    log.push(
      `✔ ${group.fileName}: ${report.boilersToRemove} qozonxona, ${report.organizationsRemoved} muassasa olib tashlandi` +
        (report.boilersKept ? ` (${report.boilersKept} tasi qoldi)` : ''),
    );
  }
  return log;
}
