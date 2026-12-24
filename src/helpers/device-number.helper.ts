/**
 * MODUL NOMERINING KO'RINISHI — `1` → `ID001` (biznes qarori, 2026-12-24).
 *
 * ⚠️ Bazada oddiy butun son (`devices.seq_no`) turadi, `ID` va oldingi
 * nollar faqat KO'RINISH: shuning uchun saralash va qidiruv son bo'yicha.
 * 999 dan oshsa kesilmaydi — `ID1000`.
 *
 * ⚠️ Paneldagi nusxasi — `shared/utils/device.ts` (`deviceNumber`).
 */
export function formatDeviceNumber(seqNo: number | null | undefined): string {
  if (seqNo === null || seqNo === undefined) return '—';
  return `ID${String(seqNo).padStart(3, '0')}`;
}

/** Excel katagi uchun: qiymat SON bo'lib qoladi, `ID001` ni format beradi. */
export const DEVICE_NUMBER_XLSX_FORMAT = '"ID"000';

/**
 * QIDIRUV MATNIDAN NOMER: «ID001», «id 1», «№12», «12», «00012».
 * Nomerga o'xshamasa — `null` (faqat matn maydonlari bo'yicha qidiriladi).
 */
export function parseDeviceNumber(search: string): number | null {
  const match = /^(?:(?:№|id)[\s:-]*)?(\d{1,9})$/i.exec(search.trim());
  return match ? Number(match[1]) : null;
}
