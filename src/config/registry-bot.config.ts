/**
 * SOZLAR BOTI VA ADMIN API SOZLAMASINI TEKSHIRISH — sof funksiyalar.
 *
 * ⚠️⚠️ XATO SOZLAMA SERVERNI TO'XTATMAYDI (boshqa sirlardan farqli, ular
 * `validation.schema.ts` da ishga tushishni to'xtatadi). 90+ qurilma shu
 * jarayonga telemetriya yuboradi: yangi botning tokeni chala nusxalangani
 * uchun ularning hammasi uzilib qolishi kerak emas. Xato bo'lsa FAQAT yangi
 * bot (yoki admin API) o'chiq qoladi va sabab jurnalga yoziladi.
 */
const TOKEN_RE = /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/;
const PLACEHOLDER_RE = /<[^>]*>/;

export const ADMIN_API_KEY_MIN = 32;

export interface RegistryBotSettings {
  /** Hammasi joyida — bot ishga tushadi. */
  enabled: boolean;
  /** Token umuman berilmagan — bot ataylab o'chiq (xato emas). */
  configured: boolean;
  /** Botni to'xtatadigan xatolar. ⚠️ Ichida sirning o'zi YO'Q. */
  problems: string[];
}

/**
 * ⚠️ `.env` da faqat TOKEN: kirish kodi va ruxsat etilganlar panelda
 * boshqariladi (`RegistryBotAccessService`), restart talab qilmaydi.
 */
export function resolveRegistryBotSettings(input: {
  token: string;
  /** XAVF botining tokeni (`TELEGRAM_BOT_TOKEN`). */
  alertBotToken: string;
}): RegistryBotSettings {
  const problems: string[] = [];
  const configured = input.token !== '';
  if (configured && !TOKEN_RE.test(input.token)) {
    problems.push(
      'SOZLAR_BOT_TOKEN @BotFather bergan ko‘rinishda emas (123456789:AAE...)',
    );
  }
  /*
   * ⚠️⚠️ Bitta token — bitta `getUpdates`. Adashib eski bot tokeni
   * qo'yilsa, ikkalasi bir-biriga 409 berib, XAVF xabarlari ham to'xtardi.
   */
  if (configured && input.token === input.alertBotToken) {
    problems.push(
      'SOZLAR_BOT_TOKEN va TELEGRAM_BOT_TOKEN bir xil — bular IKKI XIL bot bo‘lishi shart',
    );
  }
  return {
    enabled: configured && problems.length === 0,
    configured,
    problems,
  };
}

/**
 * ADMIN API KALITI. `null` — API yopiq (har so'rovga 401).
 * `problem` — kalit berilgan, lekin yaroqsiz.
 */
export function resolveAdminApiKey(input: {
  key: string;
  otherSecrets: string[];
}): { key: string | null; problem: string | null } {
  if (!input.key) return { key: null, problem: null };
  if (input.key.length < ADMIN_API_KEY_MIN || PLACEHOLDER_RE.test(input.key)) {
    return {
      key: null,
      problem: `ADMIN_API_KEY kamida ${ADMIN_API_KEY_MIN} belgi bo‘lishi kerak: openssl rand -hex 32`,
    };
  }
  if (input.otherSecrets.filter(Boolean).includes(input.key)) {
    return {
      key: null,
      problem:
        'ADMIN_API_KEY qurilma tokeni yoki panel paroli bilan bir xil — alohida qiymat yozing',
    };
  }
  return { key: input.key, problem: null };
}
