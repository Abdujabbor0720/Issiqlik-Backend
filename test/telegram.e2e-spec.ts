/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return --
 * ⚠️ supertest javob tanasi va soxta server so'rovi — `any`: test aynan
 * HTTP shaklini tekshiradi.
 */
/**
 * TELEGRAM BILDIRISHNOMALARI — E2E (haqiqiy HTTP + alohida baza + SOXTA
 * Telegram serveri; haqiqiy Telegram'ga hech qanday so'rov ketmaydi).
 *
 *   npm run test:e2e -- telegram
 *
 * Qamrov: ikkala ulanish usuli (admin kiritgan username/raqam + botda
 * login/parol), begona kontakt va guruh rad etilishi, parol xabari
 * o'chirilishi, urinishlar cheklovi, XAVF xabari (kontakt ruxsati, tugma,
 * dublikatsizlik), kech ulanganga faol XAVF lar, kimlik o'zgarsa uzilish,
 * «bartaraf etildi», bloklangan bot (403), admin uzishi, /chiqish.
 */
import { rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { configureApp } from '../src/app.setup';
import { Incident } from '../src/database/entities/incident.entities';
import { IncidentEngineService } from '../src/modules/incidents/incident-engine.service';
import { TelegramNotifyService } from '../src/modules/telegram/telegram-notify.service';
import { TelegramOutboxService } from '../src/modules/telegram/telegram-outbox.service';
import { resetE2eDatabase } from './e2e-db';

const TELEMETRY = '/index.php/api/integrations/telemetry';
const API = '/api/v1';
const PASSWORD = 'Telegram-Test-Pass-2026!';
/** ⚠️ Sintetik — haqiqiy bot tokeni EMAS (shakli @BotFather niki kabi). */
const TOKEN = `123456789:${'E2eFakeToken_'.repeat(3)}`;
const PANEL = 'https://issiqlik.example.uz';
const XONA_ID = 'esp32-tg00000000b1';
const XONA_TOKEN = 'tg-xona-token-0123456789abc';

// Telegram akkauntlari (soxta).
const OPERATOR_CHAT = 1001; // username bo'yicha ulanadi
const PERSON_CHAT = 1002; // raqam bo'yicha ulanadi
const LATE_CHAT = 1003; // raqami keyin kiritiladi
const LOGIN_CHAT = 1004; // login + parol
const BRUTE_CHAT = 1005; // parol tanlash
const INTRUDER_CHAT = 1006; // eski username'ni egallagan begona
const GROUP_CHAT = -2001;

interface SentMessage {
  chat_id: string;
  text: string;
  reply_markup?: any;
}

/** Bot API ning kerakli qismi — xotirada. */
class MockTelegram {
  url = '';
  readonly sent: SentMessage[] = [];
  readonly deleted: Array<{ chat_id: string; message_id: number }> = [];
  readonly blocked = new Set<string>();
  private server!: Server;
  private queue: any[] = [];
  private updateId = 1;
  private messageId = 5000;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ({ status, body }) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(body));
        },
        () => {
          res.writeHead(500);
          res.end();
        },
      );
    });
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Foydalanuvchi botga yozdi. @returns xabar id. */
  say(
    chatId: number,
    text: string,
    from: { username?: string } = {},
    chatType = 'private',
  ): number {
    return this.push(chatId, { text }, from, chatType);
  }

  /** Foydalanuvchi kontakt yubordi. */
  contact(chatId: number, phone: string, ownerId: number): number {
    return this.push(chatId, {
      contact: { phone_number: phone, first_name: 'Test', user_id: ownerId },
    });
  }

  to(chatId: number): SentMessage[] {
    return this.sent.filter((message) => message.chat_id === String(chatId));
  }

  async waitFor(
    predicate: () => boolean,
    label: string,
    timeoutMs = 8_000,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Kutilmadi: ${label}`);
      await sleep(40);
    }
  }

  /** Chatga `text` bo'lagini o'z ichiga olgan xabar kelguncha kutish. */
  async waitText(chatId: number, fragment: string): Promise<SentMessage> {
    await this.waitFor(
      () => this.to(chatId).some((message) => message.text.includes(fragment)),
      `${chatId} ← «${fragment}»`,
    );
    return this.to(chatId).find((message) =>
      message.text.includes(fragment),
    ) as SentMessage;
  }

  private push(
    chatId: number,
    payload: Record<string, unknown>,
    from: { username?: string } = {},
    chatType = 'private',
  ): number {
    const messageId = this.messageId++;
    this.queue.push({
      update_id: this.updateId++,
      message: {
        message_id: messageId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: chatType },
        from: {
          id: Math.abs(chatId),
          is_bot: false,
          first_name: 'Test',
          ...from,
        },
        ...payload,
      },
    });
    return messageId;
  }

  private async handle(
    req: IncomingMessage,
  ): Promise<{ status: number; body: unknown }> {
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const params = raw ? JSON.parse(raw) : {};
    const match = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '');
    if (!match || match[1] !== TOKEN) {
      return {
        status: 401,
        body: { ok: false, error_code: 401, description: 'Unauthorized' },
      };
    }
    const ok = (result: unknown) => ({
      status: 200,
      body: { ok: true, result },
    });
    switch (match[2]) {
      case 'getMe':
        return ok({
          id: 1,
          is_bot: true,
          first_name: 'Issiqlik',
          username: 'issiqlik_test_bot',
        });
      case 'deleteWebhook':
      case 'setMyCommands':
        return ok(true);
      case 'getUpdates': {
        const offset = Number(params.offset ?? 0);
        this.queue = this.queue.filter((update) => update.update_id >= offset);
        const deadline =
          Date.now() + Math.min(Number(params.timeout ?? 0) * 1000, 300);
        while (this.queue.length === 0 && Date.now() < deadline) {
          await sleep(20);
        }
        return ok(this.queue.slice(0, 100));
      }
      case 'sendMessage': {
        const chatId = String(params.chat_id);
        if (this.blocked.has(chatId)) {
          return {
            status: 403,
            body: {
              ok: false,
              error_code: 403,
              description: 'Forbidden: bot was blocked by the user',
            },
          };
        }
        this.sent.push({
          chat_id: chatId,
          text: params.text,
          reply_markup: params.reply_markup,
        });
        return ok({
          message_id: this.messageId++,
          date: Math.floor(Date.now() / 1000),
          chat: { id: Number(chatId), type: 'private' },
          text: params.text,
        });
      }
      case 'deleteMessage':
        this.deleted.push({
          chat_id: String(params.chat_id),
          message_id: Number(params.message_id),
        });
        return ok(true);
      default:
        return {
          status: 400,
          body: { ok: false, error_code: 400, description: 'Bad Request' },
        };
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Telegram bildirishnomalari (e2e)', () => {
  const telegram = new MockTelegram();
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let engine: IncidentEngineService;
  let outbox: TelegramOutboxService;

  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

  const login = async (key: string, loginName: string, password = PASSWORD) => {
    const res = await http
      .post(`${API}/auth/login`)
      .send({ login: loginName, password })
      .expect(200);
    tokens[key] = res.body.data.accessToken;
  };

  const xona = (temperature: number) =>
    http
      .post(TELEMETRY)
      .set({
        'X-Device-Id': XONA_ID,
        'X-Device-Token': XONA_TOKEN,
        'X-Device-Type': 'xona',
      })
      .send({ device_id: XONA_ID, room_temperature_c: temperature })
      .expect(201);

  const userView = async (id: string) =>
    (await http.get(`${API}/users/${id}`).set(as('admin')).expect(200)).body
      .data;

  const personView = async (id: string) =>
    (await http.get(`${API}/responsibles/${id}`).set(as('admin')).expect(200))
      .body.data;

  beforeAll(async () => {
    await telegram.start();
    // ⚠️ `e2e-env.ts` botni o'chiradi — bu fayl o'zining soxta serverini beradi.
    process.env.TELEGRAM_BOT_TOKEN = TOKEN;
    process.env.TELEGRAM_API_URL = telegram.url;
    process.env.TELEGRAM_PANEL_URL = PANEL;
    await resetE2eDatabase();

    // ⚠️ Dinamik import: sozlama modul yuklanganda o'qiladi.
    const { AppModule } = await import('../src/app.module');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    const config = app.get(ConfigService);
    configureApp(app, {
      apiPrefix: config.getOrThrow<string>('apiPrefix'),
      corsOrigins: config.getOrThrow<string[]>('corsOrigins'),
      isProd: false,
    });
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    engine = app.get(IncidentEngineService);
    outbox = app.get(TelegramOutboxService);

    await login('admin', 'e2e.admin', 'E2e-Admin-Pass-2026!');

    const districts: Record<string, string> = {};
    const list = await http
      .get(`${API}/geo/districts`)
      .set(as('admin'))
      .expect(200);
    for (const row of list.body.data as Array<{ id: string; key: string }>) {
      districts[row.key] = row.id;
    }
    ids.baliqchi = districts.baliqchi;

    const types = await http
      .get(`${API}/catalogs/object-types`)
      .query({ limit: 50 })
      .set(as('admin'))
      .expect(200);
    const school = (types.body.data as Array<Record<string, string>>).find(
      (row) => row.code === 'school',
    );
    const organization = await http
      .post(`${API}/catalogs/organizations`)
      .set(as('admin'))
      .send({
        name: '4-sonli maktab',
        districtKey: 'baliqchi',
        objectTypeId: school?.id,
      })
      .expect(201);
    ids.organization = organization.body.data.id;

    const boiler = await http
      .post(`${API}/boilers`)
      .set(as('admin'))
      .send({
        districtId: districts.baliqchi,
        organizationId: ids.organization,
        lotNumber: 'TG-E2E-4',
      })
      .expect(201);
    ids.boiler = boiler.body.data.id;

    await http
      .post(`${API}/devices`)
      .set(as('admin'))
      .send({
        deviceId: XONA_ID,
        apiKey: XONA_TOKEN,
        name: 'Xona sensori',
        deviceType: 'xona',
        districtId: districts.baliqchi,
        boilerId: ids.boiler,
      })
      .expect(201);

    // ─── Tuman mas'ullari: biri username bilan, biri — login/parol uchun ───
    const operator = await http
      .post(`${API}/users`)
      .set(as('admin'))
      .send({
        login: 'masul.baliqchi',
        password: PASSWORD,
        fullName: 'Baliqchi mas‘uli',
        role: 'operator',
        districtId: districts.baliqchi,
        // ⚠️ Admin bosh harf va @ bilan yozdi — normallashtiriladi.
        telegramUsername: '@Masul_Baliqchi',
      })
      .expect(201);
    ids.operator = operator.body.data.id;
    expect(operator.body.data.telegramUsername).toBe('masul_baliqchi');
    expect(operator.body.data.telegram).toBeNull();

    const asaka = await http
      .post(`${API}/users`)
      .set(as('admin'))
      .send({
        login: 'masul.asaka',
        password: PASSWORD,
        fullName: 'Asaka mas‘uli',
        role: 'operator',
        districtId: districts.asaka,
      })
      .expect(201);
    ids.asaka = asaka.body.data.id;
    await login('asaka', 'masul.asaka');

    // ─── Javobgar shaxs: panel hisobi YO'Q, Telegram raqami kiritilmagan ───
    const person = await http
      .post(`${API}/responsibles`)
      .set(as('admin'))
      .send({
        fullName: 'Toshmatov Ali',
        position: 'Direktor',
        phone: '+998 90 111 22 33',
        // ⚠️ Admin Telegram raqamini ANIQ kiritadi (xizmat telefoniga solishtirilmaydi).
        telegramPhone: '90 111 22 33',
        districtId: districts.baliqchi,
      })
      .expect(201);
    ids.person = person.body.data.id;
    expect(person.body.data.telegramPhone).toBe('998901112233');

    // ⚠️ Faqat XIZMAT telefoni bor shaxs — bot uni raqam bo'yicha TANIMAYDI.
    await http
      .post(`${API}/responsibles`)
      .set(as('admin'))
      .send({
        fullName: 'Xizmat Telefoni',
        position: 'Texnik',
        phone: '+998 90 999 99 99',
        districtId: districts.baliqchi,
      })
      .expect(201);
    await http
      .post(`${API}/responsibles/${ids.person}/assignments`)
      .set(as('admin'))
      .send({
        organizationId: ids.organization,
        responsibilityType: 'director',
        isPrimary: true,
      })
      .expect(201);

    await http
      .put(`${API}/monitoring/schedules`)
      .set(as('admin'))
      .send({
        scopeType: 'boiler',
        scopeId: ids.boiler,
        mode: 'always',
        minRoomTemperature: 18,
      })
      .expect(200);
  });

  afterAll(async () => {
    await app?.close();
    await telegram.stop();
    rmSync(process.env.FIRMWARE_DIR as string, {
      recursive: true,
      force: true,
    });
  });

  it('bot holati: yoqilgan, username paneldagi havola uchun', async () => {
    // ⚠️ Bot Telegram'ga fonda ulanadi (server ishga tushishini kutdirmaydi).
    let status: any;
    for (let i = 0; i < 100 && !status?.botUsername; i += 1) {
      status = (
        await http.get(`${API}/telegram/status`).set(as('admin')).expect(200)
      ).body.data;
      if (!status.botUsername) await sleep(80);
    }
    expect(status).toEqual({
      enabled: true,
      botUsername: 'issiqlik_test_bot',
      botLink: 'https://t.me/issiqlik_test_bot',
    });
  });

  describe('1-usul: admin kiritgan username / raqam', () => {
    it('username mos — /start bosilishi bilan ulanadi', async () => {
      telegram.say(OPERATOR_CHAT, '/start', { username: 'Masul_Baliqchi' });
      const reply = await telegram.waitText(OPERATOR_CHAT, 'Telegram ulandi');
      expect(reply.text).toContain('Baliqchi mas‘uli');
      const view = await userView(ids.operator);
      expect(view.telegram).toMatchObject({
        method: 'username',
        username: 'masul_baliqchi',
        blocked: false,
      });
    });

    it('⚠️ BEGONA kontakt (forward) rad etiladi', async () => {
      telegram.say(PERSON_CHAT, '/start');
      await telegram.waitText(PERSON_CHAT, 'Telefon raqamni yuborish');
      telegram.contact(PERSON_CHAT, '+998901112233', 999_999);
      await telegram.waitText(PERSON_CHAT, 'o‘zingizning');
      expect((await personView(ids.person)).telegram).toBeNull();
    });

    it('o‘z raqami — admin kiritgan Telegram raqami bilan mos, javobgar shaxs ulanadi', async () => {
      telegram.contact(PERSON_CHAT, '998901112233', PERSON_CHAT);
      const reply = await telegram.waitText(PERSON_CHAT, 'Telegram ulandi');
      expect(reply.text).toContain('Toshmatov Ali');
      expect((await personView(ids.person)).telegram).toMatchObject({
        method: 'phone',
      });
    });

    it('⚠️ faqat XIZMAT telefoniga mos raqam — ulanmaydi, nima qilish kerakligi aytiladi', async () => {
      telegram.contact(LATE_CHAT, '+998 90 999 99 99', LATE_CHAT);
      const reply = await telegram.waitText(LATE_CHAT, 'topilmadi');
      expect(reply.text).toContain('+998 90 999 99 99');
    });

    it('⚠️ guruh suhbati e’tiborsiz qoldiriladi', async () => {
      telegram.say(
        GROUP_CHAT,
        '/start',
        { username: 'Masul_Baliqchi' },
        'group',
      );
      telegram.say(PERSON_CHAT, '/holat');
      await telegram.waitText(PERSON_CHAT, 'Bildirishnomalar yoqilgan');
      expect(telegram.to(GROUP_CHAT)).toHaveLength(0);
      const [row] = await db.query(
        `SELECT count(*)::int AS n FROM telegram_chats WHERE chat_id = $1`,
        [GROUP_CHAT],
      );
      expect(row.n).toBe(0);
    });
  });

  describe('2-usul: botda login va parol', () => {
    it('⚠️ noto‘g‘ri parol: xabar O‘CHIRILADI, ulanmaydi, audit yoziladi', async () => {
      telegram.say(LOGIN_CHAT, '/login');
      await telegram.waitText(LOGIN_CHAT, 'loginingizni');
      const loginMessage = telegram.say(LOGIN_CHAT, 'masul.asaka');
      await telegram.waitText(LOGIN_CHAT, 'Parolingizni');
      const wrong = telegram.say(LOGIN_CHAT, 'notogri-parol');
      await telegram.waitText(LOGIN_CHAT, 'Yana 4 ta urinish qoldi');
      // ⚠️ Login xabari ham o'chiriladi (odam adashib parolni yozishi mumkin).
      for (const messageId of [loginMessage, wrong]) {
        expect(telegram.deleted).toContainEqual({
          chat_id: String(LOGIN_CHAT),
          message_id: messageId,
        });
      }
      expect((await userView(ids.asaka)).telegram).toBeNull();
      const [audit] = await db.query(
        `SELECT count(*)::int AS n FROM audit_logs
          WHERE action = 'login_failed' AND summary LIKE '%masul.asaka%Telegram bot%'`,
      );
      expect(audit.n).toBe(1);
    });

    it('to‘g‘ri parol: xabar o‘chiriladi, hisob ulanadi, parol hech qayerda qolmaydi', async () => {
      telegram.say(LOGIN_CHAT, '/login');
      telegram.say(LOGIN_CHAT, 'Masul.Asaka');
      await telegram.waitFor(
        () =>
          telegram.to(LOGIN_CHAT).filter((m) => m.text.includes('Parolingizni'))
            .length === 2,
        'ikkinchi parol so‘rovi',
      );
      const secret = telegram.say(LOGIN_CHAT, PASSWORD);
      await telegram.waitText(LOGIN_CHAT, 'Telegram ulandi');
      expect(telegram.deleted).toContainEqual({
        chat_id: String(LOGIN_CHAT),
        message_id: secret,
      });
      expect((await userView(ids.asaka)).telegram).toMatchObject({
        method: 'login',
      });
      const [chat] = await db.query(
        `SELECT state, state_login FROM telegram_chats WHERE chat_id = $1`,
        [LOGIN_CHAT],
      );
      expect(chat).toEqual({ state: null, state_login: null });
      const [leak] = await db.query(
        `SELECT
           (SELECT count(*) FROM audit_logs WHERE summary LIKE $1 OR "after"::text LIKE $1)
         + (SELECT count(*) FROM telegram_outbox WHERE text LIKE $1) AS n`,
        [`%${PASSWORD}%`],
      );
      expect(Number(leak.n)).toBe(0);
    });

    it('⚠️ parol bilan qilingan ulanishni eski username egasi KO‘CHIRA OLMAYDI', async () => {
      await http
        .patch(`${API}/users/${ids.asaka}`)
        .set(as('admin'))
        .send({ telegramUsername: '@Asaka_X' })
        .expect(200);
      // Begona shu username bilan botni ochdi.
      telegram.say(INTRUDER_CHAT, '/start', { username: 'Asaka_X' });
      const reply = await telegram.waitText(
        INTRUDER_CHAT,
        'Telefon raqamni yuborish',
      );
      expect(reply.text).not.toContain('Telegram ulandi');
      expect((await userView(ids.asaka)).telegram).toMatchObject({
        method: 'login',
      });
      expect(
        telegram.to(LOGIN_CHAT).some((m) => m.text.includes('boshqa Telegram')),
      ).toBe(false);
    });

    it('⚠️ bitta suhbatdan parol tanlash — 5 urinishdan keyin to‘xtatiladi', async () => {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        telegram.say(BRUTE_CHAT, '/login');
        telegram.say(BRUTE_CHAT, 'yoq.login');
        telegram.say(BRUTE_CHAT, `taxmin-${attempt}`);
        // ⚠️ Aniq qoldiq: 4, 3, 2, 1 — beshinchisida cheklov.
        await telegram.waitText(
          BRUTE_CHAT,
          attempt < 5 ? `Yana ${5 - attempt} ta urinish qoldi` : 'Juda ko‘p',
        );
      }
      telegram.say(BRUTE_CHAT, '/login');
      await telegram.waitFor(
        () =>
          telegram.to(BRUTE_CHAT).filter((m) => m.text.includes('Juda ko‘p'))
            .length >= 2,
        'cheklov',
      );
      expect(
        telegram.to(BRUTE_CHAT).some((m) => m.text.includes('loginingizni')),
      ).toBe(true);
      expect(telegram.to(BRUTE_CHAT).at(-1)?.text.includes('Juda ko‘p')).toBe(
        true,
      );
      // ⚠️ Bot orqali kelgan noma'lum login auditga OCHIQ yozilmaydi.
      const [audit] = await db.query(
        `SELECT
           count(*) FILTER (WHERE summary LIKE '%yoq.login%')::int AS raw,
           count(*) FILTER (WHERE summary LIKE 'Noma''lum login (9 belgi) (Telegram bot%')::int AS masked
           FROM audit_logs WHERE action = 'login_failed'`,
      );
      expect(audit).toEqual({ raw: 0, masked: 5 });
    });
  });

  describe('XAVF xabari', () => {
    beforeAll(async () => {
      await xona(12);
      await engine.reconcileNow();
      const res = await http
        .get(`${API}/incidents`)
        .query({ boilerId: ids.boiler })
        .set(as('admin'))
        .expect(200);
      ids.incident = res.body.data[0].id;
      await outbox.drainNow();
    });

    it('tuman mas‘uliga: karta, javobgar TELEFONI bilan, «Panelda ochish» tugmasi', async () => {
      const alert = await telegram.waitText(OPERATOR_CHAT, 'YANGI XAVF');
      expect(alert.text).toContain('4-sonli maktab');
      expect(alert.text).toContain('Toshmatov Ali');
      expect(alert.text).toContain('+998 90 111 22 33');
      expect(alert.reply_markup).toEqual({
        inline_keyboard: [
          [
            {
              text: 'Panelda ochish',
              url: `${PANEL}/incidents/${ids.incident}`,
            },
          ],
        ],
      });
    });

    it('⚠️ panel hisobi yo‘q javobgar ham oladi — lekin telefonlarsiz (kontakt ruxsati yo‘q)', async () => {
      const alert = await telegram.waitText(PERSON_CHAT, 'YANGI XAVF');
      expect(alert.text).toContain('Toshmatov Ali');
      expect(alert.text).not.toContain('111 22 33');
    });

    it('boshqa tuman mas‘uliga — yo‘q; hodisa tarixida Telegram soni', async () => {
      // ⚠️ «Endi XAVF xabarlari shu yerga keladi» (ulanish xabari) emas — ogohlantirishning o'zi.
      expect(
        telegram.to(LOGIN_CHAT).some((m) => m.text.includes('YANGI XAVF')),
      ).toBe(false);
      const [event] = await db.query(
        `SELECT payload FROM incident_events WHERE incident_id = $1 AND type = 'notified'`,
        [ids.incident],
      );
      expect(event.payload.telegram).toBe(2);
    });

    it('qayta baholash — ikkinchi nusxa YUBORILMAYDI', async () => {
      await xona(11.5);
      await engine.reconcileNow();
      await outbox.drainNow();
      await sleep(300);
      for (const chat of [OPERATOR_CHAT, PERSON_CHAT]) {
        expect(
          telegram.to(chat).filter((m) => m.text.includes('YANGI XAVF')),
        ).toHaveLength(1);
      }
    });

    it('⚠️ qo‘lda boshqariladigan (sun’iy) kotyolning XAVFi Telegram’ga KETMAYDI', async () => {
      const notify = app.get(TelegramNotifyService);
      const incident = await db
        .getRepository(Incident)
        .findOneByOrFail({ id: ids.incident });
      const [device] = await db.query<Array<{ id: string }>>(
        `SELECT id FROM devices WHERE device_id = $1`,
        [XONA_ID],
      );
      const input = {
        level: 7,
        userIds: [ids.operator],
        responsibleIds: [ids.person],
      };
      const queued = async () =>
        Number(
          (
            await db.query<Array<{ n: string }>>(
              `SELECT count(*) AS n FROM telegram_outbox WHERE dedupe_key LIKE $1`,
              [`inc:${ids.incident}:L7:%`],
            )
          )[0].n,
        );

      await db.query(
        `INSERT INTO boiler_simulations
           (boiler_id, device_id, target_outlet_c, target_inlet_c, current_outlet_c, current_inlet_c)
         VALUES ($1, $2, 60, 48, 60, 48)`,
        [ids.boiler, device.id],
      );
      try {
        expect(await notify.incidentAlert(incident, input)).toBe(0);
        expect(await queued()).toBe(0);
      } finally {
        await db.query(`DELETE FROM boiler_simulations WHERE boiler_id = $1`, [
          ids.boiler,
        ]);
      }

      // ⚠️ Nazorat: boshqaruvdan chiqqach AYNI chaqiruv xabarni navbatga qo'yadi.
      const control = await notify.incidentAlert(incident, input);
      await db.query(`DELETE FROM telegram_outbox WHERE dedupe_key LIKE $1`, [
        `inc:${ids.incident}:L7:%`,
      ]);
      expect(control).toBeGreaterThan(0);
    });
  });

  describe('admin kimlikni o‘zgartirsa', () => {
    it('⚠️ raqam o‘zgardi: eski raqam egasi uziladi, yangisi (botni ochgan) darhol ulanadi va faol XAVF ni oladi', async () => {
      const res = await http
        .patch(`${API}/responsibles/${ids.person}`)
        .set(as('admin'))
        .send({ telegramPhone: '+998 90 999 99 99' })
        .expect(200);
      expect(res.body.data.telegramPhone).toBe('998909999999');
      expect(res.body.data.telegram).toMatchObject({ method: 'phone' });

      await outbox.drainNow();
      await telegram.waitText(PERSON_CHAT, 'uzdi');
      await telegram.waitText(LATE_CHAT, 'Telegram ulandi');
      await telegram.waitText(LATE_CHAT, '1 ta</b> faol XAVF');
      const alert = await telegram.waitText(LATE_CHAT, 'YANGI XAVF');
      expect(alert.text).toContain('4-sonli maktab');
    });

    it('yaroqsiz username / raqam — 400, saqlanmaydi', async () => {
      await http
        .patch(`${API}/users/${ids.operator}`)
        .set(as('admin'))
        .send({ telegramUsername: 'ab' })
        .expect(400);
      await http
        .patch(`${API}/users/${ids.operator}`)
        .set(as('admin'))
        .send({ telegramPhone: '90-ABC' })
        .expect(400);
      expect((await userView(ids.operator)).telegramUsername).toBe(
        'masul_baliqchi',
      );
    });
  });

  describe('bartaraf etildi va bloklangan bot', () => {
    it('«bartaraf etildi» — faqat XAVF ni olgan va hali ulangan suhbatlarga; 403 — suhbat bloklangan deb belgilanadi', async () => {
      telegram.blocked.add(String(OPERATOR_CHAT));
      await http
        .post(`${API}/incidents/${ids.incident}/resolve`)
        .set(as('admin'))
        .send({ note: 'Qozon qayta yoqildi' })
        .expect(200);
      await outbox.drainNow();

      const done = await telegram.waitText(LATE_CHAT, 'bartaraf etildi');
      expect(done.text).toContain('Qozon qayta yoqildi');
      // ⚠️ Uzilgan suhbat (eski raqam egasi) davomini OLMAYDI.
      expect(
        telegram.to(PERSON_CHAT).some((m) => m.text.includes('bartaraf')),
      ).toBe(false);

      const [chat] = await db.query(
        `SELECT is_blocked FROM telegram_chats WHERE chat_id = $1`,
        [OPERATOR_CHAT],
      );
      expect(chat.is_blocked).toBe(true);
      expect((await userView(ids.operator)).telegram.blocked).toBe(true);
    });

    it('⚠️ navbatda qolgan «yangi XAVF» hodisa bartaraf etilgach YUBORILMAYDI', async () => {
      await db.query(
        `INSERT INTO telegram_outbox (chat_id, dedupe_key, incident_id, kind, text)
         SELECT id, 'test:stale-alert', $2, 'incident', 'ESKIRGAN-OGOHLANTIRISH'
           FROM telegram_chats WHERE chat_id = $1`,
        [LATE_CHAT, ids.incident],
      );
      await outbox.drainNow();
      const [row] = await db.query(
        `SELECT status, last_error FROM telegram_outbox WHERE dedupe_key = 'test:stale-alert'`,
      );
      expect(row).toEqual({
        status: 'failed',
        last_error: 'hodisa allaqachon bartaraf etilgan',
      });
      expect(
        telegram.to(LATE_CHAT).some((m) => m.text.includes('ESKIRGAN')),
      ).toBe(false);
    });

    it('bot blokdan chiqarilib /start bosilsa — qayta yoqiladi', async () => {
      telegram.blocked.delete(String(OPERATOR_CHAT));
      telegram.say(OPERATOR_CHAT, '/start', { username: 'Masul_Baliqchi' });
      await telegram.waitText(OPERATOR_CHAT, 'Bildirishnomalar yoqilgan');
      expect((await userView(ids.operator)).telegram.blocked).toBe(false);
    });
  });

  describe('uzish', () => {
    it('⚠️ huquqsiz foydalanuvchi boshqaning Telegram’ini uza olmaydi', async () => {
      await http
        .delete(`${API}/users/${ids.operator}/telegram`)
        .set(as('asaka'))
        .expect(403);
    });

    it('admin uzadi: suhbatga xabar boradi; ikkinchi marta — 404', async () => {
      await http
        .delete(`${API}/users/${ids.operator}/telegram`)
        .set(as('admin'))
        .expect(204);
      await outbox.drainNow();
      await telegram.waitText(OPERATOR_CHAT, 'uzdi');
      const view = await userView(ids.operator);
      expect(view.telegram).toBeNull();
      // ⚠️ Kutilgan kimlik ham tozalanadi — uzish DOIMIY.
      expect(view.telegramUsername).toBeNull();
      await http
        .delete(`${API}/users/${ids.operator}/telegram`)
        .set(as('admin'))
        .expect(404);
    });

    it('⚠️ admin uzgach /start — avtomatik qayta ULANMAYDI', async () => {
      const before = telegram.to(OPERATOR_CHAT).length;
      telegram.say(OPERATOR_CHAT, '/start', { username: 'Masul_Baliqchi' });
      await telegram.waitFor(
        () => telegram.to(OPERATOR_CHAT).length > before,
        'javob',
      );
      expect(telegram.to(OPERATOR_CHAT).at(-1)?.text).toContain(
        'Telefon raqamni yuborish',
      );
      expect((await userView(ids.operator)).telegram).toBeNull();
    });

    it('/chiqish — foydalanuvchining o‘zi uzadi', async () => {
      telegram.say(LOGIN_CHAT, '/chiqish');
      await telegram.waitText(LOGIN_CHAT, 'Telegram uzildi');
      expect((await userView(ids.asaka)).telegram).toBeNull();
    });

    it('⚠️ uzilgan suhbatga navbatda qolgan xabar YUBORILMAYDI', async () => {
      await db.query(
        `INSERT INTO telegram_outbox (chat_id, dedupe_key, kind, text)
         SELECT id, 'test:after-unlink', 'resolved', 'UZILGANDAN-KEYIN'
           FROM telegram_chats WHERE chat_id = $1`,
        [LOGIN_CHAT],
      );
      await outbox.drainNow();
      const [row] = await db.query(
        `SELECT status, last_error FROM telegram_outbox WHERE dedupe_key = 'test:after-unlink'`,
      );
      expect(row).toEqual({ status: 'failed', last_error: 'suhbat uzilgan' });
      expect(
        telegram.to(LOGIN_CHAT).some((m) => m.text.includes('UZILGANDAN')),
      ).toBe(false);
    });

    it('⚠️ /chiqish dan keyin ODDIY xabar qayta ulamaydi — faqat aniq /start ulaydi', async () => {
      // LATE_CHAT — javobgar shaxsga RAQAM bilan ulangan (admin raqamni kiritgan).
      telegram.say(LATE_CHAT, '/chiqish');
      await telegram.waitText(LATE_CHAT, 'Telegram uzildi');
      expect((await personView(ids.person)).telegram).toBeNull();

      const before = telegram.to(LATE_CHAT).length;
      telegram.say(LATE_CHAT, 'salom');
      await telegram.waitFor(
        () => telegram.to(LATE_CHAT).length > before,
        'javob',
      );
      expect(telegram.to(LATE_CHAT).at(-1)?.text).toContain(
        'Telefon raqamni yuborish',
      );
      expect((await personView(ids.person)).telegram).toBeNull();

      telegram.say(LATE_CHAT, '/start');
      await telegram.waitFor(
        () =>
          telegram
            .to(LATE_CHAT)
            .filter((m) => m.text.includes('Telegram ulandi')).length === 2,
        'qayta ulanish',
      );
      expect((await personView(ids.person)).telegram).toMatchObject({
        method: 'phone',
      });
    });

    it('⚠️ parol kutish muddati O‘TGACH yozilgan buyruq yutilmaydi', async () => {
      await db.query(
        `UPDATE telegram_chats
            SET state = 'await_password', state_login = 'masul.asaka',
                state_expires_at = now() - interval '1 minute'
          WHERE chat_id = $1`,
        [LOGIN_CHAT],
      );
      const command = telegram.say(LOGIN_CHAT, '/holat');
      await telegram.waitText(LOGIN_CHAT, 'Siz hali ulanmagansiz');
      expect(telegram.deleted).not.toContainEqual({
        chat_id: String(LOGIN_CHAT),
        message_id: command,
      });
      const [chat] = await db.query(
        `SELECT state, state_login FROM telegram_chats WHERE chat_id = $1`,
        [LOGIN_CHAT],
      );
      expect(chat).toEqual({ state: null, state_login: null });
    });
  });
});
