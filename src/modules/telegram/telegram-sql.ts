/**
 * `UPDATE/DELETE … RETURNING` NATIJASI.
 *
 * ⚠️⚠️ TypeORM (PostgreSQL) `DataSource.query()` UPDATE va DELETE uchun
 * `[rows, rowCount]` JUFTINI qaytaradi, INSERT/SELECT uchun esa `rows` ni.
 * Juftni qatorlar deb o'qish jim xato beradi: `rows[0]` — massiv,
 * `rows.length` — doim 2 (`rooms.service.ts` dagi izoh bilan AYNI qoida).
 * Ikkala shakl ham qabul qilinadi — drayver yangilanganda ham buzilmasin.
 */
export function returningRows<T>(raw: unknown): T[] {
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    Array.isArray(raw[0]) &&
    typeof raw[1] === 'number'
  ) {
    return raw[0] as T[];
  }
  return (Array.isArray(raw) ? raw : []) as T[];
}
