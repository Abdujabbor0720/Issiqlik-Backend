import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  TelegramApiClient,
  TelegramApiError,
  type TgBotInfo,
  type TgReplyMarkup,
} from '../telegram/telegram-api.client';
import type { RbUpdate } from './registry-bot.types';

/**
 * SOZLAR BOTINING Bot API mijozi — O'Z tokeni bilan.
 *
 * ⚠️ `TelegramApiClient` ning ALOHIDA nusxasi ishlatiladi (vaqt chegarasi,
 * xato shakli va tokenni jurnaldan yashirish bitta joyda qolsin), lekin unga
 * XAVF botining tokeni EMAS, `SOZLAR_BOT_TOKEN` beriladi. XAVF boti
 * modulidagi nusxaga bu yerdan tegilmaydi.
 */
@Injectable()
export class RegistryBotApi {
  private readonly client: TelegramApiClient;

  constructor(config: ConfigService) {
    const values: Record<string, string | undefined> = {
      'telegram.botToken': config.get<string>('registryBot.token'),
      'telegram.apiUrl': config.get<string>('telegram.apiUrl'),
    };
    this.client = new TelegramApiClient({
      get: (key: string) => values[key],
    } as unknown as ConfigService);
  }

  getMe(signal?: AbortSignal): Promise<TgBotInfo> {
    return this.client.getMe(signal);
  }

  deleteWebhook(): Promise<boolean> {
    return this.client.deleteWebhook();
  }

  setMyCommands(
    commands: Array<{ command: string; description: string }>,
  ): Promise<boolean> {
    return this.client.setMyCommands(commands);
  }

  getUpdates(
    offset: number | null,
    timeoutSec: number,
    signal?: AbortSignal,
  ): Promise<RbUpdate[]> {
    return this.client.call<RbUpdate[]>(
      'getUpdates',
      {
        ...(offset !== null ? { offset } : {}),
        timeout: timeoutSec,
        allowed_updates: ['message', 'callback_query'],
      },
      { signal, timeoutMs: (timeoutSec + 10) * 1000 },
    );
  }

  async send(
    chatId: string,
    text: string,
    replyMarkup?: TgReplyMarkup,
  ): Promise<number> {
    const message = await this.client.sendMessage(chatId, text, {
      replyMarkup,
    });
    return message.message_id;
  }

  /** @returns `false` — xabarni tahrirlab bo'lmadi, yangisi yuborilsin. */
  async edit(
    chatId: string,
    messageId: string,
    text: string,
    replyMarkup: TgReplyMarkup,
  ): Promise<boolean> {
    try {
      await this.client.call('editMessageText', {
        chat_id: chatId,
        message_id: Number(messageId),
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: replyMarkup,
      });
      return true;
    } catch (error) {
      if (!(error instanceof TelegramApiError) || error.code !== 400) {
        throw error;
      }
      // ⚠️ «not modified» — ekran allaqachon shunday, bu xato emas.
      return error.description.includes('not modified');
    }
  }

  /** ⚠️ Xatosi yutiladi: o'chmagan xabar suhbatni to'xtatmaydi. */
  async remove(chatId: string, messageId: string | number): Promise<void> {
    await this.client
      .deleteMessage(chatId, Number(messageId))
      .catch(() => undefined);
  }

  /** Tugmadagi «yuklanmoqda» belgisini o'chiradi. Xatosi yutiladi. */
  async answer(callbackId: string, text?: string): Promise<void> {
    await this.client
      .call('answerCallbackQuery', {
        callback_query_id: callbackId,
        ...(text ? { text: text.slice(0, 200) } : {}),
      })
      .catch(() => undefined);
  }
}
