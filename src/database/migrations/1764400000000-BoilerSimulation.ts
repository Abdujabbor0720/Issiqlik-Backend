import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * QO'LDA BOSHQARILADIGAN KOTYOLLAR (`boiler_simulations`).
 *
 * ⚠️ Faqat YANGI jadval — mavjud qatorlarga tegilmaydi. Jadval bo'sh
 * turguncha hech narsa o'zgarmaydi: sun'iy o'lchov faqat shu yerda qatori
 * bor kotyolga yoziladi.
 *
 * ⚠️ `ON DELETE CASCADE`: kotyol yoki sun'iy plata o'chirilsa, boshqaruv
 * qatori ham ketadi — «egasiz» sun'iy oqim qolmasin.
 */
export class BoilerSimulation1764400000000 implements MigrationInterface {
  name = 'BoilerSimulation1764400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "boiler_simulations" (
        "id"               uuid          NOT NULL DEFAULT gen_random_uuid(),
        "created_at"       timestamptz   NOT NULL DEFAULT now(),
        "updated_at"       timestamptz   NOT NULL DEFAULT now(),
        "boiler_id"        uuid          NOT NULL,
        "device_id"        uuid          NOT NULL,
        "target_outlet_c"  numeric(5,2)  NOT NULL,
        "target_inlet_c"   numeric(5,2)  NOT NULL,
        "current_outlet_c" numeric(5,2)  NOT NULL,
        "current_inlet_c"  numeric(5,2)  NOT NULL,
        "connected"        boolean       NOT NULL DEFAULT true,
        "last_tick_at"     timestamptz,
        "updated_by_label" varchar(160),
        CONSTRAINT "PK_boiler_simulations" PRIMARY KEY ("id"),
        CONSTRAINT "FK_boiler_simulations_boiler" FOREIGN KEY ("boiler_id")
          REFERENCES "boilers"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_boiler_simulations_device" FOREIGN KEY ("device_id")
          REFERENCES "devices"("id") ON DELETE CASCADE,
        -- ⚠️ DS18B20 oralig'i — ingest bilan AYNI (-55…125 °C).
        CONSTRAINT "CHK_boiler_simulations_range" CHECK (
          "target_outlet_c"  BETWEEN -55 AND 125 AND
          "target_inlet_c"   BETWEEN -55 AND 125 AND
          "current_outlet_c" BETWEEN -55 AND 125 AND
          "current_inlet_c"  BETWEEN -55 AND 125
        )
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_boiler_simulations_boiler_id" ON "boiler_simulations" ("boiler_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_boiler_simulations_device_id" ON "boiler_simulations" ("device_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "boiler_simulations"`);
  }
}
