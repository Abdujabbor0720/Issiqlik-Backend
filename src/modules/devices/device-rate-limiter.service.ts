import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Oyna uzunligi — «daqiqasiga N so'rov». */
export const RATE_WINDOW_MS = 60_000;

/**
 * Xotirada saqlanadigan kalitlar chegarasi (har chelak uchun alohida).
 *
 * ⚠️⚠️ Busiz sanoqchi o'zi hujum vositasiga aylanardi: har so'rovda yangi
 * kalit (IP yoki `device_id`) yuborib, `Map` ni cheksiz o'stirish mumkin
 * edi. Har kalit 3 ta son (≈100 bayt) — 50 000 kalit ≈ 5 MB.
 */
const MAX_TRACKED_KEYS = 50_000;

export interface RateDecision {
  allowed: boolean;
  /** Oynadagi taxminiy so'rovlar soni (shu so'rovsiz). */
  estimate: number;
  limit: number;
  /** Rad etilganda — qancha kutish kerak, soniya. */
  retryAfterSec: number;
}

interface Bucket {
  /** Joriy oyna boshlangan vaqt (ms). Har kalit O'Z oynasi bilan. */
  start: number;
  current: number;
  previous: number;
}

/**
 * SILJUVCHI OYNA HISOBLAGICHI (sliding window counter).
 *
 * `taxmin = oldingi_oyna × (qolgan ulush) + joriy_oyna`. Har kalit uchun
 * xotira O(1) — vaqt belgilari massivi EMAS: IP chelagida chegara 1000 va
 * massiv yondashuvida hujum paytida bitta IP 1000 ta son saqlardi.
 *
 * ⚠️ Oyna har kalitning BIRINCHI so'rovidan boshlanadi (umumiy soatga
 * tekislanmaydi): aks holda daqiqa chegarasida ikki baravar so'rov o'tib
 * ketardi va testlarda natija soatga bog'liq bo'lib qolardi.
 *
 * ⚠️ Rad etilgan so'rov SANALMAYDI: 429 olgan qurilma keyingi oynada
 * jazolanmaydi — u shunchaki keyinroq qayta yuboradi.
 */
export class SlidingWindowCounter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly windowMs: number = RATE_WINDOW_MS,
    private readonly maxKeys: number = MAX_TRACKED_KEYS,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.buckets.size;
  }

  hit(key: string, limit: number): RateDecision {
    const t = this.now();
    let bucket = this.buckets.get(key);

    if (!bucket) {
      this.makeRoom(t);
      bucket = { start: t, current: 0, previous: 0 };
      this.buckets.set(key, bucket);
    } else if (t >= bucket.start + this.windowMs) {
      if (t < bucket.start + 2 * this.windowMs) {
        bucket.previous = bucket.current;
        bucket.start += this.windowMs;
      } else {
        bucket.previous = 0;
        bucket.start = t;
      }
      bucket.current = 0;
    }

    const elapsed = t - bucket.start;
    const carry = (this.windowMs - elapsed) / this.windowMs;
    const estimate = bucket.previous * carry + bucket.current;

    if (estimate + 1 > limit) {
      return {
        allowed: false,
        estimate,
        limit,
        retryAfterSec: Math.max(1, Math.ceil((this.windowMs - elapsed) / 1000)),
      };
    }

    bucket.current += 1;
    return { allowed: true, estimate, limit, retryAfterSec: 0 };
  }

  /**
   * ⚠️ Tozalash faqat YANGI kalit qo'shilayotganda va chegaraga yetilganda:
   * har so'rovda butun `Map` ni aylanib chiqish telemetriyaning eng issiq
   * yo'liga behuda ish qo'shardi.
   */
  private makeRoom(t: number): void {
    if (this.buckets.size < this.maxKeys) return;

    for (const [key, bucket] of this.buckets) {
      if (t - bucket.start >= 2 * this.windowMs) this.buckets.delete(key);
    }
    // ⚠️ Hamon to'la — haqiqatan 50 000 dan ko'p FAOL kalit (hujum belgisi):
    // eng eski qo'shilganlari majburan chiqariladi.
    let excess = this.buckets.size - this.maxKeys + 1;
    for (const key of this.buckets.keys()) {
      if (excess-- <= 0) break;
      this.buckets.delete(key);
    }
  }
}

/**
 * QURILMA YO'LLARI UCHUN IKKI CHELAK (telemetriya, OTA).
 *
 * ┌──────────────┬───────────────────────────┬─────────────┬─────────────────────┐
 * │ chelak       │ kalit                     │ sukut       │ qachon              │
 * ├──────────────┼───────────────────────────┼─────────────┼─────────────────────┤
 * │ qurilma      │ isbotlangan `device_id`   │ 20 / daqiqa │ token tekshiruvidan │
 * │              │                           │             │ KEYIN               │
 * │ IP (to'r)    │ haqiqiy mijoz IP          │ 1000/daqiqa │ har so'rov, OLDIN   │
 * └──────────────┴───────────────────────────┴─────────────┴─────────────────────┘
 *
 * ⚠️⚠️ NIMA UCHUN BUNDAY. Ilgari qurilma chelagi token tekshiruvidan OLDIN,
 * da'vo qilingan `device_id` bo'yicha sanalardi — hujumchi har so'rovda
 * yangi `device_id` yozib uni chetlab o'tardi; IP chelagi esa `req.ip`
 * doim `127.0.0.1` bo'lgani uchun BUTUN parkni bitta chelakka tiqardi
 * (≈2000 qurilmadan keyin hammasi 429, yangi proshivka 10 daqiqada 2xx
 * olmasa — `rolled_back`).
 *
 * ⚠️ Noto'g'ri token bilan kelgan so'rovlar faqat IP chelagiga tushadi —
 * aynan shu chelak ularni to'xtatadi.
 *
 * ⚠️ Sanoqchi XOTIRADA — bitta nusxa (instance) uchun. Bir nechta nusxada
 * ishlatilsa, chegara amalda `nusxa × limit` bo'ladi; o'shanda Redis'ga
 * ko'chiriladi.
 */
@Injectable()
export class DeviceRateLimiter {
  private readonly logger = new Logger(DeviceRateLimiter.name);
  private readonly perDevice = new SlidingWindowCounter();
  private readonly perIp = new SlidingWindowCounter();
  /** Bir kalit uchun ogohlantirish daqiqada bir martadan ko'p yozilmaydi. */
  private readonly warnedAt = new Map<string, number>();

  constructor(private readonly config: ConfigService) {}

  get deviceLimit(): number {
    return this.config.get<number>('deviceRateLimit.perDevicePerMinute') ?? 20;
  }

  get ipLimit(): number {
    return this.config.get<number>('deviceRateLimit.perIpPerMinute') ?? 1000;
  }

  /** IP himoya to'ri — har qurilma so'rovida, autentifikatsiyadan OLDIN. */
  checkIp(ip: string | null): RateDecision {
    const key = ip ?? 'unknown';
    const decision = this.perIp.hit(key, this.ipLimit);
    if (!decision.allowed) this.warn(`ip:${key}`, decision);
    return decision;
  }

  /**
   * Qurilma chelagi — FAQAT token tekshiruvidan o'tgan qurilma uchun.
   *
   * @throws HttpException 429 — §3: «429/5xx — qurilma keyinroq qayta
   *   yuboradi». 400/422 bo'lsa, proshivka o'lchovni «yaroqsiz» deb
   *   TASHLAB yuborardi.
   */
  consumeDevice(deviceId: string): void {
    const decision = this.perDevice.hit(deviceId, this.deviceLimit);
    if (decision.allowed) return;
    this.warn(`device:${deviceId}`, decision);
    throw tooManyRequests(decision);
  }

  private warn(key: string, decision: RateDecision): void {
    const now = Date.now();
    const last = this.warnedAt.get(key);
    if (last !== undefined && now - last < RATE_WINDOW_MS) return;
    if (this.warnedAt.size > 10_000) this.warnedAt.clear();
    this.warnedAt.set(key, now);
    this.logger.warn(
      `Rate limit: ${key} — daqiqada ${Math.round(decision.estimate)} so‘rov ` +
        `(chegara ${decision.limit})`,
    );
  }
}

export function tooManyRequests(decision: RateDecision): HttpException {
  return new HttpException(
    {
      code: 'TOO_MANY_REQUESTS',
      message: `Juda ko‘p so‘rov — ${decision.retryAfterSec} soniyadan keyin qayta yuboring`,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}
