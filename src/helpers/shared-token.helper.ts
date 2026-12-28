/**
 * BITTA QURILMADA UMUMIY TOKENNI YOPISH / QAYTA OCHISH — qaror qoidasi.
 *
 * Ko'chish rejasi (umumiy token → har qurilmaga shaxsiy kalit):
 *   1) qurilma umumiy token bilan ishlayveradi (`allowSharedToken = true`);
 *   2) unga shaxsiy kalit USB orqali yoziladi (`T<kalit>`) — server ikkala
 *      tokenni ham BARAVARIGA qabul qiladi, qurilma uzilmaydi;
 *   3) qurilma SHAXSIY kalit bilan ulangani ko'ringach, unda umumiy token
 *      YOPILADI — shu qurilma nomidan endi faqat shaxsiy kalit bilan
 *      yuborish mumkin;
 *   4) hamma qurilma o'tgach `.env` dagi `DEVICE_SHARED_TOKEN` olib tashlanadi.
 *
 * ⚠️⚠️ YOPISH FAQAT qurilma SHAXSIY kalit bilan ulangani KO'RINGANDAN KEYIN
 * (`lastTokenKind = 'personal'`). Aks holda dalada umumiy token bilan
 * ishlab turgan plata shu bosishda uzilib qolardi — va buni faqat
 * telemetriya to'xtaganda bilardik.
 *
 * ⚠️ AVTOMATIK YOPILMAYDI (qurilma shaxsiy kalit bilan kelishi bilanoq):
 * proshivka xotirasida (NVS) kalit o'chib ketsa (`T` buyrug'i, to'liq
 * qayta yozish), u o'zi UMUMIY tokenga qaytadi (`main.cpp`). Yopish —
 * admin ongli qabul qiladigan, qaytariladigan qaror bo'lib qolishi kerak.
 */
export type SharedTokenRejectReason =
  /** Serverda `DEVICE_SHARED_TOKEN` yo'q — ochishning ma'nosi yo'q. */
  | 'shared_disabled'
  /** Qurilma oxirgi marta UMUMIY token bilan ulangan — yopilsa uziladi. */
  | 'still_on_shared'
  /** Qurilma hali bir marta ham ulanmagan — qaysi tokenda ekani noma'lum. */
  | 'never_connected';

export type SharedTokenDecision =
  | { kind: 'noop' }
  | { kind: 'apply'; allow: boolean }
  | { kind: 'reject'; reason: SharedTokenRejectReason };

export function decideSharedTokenChange(input: {
  /** So'ralgan holat: `true` — ochish, `false` — yopish. */
  allow: boolean;
  /** Hozirgi `allowSharedToken`. */
  current: boolean;
  lastTokenKind: 'personal' | 'shared' | null;
  /** Serverda umumiy token yoqilganmi. */
  sharedEnabled: boolean;
}): SharedTokenDecision {
  const { allow, current, lastTokenKind, sharedEnabled } = input;
  if (allow === current) return { kind: 'noop' };

  if (allow) {
    return sharedEnabled
      ? { kind: 'apply', allow: true }
      : { kind: 'reject', reason: 'shared_disabled' };
  }

  if (lastTokenKind === 'personal') return { kind: 'apply', allow: false };
  return {
    kind: 'reject',
    reason: lastTokenKind === 'shared' ? 'still_on_shared' : 'never_connected',
  };
}

/** Rad etish sababi — panelda ko'rinadigan matn. */
export const SHARED_TOKEN_REJECT_MESSAGE: Record<
  SharedTokenRejectReason,
  string
> = {
  shared_disabled:
    'Serverda umumiy token o‘chirilgan (DEVICE_SHARED_TOKEN yo‘q) — uni qurilmaga ochib bo‘lmaydi',
  still_on_shared:
    'Qurilma hali UMUMIY token bilan ulanmoqda — yopilsa, u darhol uziladi. ' +
    'Avval unga shaxsiy kalitni USB orqali yozing (T<kalit>) va u shaxsiy kalit bilan ulanganini kuting',
  never_connected:
    'Qurilma hali bir marta ham ulanmagan — qaysi token bilan ishlashi noma‘lum. ' +
    'U shaxsiy kalit bilan ulanganini ko‘rgandan keyin yoping',
};
