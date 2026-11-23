import { isIP } from 'node:net';

/**
 * EXPRESS `trust proxy` QIYMATI — `TRUST_PROXY` muhit o'zgaruvchisidan.
 *
 * Zanjir (2026-11-23 da tekshirilgan): `qurilma → Caddy (TLS) → nginx →
 * Node`. Node'ga faqat nginx ulanadi, demak FAQAT nginx manziliga
 * ishoniladi; nginx esa o'z navbatida faqat Caddy'dan kelgan
 * `X-Forwarded-For` ga ishonadi (`set_real_ip_from`).
 *
 * ⚠️⚠️ `true` / `*` TAQIQLANGAN. `true` — «har qanday manzilga ishon»:
 * Express `X-Forwarded-For` ning ENG CHAP qiymatini oladi, uni esa
 * mijozning o'zi yozadi. Natijada istalgan odam `X-Forwarded-For: 1.2.3.4`
 * bilan o'z IP'sini tanlab, IP bo'yicha chegarani chetlab o'tardi va
 * «Yangi qurilmalar» ro'yxatiga soxta IP yozardi.
 *
 * Ruxsat etilgan ko'rinishlar:
 *   • `loopback` (sukut) — nginx shu serverda, `127.0.0.1` / `::1` dan ulanadi;
 *   • `false` / `0` / `off` — proksiga umuman ishonilmaydi (to'g'ridan-to'g'ri ulanish);
 *   • `1`…`5` — aniq hop soni (oxirgi N ta proksi ishonchli);
 *   • vergul bilan ro'yxat: `loopback, 172.18.0.0/16, 10.0.0.5` —
 *     IP, CIDR yoki Express nomlari (`loopback`, `linklocal`, `uniquelocal`).
 */
export type TrustProxySetting = false | number | string[];

const NAMED = new Set(['loopback', 'linklocal', 'uniquelocal']);
const FORBIDDEN = new Set(['true', '*', 'all', 'any', 'yes', 'on']);
const DISABLED = new Set(['false', '0', 'off', 'no', 'none']);

/** Bitta element: nom, IP yoki CIDR (`10.0.0.0/8`, `fd00::/8`). */
function isValidEntry(entry: string): boolean {
  if (NAMED.has(entry)) return true;
  const [address, prefix, ...rest] = entry.split('/');
  if (rest.length > 0) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  const bits = Number(prefix);
  return family === 4 ? bits <= 32 : bits <= 128;
}

/**
 * @throws Error — qiymat xavfli (`true`) yoki tushunarsiz. Ilova bunday
 *   sozlama bilan ISHGA TUSHMAYDI (Joi tekshiruvi shu funksiyani chaqiradi):
 *   jimgina «hammaga ishonish» dan to'xtash yaxshiroq.
 */
export function parseTrustProxy(
  raw: string | undefined | null,
): TrustProxySetting {
  const value = (raw ?? '').trim().toLowerCase() || 'loopback';

  if (FORBIDDEN.has(value)) {
    throw new Error(
      'TRUST_PROXY=true taqiqlangan: mijoz X-Forwarded-For orqali IP manzilini ' +
        'soxtalashtira oladi. Proksi manzilini (masalan «loopback») yoki hop sonini yozing',
    );
  }
  if (DISABLED.has(value)) return false;

  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (hops < 1 || hops > 5) {
      throw new Error(
        `TRUST_PROXY hop soni 1…5 oralig‘ida bo‘lishi kerak: ${value}`,
      );
    }
    return hops;
  }

  const entries = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const invalid = entries.filter((item) => !isValidEntry(item));
  if (entries.length === 0 || invalid.length > 0) {
    throw new Error(
      `TRUST_PROXY noto‘g‘ri: «${invalid.join(', ') || value}». ` +
        'Kutilgan: loopback, IP, CIDR yoki hop soni',
    );
  }
  // ⚠️ Butun internetga ishonish ham «true» bilan barobar.
  if (entries.some((item) => /^(0\.0\.0\.0|::)\/0$/.test(item))) {
    throw new Error(
      'TRUST_PROXY=0.0.0.0/0 — barcha manzilga ishonish taqiqlangan',
    );
  }
  return entries;
}

/**
 * MIJOZ IP MANZILI — saqlash va chegara kaliti uchun.
 *
 * ⚠️ `::ffff:1.2.3.4` → `1.2.3.4`: Node ikki stekli soketda IPv4 manzilni
 * shunday ko'rsatadi. Normallashtirilmasa, bitta qurilma ikki xil kalit
 * bilan sanalib, «Yangi qurilmalar» dagi IP ustuni ham chalkash bo'lardi.
 */
export function normalizeClientIp(
  ip: string | null | undefined,
): string | null {
  if (typeof ip !== 'string') return null;
  const trimmed = ip.trim();
  if (!trimmed) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  return (mapped ? mapped[1] : trimmed).slice(0, 45);
}

/** So'rovning mijoz IP'si (`trust proxy` qo'llangan `req.ip`), normallashtirilgan. */
export function clientIpOf(req: {
  ip?: string;
  socket?: { remoteAddress?: string };
}): string | null {
  return normalizeClientIp(req.ip ?? req.socket?.remoteAddress ?? null);
}
