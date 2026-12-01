import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditAction, UserRole } from '../../common/constants/enums';
import { ROLE_LABELS } from '../../common/constants/permissions';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import type {
  TelegramChat,
  TelegramLinkMethod,
} from '../../database/entities/telegram.entities';
import { AuditService } from '../audit/audit.service';
import { TelegramApiClient } from './telegram-api.client';
import { returningRows } from './telegram-sql';
import { BOT_TEXT, type LinkedSubjectLabel } from './telegram-messages';
import { TelegramNotifyService } from './telegram-notify.service';
import { TelegramOutboxService } from './telegram-outbox.service';

export type SubjectKind = 'user' | 'responsible';

export interface SubjectRef {
  kind: SubjectKind;
  id: string;
}

export interface SubjectInfo extends SubjectRef, LinkedSubjectLabel {
  role: UserRole | null;
  isActive: boolean;
  /** Bot solishtiradigan raqam: `telegram_phone`, bo'lmasa xizmat telefoni. */
  effectivePhone: string | null;
  telegramUsername: string | null;
}

/** Panelda ko'rsatiladigan holat (Telegram chat id TASHQARIGA chiqmaydi). */
export interface TelegramLinkView {
  method: TelegramLinkMethod;
  linkedAt: Date;
  username: string | null;
  firstName: string | null;
  /** Foydalanuvchi botni bloklagan — xabar bormayapti. */
  blocked: boolean;
}

const METHOD_LABELS: Record<TelegramLinkMethod, string> = {
  login: 'login va parol',
  phone: 'telefon raqami',
  username: 'Telegram username',
};

interface SubjectRow {
  kind: SubjectKind;
  id: string;
  full_name: string;
  role: string | null;
  login: string | null;
  position: string | null;
  district_name: string | null;
  is_active: boolean;
  effective_phone: string | null;
  telegram_username: string | null;
}

/**
 * Ikkala nishon turi BITTA shaklda: `UNION ALL` ning ikki tarmog'i AYNI
 * ustunlarni qaytaradi.
 *
 * ⚠️⚠️ `effective_phone` — FAQAT admin ANIQ kiritgan Telegram raqami,
 * xizmat telefoni EMAS. Xizmat telefoniga solishtirilsa: (a) bitta umumiy
 * idora raqami bir nechta odamni bitta akkauntga ulardi; (b) admin
 * «Uzish» ni bosgach, odam keyingi /start da shu raqam bilan yana
 * ulanib olardi — uzish hech narsani anglatmasdi.
 */
const SUBJECTS_SQL = `
  SELECT * FROM (
    SELECT 'user'::text AS kind, u.id, u.full_name, u.role::text AS role, u.login,
           u.position, d.name AS district_name, u.is_active,
           u.telegram_phone AS effective_phone, u.telegram_username
      FROM users u
      LEFT JOIN districts d ON d.id = u.district_id
    UNION ALL
    SELECT 'responsible'::text AS kind, p.id, p.full_name, NULL AS role, NULL AS login,
           p.position, d.name AS district_name, p.is_active,
           p.telegram_phone AS effective_phone, p.telegram_username
      FROM responsible_persons p
      LEFT JOIN districts d ON d.id = p.district_id
  ) s`;

/**
 * ISBOT KUCHI: parol > tasdiqlangan raqam > username.
 *
 * ⚠️⚠️ Boshqa suhbatga ulangan nishon FAQAT kuchliroq (yoki raqam→raqam)
 * isbot bilan ko'chadi. Aks holda: xodim parol bilan ulangan, keyin
 * username'ini o'zgartirgan — eski username'ni olgan begona /start bosib,
 * uning XAVF xabarlarini o'ziga ko'chirib olardi.
 */
function canMoveLink(
  current: TelegramLinkMethod,
  next: TelegramLinkMethod,
): boolean {
  if (next === 'login') return true;
  if (next === 'phone') return current !== 'login';
  return false;
}

/**
 * TELEGRAM ULANISHLARI — kim qaysi suhbatga.
 *
 * ⚠️⚠️ ULANISH FAQAT ISBOT BILAN:
 *   • `phone` — Telegram o'zi tasdiqlagan, egasi yuborgan kontakt
 *     (`contact.user_id === from.id`, bot servisida tekshiriladi);
 *   • `username` — Telegram serveri yuborgan `from.username` (mijoz uni
 *     soxtalashtira olmaydi) admin kiritgan username bilan mos;
 *   • `login` — panel paroli (`AuthService.verifyCredentials`).
 * Admin kiritgan raqam/username — bu faqat «kutilgan kimlik»; usiz hech
 * kim ulanmaydi, u bo'lsa ham odam botni o'zi ochishi shart (Telegram
 * boti birinchi bo'lib yoza olmaydi).
 *
 * ⚠️ Faqat FAOL foydalanuvchi va javobgar shaxs ulanadi; faolsizlantirilgani
 * ulangan bo'lib qolsa ham xabar olmaydi (`TelegramNotifyService`).
 */
@Injectable()
export class TelegramLinksService {
  private readonly logger = new Logger(TelegramLinksService.name);

  constructor(
    private readonly api: TelegramApiClient,
    private readonly outbox: TelegramOutboxService,
    private readonly notify: TelegramNotifyService,
    private readonly audit: AuditService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  // ════════════════════════ Moslash ════════════════════════

  /** Tasdiqlangan raqam bo'yicha FAOL nishonlar. */
  findByPhone(phone: string): Promise<SubjectInfo[]> {
    return this.subjects(`s.is_active AND s.effective_phone = $1`, [phone]);
  }

  /** Telegram username bo'yicha FAOL nishonlar. */
  findByUsername(username: string): Promise<SubjectInfo[]> {
    return this.subjects(`s.is_active AND s.telegram_username = $1`, [
      username.toLowerCase(),
    ]);
  }

  /** Bitta nishon (faol-faolsizligidan qat'i nazar). */
  async subjectOf(ref: SubjectRef): Promise<SubjectInfo | null> {
    const [subject] = await this.subjects(`s.kind = $2 AND s.id = $1`, [
      ref.id,
      ref.kind,
    ]);
    return subject ?? null;
  }

  /** Suhbatga ulangan nishonlar (faolsizlari ham — /holat to'liq bo'lsin). */
  subjectsOfChat(chatUuid: string): Promise<SubjectInfo[]> {
    return this.subjects(
      `EXISTS (SELECT 1 FROM telegram_links l
                WHERE l.chat_id = $1
                  AND (l.user_id = s.id AND s.kind = 'user'
                       OR l.responsible_id = s.id AND s.kind = 'responsible'))`,
      [chatUuid],
    );
  }

  // ════════════════════════ Ulash / uzish ════════════════════════

  /**
   * ULASH. Nishon boshqa suhbatga ulangan bo'lsa — faqat KUCHLIROQ isbot
   * bilan shu suhbatga ko'chadi (`canMoveLink`) va eski suhbatga
   * ogohlantirish boradi; kuchsizroq isbot bilan — tegilmaydi.
   *
   * @returns yangi ulangan (yoki ko'chirilgan) nishonlar.
   */
  async link(
    chat: Pick<TelegramChat, 'id' | 'username' | 'firstName'>,
    subjects: SubjectInfo[],
    method: TelegramLinkMethod,
    actor: { user?: AuthUser | null; label: string },
  ): Promise<SubjectInfo[]> {
    const changed: SubjectInfo[] = [];
    const moved: Array<{ chatId: string; subject: SubjectInfo }> = [];

    await this.dataSource.transaction(async (manager) => {
      for (const subject of subjects) {
        const column = subject.kind === 'user' ? 'user_id' : 'responsible_id';
        const existing = await manager.query<
          Array<{ id: string; chat_id: string; method: TelegramLinkMethod }>
        >(
          `SELECT id, chat_id, method FROM telegram_links WHERE ${column} = $1 FOR UPDATE`,
          [subject.id],
        );
        const current = existing[0];
        if (current && current.chat_id === chat.id) {
          // ⚠️ Parol bilan qayta tasdiqlansa — kuchliroq usul yoziladi.
          if (method === 'login' && current.method !== 'login') {
            await manager.query(
              `UPDATE telegram_links SET method = 'login', updated_at = now() WHERE id = $1`,
              [current.id],
            );
          }
          continue;
        }
        if (current && !canMoveLink(current.method, method)) continue;

        /*
         * ⚠️ Parallel ulanish (oraliqda boshqa suhbat yozib ulgurgan) —
         * faqat parol o'sha qatorni bosib yoza oladi; kuchsizroq isbot
         * `DO NOTHING` bilan chetga chiqadi (yuqoridagi qoida bilan AYNI).
         */
        const inserted = await manager.query<Array<{ id: string }>>(
          `INSERT INTO telegram_links (chat_id, ${column}, method)
           VALUES ($1, $2, $3)
           ON CONFLICT (${column}) WHERE ${column} IS NOT NULL
           ${
             method === 'login' || current
               ? 'DO UPDATE SET chat_id = EXCLUDED.chat_id, method = EXCLUDED.method, updated_at = now()'
               : 'DO NOTHING'
           }
           RETURNING id`,
          [chat.id, subject.id, method],
        );
        if (inserted.length === 0) continue;
        if (current) moved.push({ chatId: current.chat_id, subject });
        changed.push(subject);
      }
    });

    for (const subject of changed) {
      await this.audit.log({
        actor: actor.user ?? null,
        actorLabel: actor.label,
        action: AuditAction.CREATE,
        entityName: 'TelegramLink',
        entityId: subject.id,
        summary:
          `Telegram ulandi: ${subject.fullName} (${subject.caption}) — ` +
          `${METHOD_LABELS[method]}${chat.username ? `, @${chat.username}` : ''}`,
        after: { kind: subject.kind, method },
      });
    }
    if (moved.length > 0) {
      await this.outbox.enqueue(
        moved.map(({ chatId, subject }) => ({
          chatId,
          dedupeKey: `moved:${subject.kind}:${subject.id}:${Date.now()}`,
          kind: 'service',
          text: BOT_TEXT.movedAway(subject.fullName),
        })),
      );
    }
    return changed;
  }

  /** Suhbatning BARCHA ulanishlarini uzish (bot: /chiqish). */
  async unlinkChat(
    chat: Pick<TelegramChat, 'id' | 'username'>,
    actorLabel: string,
  ): Promise<number> {
    const subjects = await this.subjectsOfChat(chat.id);
    await this.dataSource.query(
      `DELETE FROM telegram_links WHERE chat_id = $1`,
      [chat.id],
    );
    for (const subject of subjects) {
      await this.audit.log({
        actorLabel,
        action: AuditAction.DELETE,
        entityName: 'TelegramLink',
        entityId: subject.id,
        summary: `Telegram uzildi (botda /chiqish): ${subject.fullName}${chat.username ? `, @${chat.username}` : ''}`,
      });
    }
    return subjects.length;
  }

  /**
   * ADMIN UZADI (panel). ⚠️ Huquq tekshiruvi CHAQIRUVCHIDA (foydalanuvchi /
   * javobgar shaxsni tahrirlash qoidasi bilan AYNI) — bu yerda emas.
   */
  async unlinkSubject(
    ref: SubjectRef,
    actor: AuthUser,
    reason: 'admin' | 'identity_changed' = 'admin',
  ): Promise<boolean> {
    const column = ref.kind === 'user' ? 'user_id' : 'responsible_id';
    const [subject] = await this.subjects(`s.kind = $2 AND s.id = $1`, [
      ref.id,
      ref.kind,
    ]);
    const rows = returningRows<{ chat_id: string }>(
      await this.dataSource.query(
        `DELETE FROM telegram_links WHERE ${column} = $1 RETURNING chat_id`,
        [ref.id],
      ),
    );
    if (rows.length === 0) return false;

    /*
     * ⚠️⚠️ ADMIN UZISHI DOIMIY: kutilgan kimlik (raqam/username) ham
     * tozalanadi — aks holda odam keyingi /start da (yoki forma qayta
     * saqlanganda) avtomatik yana ulanib olardi. Qayta ulash: admin
     * raqam/username'ni qayta kiritadi yoki xodim botda /login qiladi.
     */
    if (reason === 'admin') {
      await this.dataSource.query(
        `UPDATE ${ref.kind === 'user' ? 'users' : 'responsible_persons'}
            SET telegram_phone = NULL, telegram_username = NULL, updated_at = now()
          WHERE id = $1`,
        [ref.id],
      );
    }

    const fullName = subject?.fullName ?? '—';
    await this.outbox.enqueue([
      {
        chatId: rows[0].chat_id,
        dedupeKey: `unlinked:${ref.kind}:${ref.id}:${Date.now()}`,
        kind: 'service',
        text: BOT_TEXT.unlinkedByAdmin(fullName),
      },
    ]);
    await this.audit.log({
      actor,
      action: AuditAction.DELETE,
      entityName: 'TelegramLink',
      entityId: ref.id,
      summary:
        reason === 'identity_changed'
          ? `Telegram uzildi (raqam/username o‘zgardi): ${fullName}`
          : `Telegram administrator tomonidan uzildi: ${fullName}`,
    });
    return true;
  }

  /**
   * ADMIN FORMASI SAQLANGANDAN KEYIN.
   *
   * 1. Raqam/username O'ZGARGAN bo'lsa va ulanish shu kimlik bilan
   *    qilingan bo'lsa (`phone` / `username`), mos kelmay qolgan ulanish
   *    UZILADI — aks holda eski raqam egasi xabar olishda davom etardi.
   *    Parol bilan ulangan (`login`) — tegilmaydi: u kimligini o'zi isbotlagan.
   * 2. Ulanmagan bo'lsa va shu raqam/username egasi botni ALLAQACHON
   *    ochgan bo'lsa — darhol ulanadi (odam qayta /start bosmasin).
   *
   * ⚠️ HECH QACHON XATO KO'TARMAYDI: forma saqlandi, Telegram — yon ta'sir.
   */
  async afterSubjectSaved(
    ref: SubjectRef,
    options: { identityChanged: boolean; actor: AuthUser },
  ): Promise<void> {
    if (!this.api.enabled) return;
    try {
      const [subject] = await this.subjects(`s.kind = $2 AND s.id = $1`, [
        ref.id,
        ref.kind,
      ]);
      if (!subject) return;

      const column = ref.kind === 'user' ? 'user_id' : 'responsible_id';
      const links = await this.dataSource.query<
        Array<{
          method: TelegramLinkMethod;
          chat_phone: string | null;
          chat_username: string | null;
        }>
      >(
        `SELECT l.method, c.phone AS chat_phone, c.username AS chat_username
           FROM telegram_links l JOIN telegram_chats c ON c.id = l.chat_id
          WHERE l.${column} = $1`,
        [ref.id],
      );
      let linked = links.length > 0;

      if (linked && options.identityChanged && links[0].method !== 'login') {
        const link = links[0];
        const stillMatches =
          link.method === 'phone'
            ? !!subject.effectivePhone &&
              link.chat_phone === subject.effectivePhone
            : !!subject.telegramUsername &&
              link.chat_username === subject.telegramUsername;
        if (!stillMatches) {
          await this.unlinkSubject(ref, options.actor, 'identity_changed');
          linked = false;
        }
      }

      if (linked || !subject.isActive) return;
      const candidate = await this.findChatFor(subject);
      if (!candidate) return;

      const changed = await this.link(
        candidate.chat,
        [subject],
        candidate.method,
        {
          user: options.actor,
          label: `${options.actor.fullName} (panel)`,
        },
      );
      if (changed.length === 0) return;
      await this.outbox.enqueue([
        {
          chatId: candidate.chat.id,
          dedupeKey: `linked:${ref.kind}:${ref.id}:${Date.now()}`,
          kind: 'service',
          text: BOT_TEXT.linked(changed),
        },
      ]);
      await this.notify.catchUp(candidate.chat.id);
    } catch (error) {
      this.logger.error(
        'Telegram: forma saqlangandan keyingi ulash bajarilmadi',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Panel uchun holat: nishon id → ulanish. */
  async statusMap(
    kind: SubjectKind,
    ids: string[],
  ): Promise<Map<string, TelegramLinkView>> {
    const result = new Map<string, TelegramLinkView>();
    if (ids.length === 0) return result;
    const column = kind === 'user' ? 'user_id' : 'responsible_id';
    const rows = await this.dataSource.query<
      Array<{
        subject_id: string;
        method: TelegramLinkMethod;
        linked_at: Date;
        username: string | null;
        first_name: string | null;
        is_blocked: boolean;
      }>
    >(
      `SELECT l.${column} AS subject_id, l.method, l.updated_at AS linked_at,
              c.username, c.first_name, c.is_blocked
         FROM telegram_links l JOIN telegram_chats c ON c.id = l.chat_id
        WHERE l.${column} = ANY($1::uuid[])`,
      [ids],
    );
    for (const row of rows) {
      result.set(row.subject_id, {
        method: row.method,
        linkedAt: row.linked_at,
        username: row.username,
        firstName: row.first_name,
        blocked: row.is_blocked,
      });
    }
    return result;
  }

  // ───────────────── ichki ─────────────────

  /**
   * Botni allaqachon ochgan suhbat: avval tasdiqlangan RAQAM (kuchliroq
   * isbot), keyin username. Bloklangan suhbatga ulanmaydi.
   */
  private async findChatFor(subject: SubjectInfo): Promise<{
    chat: Pick<TelegramChat, 'id' | 'username' | 'firstName'>;
    method: TelegramLinkMethod;
  } | null> {
    const pick = async (column: 'phone' | 'username', value: string) => {
      const rows = await this.dataSource.query<
        Array<{
          id: string;
          username: string | null;
          first_name: string | null;
        }>
      >(
        `SELECT id, username, first_name FROM telegram_chats
          WHERE ${column} = $1 AND NOT is_blocked
          ORDER BY updated_at DESC LIMIT 1`,
        [value],
      );
      const row = rows[0];
      return row
        ? { id: row.id, username: row.username, firstName: row.first_name }
        : null;
    };
    if (subject.effectivePhone) {
      const chat = await pick('phone', subject.effectivePhone);
      if (chat) return { chat, method: 'phone' };
    }
    if (subject.telegramUsername) {
      const chat = await pick('username', subject.telegramUsername);
      if (chat) return { chat, method: 'username' };
    }
    return null;
  }

  private async subjects(
    where: string,
    params: unknown[],
  ): Promise<SubjectInfo[]> {
    const rows = await this.dataSource.query<SubjectRow[]>(
      `${SUBJECTS_SQL} WHERE ${where} ORDER BY s.kind DESC, s.full_name ASC`,
      params,
    );
    return rows.map((row) => ({
      kind: row.kind,
      id: row.id,
      fullName: row.full_name,
      caption: captionFor(row),
      role: (row.role as UserRole | null) ?? null,
      isActive: row.is_active,
      effectivePhone: row.effective_phone,
      telegramUsername: row.telegram_username,
    }));
  }
}

function captionFor(row: SubjectRow): string {
  if (row.kind === 'user') {
    const role = ROLE_LABELS[row.role as UserRole] ?? row.role ?? '';
    const district = row.district_name ? `, ${row.district_name}` : '';
    // ⚠️ Login ko'rsatilmaydi: username/raqam bilan ulangan odamga u parol
    // tanlash uchun yarim kalit bo'lardi.
    return `${role}${district}`;
  }
  return `Javobgar shaxs${row.position ? ` — ${row.position}` : ''}`;
}
