import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * QURILMA PASPORTI va SOZLAR BOTI (sessiya, sozlama, ruxsat etilganlar) —
 * to'rtta YANGI jadval.
 *
 * ⚠️⚠️ Mavjud jadvallarga TEGILMAYDI (ustun qo'shilmaydi ham): 90+ qurilma
 * ishlab turibdi va `devices` ga har daqiqada yoziladi. Yangi jadval
 * yaratish `devices` ni faqat tashqi kalit uchun bir lahza qulflaydi.
 *
 * ⚠️ Qurilma o'chirilsa pasporti ham o'chadi (`CASCADE`).
 */
export class DevicePassports1764800000000 implements MigrationInterface {
  name = 'DevicePassports1764800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "device_passports" (
        "device_id" uuid NOT NULL,
        "boiler_brand" character varying(180),
        "fuel_type" character varying(16),
        "address" character varying(300),
        "lat" numeric(10,7),
        "lng" numeric(10,7),
        "power_kw" numeric(10,2),
        "install_year" integer,
        "responsible_name" character varying(160),
        "responsible_phone" character varying(32),
        "device_kind" character varying(16),
        "manual_fields" jsonb NOT NULL DEFAULT '{}',
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_device_passports" PRIMARY KEY ("device_id"),
        CONSTRAINT "FK_device_passports_device" FOREIGN KEY ("device_id")
          REFERENCES "devices"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE TABLE "registry_bot_sessions" (
        "user_id" bigint NOT NULL,
        "username" character varying(64),
        "full_name" character varying(128),
        "failures" integer NOT NULL DEFAULT 0,
        "blocked_until" TIMESTAMP WITH TIME ZONE,
        "authorized_until" TIMESTAMP WITH TIME ZONE,
        "code_version" integer,
        "requested_at" TIMESTAMP WITH TIME ZONE,
        "state" jsonb,
        "rev" integer NOT NULL DEFAULT 0,
        "screen_message_id" bigint,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_registry_bot_sessions" PRIMARY KEY ("user_id")
      )`);
    await queryRunner.query(`
      CREATE TABLE "registry_bot_settings" (
        "id" smallint NOT NULL,
        "access_code" character varying(64),
        "code_version" integer NOT NULL DEFAULT 0,
        "code_updated_at" TIMESTAMP WITH TIME ZONE,
        "code_updated_by" character varying(200),
        CONSTRAINT "PK_registry_bot_settings" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_registry_bot_settings_single" CHECK ("id" = 1)
      )`);
    await queryRunner.query(`
      CREATE TABLE "registry_bot_users" (
        "user_id" bigint NOT NULL,
        "label" character varying(128),
        "added_by" character varying(200),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_registry_bot_users" PRIMARY KEY ("user_id")
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "registry_bot_users"`);
    await queryRunner.query(`DROP TABLE "registry_bot_settings"`);
    await queryRunner.query(`DROP TABLE "registry_bot_sessions"`);
    await queryRunner.query(`DROP TABLE "device_passports"`);
  }
}
