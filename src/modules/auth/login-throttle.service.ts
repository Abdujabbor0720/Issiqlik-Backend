import { Injectable } from '@nestjs/common';

const LOCK_AFTER_ATTEMPTS = 7;
const LOCK_MS = 3 * 60_000;
/** Shu vaqt ichida urinish bo'lmasa, hisob noldan boshlanadi. */
const FORGET_MS = 15 * 60_000;
const MAX_ENTRIES = 20_000;

interface Entry {
  attempts: number;
  lockedUntil: number;
  lastAt: number;
}

/**
 * NOTO'G'RI PAROL HISOBI — «login + QAYERDAN» bo'yicha.
 *
 * ⚠️⚠️ NEGA HISOB BO'YICHA EMAS. Ilgari 7 ta xato parol HISOBNING O'ZINI
 * 3 daqiqaga to'xtatardi: loginni bilgan begona odam tuman mas'ulini
 * takror-takror tizimdan chetda ushlab tura olardi. Endi faqat xato
 * qilgan MANZIL kutadi, egasi o'z joyidan bemalol kiradi. Ko'p manzildan
 * kelgan hujum uchun hisob darajasidagi zaxira chegara `AuthService` da.
 *
 * ⚠️ MAVJUD BO'LMAGAN login ham AYNI hisoblanadi: aks holda «juda ko'p
 * urinish» xabari chiqqan login bazada borligini bildirib qo'yardi.
 *
 * ⚠️ Xotirada: server bitta nusxada ishlaydi (`DeviceRateLimiter` kabi).
 */
@Injectable()
export class LoginThrottle {
  private readonly entries = new Map<string, Entry>();

  /** @returns Necha soniya kutish kerak (0 — urinish mumkin). */
  secondsLeft(login: string, source: string, now = Date.now()): number {
    const entry = this.entries.get(this.key(login, source));
    if (!entry || entry.lockedUntil <= now) return 0;
    return Math.ceil((entry.lockedUntil - now) / 1000);
  }

  /** @returns Ketma-ket nechanchi xato urinish. */
  fail(login: string, source: string, now = Date.now()): number {
    const key = this.key(login, source);
    const previous = this.entries.get(key);
    const attempts =
      previous && now - previous.lastAt < FORGET_MS ? previous.attempts + 1 : 1;
    const locked = attempts >= LOCK_AFTER_ATTEMPTS;

    // ⚠️ Qayta qo'yish yozuvni Map oxiriga suradi — eng eskisi birinchi o'chadi.
    this.entries.delete(key);
    this.entries.set(key, {
      attempts: locked ? 0 : attempts,
      lockedUntil: locked ? now + LOCK_MS : 0,
      lastAt: now,
    });
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return attempts;
  }

  clear(login: string, source: string): void {
    this.entries.delete(this.key(login, source));
  }

  private key(login: string, source: string): string {
    return `${login.toLowerCase().slice(0, 64)}|${source.slice(0, 200)}`;
  }
}
