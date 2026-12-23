import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * QOZONXONA TARTIB RAQAMI («№», `boilers.seq_no`) — biznes qarori, 2026-12-23.
 *
 * Birinchi qo'shilgan qozonxona 1, keyingisi 2… Raqam qo'lda berilmaydi.
 *
 * 1. MAVJUDLARI qo'shilgan navbati bo'yicha 1..N oladi (`created_at`).
 *    ⚠️ Excel import BITTA tranzaksiyada yozadi — bir importdagi hamma
 *    qozonxonaning `created_at` i bir xil (`now()` — tranzaksiya boshi).
 *    Ular orasida tartib muassasa nomidagi RAQAM bo'yicha («2-maktab»
 *    «10-maktab» dan oldin), keyin nom va lot. Oxirgi kalit `id` — natija
 *    har ishga tushirishda bir xil bo'lsin.
 * 2. Keyin ustun `GENERATED ALWAYS AS IDENTITY` bo'ladi va ketma-ketlik
 *    eng kattasidan keyingi raqamdan davom etadi: yangi qozonxona raqamni
 *    bazadan oladi, parallel qo'shilganlar to'qnashmaydi, qo'lda yozib
 *    bo'lmaydi (`ALWAYS`).
 */
export class BoilerSeqNo1764600000000 implements MigrationInterface {
  name = 'BoilerSeqNo1764600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "boilers" ADD COLUMN "seq_no" integer`,
    );
    await queryRunner.query(`
      UPDATE "boilers" AS b
         SET "seq_no" = ranked."n"
        FROM (
          SELECT boiler."id",
                 ROW_NUMBER() OVER (
                   ORDER BY boiler."created_at",
                            substring(o."name" from '^[0-9]+')::numeric NULLS LAST,
                            o."name" NULLS LAST,
                            boiler."lot_number" NULLS LAST,
                            boiler."id"
                 ) AS "n"
            FROM "boilers" boiler
            LEFT JOIN "organizations" o ON o."id" = boiler."organization_id"
        ) AS ranked
       WHERE b."id" = ranked."id"
    `);

    const [{ next }] = (await queryRunner.query(
      `SELECT COALESCE(MAX("seq_no"), 0) + 1 AS "next" FROM "boilers"`,
    )) as Array<{ next: number | string }>;
    const start = Number(next);
    if (!Number.isInteger(start) || start < 1) {
      throw new Error(`seq_no: kutilmagan boshlang'ich qiymat (${next})`);
    }

    await queryRunner.query(
      `ALTER TABLE "boilers" ALTER COLUMN "seq_no" SET NOT NULL`,
    );
    // ⚠️ `START WITH` parametr qabul qilmaydi — qiymat yuqorida butun son
    // ekani tekshirilgan, foydalanuvchi matni emas.
    await queryRunner.query(
      `ALTER TABLE "boilers" ALTER COLUMN "seq_no"
         ADD GENERATED ALWAYS AS IDENTITY (START WITH ${start})`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_boilers_seq_no" ON "boilers" ("seq_no")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_boilers_seq_no"`);
    await queryRunner.query(
      `ALTER TABLE "boilers" DROP COLUMN IF EXISTS "seq_no"`,
    );
  }
}
