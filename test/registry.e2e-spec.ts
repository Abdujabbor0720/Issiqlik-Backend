/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call --
 * ⚠️ supertest javob tanasi va soxta server so'rovi — `any`: test aynan
 * HTTP shaklini tekshiradi.
 */
/**
 * REYESTR: `/api/admin/*`, qurilma pasporti va SOZLAR BOTI — E2E
 * (alohida baza + SOXTA Telegram; haqiqiy Telegram'ga so'rov ketmaydi).
 *
 *   npm run test:e2e -- registry
 *
 * Qamrov: kalit himoyasi, xato kodlari (401/404/409/422), biriktirish,
 * pasport va «qo'lda» bayrog'i, telemetriya pasportni BOSMASLIGI, OTA turi
 * o'zgarmasligi, kotyol yozuvi bilan moslik, panel ko'rinishi, botda kirish /
 * bloklash / allowlist / to'liq oqim / eskirgan tugma, ikki bot yonma-yon.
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
import { resetE2eDatabase } from './e2e-db';

const API = '/api/v1';
const ADMIN = '/api/admin';
const TELEMETRY = '/index.php/api/integrations/telemetry';
/** ⚠️ Hammasi sintetik — haqiqiy token/kalit EMAS. */
const OLD_TOKEN = `123456789:${'E2eOldBot_'.repeat(4)}`;
const NEW_TOKEN = `987654321:${'E2eNewBot_'.repeat(4)}`;
const CODE = 'e2e-kirish-kodi';
const NEW_CODE = 'e2e-yangi-kod';
const KEY = 'e2e-admin-key-0123456789-0123456789-abcdef';

const EDITOR = 501;
const REVOKED = 502;
const STRANGER = 503;
const BRUTE = 504;
const CHAT_OLD = 505;

const D = {
  boiler: 'esp32-reg000000001', // kotyolga ulangan
  loose: 'esp32-reg000000002', // muassasasiz
  room: 'esp32-reg000000003', // xona, kotyolga ulangan
  asaka: 'esp32-reg000000004', // boshqa tuman
  later: 'esp32-reg000000005', // keyin kotyolga ulanadi
  bot: 'esp32-reg000000006', // bot oqimi
};
const tokenOf = (id: string) => `reg-token-${id}-0123456789`;

interface Shown {
  bot: 'old' | 'new';
  chat: number;
  id: number;
  text: string;
  markup: any;
}

class MockTelegram {
  url = '';
  readonly shown: Shown[] = [];
  readonly deleted = new Set<number>();
  readonly answers: Array<string | undefined> = [];
  private server!: Server;
  private readonly queues: Record<'old' | 'new', any[]> = { old: [], new: [] };
  private seq = 1;
  private messageId = 1000;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req).then((body) => {
        res.writeHead(body.ok ? 200 : body.error_code, {
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify(body));
      });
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

  say(
    chat: number,
    payload: any,
    bot: 'old' | 'new' = 'new',
    type = 'private',
  ) {
    const id = this.messageId++;
    this.queues[bot].push({
      update_id: this.seq++,
      message: {
        message_id: id,
        date: 1,
        chat: { id: chat, type },
        from: from(chat),
        ...(typeof payload === 'string' ? { text: payload } : payload),
      },
    });
    return id;
  }

  press(chat: number, data: string, messageId: number): void {
    this.queues.new.push({
      update_id: this.seq++,
      callback_query: {
        id: String(this.seq),
        from: from(chat),
        data,
        message: { message_id: messageId, chat: { id: chat, type: 'private' } },
      },
    });
  }

  last(chat: number, bot: 'old' | 'new' = 'new'): Shown | undefined {
    return this.shown.filter((m) => m.chat === chat && m.bot === bot).at(-1);
  }

  private async handle(req: IncomingMessage): Promise<any> {
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const params = raw ? JSON.parse(raw) : {};
    const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '') ?? [];
    const bot =
      token === OLD_TOKEN ? 'old' : token === NEW_TOKEN ? 'new' : null;
    if (!bot)
      return { ok: false, error_code: 401, description: 'Unauthorized' };
    const ok = (result: unknown) => ({ ok: true, result });
    switch (method) {
      case 'getMe':
        return ok({
          id: 1,
          is_bot: true,
          first_name: bot,
          username: `${bot}_bot`,
        });
      case 'getUpdates': {
        const offset = Number(params.offset ?? 0);
        const pending = () =>
          (this.queues[bot] = this.queues[bot].filter(
            (u) =>
              u.update_id >= offset &&
              // Telegram faqat so'ralgan turlarni beradi.
              params.allowed_updates.some((type: string) => type in u),
          ));
        const deadline = Date.now() + Math.min(params.timeout * 1000, 250);
        while (pending().length === 0 && Date.now() < deadline) await sleep(15);
        return ok(this.queues[bot].slice(0, 100));
      }
      case 'sendMessage': {
        const id = this.messageId++;
        this.shown.push({
          bot,
          chat: Number(params.chat_id),
          id,
          text: params.text,
          markup: params.reply_markup,
        });
        return ok({ message_id: id });
      }
      case 'editMessageText':
        this.shown.push({
          bot,
          chat: Number(params.chat_id),
          id: params.message_id,
          text: params.text,
          markup: params.reply_markup,
        });
        return ok({ message_id: params.message_id });
      case 'deleteMessage':
        this.deleted.add(Number(params.message_id));
        return ok(true);
      case 'answerCallbackQuery':
        this.answers.push(params.text);
        return ok(true);
      default:
        return ok(true);
    }
  }
}

const from = (id: number) => ({
  id,
  is_bot: false,
  first_name: 'Ali <b>',
  username: `user${id}`,
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Reyestr: admin API, pasport, sozlar boti (e2e)', () => {
  const telegram = new MockTelegram();
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let jwt = '';
  let viewerJwt = '';
  const ids: Record<string, string> = {};
  const bearer = (token = jwt) => ({ Authorization: `Bearer ${token}` });
  const key = { 'X-Admin-Key': KEY };

  const telemetry = (deviceId: string, extra: Record<string, unknown> = {}) =>
    http
      .post(TELEMETRY)
      .set({ 'X-Device-Id': deviceId, 'X-Device-Token': tokenOf(deviceId) })
      .send({
        device_id: deviceId,
        district: 'baliqchi',
        object_type: 'kindergarten',
        institution_name: 'PLATA AYTGAN NOM',
        inlet_temperature_c: 40,
        outlet_temperature_c: 60,
        ...extra,
      });
  const passport = async (deviceId: string) =>
    (await http.get(`${ADMIN}/devices/${deviceId}`).set(key).expect(200)).body;
  const patch = (deviceId: string, body: Record<string, unknown>) =>
    http.patch(`${ADMIN}/devices/${deviceId}`).set(key).send(body);
  const deviceRow = async (deviceId: string) =>
    (
      await db.query(`SELECT * FROM devices WHERE device_id = $1`, [deviceId])
    )[0];

  /** Botning keyingi javobini kutish. */
  const expectScreen = async (
    chat: number,
    fragment: string,
    act: () => unknown,
  ): Promise<Shown> => {
    const start = telegram.shown.length;
    act();
    const deadline = Date.now() + 8_000;
    for (;;) {
      const hit = telegram.shown
        .slice(start)
        .find((m) => m.chat === chat && m.text.includes(fragment));
      if (hit) return hit;
      if (Date.now() > deadline) {
        throw new Error(
          `Kutilmadi «${fragment}». Oxirgi: ${telegram.last(chat)?.text ?? '—'}`,
        );
      }
      await sleep(15);
    }
  };
  /** Inline tugmani matni bo'yicha bosish. */
  const press = async (screen: Shown, label: string, fragment: string) => {
    const button = screen.markup.inline_keyboard
      .flat()
      .find((b: any) => b.text.includes(label));
    if (!button) {
      throw new Error(
        `Tugma yo'q: ${label} — ${JSON.stringify(screen.markup.inline_keyboard)}`,
      );
    }
    return expectScreen(screen.chat, fragment, () =>
      telegram.press(screen.chat, button.callback_data, screen.id),
    );
  };

  beforeAll(async () => {
    await telegram.start();
    process.env.TELEGRAM_BOT_TOKEN = OLD_TOKEN;
    process.env.TELEGRAM_API_URL = telegram.url;
    process.env.SOZLAR_BOT_TOKEN = NEW_TOKEN;
    process.env.ADMIN_API_KEY = KEY;
    await resetE2eDatabase();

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

    const login = async (name: string, password: string) =>
      (
        await http
          .post(`${API}/auth/login`)
          .send({ login: name, password })
          .expect(200)
      ).body.data.accessToken as string;
    jwt = await login('e2e.admin', 'E2e-Admin-Pass-2026!');
    await http
      .post(`${API}/users`)
      .set(bearer())
      .send({
        login: 'e2e.viewer',
        password: 'E2e-Viewer-Pass-2026!',
        fullName: 'Kuzatuvchi',
        role: 'viewer',
      })
      .expect(201);
    viewerJwt = await login('e2e.viewer', 'E2e-Viewer-Pass-2026!');

    for (const row of (await http.get(`${ADMIN}/districts`).set(key)).body) {
      ids[row.key] = row.id;
    }
    ids.org = (
      await http
        .post(`${ADMIN}/institutions`)
        .set(key)
        .send({ district: 'baliqchi', type: 'school', name: '4-maktab' })
        .expect(201)
    ).body.id;
    const boiler = async (lotNumber: string, organizationId?: string) =>
      (
        await http
          .post(`${API}/boilers`)
          .set(bearer())
          .send({ districtId: ids.baliqchi, lotNumber, organizationId })
          .expect(201)
      ).body.data.id as string;
    ids.b1 = await boiler('REG-1', ids.org);
    ids.b2 = await boiler('REG-2');

    const device = (deviceId: string, body: Record<string, unknown> = {}) =>
      http
        .post(`${API}/devices`)
        .set(bearer())
        .send({
          deviceId,
          apiKey: tokenOf(deviceId),
          deviceType: 'kotyol',
          ...body,
        })
        .expect(201);
    await device(D.boiler, { boilerId: ids.b1 });
    await device(D.loose);
    await device(D.room, { deviceType: 'xona', boilerId: ids.b1 });
    await device(D.asaka, { districtId: ids.asaka });
    await device(D.later);
    await device(D.bot);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await telegram.stop();
    rmSync(process.env.FIRMWARE_DIR as string, {
      recursive: true,
      force: true,
    });
  });

  // ═══════════════════════ Admin API ═══════════════════════

  describe('kalit', () => {
    it.each([
      ['kalitsiz', {}],
      ['xato kalit', { 'X-Admin-Key': `${KEY}x` }],
      ['qurilma tokeni', { 'X-Admin-Key': tokenOf(D.loose) }],
    ])('%s — 401', async (_name, headers) => {
      await http.get(`${ADMIN}/districts`).set(headers).expect(401);
      await http
        .patch(`${ADMIN}/devices/${D.loose}`)
        .set(headers)
        .send({ address: 'X ko‘cha' })
        .expect(401);
    });

    it('panel tokeni admin API ga, admin kalit panelga O‘TMAYDI', async () => {
      await http.get(`${ADMIN}/districts`).set(bearer()).expect(401);
      await http.get(`${API}/devices`).set(key).expect(401);
      await http
        .post(TELEMETRY)
        .set({ 'X-Device-Id': D.loose, 'X-Device-Token': KEY })
        .send({ device_id: D.loose, temperature_c: 50, probe: 'outlet' })
        .expect(401);
    });
  });

  it('ma’lumotnomalar kelishilgan shaklda (o‘ramsiz massiv, firmware kalitlari)', async () => {
    const districts = (
      await http.get(`${ADMIN}/districts`).set(key).expect(200)
    ).body;
    expect(Object.keys(districts[0]).sort()).toEqual(['id', 'key', 'name']);
    expect(districts.map((d: any) => d.key)).toEqual(
      expect.arrayContaining(['andijon-sh', 'asaka', 'baliqchi']),
    );
    const types = (await http.get(`${ADMIN}/object-types`).set(key).expect(200))
      .body;
    expect(Object.keys(types[0]).sort()).toEqual(['key', 'name']);
    expect(types.map((t: any) => t.key)).toEqual(
      expect.arrayContaining(['school', 'kindergarten']),
    );
  });

  it('muassasa: takror qo‘shilmaydi, boshqa turda — 409, xato kalit — 422', async () => {
    const post = (body: Record<string, unknown>) =>
      http.post(`${ADMIN}/institutions`).set(key).send(body);
    const same = await post({
      district: 'baliqchi',
      type: 'school',
      name: ' 4-MAKTAB ',
    }).expect(201);
    expect(same.body).toEqual({ id: ids.org });
    await post({
      district: 'baliqchi',
      type: 'kindergarten',
      name: '4-maktab',
    }).expect(409);
    await post({ district: 'yoq', type: 'school', name: 'A maktab' }).expect(
      422,
    );
    await post({ district: 'asaka', type: 'school' }).expect(422);
    await http
      .get(`${ADMIN}/institutions`)
      .query({ district: 'asaka', type: 'yoq' })
      .set(key)
      .expect(422);
    const list = await http
      .get(`${ADMIN}/institutions`)
      .query({ district: 'baliqchi', type: 'school' })
      .set(key)
      .expect(200);
    expect(list.body).toEqual([{ id: ids.org, name: '4-maktab' }]);
  });

  it('qurilmalar: muassasadagilar, biriktirilmaganlar, 404', async () => {
    const own = await http
      .get(`${ADMIN}/devices`)
      .query({ institution_id: ids.org })
      .set(key)
      .expect(200);
    expect(own.body.map((d: any) => [d.device_id, d.kind])).toEqual([
      [D.boiler, 'kotyol'],
      [D.room, 'xona'],
    ]);
    expect(Object.keys(own.body[0]).sort()).toEqual([
      'device_id',
      'kind',
      'last_seen',
      'name',
    ]);
    const found = await http
      .get(`${ADMIN}/devices/unassigned`)
      .query({ query: 'REG000000002' })
      .set(key)
      .expect(200);
    expect(found.body.map((d: any) => d.device_id)).toEqual([D.loose]);
    // `%` — qidiruv belgisi emas.
    const wild = await http
      .get(`${ADMIN}/devices/unassigned`)
      .query({ query: '%' })
      .set(key);
    expect(wild.body).toEqual([]);

    await http.get(`${ADMIN}/devices/yoq-qurilma`).set(key).expect(404);
    await http
      .get(`${ADMIN}/devices`)
      .query({ institution_id: 'x' })
      .set(key)
      .expect(422);
    await http
      .get(`${ADMIN}/devices`)
      .query({ institution_id: '00000000-0000-4000-8000-000000000000' })
      .set(key)
      .expect(404);
  });

  it('biriktirish: 200, takror — 200, boshqasiga — 409, boshqa hudud — 409', async () => {
    const assign = (deviceId: string, institutionId: string) =>
      http
        .post(`${ADMIN}/devices/${deviceId}/assign`)
        .set(key)
        .send({ institution_id: institutionId });
    const second = (
      await http
        .post(`${ADMIN}/institutions`)
        .set(key)
        .send({ district: 'baliqchi', type: 'school', name: '5-maktab' })
        .expect(201)
    ).body.id;
    const done = await assign(D.loose, ids.org).expect(200);
    expect(done.body.institution).toEqual({ id: ids.org, name: '4-maktab' });
    expect(done.body.district.key).toBe('baliqchi');
    await assign(D.loose, ids.org).expect(200);
    await assign(D.loose, second).expect(409);
    await assign(D.asaka, ids.org).expect(409);
    await assign('yoq-qurilma', ids.org).expect(404);
    expect((await deviceRow(D.asaka)).organization_id).toBeNull();
  });

  // ═══════════════════════ Pasport ═══════════════════════

  it('mas‘ul shaxs va telefon bo‘lmasa — 422, hech narsa saqlanmaydi', async () => {
    await patch(D.loose, { address: 'Navoiy 1' }).expect(422);
    const partial = await patch(D.loose, {
      address: 'Navoiy 1',
      responsible_name: 'Ali Valiyev',
    }).expect(422);
    expect(partial.body.error.message).toContain('telefon');
    expect((await passport(D.loose)).metadata.address).toBeNull();
  });

  it.each([
    [{ device_id: 'yangi-id' }],
    [{ responsible_phone: '123' }],
    [{ install_year: 1800 }],
    [{ power_kw: -1 }],
    [{ lat: 72.3, lng: 40.7 }],
    [{ lat: 40.7 }],
    [{}],
  ])('yaroqsiz tana %j — 422', async (body) => {
    await patch(D.loose, body).expect(422);
  });

  it('⚠️ TELEMETRIYA qo‘lda kiritilganini BOSMAYDI, xom qiymat o‘z ustunida', async () => {
    const before = await deviceRow(D.loose);
    const saved = await patch(D.loose, {
      org_name: '4-maktab <b>test</b>',
      boiler_brand: 'Buderus',
      fuel_type: 'coal',
      address: 'Navoiy ko‘chasi, 1',
      lat: 40.9,
      lng: 71.85,
      power_kw: 250,
      install_year: 2015,
      responsible_name: 'Ali Valiyev',
      responsible_phone: '901234567',
      device_kind: 'xona',
    }).expect(200);
    expect(saved.body.metadata.responsible_phone).toBe('+998 90 123 45 67');
    expect(Object.values(saved.body.manual)).not.toContain(false);

    await telemetry(D.loose).expect(201);
    await telemetry(D.loose, { institution_name: 'BOSHQA NOM' }).expect(201);

    const after = await passport(D.loose);
    expect(after.metadata).toEqual(saved.body.metadata);
    expect(after.reported).toMatchObject({
      district: 'baliqchi',
      object_type: 'kindergarten',
      institution_name: 'BOSHQA NOM',
    });
    // ⚠️ OTA turi, tokenlar va device_id — tegilmagan.
    const row = await deviceRow(D.loose);
    for (const column of [
      'device_id',
      'device_type',
      'api_key_hash',
      'allow_shared_token',
    ]) {
      expect(row[column]).toEqual(before[column]);
    }
    expect(row.device_type).toBe('kotyol');
  });

  it('panel: qo‘lda kiritilgani birinchi, xom qiymat saqlanadi, telefon ruxsat bilan', async () => {
    const row = (
      await http
        .get(`${API}/devices`)
        .query({ search: D.loose })
        .set(bearer())
        .expect(200)
    ).body.data[0];
    expect(row).toMatchObject({
      deviceType: 'kotyol',
      manualDeviceType: 'xona',
      hasPassport: true,
      location: { institution: { name: '4-maktab <b>test</b>' } },
    });
    const url = `${API}/devices/${row.id}/passport`;
    const full = (await http.get(url).set(bearer()).expect(200)).body.data;
    expect(full.values.responsible_phone).toBe('+998 90 123 45 67');
    expect(full.manual.address.by).toBe('Admin API');
    const masked = (await http.get(url).set(bearer(viewerJwt)).expect(200)).body
      .data;
    expect(masked.values.responsible_phone).toBe('+998 ** *** ** 67');
    await http.get(url).expect(401);

    const rooms = await http
      .get(`${API}/devices`)
      .query({ deviceType: 'xona', search: D.loose })
      .set(bearer());
    expect(rooms.body.data).toHaveLength(1);
  });

  it('kotyolga ulangan modul: kotyol yozuvi ham yangilanadi, panel tuzatsa — yangisi', async () => {
    await patch(D.boiler, {
      address: 'Bog‘ ko‘chasi, 7',
      lat: 40.91,
      lng: 71.86,
      boiler_brand: 'buderus',
      power_kw: '120,5',
      responsible_name: 'Vali Aliyev',
      responsible_phone: '+998 91 111 22 33',
    }).expect(200);
    const [boiler] = await db.query(
      `SELECT b.*, br.name AS brand FROM boilers b
         LEFT JOIN boiler_brands br ON br.id = b.brand_id WHERE b.id = $1`,
      [ids.b1],
    );
    expect(boiler).toMatchObject({
      address: 'Bog‘ ko‘chasi, 7',
      // ⚠️ Katalogdagi yozuv: «buderus» ikkinchi marka bo'lib qo'shilmaydi.
      brand: 'Buderus',
      responsible_phone: '+998 91 111 22 33',
    });
    expect(Number(boiler.capacity_kw)).toBe(120.5);

    await http
      .patch(`${API}/boilers/${ids.b1}`)
      .set(bearer())
      .send({ address: 'Panelda tuzatildi' })
      .expect(200);
    expect((await passport(D.boiler)).metadata.address).toBe(
      'Panelda tuzatildi',
    );
  });

  it('xona moduli kotyol yozuvini bosmaydi, binoning manzilini ko‘radi', async () => {
    expect((await passport(D.room)).metadata).toMatchObject({
      address: 'Panelda tuzatildi',
      responsible_name: 'Vali Aliyev',
      boiler_brand: null,
    });
    await patch(D.room, {
      responsible_name: 'Xona Mas‘uli',
      responsible_phone: '935556677',
    }).expect(200);
    const [boiler] = await db.query(
      `SELECT responsible_name FROM boilers WHERE id = $1`,
      [ids.b1],
    );
    expect(boiler.responsible_name).toBe('Vali Aliyev');
  });

  it('pasportli modul keyin kotyolga ulansa — bo‘sh maydonlar to‘ladi', async () => {
    await http
      .post(`${ADMIN}/devices/${D.later}/assign`)
      .set(key)
      .send({ institution_id: ids.org })
      .expect(200);
    await patch(D.later, {
      address: 'Eski pasport',
      lat: 40.92,
      lng: 71.87,
      responsible_name: 'Olim Karimov',
      responsible_phone: '971112233',
    }).expect(200);
    const { id } = await deviceRow(D.later);
    await http
      .patch(`${API}/devices/${id}`)
      .set(bearer())
      .send({ boilerId: ids.b2 })
      .expect(200);
    const [boiler] = await db.query(`SELECT * FROM boilers WHERE id = $1`, [
      ids.b2,
    ]);
    expect(boiler).toMatchObject({
      address: 'Eski pasport',
      responsible_name: 'Olim Karimov',
      organization_id: ids.org,
    });
    expect((await passport(D.later)).metadata.responsible_name).toBe(
      'Olim Karimov',
    );
  });

  it('mavjud nomga o‘zgartirish — 409, audit kim va nimani ko‘rsatadi', async () => {
    await patch(D.loose, { org_name: '5-MAKTAB' }).expect(409);
    await http
      .patch(`${ADMIN}/devices/${D.loose}`)
      .set({ ...key, 'X-Admin-Actor': 'id 777' })
      .send({ address: 'Audit 1' })
      .expect(200);
    const [log] = await db.query(
      `SELECT * FROM audit_logs WHERE actor_label = 'Admin API: id 777'`,
    );
    expect(log.before).toEqual({ address: 'Navoiy ko‘chasi, 1' });
    expect(log.after).toEqual({ address: 'Audit 1' });
  });

  // ═══════════════════════ Sozlar boti ═══════════════════════

  describe('bot sozlamalari (panel)', () => {
    const BOT = `${API}/registry-bot`;
    const setCode = (code: string, token = jwt) =>
      http.put(`${BOT}/access-code`).set(bearer(token)).send({ code });

    it('kod o‘rnatilmagan — hech kim kira olmaydi, urinish sanalmaydi', async () => {
      await expectScreen(EDITOR, 'hali sozlanmagan', () =>
        telegram.say(EDITOR, 'nimadir'),
      );
      const [row] = await db.query(
        `SELECT failures FROM registry_bot_sessions WHERE user_id = $1`,
        [EDITOR],
      );
      expect(row?.failures ?? 0).toBe(0);
    });

    it('⚠️ faqat BOSH administrator: admin va kuzatuvchi — 403', async () => {
      await http
        .post(`${API}/users`)
        .set(bearer())
        .send({
          login: 'e2e.oddiy',
          password: 'E2e-Oddiy-Pass-2026!',
          fullName: 'Oddiy admin',
          role: 'admin',
        })
        .expect(201);
      const plainAdmin = (
        await http
          .post(`${API}/auth/login`)
          .send({ login: 'e2e.oddiy', password: 'E2e-Oddiy-Pass-2026!' })
          .expect(200)
      ).body.data.accessToken as string;
      for (const token of [viewerJwt, plainAdmin]) {
        await http.get(BOT).set(bearer(token)).expect(403);
        await setCode(CODE, token).expect(403);
        await http
          .post(`${BOT}/users`)
          .set(bearer(token))
          .send({ userId: '1' })
          .expect(403);
      }
      await http.get(BOT).expect(401);
      await http.get(BOT).set(key).expect(401);
    });

    it.each([
      ['qisqa', '12345'],
      ['bo‘shliqli', 'kirish kodi'],
      ['buyruqqa o‘xshash', '/kirish'],
      ['panel paroli bilan bir xil', 'E2e-Admin-Pass-2026!'],
    ])('yaroqsiz kod (%s) — 400', async (_name, code) => {
      await setCode(code).expect(400);
    });

    it('kod va ruxsat saqlanadi, bosh administrator ko‘radi', async () => {
      const saved = await setCode(` ${CODE} `).expect(200);
      expect(saved.headers['cache-control']).toBe('no-store');
      expect(saved.body.data).toMatchObject({
        code: CODE,
        status: { state: 'running', username: 'new_bot' },
      });
      for (const id of [EDITOR, REVOKED]) {
        await http
          .post(`${BOT}/users`)
          .set(bearer())
          .send({ userId: String(id), label: `Xodim ${id}` })
          .expect(201);
      }
      await http
        .post(`${BOT}/users`)
        .set(bearer())
        .send({ userId: String(EDITOR) })
        .expect(409);
      await http
        .post(`${BOT}/users`)
        .set(bearer())
        .send({ userId: '@ali' })
        .expect(400);
      const { data } = (await http.get(BOT).set(bearer()).expect(200)).body;
      expect(data.users.map((u: any) => [u.userId, u.label])).toEqual([
        [String(EDITOR), `Xodim ${EDITOR}`],
        [String(REVOKED), `Xodim ${REVOKED}`],
      ]);
      // Token hech qachon qaytmaydi.
      expect(JSON.stringify(data)).not.toContain(NEW_TOKEN);
    });
  });

  describe('sozlar boti', () => {
    it('kirish: xato kod o‘chiriladi, 5 marta — blok (to‘g‘ri kod ham o‘tmaydi)', async () => {
      await expectScreen(BRUTE, 'kirish kodini', () =>
        telegram.say(BRUTE, '/start'),
      );
      let messageId = 0;
      for (const left of [4, 3, 2, 1]) {
        await expectScreen(BRUTE, `Qolgan urinish: ${left}`, () => {
          messageId = telegram.say(BRUTE, 'xato-kod');
        });
        expect(telegram.deleted.has(messageId)).toBe(true);
      }
      await expectScreen(BRUTE, 'bloklandingiz', () =>
        telegram.say(BRUTE, 'xato-kod'),
      );
      await expectScreen(BRUTE, 'daqiqadan keyin', () =>
        telegram.say(BRUTE, CODE),
      );
    });

    it('ro‘yxatda yo‘q odam to‘g‘ri kod bilan ham kira olmaydi', async () => {
      const denied = await expectScreen(STRANGER, 'ruxsat berilmagan', () =>
        telegram.say(STRANGER, CODE),
      );
      expect(denied.text).toContain(String(STRANGER));
      await expectScreen(STRANGER, 'kirish kodini', () =>
        telegram.say(STRANGER, '/start'),
      );
    });

    it('guruhda jim', async () => {
      const count = telegram.shown.length;
      telegram.say(-900, '/start', 'new', 'group');
      await sleep(500);
      expect(telegram.shown.length).toBe(count);
    });

    it('TO‘LIQ OQIM: hudud → tur → qo‘shish → biriktirish → maydonlar → saqlash', async () => {
      await telemetry(D.bot, {
        institution_name: 'PLATA <i>nomi</i>',
      }).expect(201);

      let screen = await expectScreen(EDITOR, '1. Hududni', () =>
        telegram.say(EDITOR, CODE),
      );
      screen = await press(screen, 'Baliqchi', '2. Muassasa turini');
      screen = await press(screen, 'Maktab', '3. Muassasani');
      // «⬅️ Orqaga» va qaytish.
      screen = await press(screen, 'Orqaga', '2. Muassasa turini');
      screen = await press(screen, 'Maktab', '3. Muassasani');
      screen = await press(screen, 'Qo‘shish', 'Yangi muassasa');
      screen = await expectScreen(EDITOR, '4. Qurilmani', () =>
        telegram.say(EDITOR, '77-maktab & <b>'),
      );
      expect(screen.text).toContain('77-maktab &amp; &lt;b&gt;');
      screen = await press(screen, 'Qurilma biriktirish', 'Biriktirilmagan');
      // Platadan kelgan nom xavfsiz ko'rinishda.
      expect(screen.text).toContain('PLATA &lt;i&gt;nomi');
      // Boshqa tumandagi qurilma taklif qilinmaydi.
      expect(JSON.stringify(screen.markup)).not.toContain(D.asaka);
      screen = await expectScreen(EDITOR, '«000006»', () =>
        telegram.say(EDITOR, '000006'),
      );
      screen = await press(screen, D.bot, 'Biriktirilsinmi');
      screen = await press(screen, 'Ha, biriktirish', '5. Pasport');
      expect(screen.text).toContain('majburiy');

      // Mas'ulsiz saqlab bo'lmaydi: «Saqlash» tugmasi umuman yo'q.
      screen = await press(screen, 'Yoqilg‘i', 'Yoqilg‘i turini tanlang');
      screen = await press(screen, 'Dizel', '5. Pasport');
      screen = await press(
        screen,
        'Ko‘rib chiqish',
        'Saqlash uchun to‘ldiring',
      );
      expect(JSON.stringify(screen.markup)).not.toContain('✅ Saqlash');

      // Ism → darhol telefon so'raladi; xato telefon qabul qilinmaydi.
      screen = await press(screen, 'Mas‘ul shaxs', 'ism-familiyasini');
      screen = await expectScreen(EDITOR, 'telefonini yozing', () =>
        telegram.say(EDITOR, 'Hasan Husanov'),
      );
      screen = await expectScreen(EDITOR, 'noto‘g‘ri', () =>
        telegram.say(EDITOR, '12345'),
      );
      screen = await expectScreen(EDITOR, '5. Pasport', () =>
        telegram.say(EDITOR, '90 765 43 21'),
      );

      // Lokatsiya tugmasi va nuqta.
      const cardId = screen;
      await press(cardId, 'Geolokatsiya', 'Lokatsiyani shu tugma');
      const keyboard = telegram.last(EDITOR);
      expect(keyboard?.markup.keyboard[0][0].request_location).toBe(true);
      screen = await expectScreen(EDITOR, '5. Pasport', () =>
        telegram.say(EDITOR, {
          location: { latitude: 40.905, longitude: 71.851 },
        }),
      );
      expect(screen.text).toContain('40.905, 71.851');

      // Marka: ro'yxatda yo'q — qo'lda.
      screen = await press(screen, 'markasi', 'Markani tanlang');
      screen = await press(screen, 'Ro‘yxatda yo‘q', 'markasini yozing');
      screen = await expectScreen(EDITOR, '5. Pasport', () =>
        telegram.say(EDITOR, 'Yangi Marka'),
      );

      // Hech narsa hali saqlanmagan.
      expect((await passport(D.bot)).metadata.responsible_name).toBeNull();

      screen = await press(screen, 'Ko‘rib chiqish', 'Ko‘rib chiqish</b>');
      const preview = screen;
      screen = await press(screen, '✅ Saqlash', '✅ Saqlandi');

      // Eskirgan (ikki marta bosilgan) tugma — hech narsa qilmaydi.
      const save = preview.markup.inline_keyboard
        .flat()
        .find((b: any) => b.text.includes('Saqlash'));
      const shown = telegram.shown.length;
      telegram.press(EDITOR, save.callback_data, preview.id);
      await sleep(500);
      expect(telegram.shown.length).toBe(shown);
      expect(telegram.answers.at(-1)).toContain('eskirgan');

      const saved = await passport(D.bot);
      expect(saved.institution.name).toBe('77-maktab & <b>');
      expect(saved.metadata).toMatchObject({
        fuel_type: 'diesel',
        boiler_brand: 'Yangi Marka',
        lat: 40.905,
        lng: 71.851,
        responsible_name: 'Hasan Husanov',
        responsible_phone: '+998 90 765 43 21',
      });
      expect(saved.manual_marks.responsible_name.by).toContain(`id ${EDITOR}`);
      const logs = await db.query(
        `SELECT summary FROM audit_logs WHERE actor_label LIKE $1`,
        [`Sozlar bot: id ${EDITOR} %`],
      );
      // Muassasa qo'shish, biriktirish, pasport.
      expect(logs).toHaveLength(3);
    });

    it('«✖️ Bekor» qoralamani tashlaydi', async () => {
      let screen = await expectScreen(EDITOR, '1. Hududni', () =>
        telegram.say(EDITOR, '/start'),
      );
      screen = await press(screen, 'Baliqchi', '2. Muassasa turini');
      screen = await press(screen, 'Maktab', '3. Muassasani');
      screen = await press(screen, '77-maktab', '4. Qurilmani');
      screen = await press(screen, D.bot, '5. Pasport');
      // Xona turida kotyol maydonlari so'ralmaydi.
      screen = await press(screen, 'Qurilma turi', 'Qurilma turini tanlang');
      screen = await press(screen, 'Xona', '5. Pasport');
      expect(JSON.stringify(screen.markup)).not.toContain('markasi');
      screen = await press(screen, 'Bekor', 'hech narsa saqlanmadi');
      await press(screen, 'Boshidan', '1. Hududni');
      expect((await passport(D.bot)).metadata.device_kind).toBe('kotyol');
    });

    it('sessiya tugasa — yozilgan matn «xato kod» deb sanalmaydi', async () => {
      await db.query(
        `UPDATE registry_bot_sessions SET authorized_until = now() - interval '1 minute' WHERE user_id = $1`,
        [EDITOR],
      );
      await expectScreen(EDITOR, 'Sessiya tugadi', () =>
        telegram.say(EDITOR, 'Navoiy ko‘chasi'),
      );
      const [row] = await db.query(
        `SELECT failures FROM registry_bot_sessions WHERE user_id = $1`,
        [EDITOR],
      );
      expect(row.failures).toBe(0);
      await expectScreen(EDITOR, '1. Hududni', () =>
        telegram.say(EDITOR, CODE),
      );
    });

    it('/chiqish — keyin kodsiz ishlamaydi', async () => {
      const screen = await expectScreen(REVOKED, '1. Hududni', () =>
        telegram.say(REVOKED, CODE),
      );
      await expectScreen(REVOKED, 'Siz chiqdingiz', () =>
        telegram.say(REVOKED, '/chiqish'),
      );
      await press(screen, 'Asaka', 'Sessiya tugadi');
    });

    it('ruxsat so‘ragan odam panelda ko‘rinadi; ruxsat berilsa RESTARTSIZ kiradi', async () => {
      const url = `${API}/registry-bot`;
      const requests = async () =>
        (await http.get(url).set(bearer())).body.data.requests.map(
          (r: any) => r.userId,
        );
      expect(await requests()).toEqual([String(STRANGER)]);
      await http
        .post(`${url}/users`)
        .set(bearer())
        .send({ userId: String(STRANGER) })
        .expect(201);
      expect(await requests()).toEqual([]);
      const screen = await expectScreen(STRANGER, '1. Hududni', () =>
        telegram.say(STRANGER, CODE),
      );

      // Ruxsat olinsa — ochiq sessiya ham DARHOL uziladi.
      await http.delete(`${url}/users/${STRANGER}`).set(bearer()).expect(200);
      await press(screen, 'Asaka', 'Sessiya tugadi');
      expect(await requests()).toEqual([]);
      await http.delete(`${url}/users/${STRANGER}`).set(bearer()).expect(404);
    });

    it('kod almashsa — eskisi bilan kirganlar darhol chiqadi, eski kod o‘tmaydi', async () => {
      const put = (code: string) =>
        http
          .put(`${API}/registry-bot/access-code`)
          .set(bearer())
          .send({ code })
          .expect(200);
      // Aynan o'sha kod qayta saqlansa — hech kim chiqarilmaydi.
      await put(CODE);
      const screen = await expectScreen(EDITOR, '1. Hududni', () =>
        telegram.say(EDITOR, '/start'),
      );
      await put(NEW_CODE);
      await press(screen, 'Asaka', 'Sessiya tugadi');
      await expectScreen(EDITOR, 'Kod noto‘g‘ri', () =>
        telegram.say(EDITOR, CODE),
      );
      await expectScreen(EDITOR, '1. Hududni', () =>
        telegram.say(EDITOR, NEW_CODE),
      );
    });

    it('⚠️ kirish kodi botda ham, auditda ham KO‘RINMAYDI', async () => {
      const logs = JSON.stringify(await db.query(`SELECT * FROM audit_logs`));
      const shown = JSON.stringify(telegram.shown);
      for (const code of [CODE, NEW_CODE]) {
        expect(shown).not.toContain(code);
        expect(logs).not.toContain(code);
      }
      expect(logs).toContain('kirish kodi almashtirildi');
    });

    it('⚠️ ESKI BOT yonma-yon ishlaydi va yangisining xabarlarini ko‘rmaydi', async () => {
      const start = telegram.shown.length;
      telegram.say(CHAT_OLD, '/start', 'old');
      const deadline = Date.now() + 8_000;
      while (!telegram.last(CHAT_OLD, 'old') && Date.now() < deadline) {
        await sleep(20);
      }
      const reply = telegram.shown
        .slice(start)
        .filter((m) => m.chat === CHAT_OLD);
      expect(reply).toHaveLength(1);
      expect(reply[0].bot).toBe('old');
      expect(
        telegram.shown.filter((m) => m.bot === 'old' && m.chat !== CHAT_OLD),
      ).toEqual([]);
    });
  });
});
