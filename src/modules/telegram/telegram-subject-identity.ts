import { BadRequestException } from '@nestjs/common';
import { normalizePhone, normalizeUsername } from './telegram-identity';

/** Formadan keladigan IXTIYORIY Telegram maydonlari. */
export interface TelegramIdentityInput {
  telegramPhone?: string | null;
  telegramUsername?: string | null;
}

/** Saqlanadigan (normallashtirilgan) qiymatlar; `undefined` — o'zgarmaydi. */
export interface TelegramIdentityPatch {
  telegramPhone?: string | null;
  telegramUsername?: string | null;
}

/**
 * FORMADAGI TELEGRAM MAYDONLARI — ikkalasi ham IXTIYORIY.
 *
 * ⚠️ `undefined` — maydon yuborilmagan (PATCH: tegilmaydi), `null` / `''` —
 * tozalash, qiymat — normallashtiriladi; yaroqsiz bo'lsa 400 (jimgina
 * tashlab yuborilsa, admin «kiritdim» deb o'ylardi, bot esa hech kimni
 * tanimasdi).
 */
export function readTelegramIdentity(
  input: TelegramIdentityInput,
): TelegramIdentityPatch {
  const patch: TelegramIdentityPatch = {};
  if (input.telegramPhone !== undefined) {
    const phone = normalizePhone(input.telegramPhone);
    if (phone === undefined) {
      throw new BadRequestException(
        'Telegram raqami noto‘g‘ri — +998 90 123 45 67 ko‘rinishida kiriting',
      );
    }
    patch.telegramPhone = phone;
  }
  if (input.telegramUsername !== undefined) {
    const username = normalizeUsername(input.telegramUsername);
    if (username === undefined) {
      throw new BadRequestException(
        'Telegram username noto‘g‘ri — lotin harflari, raqam va «_», 4–32 belgi (masalan, @ali_valiyev)',
      );
    }
    patch.telegramUsername = username;
  }
  return patch;
}

/**
 * Bot solishtiradigan kimlik: admin kiritgan Telegram raqami + username.
 * ⚠️ Xizmat telefoni KIRMAYDI (`telegram-links.service.ts` dagi izoh).
 */
export function telegramIdentityKey(subject: {
  telegramPhone: string | null;
  telegramUsername: string | null;
}): string {
  return `${subject.telegramPhone ?? ''}|${subject.telegramUsername ?? ''}`;
}
