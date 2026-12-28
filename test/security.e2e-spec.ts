/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment --
 * ⚠️ supertest javob tanasi (`res.body`) — `any`.
 */
/**
 * XAVFSIZLIK TUZATISHLARI (E2E) — 2026-12-28 tekshiruvi topilmalari.
 *
 *   1 — jonli kanal: tokensiz mijoz hech narsa eshitmaydi, tuman — faqat o'zinikini;
 *   2 — begona tuman ogohlantirishini yopib bo'lmaydi;
 *   3 — kirish: xato urinish faqat o'sha manzilni to'xtatadi, login borligi bilinmaydi;
 *   4 — refresh token bir marta ishlaydi;
 *   5 — «Yangi qurilmalar» ro'yxatini begona to'ldirib qo'ya olmaydi.
 *
 *   npm run test:e2e -- security
 */
import { SHARED_DEVICE_TOKEN } from './device-contract.env';
import type { AddressInfo } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { BoilerStatus } from '../src/common/constants/enums';
import { AlertsService } from '../src/modules/alerts/alerts.service';
import { RealtimeGateway } from '../src/modules/realtime/realtime.gateway';
import { resetE2eDatabase } from './e2e-db';

const API = '/api/v1';
const TELEMETRY = '/index.php/api/integrations/telemetry';
const PASSWORD = 'E2e-Mas-ul-Pass-1!';

describe('Xavfsizlik (e2e)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let url: string;
  let admin: string;
  let operator: string;
  const districts: Record<string, string> = {};
  const boilers: Record<string, string> = {};
  const sockets: Socket[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = (name: string, password: string, ip = '198.51.100.1') =>
    http
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', ip)
      .send({ login: name, password });

  /** Ulanadi va kelgan hodisalarni yig'adi. */
  const listen = async (
    options: { token?: string; districtId?: string } = {},
  ): Promise<{ socket: Socket; events: string[] }> => {
    const events: string[] = [];
    const socket = io(`${url}/realtime`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      auth: { token: options.token ?? '' },
      query: options.districtId ? { districtId: options.districtId } : {},
    });
    sockets.push(socket);
    socket.onAny((name: string, body: { boilerId?: string }) =>
      events.push(body?.boilerId ? `${name}:${body.boilerId}` : name),
    );
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    return { socket, events };
  };
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

  beforeAll(async () => {
    await resetE2eDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    const config = app.get(ConfigService);
    configureApp(app, {
      apiPrefix: config.getOrThrow<string>('apiPrefix'),
      corsOrigins: config.getOrThrow<string[]>('corsOrigins'),
      isProd: false,
      trustProxy: config.getOrThrow<string>('trustProxy'),
    });
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer();
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    http = request(server);
    db = app.get(DataSource);

    admin = (await login('e2e.admin', 'E2e-Admin-Pass-2026!').expect(200)).body
      .data.accessToken;
    const rows = (
      await http.get(`${API}/geo/districts`).set(auth(admin)).expect(200)
    ).body.data as Array<{ id: string; key: string }>;
    for (const row of rows) districts[row.key] = row.id;

    for (const key of ['asaka', 'baliqchi']) {
      const boiler = await http
        .post(`${API}/boilers`)
        .set(auth(admin))
        .send({ districtId: districts[key], boilerCount: 1 })
        .expect(201);
      boilers[key] = boiler.body.data.id;
    }
    await http
      .post(`${API}/users`)
      .set(auth(admin))
      .send({
        login: 'e2e.baliqchi',
        password: PASSWORD,
        fullName: 'Baliqchi mas‘uli',
        role: 'operator',
        districtId: districts.baliqchi,
      })
      .expect(201);
    operator = (await login('e2e.baliqchi', PASSWORD).expect(200)).body.data
      .accessToken;
  });

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await app?.close();
  });

  const coldBoiler = (key: string) =>
    app.get(AlertsService).evaluate({
      boilerId: boilers[key],
      lotNumber: null,
      status: BoilerStatus.INACTIVE,
      temperature: 10,
      now: new Date(),
    });

  it('1. tokensiz mijoz hech narsa eshitmaydi, tuman — faqat o‘zinikini', async () => {
    const anonymous = await listen();
    const sneaky = await listen({ districtId: districts.asaka });
    const forged = await listen({
      token: 'soxta',
      districtId: districts.asaka,
    });
    const own = await listen({ token: operator, districtId: districts.asaka });
    const region = await listen({ token: admin });
    await wait(300);

    await coldBoiler('asaka');
    await coldBoiler('baliqchi');
    for (const key of ['asaka', 'baliqchi']) {
      app.get(RealtimeGateway).emitBoilerStatus({
        boilerId: boilers[key],
        districtId: districts[key],
        lotNumber: null,
        status: 'active',
        temperature: 60,
        at: new Date().toISOString(),
      });
    }
    await wait(1_300);

    // ⚠️ Takrorsiz: har daqiqalik holat kuzatuvchisi shu kotyolga yana bitta
    // ogohlantirish ochishi mumkin — bu yerda KIM eshitgani muhim, soni emas.
    const data = (events: string[]) =>
      [
        ...new Set(events.filter((name) => /^(alert|boiler):/.test(name))),
      ].sort();
    for (const stranger of [anonymous, sneaky, forged]) {
      expect(data(stranger.events)).toEqual([]);
      // Panel shu belgi bilan tokenni yangilab, qayta ulanadi.
      expect(stranger.events).toContain('auth:expired');
    }
    expect(data(own.events)).toEqual([
      `alert:new:${boilers.baliqchi}`,
      `boiler:status:${boilers.baliqchi}`,
    ]);
    expect(data(region.events)).toHaveLength(4);
    expect(own.events).not.toContain('auth:expired');
  });

  it('2. begona tuman ogohlantirishi — 404, o‘ziniki — yopiladi, tugagani — 409', async () => {
    const alertOf = async (key: string): Promise<string> =>
      (
        await db.query<Array<{ id: string }>>(
          `SELECT id FROM alerts WHERE boiler_id = $1 AND state = 'open'`,
          [boilers[key]],
        )
      )[0].id;
    const ack = (id: string, token: string) =>
      http
        .post(`${API}/alerts/${id}/acknowledge`)
        .set(auth(token))
        .send({ note: 'Tekshirildi, usta yuborildi' });
    const foreign = await alertOf('asaka');
    const own = await alertOf('baliqchi');

    await ack(foreign, operator).expect(404);
    expect(await alertOf('asaka')).toBe(foreign);
    await ack(own, operator).expect((res) =>
      expect(res.status).toBeLessThan(300),
    );
    await ack(foreign, admin).expect((res) =>
      expect(res.status).toBeLessThan(300),
    );

    await db.query(`UPDATE alerts SET state = 'resolved' WHERE id = $1`, [own]);
    await ack(own, operator).expect(409);
  });

  it('3. xato urinishlar faqat o‘sha manzilni to‘xtatadi, login borligi bilinmaydi', async () => {
    const attacker = '203.0.113.5';
    const messages: Record<string, string[]> = {};
    // ⚠️ IP bo'yicha login limiti (10/daqiqa) — har login o'z manzilidan.
    for (const [name, ip] of [
      ['e2e.baliqchi', attacker],
      ['yoq.bunday', '203.0.113.6'],
    ]) {
      messages[name] = [];
      for (let i = 0; i < 8; i += 1) {
        const res = await login(name, 'xato-parol-1', ip).expect(401);
        messages[name].push(String(res.body.error.message).replace(/\d+/, 'N'));
      }
    }
    expect(messages['e2e.baliqchi']).toEqual(messages['yoq.bunday']);
    expect(messages['e2e.baliqchi'][7]).toContain('Juda ko‘p urinish');

    // Hujumchi to'xtatilgan, xodim esa o'z joyidan (va yangi joydan) kiradi.
    await login('e2e.baliqchi', PASSWORD, attacker).expect(401);
    await login('e2e.baliqchi', PASSWORD, '198.51.100.77').expect(200);
  });

  it('3b. ko‘p manzildan hujum: hisob himoyalanadi, tanish joydan esa kirsa bo‘ladi', async () => {
    await db.query(
      `UPDATE users SET failed_attempts = 49 WHERE login = 'e2e.baliqchi'`,
    );
    await login('e2e.baliqchi', 'xato-parol-1', '203.0.113.20').expect(401);
    const blocked = await login(
      'e2e.baliqchi',
      PASSWORD,
      '203.0.113.21',
    ).expect(401);
    expect(blocked.body.error.message).toContain('Juda ko‘p urinish');
    await login('e2e.baliqchi', PASSWORD, '198.51.100.77').expect(200);
    await login('e2e.baliqchi', PASSWORD, '203.0.113.21').expect(200);
  });

  it('3c. oson parol bilan hisob ochilmaydi, xato matni tushunarli', async () => {
    const res = await http
      .post(`${API}/users`)
      .set(auth(admin))
      .send({
        login: 'e2e.oson',
        password: 'admin12345',
        fullName: 'Oson parol',
        role: 'viewer',
      })
      .expect(400);
    expect(res.body.error.message).toContain('oson');
  });

  it('3d. demo hisob ishlab chiqarishda kirolmaydi, eski sessiyasi ham yangilanmaydi', async () => {
    await http
      .post(`${API}/users`)
      .set(auth(admin))
      .send({
        login: 'operator.demo',
        password: PASSWORD,
        fullName: 'Demo',
        role: 'viewer',
      })
      .expect(201);
    const session = await login('operator.demo', PASSWORD, '192.0.2.60');
    expect(session.status).toBe(200);

    const config = app.get(ConfigService);
    const before = config.get<string>('env');
    config.set('env', 'production');
    try {
      await login('operator.demo', PASSWORD, '192.0.2.60').expect(401);
      await http
        .post(`${API}/auth/refresh`)
        .send({ refreshToken: session.body.data.refreshToken as string })
        .expect(401);
      await login('e2e.baliqchi', PASSWORD, '198.51.100.77').expect(200);
    } finally {
      config.set('env', before);
    }
  });

  it('4. bitta refresh token bir vaqtda ikki marta yuborilsa — bittasi o‘tadi', async () => {
    const session = await login('e2e.baliqchi', PASSWORD, '198.51.100.90');
    const refreshToken = session.body.data.refreshToken as string;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http.post(`${API}/auth/refresh`).send({ refreshToken }),
      ),
    );
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(results.filter((res) => res.status === 401)).toHaveLength(4);
  });

  it('5. begona ro‘yxatni to‘ldirolmaydi: haqiqiy yangi plata baribir ko‘rinadi', async () => {
    const knock = (id: string, token: string, ip: string) =>
      http
        .post(TELEMETRY)
        .set({ 'X-Device-Id': id, 'X-Device-Token': token })
        .set('X-Forwarded-For', ip)
        .send({ device_id: id, temperature_c: 50 })
        .expect(403);
    const pendingIds = async (): Promise<string[]> =>
      (
        (await http.get(`${API}/devices/pending`).set(auth(admin)).expect(200))
          .body.data as Array<{ deviceId: string }>
      ).map((row) => row.deviceId);

    // Bitta manzildan — ko'pi bilan 30 ta.
    for (let i = 0; i < 32; i += 1) {
      await knock(`flood-${i}`, `begona-token-000000${i}`, '203.0.113.50');
    }
    expect(await pendingIds()).toHaveLength(30);

    // Ko'p manzildan to'ldirilgan ro'yxat.
    await db.query(
      `INSERT INTO pending_devices (device_id, attempts, last_seen_at, token_kind, last_ip_address)
       SELECT 'fake-' || n, 1, now() - interval '1 hour', 'personal', '10.0.0.' || n
         FROM generate_series(1, 170) n`,
    );
    expect(await pendingIds()).toHaveLength(200);

    await knock('esp32-yangi-shaxsiy', 'haqiqiy-token-0123456', '192.0.2.40');
    await knock('esp32-yangi-umumiy', SHARED_DEVICE_TOKEN, '192.0.2.41');
    const ids = await pendingIds();
    expect(ids).toHaveLength(201);
    expect(ids).toEqual(
      expect.arrayContaining(['esp32-yangi-shaxsiy', 'esp32-yangi-umumiy']),
    );
  });
});
