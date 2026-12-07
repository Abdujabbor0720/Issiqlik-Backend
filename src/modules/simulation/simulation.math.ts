import { BoilerStatus } from '../../common/constants/enums';

/**
 * QO'LDA BOSHQARILADIGAN KOTYOL — SUN'IY O'LCHOV HISOBI (sof funksiyalar).
 *
 * ⚠️⚠️ Holat bu yerda HISOBLANMAYDI: o'lchov oddiy telemetriya yo'lidan
 * o'tadi va holatni `resolveBoilerStatus` beradi (`telemetry.service.ts`).
 * Bu fayl faqat «qanday son yuborilsin» degan savolga javob beradi —
 * ikkinchi holat formulasi paydo bo'lsa, sahifadagi tanlov bilan xaritadagi
 * rang bir kuni farq qilib qolardi.
 */

/** Hisob uchun kerakli chegaralar (`system_settings` dan). */
export interface SimulationThresholds {
  activeMinC: number;
  mediumMinC: number;
  criticalMinC: number;
  overheatC: number;
  /** Sirkulyatsiya chegarasi: kirish↔chiqish farqi bundan kichik bo'lsa XAVF. */
  minDeltaC: number;
}

/** Tasodif manbai — testda qotiriladi. */
export type Random = () => number;

/** Qat'iy urug'li tasodif (seed) — testlar va takrorlanadigan manzara uchun. */
export function seededRandom(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Matndan 0…1 oralig'idagi barqaror son (kotyolga xos faza, siljish). */
export function hashUnit(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

export const round2 = (value: number): number => Math.round(value * 100) / 100;

/** `[min, max]` oralig'ida, o'rtaga yaqinroq (ikki tekis sonning o'rtachasi). */
function between(min: number, max: number, rnd: Random): number {
  return min + ((rnd() + rnd()) / 2) * (max - min);
}

/**
 * KUNLIK TO'LQIN (Toshkent vaqti): kunduzi issiqroq, tunda sovuqroq.
 *
 * ⚠️ Har kotyolning FAZASI o'zi (`phaseKey` dan, ±2 soat): hamma kotyol bir
 * daqiqada cho'qqiga chiqsa, grafiklar bir-biriga nusxadek o'xshab qolardi.
 */
export function dailyWave(at: Date, phaseKey: string, amplitude = 1.5): number {
  const shiftHours = (hashUnit(`${phaseKey}:phase`) - 0.5) * 4;
  const hour = ((at.getUTCHours() + 5) % 24) + at.getUTCMinutes() / 60;
  return Math.cos(((hour - 15 - shiftHours) / 24) * 2 * Math.PI) * amplitude;
}

/**
 * HARORAT QAYSI HOLAT ORALIG'IGA TUSHADI: `[pastki, yuqori)`.
 *
 * ⚠️ Chegara `resolveBoilerStatus` bilan AYNI: `faol ≥ active`,
 * `o'rta ≥ medium`, `ishlamayapti ≥ critical`. Yuqorida «faol» oralig'i
 * ortiqcha qizish chegarasida tugaydi — u ham alohida XAVF.
 */
export function bandOf(
  value: number,
  t: SimulationThresholds,
): { low: number; high: number } {
  const edges = [
    -55,
    t.criticalMinC,
    t.mediumMinC,
    t.activeMinC,
    t.overheatC,
    125,
  ];
  for (let i = 0; i < edges.length - 1; i += 1) {
    if (value < edges[i + 1]) return { low: edges[i], high: edges[i + 1] };
  }
  return { low: t.overheatC, high: 125 };
}

/**
 * O'LCHOV QIYMATI MAQSAD HOLATIDAN CHIQIB KETMASIN.
 *
 * ⚠️⚠️ To'lqin va shovqin 51 °C ni tunda 49 °C ga tushirib, superadmin
 * «faol» deb qo'ygan kotyolni o'z-o'zidan «o'rta» ga o'tkazardi. Qiymat
 * maqsad turgan oraliq ichida qoladi (chetidan `margin` uzoqda). Oraliq
 * juda tor bo'lsa — maqsadning o'zi.
 */
export function clampToBand(
  value: number,
  target: number,
  t: SimulationThresholds,
  margin = 0.4,
): number {
  const { low, high } = bandOf(target, t);
  const lo = low + margin;
  const hi = high - margin;
  if (lo >= hi) return target;
  return Math.min(hi, Math.max(lo, value));
}

/**
 * MAQSADGA ASTA-SEKIN YAQINLASHISH (eksponensial, `tauMs` doimiysi).
 *
 * ⚠️ Suv massasi bir daqiqada 64 °C dan 30 °C ga tushmaydi: grafikda tik
 * jarlik «qo'lda o'zgartirilgan» deb darhol ko'zga tashlanardi. τ = 3 daqiqa
 * bilan holat 1–5 daqiqada almashadi, chiziq esa tabiiy egiladi.
 */
export function approach(
  current: number,
  target: number,
  elapsedMs: number,
  tauMs: number,
): number {
  if (elapsedMs <= 0) return current;
  const next = target + (current - target) * Math.exp(-elapsedMs / tauMs);
  return Math.abs(next - target) < 0.3 ? target : round2(next);
}

export const APPROACH_TAU_MS = 3 * 60_000;

/** Ishlayotgan kotyolda kirish (obratka) chiqishdan qancha sovuq. */
export function naturalDelta(
  outletC: number,
  t: SimulationThresholds,
  rnd: Random,
): number {
  const floor = t.minDeltaC + 2;
  if (outletC >= t.activeMinC) {
    return round2(Math.max(floor, between(9, 14, rnd)));
  }
  if (outletC >= t.mediumMinC) {
    return round2(Math.max(floor, between(6, 9, rnd)));
  }
  return round2(between(3, 6, rnd));
}

/**
 * HOLATGA MOS TABIIY CHIQISH HARORATI.
 *
 * ⚠️ Chegaralardan HISOBLANADI, qotirilmaydi: sozlamada «faol» 55 °C qilinsa,
 * «Faol» tugmasi 52 °C ni tanlab, aslida «o'rta» kotyol yaratib qo'ymasligi
 * kerak.
 */
export function randomOutletFor(
  status: BoilerStatus,
  t: SimulationThresholds,
  rnd: Random,
): number {
  switch (status) {
    case BoilerStatus.MEDIUM:
      return round2(between(t.mediumMinC + 1.5, t.activeMinC - 1.5, rnd));
    case BoilerStatus.INACTIVE:
      return round2(
        between(
          t.criticalMinC + 6,
          Math.max(t.criticalMinC + 7, t.mediumMinC - 3),
          rnd,
        ),
      );
    // ⚠️ «Aloqa yo'q» — plata jim, oxirgi ma'lum harorat odatiy (ishlab turgan).
    case BoilerStatus.ACTIVE:
    case BoilerStatus.OFFLINE:
    default:
      return round2(
        between(
          t.activeMinC + 4,
          Math.min(t.activeMinC + 22, t.overheatC - 8),
          rnd,
        ),
      );
  }
}

/** Holat bo'yicha sozlama: maqsad chiqish/kirish harorati va aloqa. */
export interface SimulationTarget {
  outletC: number;
  inletC: number;
  connected: boolean;
}

export function targetFor(
  status: BoilerStatus,
  t: SimulationThresholds,
  rnd: Random,
): SimulationTarget {
  const outletC = randomOutletFor(status, t, rnd);
  return {
    outletC,
    inletC: round2(outletC - naturalDelta(outletC, t, rnd)),
    connected: status !== BoilerStatus.OFFLINE,
  };
}

/**
 * TABIIY TAQSIMOT: ko'pchilik faol, qolgani aralash.
 *
 * ⚠️ Ulushlar ham tasodifiy (±1 kotyol): har safar aynan 17/5/4/4 chiqsa,
 * «Tasodifiy taqsimlash» ikkinchi bosilganda qo'lda yozilgani bilinib
 * qolardi. Ro'yxat aralashtirilgan — maktab va bog'chalar orasida tekis.
 */
export function naturalStatuses(count: number, rnd: Random): BoilerStatus[] {
  if (count <= 0) return [];
  const share = (ratio: number): number =>
    Math.max(count >= 8 ? 1 : 0, Math.round(count * ratio + (rnd() * 2 - 1)));
  let medium = share(0.17);
  let inactive = share(0.13);
  let offline = share(0.11);
  // ⚠️ Faollar kamida yarmi bo'lsin: yarmidan ko'pi ishlamayotgan manzara tabiiy emas.
  while (count - medium - inactive - offline < Math.ceil(count / 2)) {
    if (medium >= inactive && medium >= offline && medium > 0) medium -= 1;
    else if (inactive >= offline && inactive > 0) inactive -= 1;
    else if (offline > 0) offline -= 1;
    else break;
  }
  const active = count - medium - inactive - offline;

  const list = [
    ...Array<BoilerStatus>(active).fill(BoilerStatus.ACTIVE),
    ...Array<BoilerStatus>(medium).fill(BoilerStatus.MEDIUM),
    ...Array<BoilerStatus>(inactive).fill(BoilerStatus.INACTIVE),
    ...Array<BoilerStatus>(offline).fill(BoilerStatus.OFFLINE),
  ];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * BITTA SUN'IY O'LCHOV.
 *
 * `baseOutlet` / `baseInlet` — maqsadga yaqinlashayotgan joriy asos
 * (shovqinsiz). Unga kunlik to'lqin va kichik shovqin qo'shiladi.
 *
 * ⚠️ Asos maqsadga YETGANDA qiymat maqsad holati oralig'ida ushlanadi
 * (`clampToBand`); o'tish paytida ushlanmaydi — chiziq chegaradan erkin
 * o'tadi, haqiqiy kotyoldagidek.
 */
export function sampleReading(input: {
  at: Date;
  phaseKey: string;
  baseOutlet: number;
  baseInlet: number;
  targetOutlet: number;
  targetInlet: number;
  thresholds: SimulationThresholds;
  rnd: Random;
}): { outlet: number; inlet: number } {
  const { at, phaseKey, thresholds: t, rnd } = input;
  const settled = input.baseOutlet === input.targetOutlet;
  const wave = dailyWave(at, phaseKey);

  let outlet = input.baseOutlet + wave + (rnd() - 0.5) * 1.2;
  if (settled) outlet = clampToBand(outlet, input.targetOutlet, t);

  let inlet = input.baseInlet + wave * 0.6 + (rnd() - 0.5) * 0.8;
  /*
   * ⚠️ Maqsadda sirkulyatsiya BOR bo'lsa (farq chegaradan katta), shovqin
   * uni «Suv aylanmayapti» XAVFiga aylantirib yubormasin. Superadmin
   * ataylab farqni kichik qo'ygan bo'lsa — tegilmaydi.
   */
  if (input.targetOutlet - input.targetInlet >= t.minDeltaC + 1) {
    inlet = Math.min(inlet, outlet - (t.minDeltaC + 0.5));
  }
  return { outlet: round2(outlet), inlet: round2(inlet) };
}
