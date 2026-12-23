import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  OTHER_TYPE_CODE,
  SCHOOL_TYPE_CODE,
  isSpecializedSchoolName,
} from '../../helpers/object-type.helper';

const ACTOR = 'Tizim (migratsiya)';
/** `down` aynan shu migratsiya yozgan jurnal qatorlarini shu bo'yicha topadi. */
const SUMMARY_PREFIX = 'IDUM maktab turiga o‘tkazildi: ';

/**
 * IDUM'LAR — «MAKTAB» TURIGA (biznes qarori, 2026-12-23).
 *
 * Ixtisoslashtirilgan maktab maktablar qatorida turishi kerak. Ilgari plata
 * `object_type: "idum"` yuborsa kalit katalogda topilmay, muassasa «Boshqa»
 * turi bilan (yoki turisiz) yaratilardi va «Maktablar» bo'limidan tashqarida
 * qolardi. Yangi yozuvlar endi `ObjectTypeDirectoryService.forInstitution`
 * bilan maktab bo'ladi — bu migratsiya MAVJUDLARINI bir marta tuzatadi.
 *
 * ⚠️ Nom qoidasi runtime bilan AYNI funksiya (`isSpecializedSchoolName`):
 * SQL da qayta yozilsa, ikki xil «IDUM» ta'rifi paydo bo'lardi.
 *
 * ⚠️ Faqat turi YO'Q yoki «Boshqa» bo'lganlar: admin ongli tanlagan boshqa
 * turga (masalan «Kollej») tegilmaydi. Har o'zgarish `audit_logs` da —
 * oldingi turi bilan; `down` shu yozuvlardan tiklaydi.
 */
export class SpecializedSchoolsAsSchools1764500000000 implements MigrationInterface {
  name = 'SpecializedSchoolsAsSchools1764500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const types = (await queryRunner.query(
      `SELECT "id", "code" FROM "object_types"
        WHERE "code" IN ($1, $2) AND "is_archived" = false`,
      [SCHOOL_TYPE_CODE, OTHER_TYPE_CODE],
    )) as Array<{ id: string; code: string }>;
    const school = types.find((type) => type.code === SCHOOL_TYPE_CODE);
    // Bo'sh baza yoki maktab turi arxivlangan — o'tkazadigan joy yo'q.
    if (!school) return;
    const other = types.find((type) => type.code === OTHER_TYPE_CODE);

    const candidates = (await queryRunner.query(
      other
        ? `SELECT "id", "name", "object_type_id" AS "objectTypeId"
             FROM "organizations"
            WHERE "object_type_id" IS NULL OR "object_type_id" = $1`
        : `SELECT "id", "name", "object_type_id" AS "objectTypeId"
             FROM "organizations"
            WHERE "object_type_id" IS NULL`,
      other ? [other.id] : [],
    )) as Array<{ id: string; name: string; objectTypeId: string | null }>;

    for (const row of candidates) {
      if (!isSpecializedSchoolName(row.name)) continue;
      await queryRunner.query(
        `UPDATE "organizations"
            SET "object_type_id" = $1, "updated_at" = now()
          WHERE "id" = $2`,
        [school.id, row.id],
      );
      await queryRunner.query(
        `INSERT INTO "audit_logs"
           ("actor_label", "action", "entity_name", "entity_id", "summary", "before", "after")
         VALUES ($1, 'update', 'Organization', $2, $3, $4, $5)`,
        [
          ACTOR,
          row.id,
          `${SUMMARY_PREFIX}${row.name}`.slice(0, 300),
          JSON.stringify({ objectTypeId: row.objectTypeId }),
          JSON.stringify({ objectTypeId: school.id }),
        ],
      );
    }
  }

  /**
   * ⚠️ Faqat shu migratsiya o'tkazgan va hali O'SHA turda turganlar
   * tiklanadi: keyin admin qo'lda o'zgartirgan turga tegilmaydi.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(
      `SELECT "entity_id" AS "id", "before", "after" FROM "audit_logs"
        WHERE "actor_label" = $1 AND "entity_name" = 'Organization'
          AND "summary" LIKE $2`,
      [ACTOR, `${SUMMARY_PREFIX}%`],
    )) as Array<{
      id: string;
      before: { objectTypeId: string | null } | null;
      after: { objectTypeId: string } | null;
    }>;
    for (const row of rows) {
      if (!row.after) continue;
      await queryRunner.query(
        `UPDATE "organizations"
            SET "object_type_id" = $1, "updated_at" = now()
          WHERE "id" = $2 AND "object_type_id" = $3`,
        [row.before?.objectTypeId ?? null, row.id, row.after.objectTypeId],
      );
    }
  }
}
