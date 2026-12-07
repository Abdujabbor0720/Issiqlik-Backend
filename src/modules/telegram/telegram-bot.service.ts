import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Client, type ClientConfig } from 'pg';
import { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { UserRole } from '../../common/constants/enums';
import type {
  TelegramChatState,
  TelegramLinkMethod,
} from '../../database/entities/telegram.entities';
import { AuthService } from '../auth/auth.service';
import {
  TelegramApiClient,
  TelegramApiError,
  type TgMessage,
  type TgReplyMarkup,
  type TgUpdate,
} from './telegram-api.client';
import { formatPhone, normalizePhone } from './telegram-identity';
import {
  TelegramLinksService,
  type SubjectInfo,
} from './telegram-links.service';
import { BOT_COMMANDS, BOT_TEXT } from './telegram-messages';
import { returningRows } from './telegram-sql';
import { TelegramNotifyService } from './telegram-notify.service';

/** Bot suhbati uchun kerakli `telegram_chats` maydonlari. */
interface ChatRow {
  id: string;
  chatId: string;
  username: string | null;
  firstName: string | null;
  phone: string | null;
  state: TelegramChatState | null;
  stateLogin: string | null;
  stateExpiresAt: Date | null;
  loginFailures: number;
  loginWindowStartedAt: Date | null;
}

/** Long polling: Telegram javobni shuncha soniya ushlab turadi. */
const POLL_TIMEOUT_SEC = 25;
/** Login/parol kutish muddati. */
const STATE_TTL_MS = 10 * 60 * 1000;
/** Bitta suhbatdan: 15 daqiqada ko'pi bilan 5 ta noto'g'ri parol. */
const CHAT_MAX_FAILURES = 5;
const CHAT_FAILURE_WINDOW_MS = 15 * 60 * 1000;
/** Suhbat bo'yicha suv toshqini chegarasi (daqiqada). */
const FLOOD_LIMIT_PER_MIN = 30;
/**
 * ⚠️ Bitta jarayon so'raydi: ikkinchi `getUpdates` Telegram'da 409 beradi
 * va ikkala nusxa ham xabarlarni navbat bilan yo'qotardi. Kalit — loyiha
 * nomidan olingan o'zgarmas son.
 */
const POLL_LOCK_SQL = `hashtext('issiqlik:telegram-bot-poller')`;

const WELCOME_KEYBOARD: TgReplyMarkup = {
  keyboard: [
    [{ text: BOT_TEXT.contactButton, request_contact: true }],
    [{ text: BOT_TEXT.loginButton }],
  ],
  resize_keyboard: true,
  one_time_keyboard: true,
};
const REMOVE_KEYBOARD: TgReplyMarkup = { remove_keyboard: true };

/**
 * TELEGRAM BOT — ulanish suhbati (long polling).
 *
 * ⚠️⚠️ WEBHOOK EMAS, LONG POLLING — ataylab: tashqaridan ochiq yangi yo'l
 * (va uni himoyalash uchun sir) kerak emas, nginx/Caddy o'zgarmaydi,
 * server faqat `api.telegram.org` ga o'zi ulanadi.
 *
 * ⚠️⚠️ XAVFSIZLIK:
 *   • faqat SHAXSIY suhbat (guruh/kanal — e'tiborsiz), botlar — e'tiborsiz;
 *   • kontakt faqat EGASINIKI (`contact.user_id === from.id`);
 *   • parol xabari darhol O'CHIRILADI, parol hech qayerga yozilmaydi;
 *   • parol tekshiruvi panel bilan AYNI (`AuthService.verifyCredentials`):
 *     hisob bo'yicha kechiktirish + bu yerda suhbat bo'yicha cheklov;
 *   • suhbat bo'yicha suv toshqini chegarasi.
 */
@Injectable()
export class TelegramBotService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(TelegramBotService.name);
  private readonly abort = new AbortController();
  private loop: Promise<void> | null = null;
  private lockClient: Client | null = null;
  private offset: number | null = null;
  private botUsername: string | null = null;
  private readonly flood = new Map<string, { count: number; since: number }>();
  /**
   * Parol kutilayotgan suhbatlar (Telegram chat id) — toshqin cheklovi
   * xabarni tashlaganda ham parolni o'chirish uchun. ⚠️ Xotirada yetarli:
   * yangilanishlarni faqat BITTA jarayon o'qiydi (advisory lock).
   */
  private readonly awaitingPassword = new Set<string>();

  constructor(
    private readonly api: TelegramApiClient,
    private readonly links: TelegramLinksService,
    private readonly notify: TelegramNotifyService,
    private readonly auth: AuthService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** Bot username'i (`getMe` dan keyin), panelda havola uchun. */
  get username(): string | null {
    return this.botUsername;
  }

  onApplicationBootstrap(): void {
    if (!this.api.enabled) {
      this.logger.log(
        'Telegram bot o‘chiq — TELEGRAM_BOT_TOKEN berilmagan (panel ogohlantirishlari ishlayveradi)',
      );
      return;
    }
    // ⚠️ Kutilmaydi: Telegram yetib bo'lmasa ham server ishga tushishi kerak.
    this.loop = this.run();
  }

  async onModuleDestroy(): Promise<void> {
    this.abort.abort();
    await this.loop?.catch(() => undefined);
    /*
     * ⚠️ Oxirgi qayta ishlangan yangilanishlarni TASDIQLASH: aks holda
     * qayta ishga tushganda Telegram ularni qayta yuboradi.
     */
    if (this.lockClient && this.offset !== null) {
      await this.api.getUpdates(this.offset, 0).catch(() => undefined);
    }
    await this.releaseLock();
  }

  // ════════════════════════ Polling ════════════════════════

  private async run(): Promise<void> {
    let backoffMs = 2_000;
    while (!this.abort.signal.aborted) {
      try {
        if (!this.botUsername) await this.introduce();
        if (!(await this.acquireLock())) {
          await sleep(30_000, this.abort.signal);
          continue;
        }
        await this.poll();
        backoffMs = 2_000;
      } catch (error) {
        if (this.abort.signal.aborted) break;
        if (error instanceof TelegramApiError && error.code === 401) {
          // ⚠️ Noto'g'ri token bilan Telegram'ni urib turish befoyda.
          this.logger.error(
            'Telegram bot TO‘XTATILDI: TELEGRAM_BOT_TOKEN noto‘g‘ri (401). Tokenni @BotFather dan qayta oling.',
          );
          await this.releaseLock();
          return;
        }
        if (error instanceof TelegramApiError && error.code === 409) {
          this.logger.warn(
            'Telegram 409: shu token bilan boshqa joyda bot ishlayapti yoki webhook o‘rnatilgan — 30 s kutiladi',
          );
          backoffMs = 30_000;
        } else {
          this.logger.warn(
            `Telegram bot: ${error instanceof Error ? error.message : String(error)} — ${backoffMs / 1000} s dan keyin qayta`,
          );
        }
        await this.releaseLock();
        await sleep(backoffMs, this.abort.signal);
        backoffMs = Math.min(backoffMs * 2, 60_000);
      }
    }
  }

  private async introduce(): Promise<void> {
    const me = await this.api.getMe(this.abort.signal);
    await this.api.deleteWebhook();
    /*
     * ⚠️ Faqat webhook o'chirilgandan KEYIN «tanishildi» deb belgilanadi:
     * oldin belgilansa, `deleteWebhook` dagi bir lahzalik tarmoq xatosi
     * hech qachon qayta urinilmasdi va bot 409 bilan abadiy aylanardi.
     */
    this.botUsername = me.username;
    await this.api.setMyCommands(BOT_COMMANDS).catch((error: unknown) => {
      this.logger.warn(
        `Telegram: buyruqlar menyusi o‘rnatilmadi (${error instanceof Error ? error.message : String(error)})`,
      );
    });
    this.logger.log(`Telegram bot ishga tushdi: @${me.username}`);
  }

  private async poll(): Promise<void> {
    while (!this.abort.signal.aborted) {
      const updates = await this.api.getUpdates(
        this.offset,
        POLL_TIMEOUT_SEC,
        this.abort.signal,
      );
      for (const update of updates) {
        this.offset = update.update_id + 1;
        await this.handle(update).catch((error: unknown) => {
          this.logger.error(
            'Telegram xabari qayta ishlanmadi',
            error instanceof Error ? error.stack : String(error),
          );
        });
      }
      // ⚠️ Qulf ulanishi tirikmi — uzilgan bo'lsa qulf ham yo'qolgan.
      if (!this.lockClient) throw new Error('qulf ulanishi uzildi');
      await this.lockClient.query('SELECT 1');
    }
  }

  /**
   * QULF — ALOHIDA Postgres ulanishida (umumiy hovuzda EMAS).
   *
   * ⚠️⚠️ Sessiya qulfi ulanishga bog'langan: hovuzdagi ulanishda olinsa va
   * `unlock` yiqilsa, ulanish qulfi bilan hovuzga qaytib, boshqa so'rovlarga
   * xizmat qilib yurardi — boshqa nusxa esa bot'ni hech qachon ola olmasdi.
   * Alohida ulanish yopilishi bilan qulf ham bo'shaydi (`unlock` shart emas)
   * va hovuzning 30 ta ulanishidan biri doimiy band bo'lib turmaydi.
   */
  private async acquireLock(): Promise<boolean> {
    if (this.lockClient) return true;
    const options = this.dataSource.options as PostgresConnectionOptions;
    const client = new Client({
      host: options.host,
      port: options.port,
      user: options.username,
      password:
        typeof options.password === 'function'
          ? await options.password()
          : options.password,
      database: options.database,
      ssl: options.ssl as ClientConfig['ssl'],
      application_name: 'issiqlik-telegram-poller',
      connectionTimeoutMillis: 5_000,
    });
    // ⚠️ Tinglovchisiz `error` hodisasi butun jarayonni yiqitadi.
    client.on('error', (error) => {
      this.logger.warn(`Telegram qulf ulanishi uzildi: ${error.message}`);
      if (this.lockClient === client) this.lockClient = null;
    });
    try {
      await client.connect();
      const result = await client.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_lock(${POLL_LOCK_SQL}) AS locked`,
      );
      if (!result.rows[0]?.locked) {
        await client.end().catch(() => undefined);
        return false;
      }
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    this.lockClient = client;
    return true;
  }

  /** ⚠️ Ulanish yopilishi bilan sessiya qulfi ham bo'shaydi. */
  private async releaseLock(): Promise<void> {
    const client = this.lockClient;
    this.lockClient = null;
    if (!client) return;
    await client.end().catch(() => undefined);
  }

  // ════════════════════════ Suhbat ════════════════════════

  /** Bitta yangilanish. ⚠️ `public` — test va diagnostika uchun. */
  async handle(update: TgUpdate): Promise<void> {
    const message = update.message;
    if (!message?.from || message.from.is_bot) return;
    // ⚠️ Faqat shaxsiy suhbat: guruhga qo'shilgan bot hech narsa qilmaydi.
    if (message.chat.type !== 'private') return;
    const chatKey = String(message.chat.id);
    if (this.isFlooding(chatKey)) {
      // ⚠️ Toshqin paytida tashlangan xabar ham parol bo'lishi mumkin — o'chiriladi.
      if (message.text && this.awaitingPassword.has(chatKey)) {
        await this.api
          .deleteMessage(chatKey, message.message_id)
          .catch(() => undefined);
      }
      return;
    }

    const chat = await this.upsertChat(message);
    const text = (message.text ?? '').trim();

    if (message.contact) return this.onContact(chat, message);

    /*
     * ⚠️ Parol kutilayotganda HAR QANDAY matn parol (`/` bilan boshlansa
     * ham) — buyruq deb talqin qilinsa, parol suhbatda o'chirilmay qolardi.
     * Faqat aniq «/bekor» istisno.
     */
    if (chat.state === 'await_password' && !isCancel(text)) {
      // ⚠️ Stiker/rasm — urinish emas (noto'g'ri parol sifatida sanalmaydi).
      if (!message.text) return this.reply(chat, BOT_TEXT.askPassword);
      /*
       * ⚠️ Kutish muddati O'TGAN bo'lsa, buyruq — buyruq: odam 11 daqiqadan
       * keyin qaytib /start yozsa, u «parol» sifatida o'chirilib yutilmasin.
       * Buyruq bo'lmagan matn esa baribir o'chiriladi (parol bo'lishi mumkin).
       */
      if (this.isExpired(chat) && parseCommand(text)) {
        await this.setState(chat, null);
      } else {
        return this.onPassword(chat, message, message.text);
      }
    }

    const command = parseCommand(text);
    if (command) {
      await this.setState(chat, null);
      switch (command) {
        case 'start':
          return this.onStart(chat);
        case 'login':
          return this.beginLogin(chat);
        case 'holat':
        case 'status':
          return this.onStatus(chat);
        case 'chiqish':
        case 'stop':
          return this.onUnlink(chat);
        case 'bekor':
        case 'cancel':
          return this.reply(chat, BOT_TEXT.cancelled, REMOVE_KEYBOARD);
        default:
          return this.reply(chat, BOT_TEXT.help);
      }
    }

    if (text === BOT_TEXT.loginButton) return this.beginLogin(chat);
    if (chat.state === 'await_login' && message.text) {
      return this.onLogin(chat, message, text);
    }
    return this.onIdle(chat);
  }

  /**
   * ODDIY MATN (buyruq emas) — holatni ko'rsatadi, lekin ULAMAYDI.
   *
   * ⚠️⚠️ Avtomatik ulash faqat aniq /start da: aks holda /chiqish qilgan
   * odam keyingi har qanday xabarida (saqlangan username/raqam bilan)
   * jimgina qayta ulanib, «uzildi» degan javob yolg'on bo'lib qolardi.
   */
  private async onIdle(chat: ChatRow): Promise<void> {
    const subjects = await this.links.subjectsOfChat(chat.id);
    if (subjects.length > 0) {
      return this.reply(chat, BOT_TEXT.status(subjects), REMOVE_KEYBOARD);
    }
    return this.reply(chat, BOT_TEXT.welcome(chat.firstName), WELCOME_KEYBOARD);
  }

  private async onStart(chat: ChatRow): Promise<void> {
    // ⚠️ Har /start da qayta moslanadi: admin keyin kiritgan username/raqam ham ulanadi.
    const linked = await this.autoLink(chat);
    if (linked.length > 0) return this.afterLinked(chat, linked);

    const subjects = await this.links.subjectsOfChat(chat.id);
    if (subjects.length > 0) {
      return this.reply(chat, BOT_TEXT.status(subjects), REMOVE_KEYBOARD);
    }
    return this.reply(chat, BOT_TEXT.welcome(chat.firstName), WELCOME_KEYBOARD);
  }

  /** Username va (avval tasdiqlangan) raqam bo'yicha moslash. */
  private async autoLink(chat: ChatRow): Promise<SubjectInfo[]> {
    const linked: SubjectInfo[] = [];
    const attempt = async (
      method: TelegramLinkMethod,
      subjects: SubjectInfo[],
    ) => {
      if (subjects.length === 0) return;
      linked.push(
        ...(await this.links.link(chat, subjects, method, {
          label: this.actorLabel(chat),
        })),
      );
    };
    if (chat.phone) {
      await attempt('phone', await this.links.findByPhone(chat.phone));
    }
    if (chat.username) {
      await attempt('username', await this.links.findByUsername(chat.username));
    }
    return linked;
  }

  private async onContact(chat: ChatRow, message: TgMessage): Promise<void> {
    const contact = message.contact!;
    // ⚠️⚠️ Begonaning kontakti (forward / «kontakt ulashish») — rad etiladi.
    if (!contact.user_id || contact.user_id !== message.from!.id) {
      return this.reply(chat, BOT_TEXT.foreignContact, WELCOME_KEYBOARD);
    }
    const phone = normalizePhone(contact.phone_number);
    if (!phone) {
      return this.reply(
        chat,
        BOT_TEXT.phoneNotFound(contact.phone_number),
        WELCOME_KEYBOARD,
      );
    }
    await this.dataSource.query(
      `UPDATE telegram_chats SET phone = $2, updated_at = now() WHERE id = $1`,
      [chat.id, phone],
    );
    chat.phone = phone;

    const linked = await this.links.link(
      chat,
      await this.links.findByPhone(phone),
      'phone',
      { label: this.actorLabel(chat) },
    );
    if (linked.length > 0) return this.afterLinked(chat, linked);

    const subjects = await this.links.subjectsOfChat(chat.id);
    if (subjects.length > 0) {
      return this.reply(chat, BOT_TEXT.status(subjects), REMOVE_KEYBOARD);
    }
    return this.reply(
      chat,
      BOT_TEXT.phoneNotFound(formatPhone(phone)),
      WELCOME_KEYBOARD,
    );
  }

  private async beginLogin(chat: ChatRow): Promise<void> {
    const blockedFor = this.chatLockMinutes(chat);
    if (blockedFor > 0) {
      return this.reply(
        chat,
        BOT_TEXT.tooManyAttempts(blockedFor),
        REMOVE_KEYBOARD,
      );
    }
    await this.setState(chat, 'await_login');
    return this.reply(chat, BOT_TEXT.askLogin, REMOVE_KEYBOARD);
  }

  private async onLogin(
    chat: ChatRow,
    message: TgMessage,
    text: string,
  ): Promise<void> {
    /*
     * ⚠️ Login xabari ham O'CHIRILADI: odamlar ba'zan login o'rniga
     * parolni yozib yuboradi — u suhbatda ochiq qolmasin.
     */
    await this.api
      .deleteMessage(chat.chatId, message.message_id)
      .catch(() => undefined);
    if (this.isExpired(chat)) {
      await this.setState(chat, null);
      return this.reply(chat, BOT_TEXT.loginExpired);
    }
    const login = text.trim();
    if (!login || login.length > 64 || /\s/.test(login)) {
      return this.reply(chat, BOT_TEXT.askLogin);
    }
    await this.setState(chat, 'await_password', login);
    return this.reply(chat, BOT_TEXT.askPassword);
  }

  private async onPassword(
    chat: ChatRow,
    message: TgMessage,
    password: string,
  ): Promise<void> {
    // ⚠️⚠️ BIRINCHI ISH — parolni suhbatdan o'chirish (muddati o'tgan bo'lsa ham).
    const deleted = await this.api
      .deleteMessage(chat.chatId, message.message_id)
      .then(() => true)
      .catch(() => false);
    const warnNotDeleted = async () => {
      if (!deleted) await this.reply(chat, BOT_TEXT.passwordNotDeleted);
    };

    const login = chat.stateLogin;
    const expired = this.isExpired(chat);
    await this.setState(chat, null);
    if (expired || !login) {
      await warnNotDeleted();
      return this.reply(chat, BOT_TEXT.loginExpired);
    }

    const blockedFor = this.chatLockMinutes(chat);
    if (blockedFor > 0) {
      await warnNotDeleted();
      return this.reply(chat, BOT_TEXT.tooManyAttempts(blockedFor));
    }

    let userId: string;
    try {
      const user = await this.auth.verifyCredentials(login, password, {
        channel: `Telegram bot, ${this.actorLabel(chat)}`,
      });
      userId = user.id;
    } catch (error) {
      await warnNotDeleted();
      if (!(error instanceof UnauthorizedException)) throw error;
      const left = await this.registerChatFailure(chat);
      const text = error.message;
      if (text === 'Login yoki parol noto‘g‘ri') {
        return this.reply(
          chat,
          left > 0
            ? BOT_TEXT.loginFailed(left)
            : BOT_TEXT.tooManyAttempts(CHAT_FAILURE_WINDOW_MS / 60_000),
        );
      }
      return this.reply(chat, BOT_TEXT.accountProblem(text));
    }

    await this.dataSource.query(
      `UPDATE telegram_chats SET login_failures = 0, login_window_started_at = NULL, updated_at = now()
        WHERE id = $1`,
      [chat.id],
    );
    await warnNotDeleted();

    const subject = await this.links.subjectOf({ kind: 'user', id: userId });
    if (!subject) return this.reply(chat, BOT_TEXT.loginExpired);
    await this.links.link(chat, [subject], 'login', {
      label: this.actorLabel(chat),
    });
    return this.afterLinked(chat, [subject]);
  }

  private async afterLinked(
    chat: ChatRow,
    linked: SubjectInfo[],
  ): Promise<void> {
    await this.reply(chat, BOT_TEXT.linked(linked), REMOVE_KEYBOARD);
    if (linked.every((subject) => subject.role === UserRole.VIEWER)) {
      await this.reply(chat, BOT_TEXT.noNotificationsForRole);
    }
    await this.notify.catchUp(chat.id);
  }

  private async onStatus(chat: ChatRow): Promise<void> {
    const subjects = await this.links.subjectsOfChat(chat.id);
    return this.reply(chat, BOT_TEXT.status(subjects), REMOVE_KEYBOARD);
  }

  private async onUnlink(chat: ChatRow): Promise<void> {
    const count = await this.links.unlinkChat(chat, this.actorLabel(chat));
    return this.reply(chat, BOT_TEXT.unlinked(count), REMOVE_KEYBOARD);
  }

  // ───────────────── yordamchilar ─────────────────

  private async reply(
    chat: ChatRow,
    text: string,
    replyMarkup: TgReplyMarkup | null = null,
  ): Promise<void> {
    try {
      await this.api.sendMessage(chat.chatId, text, { replyMarkup });
    } catch (error) {
      this.logger.warn(
        `Telegram javobi yuborilmadi: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async upsertChat(message: TgMessage): Promise<ChatRow> {
    const from = message.from!;
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        chat_id: string;
        username: string | null;
        first_name: string | null;
        phone: string | null;
        state: TelegramChatState | null;
        state_login: string | null;
        state_expires_at: Date | null;
        login_failures: number;
        login_window_started_at: Date | null;
      }>
    >(
      `INSERT INTO telegram_chats (chat_id, username, first_name, last_name)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (chat_id) DO UPDATE
         SET username = EXCLUDED.username,
             first_name = EXCLUDED.first_name,
             last_name = EXCLUDED.last_name,
             is_blocked = false,
             updated_at = now()
       RETURNING id, chat_id, username, first_name, phone, state, state_login,
                 state_expires_at, login_failures, login_window_started_at`,
      [
        String(message.chat.id),
        from.username ? from.username.toLowerCase().slice(0, 32) : null,
        from.first_name?.slice(0, 128) ?? null,
        from.last_name?.slice(0, 128) ?? null,
      ],
    );
    const row = rows[0];
    return {
      id: row.id,
      chatId: String(row.chat_id),
      username: row.username,
      firstName: row.first_name,
      phone: row.phone,
      state: row.state,
      stateLogin: row.state_login,
      stateExpiresAt: row.state_expires_at,
      loginFailures: row.login_failures,
      loginWindowStartedAt: row.login_window_started_at,
    };
  }

  private async setState(
    chat: ChatRow,
    state: TelegramChatState | null,
    login: string | null = null,
  ): Promise<void> {
    if (state === null && chat.state === null) return;
    const expiresAt = state ? new Date(Date.now() + STATE_TTL_MS) : null;
    await this.dataSource.query(
      `UPDATE telegram_chats
          SET state = $2, state_login = $3, state_expires_at = $4, updated_at = now()
        WHERE id = $1`,
      [chat.id, state, login, expiresAt],
    );
    chat.state = state;
    chat.stateLogin = login;
    chat.stateExpiresAt = expiresAt;
    if (state === 'await_password') this.awaitingPassword.add(chat.chatId);
    else this.awaitingPassword.delete(chat.chatId);
  }

  private isExpired(chat: ChatRow): boolean {
    return !chat.stateExpiresAt || chat.stateExpiresAt.getTime() < Date.now();
  }

  /** Suhbat bo'yicha cheklov qolgan daqiqalar (0 — cheklov yo'q). */
  private chatLockMinutes(chat: ChatRow): number {
    if (!chat.loginWindowStartedAt) return 0;
    const elapsed = Date.now() - chat.loginWindowStartedAt.getTime();
    if (elapsed > CHAT_FAILURE_WINDOW_MS) return 0;
    if (chat.loginFailures < CHAT_MAX_FAILURES) return 0;
    return Math.max(1, Math.ceil((CHAT_FAILURE_WINDOW_MS - elapsed) / 60_000));
  }

  /** @returns oynada qolgan urinishlar. */
  private async registerChatFailure(chat: ChatRow): Promise<number> {
    const [row] = returningRows<{
      login_failures: number;
      login_window_started_at: Date;
    }>(
      await this.dataSource.query(
        `UPDATE telegram_chats
          SET login_failures = CASE
                WHEN login_window_started_at IS NULL
                  OR login_window_started_at < now() - ($2::int * interval '1 millisecond')
                THEN 1 ELSE login_failures + 1 END,
              login_window_started_at = CASE
                WHEN login_window_started_at IS NULL
                  OR login_window_started_at < now() - ($2::int * interval '1 millisecond')
                THEN now() ELSE login_window_started_at END,
              updated_at = now()
        WHERE id = $1
        RETURNING login_failures, login_window_started_at`,
        [chat.id, CHAT_FAILURE_WINDOW_MS],
      ),
    );
    if (!row) return 0;
    chat.loginFailures = row.login_failures;
    chat.loginWindowStartedAt = row.login_window_started_at;
    return Math.max(0, CHAT_MAX_FAILURES - row.login_failures);
  }

  private isFlooding(chatId: string): boolean {
    const now = Date.now();
    const entry = this.flood.get(chatId);
    if (!entry || now - entry.since > 60_000) {
      this.flood.set(chatId, { count: 1, since: now });
      if (this.flood.size > 5_000) this.flood.clear();
      return false;
    }
    entry.count += 1;
    return entry.count > FLOOD_LIMIT_PER_MIN;
  }

  private actorLabel(chat: ChatRow): string {
    return chat.username
      ? `Telegram @${chat.username}`
      : `Telegram ${chat.firstName ?? 'foydalanuvchi'}`;
  }
}

/** `/start`, `/start@MyBot payload` → `start`. */
function parseCommand(text: string): string | null {
  const match = /^\/([a-z_]+)(?:@\w+)?(?:\s|$)/i.exec(text);
  return match ? match[1].toLowerCase() : null;
}

function isCancel(text: string): boolean {
  const command = parseCommand(text);
  return command === 'bekor' || command === 'cancel';
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}
