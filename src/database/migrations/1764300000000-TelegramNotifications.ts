import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * TELEGRAM BILDIRISHNOMALARI: bot suhbatlari, ulanishlar va yuborish
 * navbati (outbox); foydalanuvchi va javobgar shaxsga ixtiyoriy Telegram
 * raqami/username.
 *
 * ⚠️⚠️ MAVJUD JADVALLARGA FAQAT IXTIYORIY (`NULL`) USTUN QO'SHILADI —
 * hech bir qator o'zgarmaydi, eski kod yangi ustunlarni ko'rmasa ham
 * ishlayveradi. Bot `TELEGRAM_BOT_TOKEN` berilmaguncha o'chiq.
 */
export class TelegramNotifications1764300000000 implements MigrationInterface {
  name = 'TelegramNotifications1764300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['users', 'responsible_persons']) {
      await queryRunner.query(`
        ALTER TABLE "${table}"
          ADD COLUMN IF NOT EXISTS "telegram_phone"    varchar(16),
          ADD COLUMN IF NOT EXISTS "telegram_username" varchar(32)
      `);
    }

    await queryRunner.query(`
      CREATE TABLE "telegram_chats" (
        "id"                      uuid         NOT NULL DEFAULT gen_random_uuid(),
        "created_at"              timestamptz  NOT NULL DEFAULT now(),
        "updated_at"              timestamptz  NOT NULL DEFAULT now(),
        "chat_id"                 bigint       NOT NULL,
        "username"                varchar(32),
        "first_name"              varchar(128),
        "last_name"               varchar(128),
        "phone"                   varchar(16),
        "is_blocked"              boolean      NOT NULL DEFAULT false,
        "state"                   varchar(16),
        "state_login"             varchar(64),
        "state_expires_at"        timestamptz,
        "login_failures"          int          NOT NULL DEFAULT 0,
        "login_window_started_at" timestamptz,
        CONSTRAINT "PK_telegram_chats" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_telegram_chats_chat_id" ON "telegram_chats" ("chat_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_telegram_chats_username" ON "telegram_chats" ("username")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_telegram_chats_phone" ON "telegram_chats" ("phone")`,
    );

    /*
     * ⚠️ CHECK: nishon — foydalanuvchi YOKI javobgar shaxs, bittasi.
     * ⚠️ Qisman yagona indekslar: bitta nishon — bitta suhbat.
     */
    await queryRunner.query(`
      CREATE TABLE "telegram_links" (
        "id"             uuid         NOT NULL DEFAULT gen_random_uuid(),
        "created_at"     timestamptz  NOT NULL DEFAULT now(),
        "updated_at"     timestamptz  NOT NULL DEFAULT now(),
        "chat_id"        uuid         NOT NULL,
        "user_id"        uuid,
        "responsible_id" uuid,
        "method"         varchar(16)  NOT NULL,
        CONSTRAINT "PK_telegram_links" PRIMARY KEY ("id"),
        CONSTRAINT "FK_telegram_links_chat" FOREIGN KEY ("chat_id")
          REFERENCES "telegram_chats"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_telegram_links_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_telegram_links_responsible" FOREIGN KEY ("responsible_id")
          REFERENCES "responsible_persons"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_telegram_links_target"
          CHECK (("user_id" IS NULL) <> ("responsible_id" IS NULL)),
        CONSTRAINT "CHK_telegram_links_method"
          CHECK ("method" IN ('login', 'phone', 'username'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_telegram_links_chat_id" ON "telegram_links" ("chat_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_telegram_links_user_id" ON "telegram_links" ("user_id") WHERE "user_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_telegram_links_responsible_id" ON "telegram_links" ("responsible_id") WHERE "responsible_id" IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "telegram_outbox" (
        "id"              uuid         NOT NULL DEFAULT gen_random_uuid(),
        "created_at"      timestamptz  NOT NULL DEFAULT now(),
        "updated_at"      timestamptz  NOT NULL DEFAULT now(),
        "chat_id"         uuid         NOT NULL,
        "dedupe_key"      varchar(200) NOT NULL,
        "incident_id"     uuid,
        "kind"            varchar(16)  NOT NULL DEFAULT 'incident',
        "text"            text         NOT NULL,
        "reply_markup"    jsonb,
        "status"          varchar(12)  NOT NULL DEFAULT 'pending',
        "attempts"        int          NOT NULL DEFAULT 0,
        "next_attempt_at" timestamptz  NOT NULL DEFAULT now(),
        "last_error"      varchar(300),
        "sent_at"         timestamptz,
        CONSTRAINT "PK_telegram_outbox" PRIMARY KEY ("id"),
        CONSTRAINT "FK_telegram_outbox_chat" FOREIGN KEY ("chat_id")
          REFERENCES "telegram_chats"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_telegram_outbox_status"
          CHECK ("status" IN ('pending', 'sent', 'failed'))
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_telegram_outbox_dedupe_key" ON "telegram_outbox" ("dedupe_key")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_telegram_outbox_incident_id" ON "telegram_outbox" ("incident_id")`,
    );
    // ⚠️ Yuboruvchi faqat navbatdagilarni o'qiydi — yuborilganlar indeksga kirmaydi.
    await queryRunner.query(
      `CREATE INDEX "IDX_telegram_outbox_pending" ON "telegram_outbox" ("next_attempt_at") WHERE "status" = 'pending'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "telegram_outbox"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "telegram_links"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "telegram_chats"`);
    for (const table of ['responsible_persons', 'users']) {
      await queryRunner.query(`
        ALTER TABLE "${table}"
          DROP COLUMN IF EXISTS "telegram_username",
          DROP COLUMN IF EXISTS "telegram_phone"
      `);
    }
  }
}
