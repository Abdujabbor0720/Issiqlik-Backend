import { createHash } from 'node:crypto';

/**
 * PAROL QOIDASI — bitta joyda.
 *
 * ⚠️ Qoida ataylab yengil: harf + raqam va «hamma biladigan» parol emas.
 * Belgi turlari ko'paytirilsa, odamlar parolni qog'ozga yozib qo'yadi.
 */

/**
 * Ommaviy repozitoriyada ko'ringan parollarning SHA-256 izi. Parolning o'zi
 * yozilmaydi — bu fayl ularni qayta e'lon qilib qo'ymasin.
 */
const LEAKED_HASHES = new Set([
  'fb1be2d7c4ae39fabedcbc0fad46206be8d083ea5c9fe79a1dff18143c1c895f',
  'f520e3b4025ad0e856a8f0e308d254ad0a1144080941d5e5abe29c27e45e923b',
]);

/** Eng ko'p tanlanadigan parollar (kichik harfda). */
const COMMON = new Set([
  'password1',
  'password123',
  'passw0rd',
  'qwerty123',
  'qwerty12345',
  '1q2w3e4r',
  '1q2w3e4r5t',
  'q1w2e3r4',
  'abc12345',
  'abcd1234',
  'admin123',
  'admin1234',
  'admin12345',
  'parol123',
  'parol1234',
  'parol12345',
  'andijon2025',
  'andijon2026',
  'issiqlik2025',
  'issiqlik2026',
  'masul2026',
]);

/** @returns Muammo matni yoki `null` — parol yaroqli. */
export function passwordProblem(password: string): string | null {
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) {
    return 'Parolda kamida bitta harf va bitta raqam bo‘lishi kerak';
  }
  if (COMMON.has(password.toLowerCase()) || isLeakedPassword(password)) {
    return 'Bu parol juda oson topiladi — boshqasini tanlang';
  }
  return null;
}

/** Parol ochiq kodda e'lon qilinganmi. */
export function isLeakedPassword(password: string): boolean {
  return LEAKED_HASHES.has(
    createHash('sha256').update(password.toLowerCase()).digest('hex'),
  );
}
