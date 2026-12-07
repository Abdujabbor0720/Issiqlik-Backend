import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  TelegramApiClient,
  TelegramApiError,
  type TgReplyMarkup,
} from './telegram-api.client';
import { ACTIVE_INCIDENT_STATUSES } from '../../common/constants/enums';
import { returningRows } from './telegram-sql';

export interface OutboxMessage {
  /** `telegram_chats.id` (uuid), Telegram chat id EMAS. */
  chatId: string;
  dedupeKey: string;
  incidentId?: string | null;
  kind: 'incident' | 'resolved' | 'reopened' | 'service';
  text: string;
  replyMarkup?: TgReplyMarkup | null;
}

interface ClaimedRow {
  id: string;
  text: string;
  reply_markup: TgReplyMarkup | null;
  attempts: number;
  created_at: Date;
  kind: string;
  chat_uuid: string;
  tg_chat_id: string;
  is_blocked: boolean;
  /** Suhbat hali kimgadir ulanganmi (/chiqish, admin uzishi). */
  has_link: boolean;
  /** XAVF holati (yuborish paytida) — `null`, agar xabar hodisaga tegishli bo'lmasa. */
  incident_status: string | null;
}

/** Bir urinishda olinadigan xabarlar. */
const BATCH = 10;
/**
 * Olingan qatorning «ijarasi»: jarayon yiqilsa, shundan keyin qayta olinadi.
 * ⚠️ BATCH × so'rov chegarasi (10 × 15 s) dan UZUN bo'lishi shart — aks
 * holda Telegram sekin javob berganda ikkinchi nusxa ayni xabarni qayta
 * olib, ikki marta yuborardi.
 */
const LEASE = "interval '5 minutes'";
const MAX_ATTEMPTS = 10;
/** Tarmoq/5xx xatosida butun navbat shuncha kutadi (Telegram ishlamayapti). */
const OUTAGE_PAUSE_MS = 10_000;
/**
 * ⚠️ ESKIRGAN XAVF XABARI YUBORILMAYDI: 6 soat kechikkan «yangi XAVF»
 * allaqachon bartaraf etilgan muammoga odamni chaqirib yuborishi mumkin.
 * Hodisa panelda baribir turibdi.
 */
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** ~20 xabar/s — Telegram'ning umumiy 30/s chegarasidan past. */
const SEND_GAP_MS = 50;
const POLL_INTERVAL_MS = 5_000;

/**
 * TELEGRAM YUBORISH NAVBATI.
 *
 * ⚠️⚠️ BIR NECHTA SERVER NUSXASIDA XAVFSIZ: qator `FOR UPDATE SKIP LOCKED`
 * bilan «ijaraga» olinadi (`next_attempt_at` `LEASE` qadar oldinga suriladi),
 * tranzaksiya esa DARHOL yopiladi — HTTP so'rov paytida baza qulfi
 * ushlab turilmaydi. Jarayon xabar o'rtasida yiqilsa, ijara tugagach
 * boshqa nusxa uni qayta oladi.
 *
 * ⚠️ Telegram xatolari:
 *   • 429 — `retry_after` qadar BUTUN navbat kutadi (bitta suhbat emas);
 *   • 403 — foydalanuvchi botni bloklagan: suhbat belgilanadi, qayta
 *     urinilmaydi (u /start bossa o'zi tiklanadi);
 *   • 400/404 — yaroqsiz so'rov: qayta urinish befoyda;
 *   • tarmoq / 5xx — o'sib boruvchi kutish bilan qayta urinish.
 */
@Injectable()
export class TelegramOutboxService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(TelegramOutboxService.name);
  private timer: NodeJS.Timeout | null = null;
  private nudgeTimer: NodeJS.Timeout | null = null;
  private draining: Promise<void> | null = null;
  private stopped = false;
  /** 429 dan keyin — shu paytgacha hech narsa yuborilmaydi. */
  private pausedUntil = 0;

  constructor(
    private readonly api: TelegramApiClient,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.api.enabled) return;
    this.timer = setInterval(() => this.kick(), POLL_INTERVAL_MS);
    this.timer.unref();
    this.nudge();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer);
    await this.draining?.catch(() => undefined);
  }

  /**
   * NAVBATGA QO'SHISH — takrorlari jimgina tashlanadi (`dedupe_key`).
   * @returns haqiqatan qo'shilgan xabarlar soni.
   */
  async enqueue(
    messages: OutboxMessage[],
    manager?: EntityManager,
  ): Promise<number> {
    if (!this.api.enabled || messages.length === 0) return 0;
    const runner = manager ?? this.dataSource;
    let inserted = 0;
    // ⚠️ Bo'laklab: bitta XAVF butun viloyat adminlariga ketishi mumkin.
    for (let i = 0; i < messages.length; i += 200) {
      const chunk = messages.slice(i, i + 200);
      const params: unknown[] = [];
      const values = chunk.map((message, index) => {
        const base = index * 6;
        params.push(
          message.chatId,
          message.dedupeKey.slice(0, 200),
          message.incidentId ?? null,
          message.kind,
          message.text,
          message.replyMarkup ? JSON.stringify(message.replyMarkup) : null,
        );
        return `($${base + 1}::uuid, $${base + 2}, $${base + 3}::uuid, $${base + 4}, $${base + 5}, $${base + 6}::jsonb)`;
      });
      const rows = await runner.query<Array<{ id: string }>>(
        `INSERT INTO telegram_outbox (chat_id, dedupe_key, incident_id, kind, text, reply_markup)
         VALUES ${values.join(', ')}
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        params,
      );
      inserted += rows.length;
    }
    if (inserted > 0 && !manager) this.nudge();
    return inserted;
  }

  /** Tezroq yuborish — keyingi 5 soniyalik siklni kutmasdan. */
  nudge(): void {
    if (!this.api.enabled || this.stopped || this.nudgeTimer) return;
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      this.kick();
    }, 250);
    this.nudgeTimer.unref();
  }

  /**
   * ⚠️ ESKI YOZUVLAR TOZALANADI: yuborilgan/yiqilgan xabarlar 30 kundan
   * keyin, hech kimga ulanmagan suhbatlar (ular raqamni saqlaydi) 30
   * kundan keyin — shaxsiy ma'lumot keraksiz yig'ilib qolmasin.
   */
  @Cron('40 3 * * *', { name: 'telegram-cleanup', timeZone: 'Asia/Tashkent' })
  async cleanup(): Promise<void> {
    try {
      const messages = returningRows<{ id: string }>(
        await this.dataSource.query(
          `DELETE FROM telegram_outbox
            WHERE status <> 'pending' AND updated_at < now() - interval '30 days'
            RETURNING id`,
        ),
      );
      const chats = returningRows<{ id: string }>(
        await this.dataSource.query(
          `DELETE FROM telegram_chats c
            WHERE c.updated_at < now() - interval '30 days'
              AND NOT EXISTS (SELECT 1 FROM telegram_links l WHERE l.chat_id = c.id)
            RETURNING id`,
        ),
      );
      // ⚠️ Tashlab ketilgan «login kutilmoqda» holati — kiritilgan login bazada qolmasin.
      await this.dataSource.query(
        `UPDATE telegram_chats
            SET state = NULL, state_login = NULL, state_expires_at = NULL
          WHERE state IS NOT NULL AND state_expires_at < now()`,
      );
      if (messages.length || chats.length) {
        this.logger.log(
          `Telegram tozalash: ${messages.length} xabar, ${chats.length} ulanmagan suhbat`,
        );
      }
    } catch (error) {
      this.logger.error(
        'Telegram tozalash bajarilmadi',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Test va diagnostika uchun: navbatni hozir bo'shatish. */
  async drainNow(): Promise<void> {
    this.kick();
    await this.draining;
  }

  // ───────────────── ichki ─────────────────

  private kick(): void {
    if (this.stopped || this.draining) return;
    this.draining = this.drain()
      .catch((error: unknown) => {
        this.logger.error(
          'Telegram navbati yiqildi',
          error instanceof Error ? error.stack : String(error),
        );
      })
      .finally(() => {
        this.draining = null;
      });
  }

  private async drain(): Promise<void> {
    while (!this.stopped && Date.now() >= this.pausedUntil) {
      const batch = await this.claim();
      if (batch.length === 0) return;
      for (let i = 0; i < batch.length; i += 1) {
        if (this.stopped) return;
        const row = batch[i];
        const pause = await this.deliver(row);
        if (pause > 0) {
          // ⚠️ 429: qolgan ijaradagilar ham kutadi (ijara tugashini emas — aynan shuncha).
          await this.release(
            batch.slice(i + 1).map((item) => item.id),
            pause,
          );
          return;
        }
        await sleep(SEND_GAP_MS);
      }
    }
  }

  /**
   * ⚠️ `UPDATE … RETURNING` qatorlarni TARTIBSIZ qaytaradi (ichki so'rovdagi
   * `ORDER BY` natijaga o'tmaydi) — yaratilish vaqti bo'yicha qayta
   * saralanadi, aks holda bitta suhbatdagi xabarlar aralashib ketardi.
   */
  private async claim(): Promise<ClaimedRow[]> {
    const raw: unknown = await this.dataSource.query(
      `UPDATE telegram_outbox o
          SET next_attempt_at = now() + ${LEASE},
              attempts = o.attempts + 1,
              updated_at = now()
         FROM telegram_chats c
        WHERE c.id = o.chat_id
          AND o.id IN (SELECT id FROM telegram_outbox
                        WHERE status = 'pending' AND next_attempt_at <= now()
                        ORDER BY next_attempt_at, created_at
                        LIMIT ${BATCH}
                        FOR UPDATE SKIP LOCKED)
        RETURNING o.id, o.text, o.reply_markup, o.attempts, o.created_at, o.kind,
                  c.id AS chat_uuid, c.chat_id AS tg_chat_id, c.is_blocked,
                  EXISTS (SELECT 1 FROM telegram_links l WHERE l.chat_id = o.chat_id) AS has_link,
                  (SELECT i.status FROM incidents i WHERE i.id = o.incident_id) AS incident_status`,
    );
    return returningRows<ClaimedRow>(raw).sort(
      (a, b) =>
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
  }

  /** @returns 429 bo'lsa — kutish (ms), aks holda 0. */
  private async deliver(row: ClaimedRow): Promise<number> {
    if (row.is_blocked) {
      await this.fail(row.id, 'foydalanuvchi botni bloklagan');
      return 0;
    }
    if (
      row.kind === 'incident' &&
      Date.now() - new Date(row.created_at).getTime() > MAX_AGE_MS
    ) {
      await this.fail(row.id, 'eskirgan (6 soatdan ko‘p kechikdi)');
      return 0;
    }
    /*
     * ⚠️ Navbatga qo'yilgandan keyin vaziyat o'zgargan bo'lishi mumkin:
     *   • suhbat uzilgan (/chiqish, admin) — xizmat xabaridan boshqasi ketmaydi;
     *   • XAVF bartaraf etilgan — «yangi XAVF» endi chalg'itadi (odam bekorga
     *     yo'lga chiqardi; «bartaraf etildi» esa unga bormaydi).
     */
    if (row.kind !== 'service' && !row.has_link) {
      await this.fail(row.id, 'suhbat uzilgan');
      return 0;
    }
    if (
      row.kind === 'incident' &&
      row.incident_status !== null &&
      !(ACTIVE_INCIDENT_STATUSES as readonly string[]).includes(
        row.incident_status,
      )
    ) {
      await this.fail(row.id, 'hodisa allaqachon bartaraf etilgan');
      return 0;
    }

    try {
      await this.send(row, row.reply_markup);
      await this.dataSource.query(
        `UPDATE telegram_outbox
            SET status = 'sent', sent_at = now(), last_error = NULL, updated_at = now()
          WHERE id = $1`,
        [row.id],
      );
      return 0;
    } catch (error) {
      return this.handleError(row, error);
    }
  }

  private async send(
    row: ClaimedRow,
    replyMarkup: TgReplyMarkup | null,
  ): Promise<void> {
    try {
      await this.api.sendMessage(row.tg_chat_id, row.text, { replyMarkup });
    } catch (error) {
      /*
       * ⚠️ Tugma tufayli 400 (masalan, TELEGRAM_PANEL_URL noto'g'ri) — xabar
       * TUGMASIZ qayta yuboriladi: aks holda bitta sozlama xatosi HAMMA XAVF
       * xabarlarini to'xtatib qo'yardi.
       */
      if (
        replyMarkup &&
        error instanceof TelegramApiError &&
        error.code === 400 &&
        /button|url|markup/i.test(error.description)
      ) {
        this.logger.warn(
          `Telegram: «Panelda ochish» tugmasi rad etildi (${error.description}) — TELEGRAM_PANEL_URL ni tekshiring`,
        );
        await this.api.sendMessage(row.tg_chat_id, row.text, {
          replyMarkup: null,
        });
        return;
      }
      throw error;
    }
  }

  private async handleError(row: ClaimedRow, error: unknown): Promise<number> {
    const apiError =
      error instanceof TelegramApiError
        ? error
        : new TelegramApiError('sendMessage', 0, String(error));

    if (apiError.code === 429) {
      const waitMs = Math.max(1, apiError.retryAfter ?? 5) * 1000;
      this.pausedUntil = Date.now() + waitMs;
      // ⚠️ Cheklov urinish hisoblanmaydi — xabar yo'qolmasligi kerak.
      await this.dataSource.query(
        `UPDATE telegram_outbox
            SET attempts = GREATEST(attempts - 1, 0),
                next_attempt_at = now() + ($2::int * interval '1 millisecond'),
                last_error = $3, updated_at = now()
          WHERE id = $1`,
        [row.id, waitMs, apiError.message.slice(0, 300)],
      );
      this.logger.warn(`Telegram 429: ${waitMs / 1000} s kutiladi`);
      return waitMs;
    }

    if (apiError.isBlocked) {
      await this.dataSource.query(
        `UPDATE telegram_chats SET is_blocked = true, updated_at = now() WHERE id = $1`,
        [row.chat_uuid],
      );
      await this.fail(row.id, apiError.message);
      return 0;
    }

    if (apiError.isPermanent || row.attempts >= MAX_ATTEMPTS) {
      this.logger.warn(`Telegram xabari yuborilmadi: ${apiError.message}`);
      await this.fail(row.id, apiError.message);
      return 0;
    }

    // ⚠️ Tarmoq / 5xx: 10 s, 20 s, 40 s … ko'pi bilan 10 daqiqa.
    const backoffMs = Math.min(10_000 * 2 ** (row.attempts - 1), 600_000);
    await this.dataSource.query(
      `UPDATE telegram_outbox
          SET next_attempt_at = now() + ($2::int * interval '1 millisecond'),
              last_error = $3, updated_at = now()
        WHERE id = $1`,
      [row.id, backoffMs, apiError.message.slice(0, 300)],
    );
    /*
     * ⚠️ Telegram yetib bo'lmayapti — qolgan xabarlarni birma-bir 15 s
     * kutib urinish befoyda: navbat qisqa pauza qiladi (qolganlari bo'shatiladi).
     */
    this.pausedUntil = Date.now() + OUTAGE_PAUSE_MS;
    return OUTAGE_PAUSE_MS;
  }

  private async fail(id: string, reason: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE telegram_outbox
          SET status = 'failed', last_error = $2, updated_at = now()
        WHERE id = $1`,
      [id, reason.slice(0, 300)],
    );
  }

  private async release(ids: string[], waitMs: number): Promise<void> {
    if (ids.length === 0) return;
    await this.dataSource.query(
      `UPDATE telegram_outbox
          SET attempts = GREATEST(attempts - 1, 0),
              next_attempt_at = now() + ($2::int * interval '1 millisecond'),
              updated_at = now()
        WHERE id = ANY($1::uuid[]) AND status = 'pending'`,
      [ids, waitMs],
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
