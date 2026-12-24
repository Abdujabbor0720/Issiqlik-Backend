import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ESP32 MODULI NOMERI («Nomer», `devices.seq_no`) — biznes qarori, 2026-12-24.
 *
 * ⚠️⚠️ HAR TUMANDA ALOHIDA: har bir tumanning birinchi moduli 1 (ekranda
 * `00001`), keyingisi 2… Nomer qo'lda berilmaydi.
 *
 * Tuman — AMALDAGI tuman (panel ustuni va filtri bilan AYNI):
 * `COALESCE(boilers.district_id, devices.district_id)`. Ko'p modulda o'z
 * tumani yozilmagan, u faqat ulangan qozonxonadan ma'lum.
 *
 * NIMA UCHUN TRIGGER, servisdagi kod emas. Amaldagi tuman ko'p yo'l bilan
 * paydo bo'ladi va o'zgaradi: modul qo'shish, «Yangi qurilmalar», kotyol
 * formasi, tahrirlash, taklifni tasdiqlash, platadan kelgan tuman, kotyolni
 * boshqa tumanga o'tkazish. Har birida nomerni qo'lda berish kerak bo'lsa,
 * bittasi unutilib modul nomersiz yoki begona nomer bilan qolardi.
 *
 * Qoidalar:
 *  - tuman aniq bo'lgan payt modul shu tumandagi navbatdagi nomerni oladi;
 *  - boshqa tumanga o'tsa, YANGI tumandagi navbatdagi nomerni oladi;
 *  - tumani noma'lum bo'lib qolsa (kotyoldan ajratildi), nomeri saqlanadi va
 *    o'sha tumanga qaytsa o'zgarmaydi;
 *  - tumani hali noma'lum modulda nomer yo'q (`NULL`, ekranda «—»);
 *  - nomer QAYTA ISHLATILMAYDI: hisoblagich (`districts.device_seq`) faqat
 *    oshadi, modul o'chirilsa ham.
 *
 * ⚠️ Poyga yo'q: `UPDATE districts … RETURNING` tuman qatorini qulflaydi —
 * bir vaqtda qo'shilgan ikki modul bir xil nomer ololmaydi. Tranzaksiya
 * orqaga qaytsa hisoblagich ham qaytadi, nomer bo'sh ketmaydi.
 *
 * ⚠️ Telemetriyaga yuk tushmaydi: trigger faqat `district_id` / `boiler_id`
 * yozilganda ishlaydi, `last_seen_at` yangilanishida emas.
 *
 * ⚠️ Eski kod bilan mos: u bu ustunlarni bilmaydi, qiymatni baza qo'yadi.
 */
export class DeviceSeqNo1764700000000 implements MigrationInterface {
  name = 'DeviceSeqNo1764700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "districts" ADD COLUMN "device_seq" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "devices"
         ADD COLUMN "seq_no" integer,
         ADD COLUMN "seq_district_id" uuid`,
    );

    /*
     * MAVJUD MODULLAR — har tumanda qo'shilgan navbati bo'yicha 1..N.
     * ⚠️ Bir tranzaksiyada qo'shilganlarning vaqti bir xil bo'lishi mumkin
     * (`now()` — tranzaksiya boshi). Ular orasida tartib identifikator
     * bo'yicha, avval uzunligi: «modul2» «modul10» dan oldin tursin. Oxirgi
     * kalit `id` — natija har ishga tushirishda bir xil bo'lsin.
     */
    await queryRunner.query(`
      UPDATE "devices" AS d
         SET "seq_no" = ranked."n",
             "seq_district_id" = ranked."target"
        FROM (
          SELECT located."id",
                 located."target",
                 ROW_NUMBER() OVER (
                   PARTITION BY located."target"
                   ORDER BY located."created_at",
                            length(located."device_id"),
                            located."device_id",
                            located."id"
                 ) AS "n"
            FROM (
              SELECT device."id", device."created_at", device."device_id",
                     COALESCE(boiler."district_id", device."district_id") AS "target"
                FROM "devices" device
                LEFT JOIN "boilers" boiler ON boiler."id" = device."boiler_id"
            ) AS located
           WHERE located."target" IS NOT NULL
        ) AS ranked
       WHERE d."id" = ranked."id"
    `);
    await queryRunner.query(`
      UPDATE "districts" AS district
         SET "device_seq" = counted."last"
        FROM (
          SELECT "seq_district_id", MAX("seq_no") AS "last"
            FROM "devices"
           WHERE "seq_district_id" IS NOT NULL
           GROUP BY "seq_district_id"
        ) AS counted
       WHERE district."id" = counted."seq_district_id"
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_devices_seq_no"
         ON "devices" ("seq_district_id", "seq_no")`,
    );

    // ─── Yangi modul va tumani o'zgargan modul ───
    await queryRunner.query(`
      CREATE FUNCTION "devices_assign_seq_no"() RETURNS trigger
      LANGUAGE plpgsql AS $fn$
      DECLARE
        target uuid;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          NEW."seq_no" := NULL;
          NEW."seq_district_id" := NULL;
        END IF;

        SELECT "district_id" INTO target
          FROM "boilers" WHERE "id" = NEW."boiler_id";
        target := COALESCE(target, NEW."district_id");

        IF target IS NOT NULL
           AND target IS DISTINCT FROM NEW."seq_district_id" THEN
          UPDATE "districts"
             SET "device_seq" = "device_seq" + 1
           WHERE "id" = target
          RETURNING "device_seq" INTO NEW."seq_no";
          NEW."seq_district_id" := target;
        END IF;
        RETURN NEW;
      END
      $fn$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "TRG_devices_seq_no"
      BEFORE INSERT OR UPDATE OF "district_id", "boiler_id" ON "devices"
      FOR EACH ROW EXECUTE FUNCTION "devices_assign_seq_no"()
    `);

    // ─── Kotyol boshqa tumanga o'tsa — unga ulangan modullar ham ───
    // `boiler_id` o'ziga o'zi yoziladi: yuqoridagi trigger ishga tushsin.
    await queryRunner.query(`
      CREATE FUNCTION "boilers_move_device_seq_no"() RETURNS trigger
      LANGUAGE plpgsql AS $fn$
      BEGIN
        UPDATE "devices" SET "boiler_id" = "boiler_id"
         WHERE "boiler_id" = NEW."id";
        RETURN NULL;
      END
      $fn$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "TRG_boilers_device_seq_no"
      AFTER UPDATE OF "district_id" ON "boilers"
      FOR EACH ROW
      WHEN (OLD."district_id" IS DISTINCT FROM NEW."district_id")
      EXECUTE FUNCTION "boilers_move_device_seq_no"()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "TRG_boilers_device_seq_no" ON "boilers"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "boilers_move_device_seq_no"()`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "TRG_devices_seq_no" ON "devices"`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS "devices_assign_seq_no"()`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_devices_seq_no"`);
    await queryRunner.query(
      `ALTER TABLE "devices"
         DROP COLUMN IF EXISTS "seq_district_id",
         DROP COLUMN IF EXISTS "seq_no"`,
    );
    await queryRunner.query(
      `ALTER TABLE "districts" DROP COLUMN IF EXISTS "device_seq"`,
    );
  }
}
