/**
 * IDUM — IXTISOSLASHTIRILGAN DAVLAT UMUMTA'LIM MAKTABI — «MAKTAB» TURI.
 *
 * ⚠️⚠️ Biznes qarori (2026-12-23): IDUM alohida tur EMAS, u maktablar
 * qatorida («Maktablar» bo'limi, xarita, hisobot) turadi. Ilgari plata
 * `object_type: "idum"` yuborsa kalit katalogda topilmay e'tiborsiz
 * qolardi va muassasa «Boshqa» turi bilan yaratilardi — ekranlarda u
 * maktablardan ajralib, ko'zdan yo'qolardi.
 *
 * ⚠️ Nom bo'yicha aniqlash faqat tur NOMA'LUM bo'lganda ishlatiladi
 * (`null` yoki avtomatik «Boshqa»): admin ongli tanlagan boshqa turga
 * (masalan «Kollej») tegilmaydi.
 */

/** Katalogdagi maktab turining mashina kodi. */
export const SCHOOL_TYPE_CODE = 'school';
/** Tur aniqlanmaganda avtomatik qo'yiladigan kod. */
export const OTHER_TYPE_CODE = 'other';

/**
 * Plata yuborishi mumkin bo'lgan, katalogda kodi YO'Q kalitlar.
 * ⚠️ Katalogda aynan shu kodli tur bo'lsa, u ustun (`resolve` avval aniq
 * kodni qidiradi) — bu ro'yxat faqat zaxira.
 */
export const OBJECT_TYPE_ALIASES: Readonly<Record<string, string>> = {
  idum: SCHOOL_TYPE_CODE,
  'specialized-school': SCHOOL_TYPE_CODE,
  specialized_school: SCHOOL_TYPE_CODE,
};

/** Kirill harflari (o'zbek kirillining qo'shimcha harflari bilan). */
const CYRILLIC_LETTER = 'А-Яа-яЁёЎўҚқҒғҲҳ';

/*
 * ⚠️ So'z chegarasi ATAYLAB qo'lda: JS dagi `\b` faqat lotin harfini
 * taniydi va «54-ИДУМ» da ishlamasdi; chegarasiz «идум» esa «придумать»
 * kabi so'z ichida ham topilardi.
 */
const SPECIALIZED_SCHOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[^a-z])idum(?:[^a-z]|$)/i,
  new RegExp(
    `(?:^|[^${CYRILLIC_LETTER}])идум(?:[^${CYRILLIC_LETTER}]|$)`,
    'iu',
  ),
  /ixtisoslashtirilgan/i,
  /ихтисослаштирилган/iu,
];

/** Muassasa nomi IDUM (ixtisoslashtirilgan maktab)mi? */
export function isSpecializedSchoolName(
  name: string | null | undefined,
): boolean {
  if (!name) return false;
  return SPECIALIZED_SCHOOL_PATTERNS.some((pattern) => pattern.test(name));
}
