import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Telegram Bot API turlari — faqat bot ishlatadigan maydonlar. */
export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
}

export interface TgContact {
  phone_number: string;
  first_name: string;
  /** Kontakt egasining Telegram id'si — o'z raqamini yuborganini isbotlaydi. */
  user_id?: number;
}

export interface TgMessage {
  message_id: number;
  date: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  contact?: TgContact;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

export interface TgBotInfo {
  id: number;
  username: string;
  first_name: string;
}

export type TgReplyMarkup = Record<string, unknown>;

/**
 * Bot API xatosi.
 *
 * ⚠️⚠️ TOKEN XABARGA HECH QACHON TUSHMAYDI: so'rov manzilida token bor
 * (`/bot<token>/sendMessage`) va tarmoq xatosi ba'zan manzilni o'z ichiga
 * oladi. Jurnalga tushgan token — botni to'liq egallash degani.
 */
export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    /** HTTP / Bot API kodi; `0` — tarmoq yoki vaqt tugashi. */
    readonly code: number,
    readonly description: string,
    /** 429 da Telegram aytgan kutish (soniya). */
    readonly retryAfter: number | null = null,
  ) {
    super(`Telegram ${method}: ${code} ${description}`);
    this.name = 'TelegramApiError';
  }

  /** Foydalanuvchi botni bloklagan / akkaunt o'chirilgan. */
  get isBlocked(): boolean {
    return this.code === 403;
  }

  /** Qayta urinish befoyda: so'rovning o'zi yaroqsiz yoki suhbat yo'q. */
  get isPermanent(): boolean {
    return this.code === 400 || this.code === 403 || this.code === 404;
  }
}

/** Shu suhbatga yozish uchun qo'shimcha maydonlar. */
export interface SendMessageExtra {
  replyMarkup?: TgReplyMarkup | null;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * TELEGRAM BOT API — yupqa, turlangan mijoz (`fetch`).
 *
 * ⚠️ Tashqi kutubxona (telegraf, grammY) ATAYLAB ishlatilmaydi: botga
 * kerakli 6 ta metod uchun yuzlab bog'liqlik va ularning yangilanish
 * xavfi o'rinsiz. Bu yerda har so'rovning vaqt chegarasi, xato shakli va
 * tokenning sir saqlanishi bitta joyda nazorat qilinadi.
 */
@Injectable()
export class TelegramApiClient {
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(config: ConfigService) {
    this.token = config.get<string>('telegram.botToken') ?? '';
    this.baseUrl =
      config.get<string>('telegram.apiUrl') ?? 'https://api.telegram.org';
  }

  /** Token berilganmi — bot yoqilganmi. */
  get enabled(): boolean {
    return this.token.length > 0;
  }

  getMe(signal?: AbortSignal): Promise<TgBotInfo> {
    return this.call<TgBotInfo>('getMe', {}, { signal });
  }

  /**
   * LONG POLLING. ⚠️ `timeout` soniyada (Telegram shuncha ushlab turadi),
   * HTTP chegarasi undan 10 s uzun — aks holda bo'sh javobni ham xato deb
   * hisoblab, behuda qayta ulanardik.
   */
  getUpdates(
    offset: number | null,
    timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<TgUpdate[]> {
    return this.call<TgUpdate[]>(
      'getUpdates',
      {
        ...(offset !== null ? { offset } : {}),
        timeout: timeoutSec,
        allowed_updates: ['message'],
      },
      { signal, timeoutMs: (timeoutSec + 10) * 1000 },
    );
  }

  sendMessage(
    chatId: string | number,
    text: string,
    extra: SendMessageExtra = {},
  ): Promise<TgMessage> {
    return this.call<TgMessage>('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(extra.replyMarkup ? { reply_markup: extra.replyMarkup } : {}),
    });
  }

  /** ⚠️ Parol yozilgan xabarni suhbatdan o'chirish uchun. */
  deleteMessage(chatId: string | number, messageId: number): Promise<boolean> {
    return this.call<boolean>('deleteMessage', {
      chat_id: chatId,
      message_id: messageId,
    });
  }

  setMyCommands(
    commands: Array<{ command: string; description: string }>,
  ): Promise<boolean> {
    return this.call<boolean>('setMyCommands', { commands });
  }

  /**
   * ⚠️ Webhook o'rnatilgan bo'lsa `getUpdates` 409 qaytaradi — bot jim
   * qolardi. Polling'dan oldin o'chiriladi (kutilayotgan yangilanishlar
   * saqlanadi).
   */
  deleteWebhook(): Promise<boolean> {
    return this.call<boolean>('deleteWebhook', {
      drop_pending_updates: false,
    });
  }

  async call<T>(
    method: string,
    params: Record<string, unknown>,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    if (!this.enabled) {
      throw new TelegramApiError(method, 0, 'bot o‘chiq (token yo‘q)');
    }
    const timeout = AbortSignal.timeout(
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal,
      });
    } catch (error) {
      throw new TelegramApiError(method, 0, this.describe(error));
    }

    let body: {
      ok?: boolean;
      result?: T;
      error_code?: number;
      description?: string;
      parameters?: { retry_after?: number };
    };
    try {
      body = (await response.json()) as typeof body;
    } catch (error) {
      throw new TelegramApiError(
        method,
        response.status || 0,
        `javob JSON emas (${this.describe(error)})`,
      );
    }

    if (!response.ok || !body.ok) {
      throw new TelegramApiError(
        method,
        body.error_code ?? response.status,
        this.scrub(body.description ?? 'noma‘lum xato'),
        body.parameters?.retry_after ?? null,
      );
    }
    return body.result as T;
  }

  /** Xato matni — tokensiz va qisqa. */
  private describe(error: unknown): string {
    if (error instanceof Error) {
      const cause = (error as Error & { cause?: { code?: string } }).cause;
      if (error.name === 'TimeoutError') return 'vaqt tugadi';
      if (error.name === 'AbortError') return 'to‘xtatildi';
      return this.scrub(cause?.code ?? error.message);
    }
    return this.scrub(String(error));
  }

  private scrub(text: string): string {
    const clean = this.token ? text.split(this.token).join('***') : text;
    return clean.slice(0, 200);
  }
}
