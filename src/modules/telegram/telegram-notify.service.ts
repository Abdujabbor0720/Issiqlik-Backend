import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import {
  ACTIVE_INCIDENT_STATUSES,
  UserRole,
} from '../../common/constants/enums';
import {
  PERMISSIONS,
  ROLE_PERMISSIONS,
} from '../../common/constants/permissions';
import { Incident } from '../../database/entities/incident.entities';
import { simulatedBoilerSql } from '../../helpers/simulation.helper';
import { TelegramApiClient } from './telegram-api.client';
import {
  BOT_TEXT,
  incidentAlert,
  incidentReopened,
  incidentResolved,
} from './telegram-messages';
import {
  TelegramOutboxService,
  type OutboxMessage,
} from './telegram-outbox.service';

interface RecipientChat {
  chat_id: string;
  roles: string[];
}

/** Ulangandan keyin yuboriladigan faol XAVF lar — ko'pi bilan. */
const CATCH_UP_LIMIT = 10;

/**
 * XAVF → TELEGRAM.
 *
 * ⚠️⚠️ AUDITORIYA PANEL BILAN AYNI: Telegram xabari faqat panel
 * ogohlantirishi YANGI yozilgan foydalanuvchilarga (`incident_notifications`)
 * va hodisaga muhrlangan javobgar shaxslarga boradi. Telegram o'zicha
 * «kimga yuborish» ni hal qilmaydi — aks holda ikki kanal ikki xil
 * ro'yxatga yuborib, «panelda bor, Telegram'da yo'q» degan savol tug'ilardi.
 *
 * ⚠️⚠️ HECH QACHON XATO KO'TARMAYDI: Telegram — qo'shimcha kanal. Uning
 * xatosi (baza, navbat) panel ogohlantirishini yoki XAVF siklini
 * to'xtatmasligi kerak, shuning uchun hammasi ushlanadi va jurnalga yoziladi.
 */
@Injectable()
export class TelegramNotifyService {
  private readonly logger = new Logger(TelegramNotifyService.name);
  private readonly panelUrl: string;

  constructor(
    private readonly api: TelegramApiClient,
    private readonly outbox: TelegramOutboxService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(Incident)
    private readonly incidents: Repository<Incident>,
    config: ConfigService,
  ) {
    this.panelUrl = config.get<string>('telegram.panelUrl') ?? '';
  }

  /**
   * XAVF OGOHLANTIRISHI.
   *
   * @param userIds panel ogohlantirishi HOZIR yozilgan foydalanuvchilar.
   * @param responsibleIds javobgar shaxslar (`RESPONSIBLE` auditoriyasi).
   * @returns navbatga qo'shilgan xabarlar soni.
   */
  async incidentAlert(
    incident: Incident,
    input: { level: number; userIds: string[]; responsibleIds: string[] },
  ): Promise<number> {
    if (!this.api.enabled) return 0;
    if (input.userIds.length === 0 && input.responsibleIds.length === 0) {
      return 0;
    }
    try {
      if (await this.isSimulated(incident.boilerId)) return 0;
      const chats = await this.recipientChats(
        input.userIds,
        input.responsibleIds,
      );
      if (chats.length === 0) return 0;
      const districtName = await this.districtName(incident.districtId);

      const messages: OutboxMessage[] = chats.map((chat) => {
        const message = incidentAlert({
          incident,
          districtName,
          level: input.level,
          showContacts: chat.roles.some((role) => canSeeContacts(role)),
          panelUrl: this.panelUrl,
        });
        return {
          chatId: chat.chat_id,
          // ⚠️ Bitta suhbatga bitta darajada bitta xabar (panel kaliti bilan AYNI).
          dedupeKey: `inc:${incident.id}:L${input.level}:${chat.chat_id}`,
          incidentId: incident.id,
          kind: 'incident',
          text: message.text,
          replyMarkup: message.replyMarkup,
        };
      });
      return await this.outbox.enqueue(messages);
    } catch (error) {
      this.logger.error(
        `XAVF №${incident.number}: Telegram navbatiga yozilmadi`,
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    }
  }

  /**
   * «BARTARAF ETILDI» / «QAYTA OCHILDI» — faqat shu hodisa bo'yicha
   * ogohlantirishni ALLAQACHON OLGAN suhbatlarga.
   *
   * ⚠️ Bartaraf etilganda hali yuborilmagan ogohlantirishlar BEKOR
   * qilinadi: aks holda odam muammo hal bo'lgandan keyin «yangi XAVF»
   * xabarini olib, bekorga yo'lga chiqardi.
   */
  async incidentFollowUp(
    incident: Incident,
    kind: 'resolved' | 'reopened',
    note: string | null,
  ): Promise<number> {
    if (!this.api.enabled) return 0;
    try {
      if (await this.isSimulated(incident.boilerId)) return 0;
      /*
       * ⚠️⚠️ YO'LDAGI XABAR: navbat qatorni ijaraga olib, aynan hozir
       * yuborayotgan bo'lishi mumkin (`attempts > 0`, xatosiz). Uni bekor
       * qilib bo'lmaydi (xabar baribir yetadi) — shuning uchun u davom
       * xabarini ham OLADI. Bekor qilinadi faqat hali olinmagani
       * (`attempts = 0`); qayta urinishdagilarni esa yuborish paytida
       * hodisa holati tekshiruvi to'xtatadi (`TelegramOutboxService`).
       */
      if (kind === 'resolved') {
        await this.dataSource.query(
          `UPDATE telegram_outbox
              SET status = 'failed', last_error = 'hodisa bartaraf etildi', updated_at = now()
            WHERE incident_id = $1 AND kind = 'incident' AND status = 'pending'
              AND attempts = 0`,
          [incident.id],
        );
      }
      const rows = await this.dataSource.query<Array<{ chat_id: string }>>(
        `SELECT DISTINCT o.chat_id
           FROM telegram_outbox o
           JOIN telegram_chats c ON c.id = o.chat_id AND NOT c.is_blocked
          WHERE o.incident_id = $1 AND o.kind = 'incident'
            AND (o.status = 'sent'
                 OR (o.status = 'pending' AND o.attempts > 0 AND o.last_error IS NULL))
            -- ⚠️ Keyin uzilgan (/chiqish, admin) suhbatga davomi yuborilmaydi.
            AND EXISTS (SELECT 1 FROM telegram_links l WHERE l.chat_id = o.chat_id)`,
        [incident.id],
      );
      if (rows.length === 0) return 0;

      const message =
        kind === 'resolved'
          ? incidentResolved({ incident, note, panelUrl: this.panelUrl })
          : incidentReopened({ incident, note, panelUrl: this.panelUrl });
      // ⚠️ Hodisa bir necha marta ochilib-yopilishi mumkin: kalitda vaqt bor.
      const stamp =
        kind === 'resolved'
          ? (incident.resolvedAt ?? new Date()).getTime()
          : incident.openedAt.getTime();
      return await this.outbox.enqueue(
        rows.map((row) => ({
          chatId: row.chat_id,
          dedupeKey: `inc:${incident.id}:${kind}:${stamp}:${row.chat_id}`,
          incidentId: incident.id,
          kind,
          text: message.text,
          replyMarkup: message.replyMarkup,
        })),
      );
    } catch (error) {
      this.logger.error(
        `XAVF №${incident.number}: Telegram «${kind}» xabari navbatga yozilmadi`,
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    }
  }

  /**
   * KECH ULANGAN SUHBAT — hozir FAOL bo'lgan va shu odamga tegishli XAVF lar.
   *
   * ⚠️ «Tegishli» panel bilan AYNI ma'noda: foydalanuvchiga panel
   * ogohlantirishi yozilgan hodisalar va javobgar shaxs muhrlangan
   * hodisalar. Kalit odatdagi bilan bir xil — ulanish qayta-qayta
   * bo'lsa ham ikkinchi nusxa ketmaydi.
   *
   * @returns navbatga qo'shilgan xabarlar soni (yuborish keyingi siklda).
   */
  async catchUp(chatUuid: string): Promise<number> {
    if (!this.api.enabled) return 0;
    try {
      const rows = await this.dataSource.query<
        Array<{ incident_id: string; level: number }>
      >(
        `WITH subjects AS (
           SELECT l.user_id, l.responsible_id FROM telegram_links l WHERE l.chat_id = $1
         ),
         by_user AS (
           SELECT DISTINCT ON (n.incident_id) n.incident_id, n.level
             FROM incident_notifications n
             JOIN users u ON u.id = n.user_id AND u.is_active
            WHERE n.user_id IN (SELECT user_id FROM subjects WHERE user_id IS NOT NULL)
            ORDER BY n.incident_id, n.level DESC
         ),
         by_person AS (
           SELECT i.id AS incident_id, 0 AS level
             FROM incidents i
             JOIN responsible_persons p ON p.is_active
              AND (p.id IN (SELECT responsible_id FROM subjects WHERE responsible_id IS NOT NULL)
                   OR p.user_id IN (SELECT user_id FROM subjects WHERE user_id IS NOT NULL))
            WHERE i.responsible_snapshot @> jsonb_build_array(jsonb_build_object('responsibleId', p.id::text))
         ),
         merged AS (
           SELECT incident_id, MAX(level) AS level
             FROM (SELECT * FROM by_user UNION ALL SELECT * FROM by_person) x
            GROUP BY incident_id
         )
         SELECT m.incident_id, m.level
           FROM merged m
           JOIN incidents i ON i.id = m.incident_id AND i.status = ANY($2::text[])
          -- ⚠️ Qo'lda boshqariladigan (sun'iy) kotyolning XAVFi Telegram'ga ketmaydi.
          WHERE NOT ${simulatedBoilerSql('i.boiler_id')}
          ORDER BY i.detected_at DESC
          LIMIT ${CATCH_UP_LIMIT}`,
        [chatUuid, [...ACTIVE_INCIDENT_STATUSES]],
      );
      if (rows.length === 0) return 0;

      const incidents = await this.incidents.find({
        where: { id: In(rows.map((row) => row.incident_id)) },
      });
      const levels = new Map(rows.map((row) => [row.incident_id, row.level]));
      const roles = await this.dataSource.query<Array<{ role: string }>>(
        `SELECT u.role::text AS role FROM telegram_links l
           JOIN users u ON u.id = l.user_id AND u.is_active
          WHERE l.chat_id = $1`,
        [chatUuid],
      );
      const showContacts = roles.some((row) => canSeeContacts(row.role));

      // ⚠️ Eng eskisi birinchi — suhbatda vaqt tartibida tursin.
      incidents.sort((a, b) => a.detectedAt.getTime() - b.detectedAt.getTime());
      const messages: OutboxMessage[] = [];
      for (const incident of incidents) {
        const level = Number(levels.get(incident.id) ?? 0);
        const message = incidentAlert({
          incident,
          districtName: await this.districtName(incident.districtId),
          level,
          showContacts,
          panelUrl: this.panelUrl,
        });
        messages.push({
          chatId: chatUuid,
          dedupeKey: `inc:${incident.id}:L${level}:${chatUuid}`,
          incidentId: incident.id,
          kind: 'incident',
          text: message.text,
          replyMarkup: message.replyMarkup,
        });
      }

      // ⚠️ Allaqachon yuborilgan/navbatdagilar qayta sanalmaydi (sarlavhadagi son to'g'ri bo'lsin).
      const existing = await this.dataSource.query<
        Array<{ dedupe_key: string }>
      >(
        `SELECT dedupe_key FROM telegram_outbox WHERE dedupe_key = ANY($1::text[])`,
        [messages.map((message) => message.dedupeKey)],
      );
      const known = new Set(existing.map((row) => row.dedupe_key));
      const fresh = messages.filter((message) => !known.has(message.dedupeKey));
      if (fresh.length === 0) return 0;

      /*
       * ⚠️ Sarlavha BIRINCHI, keyin har XAVF ALOHIDA so'rovda: har yozuvning
       * `created_at` i o'z tranzaksiyasi vaqtini oladi va navbat ularni aynan
       * shu tartibda yuboradi (bitta INSERT da hammasi bir xil vaqt olardi).
       */
      await this.outbox.enqueue([
        {
          chatId: chatUuid,
          dedupeKey: `catchup:${chatUuid}:${Date.now()}`,
          kind: 'service',
          text: BOT_TEXT.catchUp(fresh.length),
        },
      ]);
      let inserted = 0;
      for (const message of fresh) {
        inserted += await this.outbox.enqueue([message]);
      }
      return inserted;
    } catch (error) {
      this.logger.error(
        'Telegram: faol XAVF lar yangi ulangan suhbatga navbatlanmadi',
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    }
  }

  // ───────────────── ichki ─────────────────

  /**
   * Qabul qiluvchi suhbatlar va ulardagi rollar.
   *
   * ⚠️ Javobgar shaxs IKKI yo'l bilan ulangan bo'lishi mumkin: o'zi
   * (raqam/username) yoki panel hisobi (login) orqali — ikkalasi ham
   * hisobga olinadi. Faolsizlantirilgan shaxs/hisob, bloklangan suhbat — yo'q.
   */
  private recipientChats(
    userIds: string[],
    responsibleIds: string[],
  ): Promise<RecipientChat[]> {
    return this.dataSource.query<RecipientChat[]>(
      `WITH targets AS (
         SELECT l.chat_id, u.role::text AS role
           FROM telegram_links l
           JOIN users u ON u.id = l.user_id AND u.is_active
          WHERE l.user_id = ANY($1::uuid[])
         UNION ALL
         SELECT l.chat_id, u.role::text AS role
           FROM responsible_persons p
           JOIN telegram_links l
             ON l.responsible_id = p.id
             OR (p.user_id IS NOT NULL AND l.user_id = p.user_id)
           LEFT JOIN users u ON u.id = l.user_id
          WHERE p.id = ANY($2::uuid[]) AND p.is_active
            AND (l.user_id IS NULL OR u.is_active)
       )
       SELECT t.chat_id::text AS chat_id,
              COALESCE(array_agg(DISTINCT t.role) FILTER (WHERE t.role IS NOT NULL), '{}') AS roles
         FROM targets t
         JOIN telegram_chats c ON c.id = t.chat_id AND NOT c.is_blocked
        GROUP BY t.chat_id`,
      [userIds, responsibleIds],
    );
  }

  /**
   * QO'LDA BOSHQARILADIGAN (SUN'IY) KOTYOLMI.
   *
   * ⚠️⚠️ Uning graduslarini bosh administrator beradi — XAVF panelda
   * odatdagidek ochiladi, lekin Telegram orqali haqiqiy odamning telefoniga
   * soxta ogohlantirish BORMAYDI. Haqiqiy plata ulangan bo'lsa — bu shart
   * o'tmaydi va xabar odatdagidek ketadi (`simulatedBoilerSql`).
   */
  private async isSimulated(boilerId: string): Promise<boolean> {
    const rows = await this.dataSource.query<Array<{ simulated: boolean }>>(
      `SELECT ${simulatedBoilerSql('$1::uuid')} AS simulated`,
      [boilerId],
    );
    return Boolean(rows[0]?.simulated);
  }

  private async districtName(
    districtId: string | null,
  ): Promise<string | null> {
    if (!districtId) return null;
    const rows = await this.dataSource.query<Array<{ name: string }>>(
      `SELECT name FROM districts WHERE id = $1`,
      [districtId],
    );
    return rows[0]?.name ?? null;
  }
}

/** Javobgarlar telefonini ko'rish — panel bilan AYNI ruxsat. */
function canSeeContacts(role: string): boolean {
  return (
    ROLE_PERMISSIONS[role as UserRole]?.includes(
      PERMISSIONS.RESPONSIBLES_CONTACTS,
    ) ?? false
  );
}
