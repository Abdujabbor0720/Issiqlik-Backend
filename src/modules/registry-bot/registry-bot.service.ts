import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { Client, type ClientConfig } from 'pg';
import { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { resolveRegistryBotSettings } from '../../config/registry-bot.config';
import { TelegramApiError } from '../telegram/telegram-api.client';
import { RegistryBotApi } from './registry-bot.api';
import { RegistryBotDialog } from './registry-bot.dialog';

const POLL_TIMEOUT_SEC = 25;
/** ⚠️ XAVF botining qulfidan BOSHQA kalit — ikkala bot parallel ishlaydi. */
const POLL_LOCK_SQL = `hashtext('issiqlik:registry-bot-poller')`;

const COMMANDS = [
  { command: 'start', description: 'Boshidan boshlash' },
  { command: 'bekor', description: 'Bekor qilish' },
  { command: 'chiqish', description: 'Botdan chiqish' },
  { command: 'yordam', description: 'Yordam' },
];

export interface RegistryBotStatus {
  /**
   * `off` — token berilmagan; `error` — sozlama xato, bot to'xtagan;
   * `connecting` — ulanmoqda yoki Telegram javob bermayapti; `running`.
   */
  state: 'off' | 'error' | 'connecting' | 'running';
  username: string | null;
  /** Sababi (token yoki boshqa sir YO'Q). */
  message: string | null;
}

/**
 * SOZLAR BOTI — Telegram bilan aloqa (long polling), XAVF botidan MUSTAQIL:
 * o'z tokeni, o'z qulfi, o'z jadvali.
 *
 * ⚠️⚠️ BU BOT HECH QACHON SERVERNI YIQITMAYDI: sozlama xato bo'lsa jurnalga
 * yozib o'chiq qoladi, Telegram yetib bo'lmasa fon rejimida qayta urinadi.
 * Telemetriya va OTA undan bexabar.
 */
@Injectable()
export class RegistryBotService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(RegistryBotService.name);
  private readonly abort = new AbortController();
  private loop: Promise<void> | null = null;
  private lockClient: Client | null = null;
  private offset: number | null = null;
  private introduced = false;
  private current: RegistryBotStatus = {
    state: 'off',
    username: null,
    message: null,
  };

  constructor(
    private readonly config: ConfigService,
    private readonly api: RegistryBotApi,
    private readonly dialog: RegistryBotDialog,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onApplicationBootstrap(): void {
    const settings = resolveRegistryBotSettings({
      token: this.config.get<string>('registryBot.token') ?? '',
      alertBotToken: this.config.get<string>('telegram.botToken') ?? '',
    });
    if (!settings.enabled) {
      if (settings.configured) {
        this.report('error', settings.problems.join('; '));
        for (const problem of settings.problems) {
          this.logger.error(
            `Sozlar bot ISHGA TUSHMADI: ${problem} (qolgan tizim ishlayapti)`,
          );
        }
      } else {
        this.logger.log('Sozlar bot o‘chiq — SOZLAR_BOT_TOKEN berilmagan');
      }
      return;
    }
    this.report('connecting');
    // ⚠️ Kutilmaydi: Telegram yetib bo'lmasa ham server ishga tushishi kerak.
    this.loop = this.run().catch((error: unknown) => {
      this.logger.error(
        'Sozlar bot to‘xtadi',
        error instanceof Error ? error.stack : String(error),
      );
    });
  }

  /** Panel uchun («Bot sozlamalari»). */
  status(): RegistryBotStatus {
    return this.current;
  }

  private report(
    state: RegistryBotStatus['state'],
    message: string | null = null,
  ): void {
    this.current = { ...this.current, state, message };
  }

  async onModuleDestroy(): Promise<void> {
    this.abort.abort();
    await this.loop;
    // ⚠️ Oxirgi yangilanishlarni tasdiqlash — restartda qayta kelmasin.
    if (this.lockClient && this.offset !== null) {
      await this.api.getUpdates(this.offset, 0).catch(() => undefined);
    }
    await this.releaseLock();
  }

  private async run(): Promise<void> {
    let backoffMs = 2_000;
    while (!this.abort.signal.aborted) {
      try {
        if (!this.introduced) await this.introduce();
        if (!(await this.acquireLock())) {
          await sleep(30_000, this.abort.signal);
          continue;
        }
        await this.poll(() => {
          backoffMs = 2_000;
          this.report('running');
        });
      } catch (error) {
        if (this.abort.signal.aborted) break;
        await this.releaseLock();
        if (error instanceof TelegramApiError && error.code === 401) {
          this.report('error', 'Telegram tokenni qabul qilmadi (401)');
          this.logger.error(
            'Sozlar bot TO‘XTATILDI: SOZLAR_BOT_TOKEN noto‘g‘ri (401). Tokenni @BotFather dan qayta oling.',
          );
          return;
        }
        if (error instanceof TelegramApiError && error.code === 409) {
          backoffMs = 30_000;
          this.report(
            'connecting',
            'Shu token bilan boshqa joyda ham bot ishlayapti (409)',
          );
          this.logger.warn(
            'Sozlar bot 409: shu token bilan boshqa joyda ham bot ishlayapti — 30 s kutiladi',
          );
        } else {
          this.report('connecting', 'Telegram bilan aloqa yo‘q');
          this.logger.warn(
            `Sozlar bot: ${error instanceof Error ? error.message : String(error)} — ${backoffMs / 1000} s dan keyin qayta`,
          );
        }
        await sleep(backoffMs, this.abort.signal);
        backoffMs = Math.min(backoffMs * 2, 60_000);
      }
    }
  }

  private async introduce(): Promise<void> {
    const me = await this.api.getMe(this.abort.signal);
    // ⚠️ Webhook qolib ketgan bo'lsa `getUpdates` doim 409 berardi.
    await this.api.deleteWebhook();
    this.introduced = true;
    this.current = { state: 'running', username: me.username, message: null };
    await this.api.setMyCommands(COMMANDS).catch(() => undefined);
    this.logger.log(`Sozlar bot ishga tushdi: @${me.username}`);
  }

  private async poll(onSuccess: () => void): Promise<void> {
    while (!this.abort.signal.aborted) {
      const updates = await this.api.getUpdates(
        this.offset,
        POLL_TIMEOUT_SEC,
        this.abort.signal,
      );
      onSuccess();
      for (const update of updates) {
        this.offset = update.update_id + 1;
        await this.dialog.handle(update).catch((error: unknown) => {
          this.logger.error(
            'Sozlar bot: yangilanish qayta ishlanmadi',
            error instanceof Error ? error.stack : String(error),
          );
        });
      }
      if (!this.lockClient) throw new Error('qulf ulanishi uzildi');
      await this.lockClient.query('SELECT 1');
    }
  }

  /**
   * QULF — alohida Postgres ulanishida (sabablari XAVF botida yozilgan):
   * serverning bir nechta nusxasidan faqat bittasi Telegram'dan so'raydi.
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
      application_name: 'issiqlik-registry-bot',
      connectionTimeoutMillis: 5_000,
    });
    // ⚠️ Tinglovchisiz `error` hodisasi butun jarayonni yiqitadi.
    client.on('error', (error) => {
      this.logger.warn(`Sozlar bot qulf ulanishi uzildi: ${error.message}`);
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

  private async releaseLock(): Promise<void> {
    const client = this.lockClient;
    this.lockClient = null;
    await client?.end().catch(() => undefined);
  }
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
