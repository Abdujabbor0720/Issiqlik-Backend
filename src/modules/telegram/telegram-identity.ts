/**
 * TELEGRAM KIMLIGI — raqam va username'ni YAGONA shaklga keltirish.
 *
 * ⚠️⚠️ Bir xil raqam o'nlab ko'rinishda keladi: admin formasiga
 * «+998 90 123-45-67», «90 1234567», Telegram kontaktida esa «998901234567»
 * yoki «+998901234567». Solishtirish faqat shu yerda normallashtirilgan
 * qiymat bilan qilinadi — aks holda bir odamning ikki yozuvi «boshqa-boshqa
 * raqam» bo'lib, bot uni hech qachon taniy olmasdi.
 *
 * ⚠️ Bazaga FAQAT normallashtirilgan qiymat yoziladi (`readTelegramIdentity`)
 * — solishtirish oddiy tenglik bilan bajariladi.
 */

/** O'zbekiston mobil raqami: davlat kodisiz 9 xona («90 123 45 67»). */
const UZ_LOCAL_DIGITS = 9;
const UZ_COUNTRY_CODE = '998';

/**
 * Telefon raqamini `998901234567` shakliga keltiradi (faqat raqamlar,
 * `+` siz). Bo'sh qiymat → `null`. Raqam emas yoki uzunligi E.164 ga
 * sig'masa → `undefined` (chaqiruvchi xato beradi).
 */
export function normalizePhone(
  input: string | null | undefined,
): string | null | undefined {
  if (input === null || input === undefined) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  // ⚠️ Harf aralashgan qiymat («90-ABC») raqam emas — jimgina kesib tashlanmaydi.
  if (/[^\d\s()+\-.]/.test(trimmed)) return undefined;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === UZ_LOCAL_DIGITS) return UZ_COUNTRY_CODE + digits;
  // ⚠️ E.164: davlat kodi bilan 10–15 xona. Undan qisqasi — chala raqam.
  if (digits.length < 10 || digits.length > 15) return undefined;
  return digits;
}

/** `998901234567` → `+998 90 123 45 67`; boshqa davlat — `+<raqamlar>`. */
export function formatPhone(normalized: string | null | undefined): string {
  if (!normalized) return '—';
  if (normalized.length === 12 && normalized.startsWith(UZ_COUNTRY_CODE)) {
    const d = normalized;
    return `+${d.slice(0, 3)} ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10, 12)}`;
  }
  return `+${normalized}`;
}

/**
 * USERNAME — Telegram qoidasi: harf bilan boshlanadi, lotin harflari,
 * raqamlar va `_`, 4–32 belgi (4 belgilik — Fragment orqali sotilganlar).
 */
const USERNAME_RE = /^[a-z][a-z0-9_]{3,31}$/;

/**
 * `@Ali_Valiyev`, `t.me/ali_valiyev`, `https://t.me/ali_valiyev` →
 * `ali_valiyev`. Bo'sh → `null`, yaroqsiz → `undefined`.
 *
 * ⚠️ KICHIK HARFDA saqlanadi: Telegram username'i registrga bog'liq emas
 * («Ali_Valiyev» va «ali_valiyev» — bitta akkaunt), bot esa uni
 * akkaunt egasi yozgan ko'rinishda oladi.
 */
export function normalizeUsername(
  input: string | null | undefined,
): string | null | undefined {
  if (input === null || input === undefined) return null;
  let value = input.trim();
  if (!value) return null;
  value = value
    .replace(/^(https?:\/\/)?(www\.)?(t\.me|telegram\.me|telegram\.dog)\//i, '')
    .replace(/^@/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  return USERNAME_RE.test(value) ? value : undefined;
}
