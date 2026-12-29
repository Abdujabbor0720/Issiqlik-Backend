import { DeviceType, FuelType } from '../common/constants/enums';
import {
  formatPhone,
  normalizePhone,
} from '../modules/telegram/telegram-identity';
import { sanitizeReportedText } from './device-profile.helper';

/**
 * PASPORT MAYDONLARI — nomlar, tekshiruv va «amaldagi qiymat» qoidasi.
 *
 * ⚠️⚠️ TEKSHIRUV YAGONA JOYDA. Admin API ham, sozlar boti ham AYNAN
 * `parsePassportPatch` dan o'tadi (`RegistryService.patch` ichida) — botni
 * chetlab o'tib HTTP orqali yaroqsiz qiymat yozib bo'lmaydi va aksincha.
 */
export const PASSPORT_FIELDS = [
  'org_name',
  'boiler_brand',
  'fuel_type',
  'address',
  'lat',
  'lng',
  'power_kw',
  'install_year',
  'responsible_name',
  'responsible_phone',
  'device_kind',
] as const;

export type PassportField = (typeof PASSPORT_FIELDS)[number];

export interface PassportValues {
  org_name: string | null;
  boiler_brand: string | null;
  fuel_type: FuelType | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  power_kw: number | null;
  install_year: number | null;
  responsible_name: string | null;
  responsible_phone: string | null;
  device_kind: DeviceType | null;
}

export type PassportPatch = Partial<PassportValues>;

export interface PassportFieldError {
  field: string;
  message: string;
}

/** Bo'sh qilib bo'lmaydigan maydonlar (mas'ul — biznes talabi, MAJBURIY). */
const NOT_CLEARABLE: ReadonlySet<PassportField> = new Set<PassportField>([
  'org_name',
  'fuel_type',
  'responsible_name',
  'responsible_phone',
  'device_kind',
]);

/** Faqat KOTYOL modulida ma'noga ega maydonlar — xonada so'ralmaydi. */
export const BOILER_ONLY_FIELDS: ReadonlySet<PassportField> =
  new Set<PassportField>([
    'boiler_brand',
    'fuel_type',
    'power_kw',
    'install_year',
  ]);

export const FUEL_LABEL: Record<FuelType, string> = {
  [FuelType.GAS]: 'Gaz',
  [FuelType.ELECTRIC]: 'Elektr',
  [FuelType.COAL]: 'Ko‘mir',
  [FuelType.DIESEL]: 'Dizel',
  [FuelType.OTHER]: 'Boshqa',
};

export const KIND_LABEL: Record<DeviceType, string> = {
  [DeviceType.KOTYOL]: 'Kotyol',
  [DeviceType.XONA]: 'Xona',
};

/**
 * O'zbekiston chegarasi (biroz zaxira bilan). ⚠️ Kenglik va uzunlik joyi
 * almashib qolgan nuqta («72.3, 40.7») ham shu bilan ushlanadi.
 */
const GEO = { latMin: 37, latMax: 46, lngMin: 55, lngMax: 74 } as const;
const YEAR_MIN = 1950;
const POWER_MAX = 1_000_000;

type Parsed<T> = { value: T } | { error: string };

function text(raw: unknown, label: string, min: number, max: number) {
  return (): Parsed<string> => {
    if (typeof raw !== 'string') return { error: `${label}: matn kiriting` };
    // ⚠️ +1: chegaradan oshgani jimgina KESILMAYDI, xato bo'lib qaytadi.
    const clean = sanitizeReportedText(raw, max + 1) ?? '';
    const length = Array.from(clean).length;
    if (length < min) return { error: `${label}: kamida ${min} ta belgi` };
    if (length > max) return { error: `${label}: ko‘pi bilan ${max} ta belgi` };
    return { value: clean };
  };
}

/** Son yoki sonli matn («250», «250,5»). Boshqasi — `null`. */
function toNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) return null;
  return Number(clean);
}

/** Toshkent bo'yicha joriy yil. */
function currentYear(now: Date): number {
  return new Date(now.getTime() + 5 * 3_600_000).getUTCFullYear();
}

function parseField(
  field: PassportField,
  raw: unknown,
  now: Date,
): Parsed<string | number> {
  switch (field) {
    case 'org_name':
      return text(raw, 'Tashkilot nomi', 2, 180)();
    case 'boiler_brand':
      return text(raw, 'Kotyol markasi', 2, 180)();
    case 'address':
      return text(raw, 'Manzil', 3, 300)();
    case 'fuel_type':
      return Object.values(FuelType).includes(raw as FuelType)
        ? { value: raw as FuelType }
        : { error: `Yoqilg‘i turi: ${Object.values(FuelType).join(', ')}` };
    case 'device_kind':
      return Object.values(DeviceType).includes(raw as DeviceType)
        ? { value: raw as DeviceType }
        : { error: 'Qurilma turi: kotyol yoki xona' };
    case 'lat':
    case 'lng': {
      const value = toNumber(raw);
      const [min, max, label] =
        field === 'lat'
          ? [GEO.latMin, GEO.latMax, 'Kenglik (lat)']
          : [GEO.lngMin, GEO.lngMax, 'Uzunlik (lng)'];
      if (value === null || value < min || value > max) {
        return {
          error: `${label} O‘zbekiston hududida bo‘lishi kerak (${min}…${max})`,
        };
      }
      return { value: Math.round(value * 1e7) / 1e7 };
    }
    case 'power_kw': {
      const value = toNumber(raw);
      const rounded = value === null ? 0 : Math.round(value * 100) / 100;
      return rounded > 0 && rounded <= POWER_MAX
        ? { value: rounded }
        : { error: 'Quvvat (kVt) — 0 dan katta son, masalan 250' };
    }
    case 'install_year': {
      const value = toNumber(raw);
      const max = currentYear(now);
      return value !== null &&
        Number.isInteger(value) &&
        value >= YEAR_MIN &&
        value <= max
        ? { value }
        : { error: `O‘rnatilgan yili — ${YEAR_MIN}…${max} oralig‘ida` };
    }
    case 'responsible_name': {
      const parsed = text(raw, 'Mas‘ul shaxs', 3, 160)();
      if ('error' in parsed) return parsed;
      // ⚠️ Telefon adashib ism o'rniga yozilsa — harf yo'qligi ko'rsatadi.
      return /\p{L}{2}/u.test(parsed.value)
        ? parsed
        : { error: 'Mas‘ul shaxs: ism-familiyani yozing' };
    }
    case 'responsible_phone': {
      const digits =
        typeof raw === 'string' || typeof raw === 'number'
          ? normalizePhone(String(raw))
          : undefined;
      // ⚠️ 998 bilan boshlangan raqam aniq 12 xona: «99890123456» — chala.
      if (!digits || (digits.startsWith('998') && digits.length !== 12)) {
        return { error: 'Telefon raqami noto‘g‘ri, masalan +998 90 123 45 67' };
      }
      return { value: formatPhone(digits) };
    }
  }
}

/**
 * XOM TANANI TEKSHIRISH. Maydon yo'q — «tegilmasin», `null` yoki bo'sh
 * matn — «tozalansin» (faqat ixtiyoriy maydonlarda).
 *
 * ⚠️ Noma'lum maydon — XATO (jim tashlanmaydi): `device_id` ni
 * «o'zgartirmoqchi» bo'lgan mijoz muvaffaqiyatli javob olib adashmasin.
 */
export function parsePassportPatch(
  raw: unknown,
  now: Date = new Date(),
): { value: PassportPatch; errors: PassportFieldError[] } {
  const errors: PassportFieldError[] = [];
  const value: Record<string, string | number | null> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      value: {},
      errors: [{ field: 'body', message: 'JSON obyekt yuboring' }],
    };
  }
  const known = new Set<string>(PASSPORT_FIELDS);
  for (const [key, input] of Object.entries(raw)) {
    if (input === undefined) continue;
    if (!known.has(key)) {
      errors.push({
        field: key,
        message:
          key === 'device_id'
            ? 'device_id o‘zgartirilmaydi'
            : `Noma‘lum maydon: ${key}`,
      });
      continue;
    }
    const field = key as PassportField;
    if (input === null || (typeof input === 'string' && input.trim() === '')) {
      if (NOT_CLEARABLE.has(field)) {
        errors.push({ field, message: `${field} bo‘sh bo‘lishi mumkin emas` });
      } else value[field] = null;
      continue;
    }
    const parsed = parseField(field, input, now);
    if ('error' in parsed) errors.push({ field, message: parsed.error });
    else value[field] = parsed.value;
  }

  // ⚠️ Nuqta — JUFT: bittasi yozilsa xaritada mavjud bo'lmagan joy chiqardi.
  const geoTouched = 'lat' in value || 'lng' in value;
  const geoFailed = errors.some((e) => e.field === 'lat' || e.field === 'lng');
  if (geoTouched && !geoFailed) {
    const bothSent = 'lat' in value && 'lng' in value;
    if (!bothSent || (value.lat === null) !== (value.lng === null)) {
      errors.push({ field: 'lat', message: 'lat va lng birga yuboriladi' });
    }
  }
  if (errors.length === 0 && Object.keys(value).length === 0) {
    errors.push({ field: 'body', message: 'O‘zgartiriladigan maydon yo‘q' });
  }
  return { value: value, errors };
}

/** Tozalash mumkinmi (bot «Tozalash» tugmasini shunga qarab ko'rsatadi). */
export function isClearable(field: PassportField): boolean {
  return !NOT_CLEARABLE.has(field);
}

type Source = Partial<PassportValues> | null;

/**
 * AMALDAGI QIYMATLAR — panel va bot ko'rsatadigan yagona natija.
 *
 * Qurilma yuborgan qiymat bu yerda YO'Q: u faqat hech narsa kiritilmagan
 * bo'lsa (`reported`) alohida ko'rsatiladi.
 *
 *  • KOTYOL moduli kotyolga ulangan (`mirrorsBoiler`): kotyol yozuvi —
 *    birinchi. Bot saqlaganda u ham yangilanadi (xarita, Excel va kotyol
 *    kartasi shundan o'qiydi), keyin panelda tuzatilsa — yangisi ko'rinadi.
 *  • Aks holda: pasport birinchi, u bo'sh bo'lsa binoning umumiy
 *    ma'lumoti (manzil, nuqta, mas'ul) kotyoldan olinadi.
 */
export function effectivePassport(input: {
  passport: Source;
  boiler: Source;
  mirrorsBoiler: boolean;
  orgName: string | null;
  deviceKind: DeviceType;
}): PassportValues {
  const { passport, boiler, mirrorsBoiler } = input;
  const first = mirrorsBoiler ? boiler : passport;
  const second = mirrorsBoiler ? passport : boiler;
  const pick = <K extends PassportField>(field: K): PassportValues[K] | null =>
    first?.[field] ??
    (!mirrorsBoiler && BOILER_ONLY_FIELDS.has(field)
      ? null
      : (second?.[field] ?? null));

  // ⚠️ Nuqta bitta manbadan: kenglik pasportdan, uzunlik kotyoldan — yo'q.
  const geo =
    first?.lat != null && first.lng != null
      ? first
      : second?.lat != null && second.lng != null
        ? second
        : null;

  return {
    org_name: input.orgName,
    boiler_brand: pick('boiler_brand'),
    fuel_type: pick('fuel_type'),
    address: pick('address'),
    lat: geo?.lat ?? null,
    lng: geo?.lng ?? null,
    power_kw: pick('power_kw'),
    install_year: pick('install_year'),
    responsible_name: pick('responsible_name'),
    responsible_phone: pick('responsible_phone'),
    device_kind: passport?.device_kind ?? input.deviceKind,
  };
}
