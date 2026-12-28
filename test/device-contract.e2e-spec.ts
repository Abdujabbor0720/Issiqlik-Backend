/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return --
 * ⚠️ supertest javob tanasi (`res.body`) — `any`: e2e test aynan HTTP
 * javobining shaklini tekshiradi.
 */
// ⚠️ BIRINCHI import: umumiy token AppModule yuklanishidan OLDIN yoqiladi.
import { SHARED_DEVICE_TOKEN } from './device-contract.env';
/**
 * QURILMA KONTRAKTI — 2026-11-23 TEKSHIRUVI (E2E).
 *
 * Spetsifikatsiya bo'limlari bo'yicha, haqiqiy HTTP orqali, alohida bazada
 * (`issiqlik_e2e`, har ishga tushishda noldan):
 *   1 — proshivka yuklash: 1.18 MB → 200/201, OTA bo'limidan katta → JSON 413;
 *   2 — haqiqiy mijoz IP (trust proxy), soxta XFF, IP to'ri va qurilma limiti;
 *   3 — xona moduli grafigi `room_readings` dan (eski kod faqat shu yerga yozgan);
 *   4 — «yangi muassasa: …» taklifi, normallashtirish, tasdiqlash;
 *   5 — panelga kiritiladigan API kalit formati;
 *   6 — qurilma kontrakti holatlari (401/403/201/422, OTA);
 *   7 — modul nomeri: har tumanda alohida, avtomatik;
 *   8 — modullar ro'yxatini Excel'ga yuklab olish;
 *   9 — «Xona harorati»: xona modulini binodagi xonaga biriktirish;
 *  10 — shaxsiy va umumiy token baravariga, qurilmada umumiyni yopish.
 *
 * ⚠️ supertest `127.0.0.1` dan ulanadi — ya'ni nginx rolida. `TRUST_PROXY=
 * loopback` bilan `X-Forwarded-For` ning ENG O'NG qiymati — nginx aniqlagan
 * haqiqiy mijoz (nginx `$proxy_add_x_forwarded_for` qo'shadi).
 *
 *   npm run test:e2e -- device-contract
 */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as ExcelJS from 'exceljs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DeviceType } from '../src/common/constants/enums';
import { Device } from '../src/database/entities/device.entity';
import { Room, RoomReading } from '../src/database/entities/room.entity';
import { DeviceKeyService } from '../src/modules/devices/device-key.service';
import { resetE2eDatabase } from './e2e-db';

const TELEMETRY = '/index.php/api/integrations/telemetry';
const OTA = '/ota/index.php';
const BASE_URL = 'https://issiqlik-api.yaxshihayot.uz';

/** Haqiqiy proshivkalar hajmi (2026-11-23): kotyol 2.1.0 va xona 1.1.0. */
const KOTYOL_210_SIZE = 1_182_432;
const XONA_110_SIZE = 1_178_720;
const OTA_PARTITION = 1_966_080;

/** ESP32 obraziga o'xshash `.bin` — aniq hajmda, `.rodata` belgilari bilan. */
function firmwareImage(
  version: string,
  module: 'kotyol' | 'xona',
  size: number,
  fill = 0x5a,
): Buffer {
  const buffer = Buffer.alloc(size, fill);
  buffer[0] = 0xe9;
  const markers = Buffer.from(
    `\0ANDIJON_FW_VERSION=${version};\0ANDIJON_FW_MODULE=${module};\0`,
    'latin1',
  );
  markers.copy(buffer, Math.floor(size / 2));
  return buffer;
}

const sha256 = (buffer: Buffer): string =>
  createHash('sha256').update(buffer).digest('hex');

describe('Qurilma kontrakti — 2026-11-23 tekshiruvi (e2e)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let keys: DeviceKeyService;
  let adminToken: string;
  const districts: Record<string, { id: string; name: string }> = {};
  const objectTypeNames: Record<string, string> = {};

  const auth = () => ({ Authorization: `Bearer ${adminToken}` });

  /** Qurilma so'rovi — har doim aniq «haqiqiy mijoz» IP'si bilan. */
  const telemetry = (
    body: Record<string, unknown>,
    headers: Record<string, string>,
    clientIp = '192.0.2.10',
  ) =>
    http
      .post(TELEMETRY)
      .set('Content-Type', 'application/json')
      .set('X-Forwarded-For', clientIp)
      .set(headers)
      .send(body);

  const deviceHeaders = (id: string, token: string, type?: string) => ({
    'X-Device-Id': id,
    'X-Device-Token': token,
    ...(type ? { 'X-Device-Type': type } : {}),
  });

  /** Panel API orqali qurilma (kalit bilan). */
  const createDevice = async (
    deviceId: string,
    token: string,
    deviceType: 'kotyol' | 'xona',
    extra: Record<string, unknown> = {},
  ): Promise<string> => {
    const res = await http
      .post('/api/v1/devices')
      .set(auth())
      .send({ deviceId, apiKey: token, deviceType, ...extra })
      .expect(201);
    return res.body.data.device.id as string;
  };

  const getDevice = async (uuid: string) =>
    (await http.get(`/api/v1/devices/${uuid}`).set(auth()).expect(200)).body
      .data;

  beforeAll(async () => {
    await resetE2eDatabase();

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    const config = app.get(ConfigService);
    configureApp(app, {
      apiPrefix: config.getOrThrow<string>('apiPrefix'),
      corsOrigins: config.getOrThrow<string[]>('corsOrigins'),
      isProd: false,
      trustProxy: config.getOrThrow<string>('trustProxy'),
    });
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    keys = app.get(DeviceKeyService);

    const login = await http
      .post('/api/v1/auth/login')
      .send({ login: 'e2e.admin', password: 'E2e-Admin-Pass-2026!' })
      .expect(200);
    adminToken = login.body.data.accessToken;

    const list = await http
      .get('/api/v1/geo/districts')
      .set(auth())
      .expect(200);
    for (const row of list.body.data as Array<{
      id: string;
      key: string;
      name: string;
    }>) {
      districts[row.key] = { id: row.id, name: row.name };
    }
    const types = await http
      .get('/api/v1/catalogs/object-types?limit=100')
      .set(auth())
      .expect(200);
    for (const row of types.body.data as Array<{
      code: string;
      name: string;
    }>) {
      objectTypeNames[row.code] = row.name;
    }
  });

  afterAll(async () => {
    await app?.close();
    rmSync(process.env.FIRMWARE_DIR as string, {
      recursive: true,
      force: true,
    });
  });

  // ═══════════════════ 1. PROSHIVKA YUKLASH (413) ═══════════════════

  describe('1 — proshivka yuklash', () => {
    it('1.18 MB kotyol .bin: inspect — 200, markedType = kotyol', async () => {
      const image = firmwareImage('2.1.0', 'kotyol', KOTYOL_210_SIZE);
      const res = await http
        .post('/api/v1/firmware/releases/inspect')
        .set(auth())
        .attach('file', image, 'kotyol-2.1.0.bin')
        .expect(200);
      expect(res.body.data).toMatchObject({
        version: '2.1.0',
        markedType: 'kotyol',
        isEsp32Image: true,
        fitsPartition: true,
        size: KOTYOL_210_SIZE,
        sha256: sha256(image),
        error: null,
      });
    });

    it('1.18 MB xona .bin: inspect — markedType = xona', async () => {
      const res = await http
        .post('/api/v1/firmware/releases/inspect')
        .set(auth())
        .attach(
          'file',
          firmwareImage('1.1.0', 'xona', XONA_110_SIZE),
          'xona-1.1.0.bin',
        )
        .expect(200);
      expect(res.body.data).toMatchObject({
        version: '1.1.0',
        markedType: 'xona',
      });
    });

    it('yuklangan 1.18 MB fayl «Relizlar» ro‘yxatida paydo bo‘ladi', async () => {
      const image = firmwareImage('2.1.0', 'kotyol', KOTYOL_210_SIZE);
      const uploaded = await http
        .post('/api/v1/firmware/releases')
        .set(auth())
        .attach('file', image, 'kotyol-2.1.0.bin')
        .expect(201);
      expect(uploaded.body.data).toMatchObject({
        version: '2.1.0',
        deviceType: 'kotyol',
        size: KOTYOL_210_SIZE,
        sha256: sha256(image),
      });

      const list = await http
        .get('/api/v1/firmware/releases')
        .set(auth())
        .expect(200);
      expect(list.body.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            version: '2.1.0',
            deviceType: 'kotyol',
            size: KOTYOL_210_SIZE,
          }),
        ]),
      );
    });

    it('OTA bo‘limidan katta fayl — JSON 413 «Fayl OTA bo‘limidan katta»', async () => {
      for (const path of [
        '/api/v1/firmware/releases',
        '/api/v1/firmware/releases/inspect',
      ]) {
        const res = await http
          .post(path)
          .set(auth())
          .attach(
            'file',
            firmwareImage('9.9.9', 'kotyol', OTA_PARTITION + 1),
            'big.bin',
          )
          .expect(413);
        expect(res.headers['content-type']).toMatch(/application\/json/);
        expect(res.body).toMatchObject({
          success: false,
          statusCode: 413,
          error: { code: 'FIRMWARE_TOO_LARGE' },
        });
        expect(res.body.error.message).toMatch(/OTA bo.limidan katta/);
        expect(res.body.error.message).toContain('1 966 080');
      }
    });

    it('aynan OTA bo‘limi hajmidagi fayl — qabul qilinadi', async () => {
      await http
        .post('/api/v1/firmware/releases/inspect')
        .set(auth())
        .attach(
          'file',
          firmwareImage('2.9.9', 'kotyol', OTA_PARTITION),
          'max.bin',
        )
        .expect(200);
    });
  });

  // ═══════════════════ 2. MIJOZ IP VA LIMITLAR ═══════════════════

  describe('2 — haqiqiy mijoz IP va qurilma limitlari', () => {
    const ID = 'esp32-c0ffee000201';
    const TOKEN = 'contract-ip-token-0123456789';
    let uuid: string;

    beforeAll(async () => {
      uuid = await createDevice(ID, TOKEN, 'kotyol', {
        districtId: districts.asaka.id,
      });
    });

    it('telemetriyadan keyin lastIpAddress — haqiqiy tashqi IP (127.0.0.1 EMAS)', async () => {
      await telemetry(
        { device_id: ID, temperature_c: 61.5, probe: 'outlet' },
        deviceHeaders(ID, TOKEN, 'kotyol'),
        '203.0.113.10',
      ).expect(201);
      expect((await getDevice(uuid)).lastIpAddress).toBe('203.0.113.10');
    });

    it('OTA tekshiruvidan keyin ham lastIpAddress — haqiqiy IP', async () => {
      await http
        .get(OTA)
        .query({ a: 'check', device_id: ID, version: '2.1.0', type: 'kotyol' })
        .set('X-Forwarded-For', '203.0.113.11')
        .set(deviceHeaders(ID, TOKEN))
        .expect(200);
      const device = await getDevice(uuid);
      expect(device.lastIpAddress).toBe('203.0.113.11');
      expect(device.lastCheckAt).toBeTruthy();
    });

    it('tashqaridan soxta X-Forwarded-For: 1.2.3.4 — saqlanMAYDI', async () => {
      // Hujumchi `1.2.3.4` yozdi; nginx haqiqiy manzilni o'ngga qo'shdi.
      await telemetry(
        { device_id: ID, temperature_c: 60.1, probe: 'outlet' },
        deviceHeaders(ID, TOKEN),
        '1.2.3.4, 203.0.113.12',
      ).expect(201);
      const device = await getDevice(uuid);
      expect(device.lastIpAddress).toBe('203.0.113.12');
      expect(device.lastIpAddress).not.toBe('1.2.3.4');
    });

    it('bitta IP ortida 500 ta turli qurilma (to‘g‘ri token, 1 tadan) — 429 YO‘Q', async () => {
      const token = 'contract-nat-token-0123456789';
      const hash = keys.hash(token);
      const ids = Array.from(
        { length: 500 },
        (_, i) => `esp32-nat${String(i).padStart(7, '0')}`,
      );
      await db.getRepository(Device).insert(
        ids.map((deviceId) => ({
          deviceId,
          apiKeyHash: hash,
          apiKeyPreview: keys.preview(token),
          deviceType: DeviceType.KOTYOL,
          isActive: true,
          allowSharedToken: false,
          tokenIssuedAt: new Date(),
        })),
      );

      const statuses: number[] = [];
      for (let i = 0; i < ids.length; i += 25) {
        const batch = ids.slice(i, i + 25);
        const results = await Promise.all(
          batch.map((deviceId) =>
            telemetry(
              {
                device_id: deviceId,
                inlet_temperature_c: 44,
                outlet_temperature_c: 58,
              },
              deviceHeaders(deviceId, token, 'kotyol'),
              '198.51.100.20',
            ),
          ),
        );
        statuses.push(...results.map((res) => res.status));
      }
      expect(statuses.filter((code) => code === 429)).toHaveLength(0);
      expect(new Set(statuses)).toEqual(new Set([201]));
    });

    it('qurilma chegarasi token tekshiruvidan KEYIN: 20 tasi 201, 21-si 429', async () => {
      const id = 'esp32-c0ffee000202';
      const token = 'contract-burst-token-0123456789';
      await createDevice(id, token, 'kotyol', {
        districtId: districts.asaka.id,
      });
      for (let i = 0; i < 20; i += 1) {
        await telemetry(
          { device_id: id, temperature_c: 55 + i / 10, probe: 'outlet' },
          deviceHeaders(id, token),
          '198.51.100.21',
        ).expect(201);
      }
      await telemetry(
        { device_id: id, temperature_c: 57, probe: 'outlet' },
        deviceHeaders(id, token),
        '198.51.100.21',
      ).expect(429);
      // ⚠️ Shu IP ortidagi BOSHQA qurilmaga ta'sir qilmaydi.
      await telemetry(
        { device_id: ID, temperature_c: 59, probe: 'outlet' },
        deviceHeaders(ID, TOKEN),
        '198.51.100.21',
      ).expect(201);
    });

    it('noto‘g‘ri token oqimi: IP chegarasi (1000) ishlaydi, boshqa IP ta‘sirlanmaydi', async () => {
      const flood = '198.51.100.30';
      let unauthorized = 0;
      for (let i = 0; i < 1000; i += 50) {
        const results = await Promise.all(
          Array.from({ length: 50 }, () =>
            telemetry(
              { device_id: ID, temperature_c: 50, probe: 'outlet' },
              deviceHeaders(ID, 'xato-token-xato-token'),
              flood,
            ),
          ),
        );
        unauthorized += results.filter((res) => res.status === 401).length;
      }
      expect(unauthorized).toBe(1000);

      const limited = await telemetry(
        { device_id: ID, temperature_c: 50, probe: 'outlet' },
        deviceHeaders(ID, 'xato-token-xato-token'),
        flood,
      ).expect(429);
      expect(limited.headers['retry-after']).toBeTruthy();
      // To'g'ri token bilan ham — shu IP to'xtatilgan (himoya to'ri).
      await telemetry(
        { device_id: ID, temperature_c: 50, probe: 'outlet' },
        deviceHeaders(ID, TOKEN),
        flood,
      ).expect(429);
      // Boshqa IP dagi qurilma ishlayveradi.
      await telemetry(
        { device_id: ID, temperature_c: 50, probe: 'outlet' },
        deviceHeaders(ID, TOKEN),
        '198.51.100.31',
      ).expect(201);
    });

    it('qurilma yo‘llarida panelning X-RateLimit sarlavhalari yo‘q', async () => {
      const res = await telemetry(
        { device_id: ID, temperature_c: 58, probe: 'outlet' },
        deviceHeaders(ID, TOKEN),
        '198.51.100.40',
      ).expect(201);
      expect(res.headers['x-ratelimit-limit']).toBeUndefined();
    });
  });

  // ═══════════════════ 3. XONA MODULI GRAFIGI ═══════════════════

  describe('3 — xona moduli grafigi', () => {
    const XONA_ID = 'esp32-0070077c641c';
    const XONA_TOKEN = 'contract-xona-token-0123456789';
    let xonaUuid: string;
    let boilerId: string;

    beforeAll(async () => {
      const boiler = await http
        .post('/api/v1/boilers')
        .set(auth())
        .send({ districtId: districts.baliqchi.id, boilerCount: 1 })
        .expect(201);
      boilerId = boiler.body.data.id;
      xonaUuid = await createDevice(XONA_ID, XONA_TOKEN, 'xona', {
        districtId: districts.baliqchi.id,
        boilerId,
      });

      /*
       * 17–19-noyabrdagi kod xona o'lchovini FAQAT `room_readings` ga yozgan
       * (siyraklashtirilgan, 10 daqiqada bitta) — `telemetry_readings` da
       * hech narsa yo'q. Aynan shu holat qayta yaratiladi.
       */
      const room = await db.getRepository(Room).save({
        boilerId,
        sensorKey: XONA_ID,
        name: 'Xona 1',
        sortOrder: 1,
        isAutoCreated: true,
        isMonitored: true,
      });
      const start = Date.parse('2026-11-18T08:00:00Z');
      await db.getRepository(RoomReading).insert(
        Array.from({ length: 12 }, (_, i) => ({
          roomId: room.id,
          temperature: 21 + i / 10,
          recordedAt: new Date(start + i * 10 * 60_000),
        })),
      );
    });

    it('18–20-noyabr raw: kamida 10 nuqta, faqat room (inlet/outlet = null)', async () => {
      const res = await http
        .get(`/api/v1/telemetry/devices/${xonaUuid}/series`)
        .query({
          bucket: 'raw',
          from: '2026-11-18T00:00:00Z',
          to: '2026-11-20T00:00:00Z',
        })
        .set(auth())
        .expect(200);
      expect(res.body.data.deviceType).toBe('xona');
      const points = res.body.data.points as Array<Record<string, unknown>>;
      expect(points.length).toBeGreaterThanOrEqual(10);
      expect(points[0]).toEqual({
        t: '2026-11-18T08:00:00.000Z',
        inlet: null,
        outlet: null,
        room: 21,
        humidity: null,
        count: 1,
      });
    });

    it('hour va day bucket — o‘sha nuqtalar agregatlanadi', async () => {
      for (const bucket of ['hour', 'day']) {
        const res = await http
          .get(`/api/v1/telemetry/devices/${xonaUuid}/series`)
          .query({
            bucket,
            from: '2026-11-18T00:00:00Z',
            to: '2026-11-20T00:00:00Z',
          })
          .set(auth())
          .expect(200);
        const points = res.body.data.points as Array<Record<string, number>>;
        expect(points.length).toBeGreaterThan(0);
        expect(points.reduce((sum, point) => sum + point.count, 0)).toBe(12);
        expect(points.every((point) => point.room !== null)).toBe(true);
      }
    });

    it('jonli telemetriya: ikki jadvaldagi bir nuqta TAKRORLANMAYDI, namlik ham bor', async () => {
      const before = new Date(Date.now() - 60_000).toISOString();
      await telemetry(
        { device_id: XONA_ID, room_temperature_c: 21.7, humidity: 46 },
        deviceHeaders(XONA_ID, XONA_TOKEN, 'xona'),
      ).expect(201);
      const res = await http
        .get(`/api/v1/telemetry/devices/${xonaUuid}/series`)
        .query({ bucket: 'raw', from: before })
        .set(auth())
        .expect(200);
      expect(res.body.data.points).toEqual([
        expect.objectContaining({
          inlet: null,
          outlet: null,
          room: 21.7,
          humidity: 46,
        }),
      ]);
    });

    it('kotyol grafigida room/humidity = null, inlet/outlet chiziqlari', async () => {
      const id = 'esp32-c0ffee000301';
      const token = 'contract-kseries-token-0123456789';
      const uuid = await createDevice(id, token, 'kotyol', {
        districtId: districts.asaka.id,
      });
      await telemetry(
        { device_id: id, inlet_temperature_c: 44.5, outlet_temperature_c: 61 },
        deviceHeaders(id, token, 'kotyol'),
      ).expect(201);
      await telemetry(
        { device_id: id, temperature_c: 43.2, probe: 'inlet' },
        deviceHeaders(id, token, 'kotyol'),
      ).expect(201);
      const res = await http
        .get(`/api/v1/telemetry/devices/${uuid}/series?bucket=raw`)
        .set(auth())
        .expect(200);
      expect(res.body.data.deviceType).toBe('kotyol');
      expect(res.body.data.points).toEqual([
        expect.objectContaining({
          inlet: 44.5,
          outlet: 61,
          room: null,
          humidity: null,
        }),
        expect.objectContaining({
          inlet: 43.2,
          outlet: null,
          room: null,
          humidity: null,
        }),
      ]);
    });
  });

  // ═══════════════════ 4. MUASSASA TAKLIFI ═══════════════════

  describe('4 — plata yuborgan muassasa nomi taklifga aylanadi', () => {
    const organizationsIn = async (districtKey: string) =>
      (
        await http
          .get(
            `/api/v1/catalogs/organizations?districtKey=${districtKey}&limit=100&includeArchived=true`,
          )
          .set(auth())
          .expect(200)
      ).body.data as Array<{ id: string; name: string }>;

    it('kotyolga ulanmagan qurilma: «yangi muassasa: MBSI (Baliqchi tumani, Maktab)»', async () => {
      const id = 'esp32-c0ffee000401';
      const token = 'contract-inst-token-0123456789';
      const uuid = await createDevice(id, token, 'xona');
      await telemetry(
        {
          device_id: id,
          district: 'baliqchi',
          object_type: 'school',
          institution_name: 'MBSI',
          room_temperature_c: 20.4,
        },
        deviceHeaders(id, token, 'xona'),
      ).expect(201);

      const row = await getDevice(uuid);
      expect(row.reported.institution).toBe('MBSI');
      expect(row.location.institution).toBeNull();
      expect(row.suggestion).toMatchObject({
        district: { key: 'baliqchi' },
        objectType: { code: 'school' },
        institution: `yangi muassasa: MBSI (${districts.baliqchi.name}, ${objectTypeNames.school})`,
        institutionMatch: { status: 'new', name: 'MBSI' },
        target: 'device',
        canConfirm: true,
      });
      expect(row.suggestion.institution).toBe(
        'yangi muassasa: MBSI (Baliqchi tumani, Maktab)',
      );

      // ⚠️ Tasdiqlanmaguncha katalogga HECH NARSA yozilmaydi.
      expect(
        (await organizationsIn('baliqchi')).some((org) => org.name === 'MBSI'),
      ).toBe(false);

      const confirmed = await http
        .post(`/api/v1/devices/${uuid}/location/confirm`)
        .set(auth())
        .send({})
        .expect(201);
      expect(confirmed.body.data.location).toMatchObject({
        district: { key: 'baliqchi' },
        objectType: { code: 'school' },
        institution: { name: 'MBSI' },
      });
      expect(confirmed.body.data.suggestion).toBeNull();
      expect(
        (await organizationsIn('baliqchi')).filter(
          (org) => org.name === 'MBSI',
        ),
      ).toHaveLength(1);
    });

    it('normallashtirish: «bo`ston  3-BOG‘CHA» katalogdagi «Bo‘ston 3-bog‘cha» ga mos — dublikat yo‘q', async () => {
      await http
        .post('/api/v1/catalogs/organizations')
        .set(auth())
        .send({ name: 'Bo‘ston 3-bog‘cha', districtKey: 'boz' })
        .expect(201);
      const before = (await organizationsIn('boz')).length;

      const id = 'esp32-c0ffee000402';
      const token = 'contract-norm-token-0123456789';
      const uuid = await createDevice(id, token, 'xona', {
        districtId: districts.boz.id,
      });
      await telemetry(
        {
          device_id: id,
          district: 'boz',
          object_type: 'kindergarten',
          institution_name: "bo`ston  3-BOG'CHA",
          room_temperature_c: 19.8,
        },
        deviceHeaders(id, token, 'xona'),
      ).expect(201);

      const row = await getDevice(uuid);
      expect(row.suggestion.institutionMatch).toMatchObject({
        status: 'existing',
        name: 'Bo‘ston 3-bog‘cha',
      });
      expect(row.suggestion.institution).toMatch(
        /^katalogdan: Bo‘ston 3-bog‘cha/,
      );

      const confirmed = await http
        .post(`/api/v1/devices/${uuid}/location/confirm`)
        .set(auth())
        .send({})
        .expect(201);
      expect(confirmed.body.data.location.institution.name).toBe(
        'Bo‘ston 3-bog‘cha',
      );
      expect((await organizationsIn('boz')).length).toBe(before);
    });

    it('kotyolga ulangan qurilma (esp32-0070077c641c holati): muassasa kotyolga yoziladi', async () => {
      const boiler = await http
        .post('/api/v1/boilers')
        .set(auth())
        .send({ districtId: districts.baliqchi.id, boilerCount: 1 })
        .expect(201);
      const id = 'esp32-c0ffee000403';
      const token = 'contract-binst-token-0123456789';
      const uuid = await createDevice(id, token, 'xona', {
        districtId: districts.baliqchi.id,
        boilerId: boiler.body.data.id,
      });
      await telemetry(
        {
          device_id: id,
          district: 'baliqchi',
          object_type: 'school',
          institution_name: 'MBSI-2',
          room_temperature_c: 21.7,
        },
        deviceHeaders(id, token, 'xona'),
      ).expect(201);

      const row = await getDevice(uuid);
      expect(row.location.institution).toBeNull();
      expect(row.suggestion).toMatchObject({
        objectType: { code: 'school' },
        institution: 'yangi muassasa: MBSI-2 (Baliqchi tumani, Maktab)',
        target: 'boiler',
        canConfirm: true,
      });

      const confirmed = await http
        .post(`/api/v1/devices/${uuid}/location/confirm`)
        .set(auth())
        .send({})
        .expect(201);
      expect(confirmed.body.data.location).toMatchObject({
        source: 'boiler',
        institution: { name: 'MBSI-2' },
        objectType: { code: 'school' },
      });
      expect(confirmed.body.data.boiler.organization.name).toBe('MBSI-2');

      // Kotyolda muassasa endi bor — qayta tasdiqlash rad etiladi.
      await http
        .post(`/api/v1/devices/${uuid}/location/confirm`)
        .set(auth())
        .send({})
        .expect(400);
    });
  });

  // ═══════════════════ 5. API KALIT FORMATI ═══════════════════

  describe('5 — API kalit formati', () => {
    it.each([
      ['qisqa', 'qisqa-kalit'],
      ['bo‘shliq', 'kalit bilan bo‘shliq 1234'],
      ['ruxsatsiz belgi', 'abcdefghijklmnop+/='],
      ['129 belgi', 'a'.repeat(129)],
    ])(
      '«Mavjud API kalit» — %s: 400 va tushunarli xabar',
      async (_label, key) => {
        const res = await http
          .post('/api/v1/devices')
          .set(auth())
          .send({
            deviceId: 'esp32-badkey000001',
            apiKey: key,
            deviceType: 'kotyol',
          })
          .expect(400);
        expect(res.body.error.message).toMatch(/16–128 belgi/);
      },
    );

    it('to‘g‘ri formatdagi kalit qabul qilinadi; almashtirilgan kalit ham shu formatda', async () => {
      const uuid = await createDevice(
        'esp32-c0ffee000501',
        'Qx7mN2pLk9vRtY4w_Z8a-Bc3',
        'kotyol',
      );
      const rotated = await http
        .post(`/api/v1/devices/${uuid}/rotate-key`)
        .set(auth())
        .expect(201);
      expect(rotated.body.data.apiKey).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
      expect(rotated.body.data.apiKey).toMatch(/^[0-9a-f]{32}$/);

      const generated = await http
        .post('/api/v1/devices')
        .set(auth())
        .send({ deviceId: 'esp32-c0ffee000502', deviceType: 'xona' })
        .expect(201);
      expect(generated.body.data.apiKey).toMatch(/^[0-9a-f]{32}$/);
    });

    it('«Yangi qurilmalar» dan ro‘yxatga olishda ham kalit formati tekshiriladi', async () => {
      const id = 'esp32-c0ffee000503';
      await telemetry(
        { device_id: id, room_temperature_c: 20 },
        deviceHeaders(id, 'pending-token-0123456789', 'xona'),
      ).expect(403);
      const pending = await http
        .get('/api/v1/devices/pending')
        .set(auth())
        .expect(200);
      const row = (pending.body.data as Array<Record<string, any>>).find(
        (item) => item.deviceId === id,
      );
      const res = await http
        .post(`/api/v1/devices/pending/${row?.id}/register`)
        .set(auth())
        .send({ apiKey: 'yaroqsiz kalit!' })
        .expect(400);
      expect(res.body.error.message).toMatch(/16–128 belgi/);
    });

    it('qurilmadan kelgan ESKI formatli token rad etilMAYDI — faqat hash solishtiriladi', async () => {
      const id = 'esp32-c0ffee000504';
      const legacy = 'eski/token+format=';
      await db.getRepository(Device).insert({
        deviceId: id,
        apiKeyHash: keys.hash(legacy),
        apiKeyPreview: keys.preview(legacy),
        deviceType: DeviceType.KOTYOL,
        isActive: true,
        allowSharedToken: false,
      });
      await telemetry(
        { device_id: id, temperature_c: 58.5, probe: 'outlet' },
        deviceHeaders(id, legacy, 'kotyol'),
      ).expect(201);
    });
  });

  // ═══════════════════ 6. QURILMA KONTRAKTI ═══════════════════

  describe('6 — qurilma kontrakti', () => {
    const K_ID = 'esp32-c0ffee000601';
    const K_TOKEN = 'contract-kotyol-token-0123456789';
    const X_ID = 'esp32-c0ffee000602';
    const X_TOKEN = 'contract-xona6-token-0123456789';
    let xUuid: string;

    beforeAll(async () => {
      await createDevice(K_ID, K_TOKEN, 'kotyol', {
        districtId: districts.asaka.id,
      });
      xUuid = await createDevice(X_ID, X_TOKEN, 'xona', {
        districtId: districts.asaka.id,
      });
    });

    it('tokensiz telemetriya — 401', async () => {
      await telemetry(
        { device_id: K_ID, temperature_c: 60 },
        { 'X-Device-Id': K_ID },
      ).expect(401);
    });

    it('begona device_id — 403, «Yangi qurilmalar» da haqiqiy IP bilan', async () => {
      const stranger = 'esp32-c0ffee0006ff';
      await telemetry(
        { device_id: stranger, room_temperature_c: 20.5 },
        deviceHeaders(stranger, 'begona-token-0123456789', 'xona'),
        '1.2.3.4, 203.0.113.60',
      ).expect(403);
      const pending = await http
        .get('/api/v1/devices/pending')
        .set(auth())
        .expect(200);
      const row = (pending.body.data as Array<Record<string, any>>).find(
        (item) => item.deviceId === stranger,
      );
      expect(row).toMatchObject({
        deviceType: 'xona',
        tokenKind: 'personal',
        lastIpAddress: '203.0.113.60',
      });
    });

    it('UMUMIY token bilan kelgan YANGI qurilma — avtomatik ro‘yxatga olinMAYDI (403 + kutish ro‘yxati)', async () => {
      const fresh = 'esp32-c0ffee0006fe';
      const devicesBefore = await db.getRepository(Device).count();
      await telemetry(
        { device_id: fresh, room_temperature_c: 20.5 },
        deviceHeaders(fresh, SHARED_DEVICE_TOKEN, 'xona'),
        '203.0.113.61',
      ).expect(403);
      expect(await db.getRepository(Device).count()).toBe(devicesBefore);
      expect(await db.getRepository(Device).existsBy({ deviceId: fresh })).toBe(
        false,
      );

      const pending = await http
        .get('/api/v1/devices/pending')
        .set(auth())
        .expect(200);
      expect(
        (pending.body.data as Array<Record<string, any>>).find(
          (item) => item.deviceId === fresh,
        ),
      ).toMatchObject({ tokenKind: 'shared', lastIpAddress: '203.0.113.61' });
    });

    it('kotyol 2.1.0 tanasi (inlet/outlet + district/object_type/institution_name, X-Device-Type: kotyol) — 201', async () => {
      const res = await telemetry(
        {
          device_id: K_ID,
          district: 'asaka',
          object_type: 'school',
          institution_name: '12-maktab',
          inlet_temperature_c: 45.12,
          outlet_temperature_c: 60.5,
        },
        {
          ...deviceHeaders(K_ID, K_TOKEN, 'kotyol'),
          'X-Firmware-Version': '2.1.0',
        },
      ).expect(201);
      expect(res.body).toMatchObject({ ok: true, probe: 'both' });
    });

    it.each(['inlet', 'outlet'])(
      'yakka datchik (temperature_c + probe: %s) — 201',
      async (probe) => {
        const res = await telemetry(
          { device_id: K_ID, temperature_c: 50.25, probe },
          deviceHeaders(K_ID, K_TOKEN, 'kotyol'),
        ).expect(201);
        expect(res.body.probe).toBe(probe);
      },
    );

    it('eski format (institution_id, X-Device-Type sarlavhasisiz) — 201', async () => {
      await telemetry(
        {
          institution_id: 'maktab-4',
          device_id: K_ID,
          inlet_temperature_c: 44,
          outlet_temperature_c: 59,
        },
        deviceHeaders(K_ID, K_TOKEN),
      ).expect(201);
    });

    it('noma‘lum maydon, noma‘lum tuman / obyekt turi kaliti — 201', async () => {
      await telemetry(
        {
          device_id: K_ID,
          district: 'toshkent-sh',
          object_type: 'zavod',
          rssi: -61,
          nested: { a: [1, 2] },
          temperature_c: 60,
          probe: 'outlet',
        },
        deviceHeaders(K_ID, K_TOKEN, 'kotyol'),
      ).expect(201);
    });

    it('humidity (0..100) — 201 va qiymat saqlanadi', async () => {
      await telemetry(
        { device_id: X_ID, room_temperature_c: 22.1, humidity: 0 },
        deviceHeaders(X_ID, X_TOKEN, 'xona'),
      ).expect(201);
      await telemetry(
        { device_id: X_ID, room_temperature_c: 22.2, humidity: 100 },
        deviceHeaders(X_ID, X_TOKEN, 'xona'),
      ).expect(201);
      expect((await getDevice(xUuid)).lastHumidity).toBe(100);
      const series = await http
        .get(`/api/v1/telemetry/devices/${xUuid}/series?bucket=raw`)
        .set(auth())
        .expect(200);
      expect(series.body.data.points.at(-1)).toMatchObject({
        room: 22.2,
        humidity: 100,
      });
    });

    it('oraliqdan tashqari harorat — 422 (kotyol -55..125, xona -40..80), chegaralar — 201', async () => {
      const k = deviceHeaders(K_ID, K_TOKEN, 'kotyol');
      for (const value of [125.01, -55.01, 126, -127]) {
        await telemetry(
          { device_id: K_ID, temperature_c: value, probe: 'outlet' },
          k,
        ).expect(422);
      }
      await telemetry(
        {
          device_id: K_ID,
          inlet_temperature_c: 40,
          outlet_temperature_c: 125.5,
        },
        k,
      ).expect(422);
      for (const value of [125, -55]) {
        await telemetry(
          { device_id: K_ID, temperature_c: value, probe: 'outlet' },
          k,
        ).expect(201);
      }

      const x = deviceHeaders(X_ID, X_TOKEN, 'xona');
      for (const value of [80.01, -40.01]) {
        await telemetry(
          { device_id: X_ID, room_temperature_c: value },
          x,
        ).expect(422);
      }
      for (const value of [80, -40]) {
        await telemetry(
          { device_id: X_ID, room_temperature_c: value },
          x,
        ).expect(201);
      }
    });

    describe('OTA', () => {
      let kotyolSize: number;
      /*
       * ⚠️ OTA uchun ALOHIDA kotyol qurilmasi: yuqoridagi testlar K_ID dan
       * daqiqada ~12 so'rov yubordi, OTA esa yana ~10 ta — qurilma chegarasi
       * (20/daqiqa) testning o'zini 429 ga urardi.
       */
      const O_ID = 'esp32-c0ffee000603';
      const O_TOKEN = 'contract-ota-token-0123456789';

      beforeAll(async () => {
        await createDevice(O_ID, O_TOKEN, 'kotyol', {
          districtId: districts.asaka.id,
        });
        // 1-bo'limda yuklangan kotyol 2.1.0 (1.18 MB) + xona 1.1.1.
        const xona = await http
          .post('/api/v1/firmware/releases')
          .set(auth())
          .attach(
            'file',
            firmwareImage('1.1.1', 'xona', XONA_110_SIZE, 0x33),
            'xona-1.1.1.bin',
          )
          .expect(201);
        const releases = (
          await http.get('/api/v1/firmware/releases').set(auth()).expect(200)
        ).body.data as Array<Record<string, any>>;
        const kotyol = releases.find(
          (item) => item.deviceType === 'kotyol' && item.version === '2.1.0',
        );
        kotyolSize = kotyol?.size as number;
        for (const releaseId of [kotyol?.id, xona.body.data.id]) {
          await http
            .post('/api/v1/firmware/rollouts')
            .set(auth())
            .send({ releaseId, targetType: 'all', maxDevices: 1000 })
            .expect(201);
        }
      });

      const check = (
        id: string,
        token: string,
        version: string,
        type?: string,
      ) =>
        http
          .get(OTA)
          .query({
            a: 'check',
            device_id: id,
            version,
            ...(type ? { type } : {}),
          })
          .set('X-Forwarded-For', '192.0.2.60')
          .set(deviceHeaders(id, token))
          .expect(200);

      it('xona qurilmaga kotyol relizi taklif qilinmaydi (aksincha ham)', async () => {
        const xona = JSON.parse(
          (await check(X_ID, X_TOKEN, '1.1.0', 'xona')).text,
        );
        expect(xona).toMatchObject({ update: true, version: '1.1.1' });

        const kotyol = JSON.parse(
          (await check(O_ID, O_TOKEN, '2.0.0', 'kotyol')).text,
        );
        expect(kotyol).toMatchObject({
          update: true,
          version: '2.1.0',
          size: kotyolSize,
        });

        // Xona moduli kotyol versiyasini to'g'ridan-to'g'ri so'rasa ham — 404.
        await http
          .get(OTA)
          .query({ a: 'download', v: '2.1.0' })
          .set('X-Forwarded-For', '192.0.2.60')
          .set(deviceHeaders(X_ID, X_TOKEN))
          .expect(404);
      });

      it('javob: \\uXXXX va \\/ yo‘q, url https://issiqlik-api…/ bilan, @ siz, sha256 — 64 hex', async () => {
        for (const res of [
          await check(X_ID, X_TOKEN, '1.1.0', 'xona'),
          await check(O_ID, O_TOKEN, '2.0.0', 'kotyol'),
        ]) {
          expect(res.text).not.toMatch(/\\u[0-9a-fA-F]{4}/);
          expect(res.text).not.toContain('\\/');
          const body = JSON.parse(res.text) as Record<string, unknown>;
          expect(String(body.url).startsWith(`${BASE_URL}/`)).toBe(true);
          expect(String(body.url)).not.toContain('@');
          expect(String(body.sha256)).toMatch(/^[0-9a-f]{64}$/);
        }
      });

      it('yuklab berish (1.18 MB): 200, Content-Length = size, chunked/gzip yo‘q, SHA-256 mos', async () => {
        const offer = JSON.parse(
          (await check(O_ID, O_TOKEN, '2.0.0', 'kotyol')).text,
        ) as { url: string; size: number; sha256: string };
        const res = await http
          .get(offer.url.replace(BASE_URL, ''))
          .set('X-Forwarded-For', '192.0.2.60')
          .set({ ...deviceHeaders(O_ID, O_TOKEN), 'Accept-Encoding': 'gzip' })
          .buffer(true)
          .parse((stream, done) => {
            const chunks: Buffer[] = [];
            stream.on('data', (chunk: Buffer) => chunks.push(chunk));
            stream.on('end', () => done(null, Buffer.concat(chunks)));
          })
          .expect(200);
        expect(res.redirects).toEqual([]);
        expect(res.headers['content-type']).toBe('application/octet-stream');
        expect(Number(res.headers['content-length'])).toBe(offer.size);
        expect(res.headers['transfer-encoding']).toBeUndefined();
        expect(res.headers['content-encoding'] ?? 'identity').toBe('identity');
        const body = res.body as Buffer;
        expect(body.length).toBe(offer.size);
        expect(sha256(body)).toBe(offer.sha256);
      });

      it('OTA hisoboti — 2xx; rolled_back darhol bloklaydi', async () => {
        await http
          .post(`${OTA}?a=report`)
          .set('X-Forwarded-For', '192.0.2.60')
          .set(deviceHeaders(X_ID, X_TOKEN))
          .send({
            device_id: X_ID,
            version: '1.1.0',
            status: 'rolled_back',
            target: '1.1.1',
          })
          .expect(200);
        expect(
          JSON.parse((await check(X_ID, X_TOKEN, '1.1.0', 'xona')).text),
        ).toEqual({ update: false });
      });

      it('ketma-ket 3 ta failed — versiya bloklanadi; notanish holat ham 2xx', async () => {
        const report = (status: string) =>
          http
            .post(`${OTA}?a=report`)
            .set('X-Forwarded-For', '192.0.2.60')
            .set(deviceHeaders(O_ID, O_TOKEN))
            .send({
              device_id: O_ID,
              version: '2.0.0',
              status,
              target: '2.1.0',
            })
            .expect(200);
        await report('nimadir');
        await report('failed');
        await report('failed');
        expect(
          JSON.parse((await check(O_ID, O_TOKEN, '2.0.0', 'kotyol')).text),
        ).toMatchObject({ update: true });
        await report('failed');
        expect(
          JSON.parse((await check(O_ID, O_TOKEN, '2.0.0', 'kotyol')).text),
        ).toEqual({ update: false });
      });
    });
  });

  // ═══════════════════ 7. MODUL NOMERI ═══════════════════

  describe('7 — modul nomeri har tumanda alohida, avtomatik', () => {
    const TOKEN = 'nomer-test-token-0123456789abcdef';
    let a: string;
    let b: string;

    const numberOf = async (uuid: string): Promise<number | null> =>
      (await getDevice(uuid)).seqNo as number | null;

    /** Tumanda oxirgi berilgan nomer (oldingi bo'limlar ham modul qo'shgan). */
    const lastIn = async (districtId: string): Promise<number> => {
      const rows: Array<{ n: number }> = await db.query(
        'SELECT device_seq AS n FROM districts WHERE id = $1',
        [districtId],
      );
      return rows[0].n;
    };

    const create = (deviceId: string, districtId?: string) =>
      createDevice(
        deviceId,
        TOKEN,
        'xona',
        districtId ? { districtId } : undefined,
      );

    const patch = (uuid: string, body: Record<string, unknown>) =>
      http.patch(`/api/v1/devices/${uuid}`).set(auth()).send(body).expect(200);

    const createBoiler = async (districtId: string): Promise<string> => {
      const rows: Array<{ id: string }> = await db.query(
        'INSERT INTO boilers (district_id) VALUES ($1) RETURNING id',
        [districtId],
      );
      return rows[0].id;
    };

    beforeAll(async () => {
      // Hali birorta modul yo'q ikki tuman — nomer aynan 1 dan boshlansin.
      const rows: Array<{ id: string }> = await db.query(
        'SELECT id FROM districts WHERE device_seq = 0 ORDER BY key LIMIT 2',
      );
      expect(rows).toHaveLength(2);
      [a, b] = rows.map((row) => row.id);
    });

    it('ikki tumanda ham 1 dan boshlanadi va bir-biriga ta‘sir qilmaydi', async () => {
      const a1 = await create('nomer-a1', a);
      const a2 = await create('nomer-a2', a);
      const b1 = await create('nomer-b1', b);
      const a3 = await create('nomer-a3', a);
      expect(await Promise.all([a1, a2, a3].map(numberOf))).toEqual([1, 2, 3]);
      expect(await numberOf(b1)).toBe(1);

      const list = await http
        .get('/api/v1/devices')
        .query({ districtId: a, limit: 100 })
        .set(auth())
        .expect(200);
      expect(
        (list.body.data as Array<{ deviceId: string; seqNo: number }>)
          .map((row) => [row.seqNo, row.deviceId])
          .sort(),
      ).toEqual([
        [1, 'nomer-a1'],
        [2, 'nomer-a2'],
        [3, 'nomer-a3'],
      ]);
      expect(list.body.data[0]).not.toHaveProperty('seqDistrictId');
    });

    it('bir vaqtda qo‘shilgan 10 ta modul — takrorsiz va bo‘shliqsiz', async () => {
      const from = await lastIn(b);
      const ids = await Promise.all(
        Array.from({ length: 10 }, (_, i) => create(`nomer-parallel-${i}`, b)),
      );
      const numbers = (await Promise.all(ids.map(numberOf))) as number[];
      expect(numbers.sort((x, y) => x - y)).toEqual(
        Array.from({ length: 10 }, (_, i) => from + 1 + i),
      );
    });

    it('band identifikator (409) nomerni behuda sarflamaydi', async () => {
      const from = await lastIn(a);
      await http
        .post('/api/v1/devices')
        .set(auth())
        .send({ deviceId: 'nomer-a1', apiKey: TOKEN, districtId: a })
        .expect(409);
      expect(await lastIn(a)).toBe(from);
    });

    it('tumansiz modulda nomer yo‘q, tuman belgilangach navbatdagisi beriladi', async () => {
      const uuid = await create('nomer-tumansiz');
      expect(await numberOf(uuid)).toBeNull();
      const next = (await lastIn(a)) + 1;
      await patch(uuid, { districtId: a });
      expect(await numberOf(uuid)).toBe(next);
    });

    it('boshqa tumanga o‘tsa — yangi tumandagi nomer; oddiy tahrir nomerni o‘zgartirmaydi', async () => {
      const uuid = await create('nomer-kochadi', a);
      const own = await numberOf(uuid);
      await patch(uuid, { name: 'Yangi nom' });
      expect(await numberOf(uuid)).toBe(own);
      const next = (await lastIn(b)) + 1;
      await patch(uuid, { districtId: b });
      expect(await numberOf(uuid)).toBe(next);
    });

    it('tuman kotyoldan olinadi; ajratilsa nomer qoladi; kotyol ko‘chsa — yangisi', async () => {
      const boiler = await createBoiler(a);
      const next = (await lastIn(a)) + 1;
      const uuid = await createDevice('nomer-kotyolli', TOKEN, 'kotyol', {
        boilerId: boiler,
      });
      expect(await numberOf(uuid)).toBe(next);

      await patch(uuid, { boilerId: null });
      expect(await numberOf(uuid)).toBe(next);
      await patch(uuid, { boilerId: boiler });
      expect(await numberOf(uuid)).toBe(next);

      const nextB = (await lastIn(b)) + 1;
      await db.query('UPDATE boilers SET district_id = $2 WHERE id = $1', [
        boiler,
        b,
      ]);
      expect(await numberOf(uuid)).toBe(nextB);
    });

    it('telemetriya nomerni ham, hisoblagichni ham o‘zgartirmaydi', async () => {
      const uuid = await create('nomer-signal', a);
      const n = await numberOf(uuid);
      await telemetry(
        { device_id: 'nomer-signal', room_temperature_c: 21.5 },
        deviceHeaders('nomer-signal', TOKEN, 'xona'),
      ).expect(201);
      expect(await numberOf(uuid)).toBe(n);
      expect(await lastIn(a)).toBe(n);
    });

    it('«ID001», «00001» va «№1» qidiruvi — tuman filtri bilan aynan o‘sha modul', async () => {
      const find = async (search: string, districtId: string) =>
        (
          (
            await http
              .get('/api/v1/devices')
              .query({ search, districtId, limit: 100 })
              .set(auth())
              .expect(200)
          ).body.data as Array<{ deviceId: string }>
        ).map((row) => row.deviceId);

      for (const search of ['ID001', 'id1', '00001', '№1']) {
        expect(await find(search, a)).toEqual(['nomer-a1']);
        expect(await find(search, b)).toEqual(['nomer-b1']);
      }
    });

    it('o‘chirilgan modul nomeri boshqasiga berilmaydi', async () => {
      const removed = await create('nomer-ochadi', a);
      const n = (await numberOf(removed)) as number;
      await http.delete(`/api/v1/devices/${removed}`).set(auth()).expect(204);
      expect(await numberOf(await create('nomer-keyingi', a))).toBe(n + 1);
    });

    it('nomerni qo‘lda berib bo‘lmaydi — 400', async () => {
      await http
        .post('/api/v1/devices')
        .set(auth())
        .send({ deviceId: 'nomer-qolda', apiKey: TOKEN, seqNo: 7 })
        .expect(400);
    });
  });

  // ═══════════════════ 8. EXCEL ═══════════════════

  describe('8 — modullarni Excel’ga yuklab olish', () => {
    type Row = Record<string, unknown>;

    const download = (query: Record<string, unknown>, token = adminToken) =>
      http
        .get('/api/v1/devices/export')
        .query(query)
        .set({ Authorization: `Bearer ${token}` })
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        });

    /** Fayl HAQIQATAN o'qib tekshiriladi: sarlavha → qiymat. */
    const read = async (body: Buffer): Promise<Row[]> => {
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(body as unknown as ExcelJS.Buffer);
      const sheet = book.getWorksheet('ESP32 modullari')!;
      const heads = (sheet.getRow(1).values as string[]).slice(1);
      const rows: Row[] = [];
      sheet.eachRow((row, n) => {
        if (n === 1) return;
        rows.push(
          Object.fromEntries(
            heads.map((head, i) => [head, row.getCell(i + 1).value]),
          ),
        );
      });
      return rows;
    };

    const listAll = async (query: Record<string, unknown>) => {
      const res = await http
        .get('/api/v1/devices')
        .query({ ...query, limit: 200 })
        .set(auth())
        .expect(200);
      return res.body as {
        data: Array<{ deviceId: string; seqNo: number | null }>;
        meta: { total: number };
      };
    };

    const createUser = async (
      login: string,
      role: string,
      districtId?: string,
    ): Promise<string> => {
      const password = 'E2e-Export-Pass-2026!';
      await http
        .post('/api/v1/users')
        .set(auth())
        .send({ login, password, fullName: login, role, districtId })
        .expect(201);
      const res = await http
        .post('/api/v1/auth/login')
        .send({ login, password })
        .expect(200);
      return res.body.data.accessToken as string;
    };

    it('.xlsx keladi: HAMMA modul — sahifalash ham, 200 lik chegara ham cheklamaydi', async () => {
      const all: Array<{ device_id: string }> = await db.query(
        'SELECT device_id FROM devices',
      );
      expect(all.length).toBeGreaterThan(200);
      expect((await listAll({})).meta.total).toBe(all.length);

      const res = await download({ page: 2, limit: 5 }).expect(200);
      expect(res.headers['content-type']).toContain('spreadsheetml.sheet');
      expect(res.headers['content-disposition']).toMatch(
        /filename="esp32-modullari-\d{4}-\d{2}-\d{2}\.xlsx"/,
      );
      const rows = await read(res.body as Buffer);
      expect(rows.map((row) => row['Qurilma identifikatori']).sort()).toEqual(
        all.map((row) => row.device_id).sort(),
      );
      expect(rows.map((row) => row['T/r'])).toEqual(rows.map((_, i) => i + 1));
    });

    it('tuman filtri: nomer ID001 dan o‘sish tartibida, son bo‘lib yoziladi', async () => {
      const [{ id, name }] = await db.query<
        Array<{ id: string; name: string }>
      >(
        `SELECT d.id, d.name FROM districts d JOIN devices x ON x.seq_district_id = d.id
          WHERE x.device_id = 'nomer-a1'`,
      );
      const list = await listAll({ districtId: id });
      const body = (await download({ districtId: id }).expect(200))
        .body as Buffer;
      const rows = await read(body);
      expect(rows.map((row) => row['ID raqam'])).toEqual(
        list.data.map((row) => row.seqNo).sort((x, y) => x! - y!),
      );
      expect(rows[0]).toMatchObject({
        'ID raqam': 1,
        'Qurilma identifikatori': 'nomer-a1',
        'Tuman / shahar': name,
        Turi: 'Xona moduli',
        Aloqa: 'Oflayn',
        'Oxirgi telemetriya': '—',
      });
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(body as unknown as ExcelJS.Buffer);
      expect(book.worksheets[0].getCell('B2').numFmt).toBe('"ID"000');
    });

    it('qidiruv va tur filtri ro‘yxatdagidek ishlaydi; topilmasa — faqat sarlavha', async () => {
      const found = await read(
        (await download({ search: 'nomer-signal' }).expect(200)).body as Buffer,
      );
      expect(found.map((row) => row['Qurilma identifikatori'])).toEqual([
        'nomer-signal',
      ]);
      expect(found[0]['Oxirgi telemetriya']).toMatch(
        /^\d{1,2}-[a-z]+, \d{4} \d{2}:\d{2}$/,
      );
      const kotyol = await listAll({ deviceType: 'kotyol' });
      expect(
        await read(
          (await download({ deviceType: 'kotyol' }).expect(200)).body as Buffer,
        ),
      ).toHaveLength(kotyol.meta.total);
      expect(
        await read(
          (await download({ search: 'bunday-modul-yoq' }).expect(200))
            .body as Buffer,
        ),
      ).toEqual([]);
    });

    it('fayl ichida API kalit va IP manzil yo‘q', async () => {
      const rows = await read((await download({}).expect(200)).body as Buffer);
      const heads = Object.keys(rows[0]).join('|');
      expect(heads).not.toMatch(/kalit|token|IP/i);
      const previews: Array<{ p: string }> = await db.query(
        'SELECT DISTINCT api_key_preview AS p FROM devices WHERE length(api_key_preview) > 5',
      );
      const text = JSON.stringify(rows);
      for (const { p } of previews) expect(text).not.toContain(p);
    });

    it('tuman mas‘uli faqat o‘z tumanini yuklab oladi (begona filtr — bo‘sh)', async () => {
      const [own, other]: Array<{ id: string; name: string }> = await db.query(
        `SELECT d.id, d.name FROM districts d JOIN devices x ON x.seq_district_id = d.id
          WHERE x.device_id IN ('nomer-a1', 'nomer-b1') ORDER BY x.device_id`,
      );
      const token = await createUser('excel.masul', 'operator', own.id);
      const rows = await read(
        (await download({}, token).expect(200)).body as Buffer,
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(String(row['Tuman / shahar'])).toContain(own.name);
      }
      expect(
        await read(
          (await download({ districtId: other.id }, token).expect(200))
            .body as Buffer,
        ),
      ).toEqual([]);
    });

    it('ruxsatsiz: kuzatuvchi — 403, tokensiz — 401', async () => {
      const token = await createUser('excel.kuzatuvchi', 'viewer');
      await download({}, token).expect(403);
      await http.get('/api/v1/devices/export').expect(401);
    });
  });

  // ═══════════════════ 9. XONA HARORATI ═══════════════════

  describe('9 — «Xona harorati»: modulni xonaga biriktirish', () => {
    const TOKEN = 'xona-bind-token-0123456789abcdef';
    interface Row {
      key: string;
      state: string;
      roomId: string | null;
      name: string | null;
      temperature: number | null;
      humidity: number | null;
      condition: string | null;
      isAutoCreated: boolean;
      canTakeModule: boolean;
      boiler: { id: string } | null;
      district: { id: string } | null;
      institution: string | null;
      module: { id: string; deviceId: string; seqNo: number | null } | null;
    }
    type Meta = { total: number; counts: Record<string, number> };
    let a: { id: string; key: string };
    let b: { id: string; key: string };
    let school: string;
    let clinic: string;
    let other: string;

    const boilerIn = async (
      district: { id: string; key: string },
      name: string,
    ): Promise<string> => {
      const [org]: Array<{ id: string }> = await db.query(
        'INSERT INTO organizations (name, district_key) VALUES ($1, $2) RETURNING id',
        [name, district.key],
      );
      const [boiler]: Array<{ id: string }> = await db.query(
        `INSERT INTO boilers (district_id, organization_id) VALUES ($1, $2) RETURNING id`,
        [district.id, org.id],
      );
      return boiler.id;
    };

    const list = async (
      query: Record<string, unknown> = {},
      token = adminToken,
    ): Promise<{ rows: Row[]; meta: Meta }> => {
      const res = await http
        .get('/api/v1/rooms')
        .query({ limit: 200, ...query })
        .set({ Authorization: `Bearer ${token}` })
        .expect(200);
      return { rows: res.body.data as Row[], meta: res.body.meta as Meta };
    };

    const bind = (
      uuid: string,
      body: Record<string, unknown>,
      token = adminToken,
    ) =>
      http
        .post(`/api/v1/rooms/modules/${uuid}/bind`)
        .set({ Authorization: `Bearer ${token}` })
        .send(body);

    const detach = (uuid: string) =>
      http.post(`/api/v1/rooms/modules/${uuid}/detach`).set(auth());

    const signal = (id: string, temperature: number, humidity?: number) =>
      telemetry(
        {
          device_id: id,
          room_temperature_c: temperature,
          ...(humidity === undefined ? {} : { humidity }),
        },
        deviceHeaders(id, TOKEN, 'xona'),
      ).expect(201);

    const roomsOf = (
      boilerId: string,
    ): Promise<Array<{ id: string; name: string; sensor_key: string }>> =>
      db.query(
        'SELECT id, name, sensor_key FROM rooms WHERE boiler_id = $1 ORDER BY sort_order',
        [boilerId],
      );

    const userToken = async (
      login: string,
      role: string,
      districtId?: string,
    ): Promise<string> => {
      const password = 'Xona-Bind-2026!';
      await http
        .post('/api/v1/users')
        .set(auth())
        .send({
          login,
          password,
          fullName: login,
          role,
          ...(districtId ? { districtId } : {}),
        })
        .expect(201);
      const res = await http
        .post('/api/v1/auth/login')
        .send({ login, password })
        .expect(200);
      return res.body.data.accessToken as string;
    };

    beforeAll(async () => {
      [a, b] = await db.query<Array<{ id: string; key: string }>>(
        'SELECT id, key FROM districts ORDER BY key DESC LIMIT 2',
      );
      school = await boilerIn(a, 'Biriktirish maktabi');
      clinic = await boilerIn(a, 'Biriktirish shifoxonasi');
      other = await boilerIn(b, 'Begona tuman bog‘chasi');
    });

    it('yangi xona moduli ro‘yxatda «biriktirilmagan» bo‘lib, tepada turadi', async () => {
      const uuid = await createDevice('Xona-Bind-1', TOKEN, 'xona', {
        districtId: a.id,
      });
      await signal('Xona-Bind-1', 22.4, 41);
      const { rows, meta } = await list({ districtId: a.id });
      expect(rows[0]).toMatchObject({
        key: uuid,
        state: 'unbound',
        roomId: null,
        name: null,
        boiler: null,
        temperature: 22.4,
        humidity: 41,
        module: { id: uuid, deviceId: 'Xona-Bind-1' },
      });
      expect(rows[0].module?.seqNo).toEqual(expect.any(Number));
      expect(meta.counts.unbound).toBe(
        rows.filter((row) => row.state === 'unbound').length,
      );
      expect(meta.total).toBe(rows.length);
    });

    it('biriktirilganda xona darhol shu nom bilan yaratiladi, signal AYNI xonaga tushadi', async () => {
      const [row] = (await list({ search: 'Xona-Bind-1' })).rows;
      const uuid = row.module!.id;
      const res = await bind(uuid, {
        boilerId: school,
        roomName: '  5-sinf  ',
        note: '2-qavat',
      }).expect(200);
      expect(res.body.data).toMatchObject({
        state: 'stale',
        name: '5-sinf',
        isAutoCreated: false,
        institution: 'Biriktirish maktabi',
        boiler: { id: school },
        temperature: null,
      });

      await signal('Xona-Bind-1', 12.1);
      const rooms = await roomsOf(school);
      expect(rooms).toHaveLength(1);
      expect(rooms[0]).toMatchObject({
        name: '5-sinf',
        sensor_key: 'xona-bind-1',
      });
      const after = (await list({ search: 'Xona-Bind-1' })).rows;
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        state: 'cold',
        condition: 'cold',
        temperature: 12.1,
      });
      expect((await getDevice(uuid)).boilerId).toBe(school);
    });

    it('holat filtri, soni va qidiruv (xona nomi, muassasa, ID raqam) mos', async () => {
      const all = await list({ districtId: a.id });
      const cold = await list({ districtId: a.id, state: 'cold' });
      expect(cold.rows.every((row) => row.state === 'cold')).toBe(true);
      expect(cold.meta.total).toBe(all.meta.counts.cold);
      expect(cold.meta.counts).toEqual(all.meta.counts);

      const seqNo = cold.rows[0].module!.seqNo!;
      for (const search of [
        '5-sinf',
        'biriktirish mak',
        `ID${String(seqNo).padStart(3, '0')}`,
      ]) {
        const found = await list({ districtId: a.id, search, state: 'cold' });
        expect(found.rows.map((row) => row.module?.deviceId)).toEqual([
          'Xona-Bind-1',
        ]);
      }

      const whole = await list();
      const paged = await list({ limit: 1, page: 2 });
      expect(paged.meta.total).toBe(whole.rows.length);
      expect(paged.rows.map((row) => row.key)).toEqual([whole.rows[1].key]);
    });

    it('bir binoda bir xil xona nomi — 409, hech narsa yozilmaydi', async () => {
      const uuid = await createDevice('xona-bind-2', TOKEN, 'xona', {
        districtId: a.id,
      });
      const res = await bind(uuid, {
        boilerId: school,
        roomName: '5-SINF',
      }).expect(409);
      expect(JSON.stringify(res.body)).toMatch(
        /«5-sinf» nomli xona bor.*Xona-Bind-1/,
      );
      expect((await getDevice(uuid)).boilerId).toBeNull();
      expect(await roomsOf(school)).toHaveLength(1);
    });

    it('ikki kishi bir vaqtda bir xil nom bilan biriktirsa — faqat bittasi o‘tadi', async () => {
      const ids = await Promise.all(
        [1, 2, 3].map((i) =>
          createDevice(`xona-poyga-${i}`, TOKEN, 'xona', { districtId: a.id }),
        ),
      );
      const codes = (
        await Promise.all(
          ids.map((id) => bind(id, { boilerId: clinic, roomName: 'Palata' })),
        )
      ).map((res) => res.status);
      expect(codes.sort()).toEqual([200, 409, 409]);
      expect(await roomsOf(clinic)).toHaveLength(1);
    });

    it('nomini o‘zgartirish va boshqa binoga ko‘chirish: tarixli xona qoladi, bo‘shi o‘chadi', async () => {
      const [row] = (await list({ search: 'Xona-Bind-1' })).rows;
      const uuid = row.module!.id;
      const renamed = await bind(uuid, {
        boilerId: school,
        roomName: '6-sinf',
      }).expect(200);
      expect(renamed.body.data).toMatchObject({
        name: '6-sinf',
        note: '2-qavat',
        roomId: row.roomId,
        temperature: 12.1,
      });

      const open = () =>
        db.query<Array<{ n: number }>>(
          `SELECT COUNT(*)::int AS n FROM alerts WHERE room_id = $1 AND state = 'open'`,
          [row.roomId],
        );
      expect((await open())[0].n).toBe(1);
      await bind(uuid, { boilerId: clinic, roomName: 'Qabulxona' }).expect(200);
      // O'lchovi bor xona tarixi bilan qoladi, ogohlantirishi yopiladi.
      expect((await roomsOf(school)).map((room) => room.name)).toEqual([
        '6-sinf',
      ]);
      expect((await open())[0].n).toBe(0);

      // Hali o'lchov kelmagan xona — bo'sh o'rin: qaytib ko'chganda o'chadi.
      await bind(uuid, { boilerId: school, roomName: '6-sinf' }).expect(200);
      expect((await roomsOf(clinic)).map((room) => room.name)).toEqual([
        'Palata',
      ]);
      expect((await roomsOf(school)).map((room) => room.id)).toEqual([
        row.roomId,
      ]);
    });

    it('boshqa tumandagi binoga biriktirilsa — tumani va ID raqami o‘sha tumanniki', async () => {
      const uuid = await createDevice('xona-kochadi', TOKEN, 'xona', {
        districtId: a.id,
      });
      const res = await bind(uuid, { boilerId: other, roomName: 'Oshxona' });
      expect(res.status).toBe(200);
      const [{ n }]: Array<{ n: number }> = await db.query(
        'SELECT device_seq AS n FROM districts WHERE id = $1',
        [b.id],
      );
      expect(res.body.data).toMatchObject({
        district: { id: b.id },
        module: { seqNo: n },
      });
      expect((await getDevice(uuid)).districtId).toBe(b.id);
    });

    it('ajratish: modul «biriktirilmagan»ga qaytadi, ID raqami o‘zgarmaydi', async () => {
      const [row] = (await list({ search: 'Xona-Bind-1' })).rows;
      const uuid = row.module!.id;
      const res = await detach(uuid).expect(200);
      expect(res.body.data).toMatchObject({
        state: 'unbound',
        roomId: null,
        module: { seqNo: row.module!.seqNo },
      });
      const left = (await list({ search: '6-sinf' })).rows;
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({ roomId: row.roomId, module: null });
      await detach(uuid).expect(400);
    });

    it('kuygan modul o‘rniga yangisi: modulsiz xona tarixi bilan yangi modulga o‘tadi', async () => {
      const [before] = (await list({ search: '6-sinf' })).rows;
      // Ajratilgan zahoti: oxirgi o'lchov hali yangi, lekin xona bo'sh.
      expect(before).toMatchObject({ module: null, canTakeModule: true });
      const uuid = await createDevice('xona-almashdi', TOKEN, 'xona', {
        districtId: a.id,
      });
      const res = await bind(uuid, { boilerId: school, roomName: '6-Sinf' });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        roomId: before.roomId,
        name: '6-Sinf',
        temperature: 12.1,
        module: { deviceId: 'xona-almashdi' },
      });
      await signal('xona-almashdi', 25.5);
      expect(await roomsOf(school)).toHaveLength(1);
      expect((await list({ search: '6-Sinf' })).rows[0]).toMatchObject({
        state: 'normal',
        temperature: 25.5,
      });
      // Grafik tarixi (siyraklashtirilgan) eski modul davridan boshlanadi.
      const [first]: Array<{ temperature: string }> = await db.query(
        'SELECT temperature FROM room_readings WHERE room_id = $1 ORDER BY recorded_at LIMIT 1',
        [before.roomId],
      );
      expect(Number(first.temperature)).toBe(12.1);
    });

    it('kotyol modulining ishlab turgan datchigi xonasi tortib olinmaydi', async () => {
      await db.query(
        `INSERT INTO rooms (boiler_id, sensor_key, name, last_temperature, last_reading_at)
         VALUES ($1, 'zal-datchik', 'Sport zali', 19, now())`,
        [school],
      );
      const uuid = await createDevice('xona-zal', TOKEN, 'xona', {
        districtId: a.id,
      });
      const body = { boilerId: school, roomName: 'Sport zali' };
      const canTake = async () =>
        (await list({ search: 'Sport zali' })).rows[0].canTakeModule;
      expect(await canTake()).toBe(false);
      await bind(uuid, body).expect(409);
      await db.query(
        `UPDATE rooms SET last_reading_at = now() - interval '3 days' WHERE sensor_key = 'zal-datchik'`,
      );
      expect(await canTake()).toBe(true);
      await bind(uuid, body).expect(200);
    });

    it('kotyol moduli, arxivlangan bino, bo‘sh nom — rad etiladi', async () => {
      const kotyol = await createDevice('xona-kotyol', TOKEN, 'kotyol', {
        districtId: a.id,
      });
      await bind(kotyol, { boilerId: school, roomName: '1-sinf' }).expect(400);
      const [row] = (await list({ search: 'Xona-Bind-1', state: 'unbound' }))
        .rows;
      const uuid = row.module!.id;
      await bind(uuid, { boilerId: school, roomName: '   ' }).expect(400);
      await bind(uuid, { boilerId: 'x', roomName: '1-sinf' }).expect(400);
      const closed = await boilerIn(a, 'Yopilgan maktab');
      await db.query('UPDATE boilers SET is_archived = true WHERE id = $1', [
        closed,
      ]);
      await bind(uuid, { boilerId: closed, roomName: '1-sinf' }).expect(400);
      expect(await roomsOf(closed)).toHaveLength(0);
    });

    it('binosi arxivlangan modul ro‘yxatda yo‘qolib qolmaydi — qayta biriktiriladi', async () => {
      const temporary = await boilerIn(a, 'Ko‘chirilgan maktab');
      const uuid = await createDevice('xona-arxiv', TOKEN, 'xona', {
        districtId: a.id,
      });
      await bind(uuid, { boilerId: temporary, roomName: 'Zal' }).expect(200);
      await db.query('UPDATE boilers SET is_archived = true WHERE id = $1', [
        temporary,
      ]);
      const [row] = (await list({ search: 'xona-arxiv' })).rows;
      expect(row).toMatchObject({ state: 'unbound', boiler: null });
      await bind(uuid, { boilerId: school, roomName: 'Zal' }).expect(200);
    });

    it('tuman mas‘uli faqat o‘z tumanini ko‘radi va biriktiradi; kuzatuvchi — faqat ko‘radi', async () => {
      const operator = await userToken('xona.masul', 'operator', a.id);
      const { rows } = await list({}, operator);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.district?.id).toBe(a.id);
      expect((await list({ districtId: b.id }, operator)).rows).toEqual([]);

      const [own] = (await list({ search: 'Xona-Bind-1', state: 'unbound' }))
        .rows;
      const [foreign] = (await list({ search: 'xona-kochadi' })).rows;
      const body = { boilerId: school, roomName: 'Direktor xonasi' };
      await bind(foreign.module!.id, body, operator).expect(404);
      await bind(
        own.module!.id,
        { boilerId: other, roomName: 'Begona' },
        operator,
      ).expect(403);
      await bind(own.module!.id, body, operator).expect(200);

      const viewer = await userToken('xona.kuzatuvchi', 'viewer');
      expect((await list({}, viewer)).rows.length).toBeGreaterThan(0);
      await bind(own.module!.id, body, viewer).expect(403);
      await http.get('/api/v1/rooms').expect(401);
    });
  });

  // ═══════════════════ 10. SHAXSIY + UMUMIY TOKEN BIRGA ═══════════════════

  /*
   * Ko'chish: dalada umumiy token bilan ishlayotgan plata uzilmasdan shaxsiy
   * kalitga o'tadi, keyin unda umumiy token yopiladi. Qurilma shartnomasi
   * (yo'l, sarlavhalar, tana, javob) O'ZGARMAYDI — faqat qaysi token qabul
   * qilinishi.
   */
  describe('10 — shaxsiy va umumiy token BARAVARIGA', () => {
    const M_ID = 'esp32-c0ffee001001';
    const N_ID = 'esp32-c0ffee001002';
    let mUuid: string;
    let mKey: string;
    let nUuid: string;

    const body = (id: string) => ({
      device_id: id,
      district: 'asaka',
      object_type: 'school',
      institution_name: '5-maktab',
      inlet_temperature_c: 45,
      outlet_temperature_c: 60,
    });
    const send = (id: string, token: string) =>
      telemetry(body(id), {
        ...deviceHeaders(id, token, 'kotyol'),
        'X-Firmware-Version': '2.1.0',
      });
    const otaCheck = (id: string, token: string) =>
      http
        .get(OTA)
        .query({ a: 'check', device_id: id, version: '2.1.0' })
        .set('X-Forwarded-For', '192.0.2.70')
        .set(deviceHeaders(id, token));
    const setShared = (uuid: string, allow: boolean, token = adminToken) =>
      http
        .post(`/api/v1/devices/${uuid}/shared-token`)
        .set({ Authorization: `Bearer ${token}` })
        .send({ allow });

    beforeAll(async () => {
      // Kalitsiz yaratilgan qurilma: shaxsiy kalit generatsiya qilinadi VA
      // umumiy token ham ochiq (`allowSharedToken`) — dalada eski plata.
      const created = await http
        .post('/api/v1/devices')
        .set(auth())
        .send({ deviceId: M_ID, deviceType: 'kotyol' })
        .expect(201);
      mUuid = created.body.data.device.id;
      mKey = created.body.data.apiKey;
      expect(created.body.data.device.allowSharedToken).toBe(true);

      const never = await http
        .post('/api/v1/devices')
        .set(auth())
        .send({ deviceId: N_ID, deviceType: 'kotyol' })
        .expect(201);
      nUuid = never.body.data.device.id;
    });

    it('ikkala token ham qabul qilinadi, javob shakli bir xil', async () => {
      const shared = await send(M_ID, SHARED_DEVICE_TOKEN).expect(201);
      expect((await getDevice(mUuid)).tokenKind).toBe('shared');
      const personal = await send(M_ID, mKey).expect(201);
      expect((await getDevice(mUuid)).tokenKind).toBe('personal');
      expect(Object.keys(personal.body as object).sort()).toEqual(
        Object.keys(shared.body as object).sort(),
      );
      expect(personal.body).toMatchObject({ ok: true, probe: 'both' });

      // OTA tekshiruvi ham — ikkala token bilan, AYNI javob.
      const a = await otaCheck(M_ID, SHARED_DEVICE_TOKEN).expect(200);
      const b = await otaCheck(M_ID, mKey).expect(200);
      expect(b.text).toBe(a.text);
    });

    it('UMUMIY token bilan ulanayotgan qurilmada yopish — 409, qurilma uzilmaydi', async () => {
      await send(M_ID, SHARED_DEVICE_TOKEN).expect(201);
      const res = await setShared(mUuid, false).expect(409);
      expect(res.body.error.message).toContain('UMUMIY token bilan ulanmoqda');
      expect((await getDevice(mUuid)).allowSharedToken).toBe(true);
      await send(M_ID, SHARED_DEVICE_TOKEN).expect(201);
    });

    it('hali ulanmagan qurilmada yopish — 409', async () => {
      await setShared(nUuid, false).expect(409);
      expect((await getDevice(nUuid)).allowSharedToken).toBe(true);
    });

    it('tokenKind / sharedTokenOpen filtri — kimga kalit yozish qolganini ko‘rsatadi', async () => {
      const ids = async (query: Record<string, string>) =>
        (
          (
            await http
              .get('/api/v1/devices')
              .query({ limit: 100, search: 'c0ffee0010', ...query })
              .set(auth())
              .expect(200)
          ).body.data as Array<{ deviceId: string }>
        ).map((row) => row.deviceId);

      expect(await ids({ tokenKind: 'shared' })).toEqual([M_ID]);
      expect(await ids({ tokenKind: 'none' })).toEqual([N_ID]);
      expect(await ids({ tokenKind: 'personal' })).toEqual([]);
      expect((await ids({ sharedTokenOpen: 'true' })).sort()).toEqual(
        [M_ID, N_ID].sort(),
      );
      await http
        .get('/api/v1/devices')
        .query({ tokenKind: 'boshqa' })
        .set(auth())
        .expect(400);
    });

    it('shaxsiy kalit bilan ulangach yopiladi: umumiy — 401, shaxsiy — 201 (telemetriya ham, OTA ham)', async () => {
      await send(M_ID, mKey).expect(201);
      const res = await setShared(mUuid, false).expect(200);
      expect(res.body.data).toMatchObject({
        allowSharedToken: false,
        tokenKind: 'personal',
      });

      await send(M_ID, SHARED_DEVICE_TOKEN).expect(401);
      await otaCheck(M_ID, SHARED_DEVICE_TOKEN).expect(401);
      await send(M_ID, mKey).expect(201);
      await otaCheck(M_ID, mKey).expect(200);

      // Takroriy bosish — hech narsa o'zgarmaydi, xato ham yo'q.
      await setShared(mUuid, false).expect(200);
    });

    it('qayta ochish — umumiy token yana ishlaydi (qaytariladigan qaror)', async () => {
      await setShared(mUuid, true).expect(200);
      await send(M_ID, SHARED_DEVICE_TOKEN).expect(201);
      await send(M_ID, mKey).expect(201);
    });

    it('ruxsat: tuman mas‘uli — 403, tokensiz — 401, noto‘g‘ri tana — 400', async () => {
      const password = 'Shared-Token-2026!';
      await http
        .post('/api/v1/users')
        .set(auth())
        .send({
          login: 'token.masul',
          password,
          fullName: 'token.masul',
          role: 'operator',
          districtId: districts.asaka.id,
        })
        .expect(201);
      const operator = (
        await http
          .post('/api/v1/auth/login')
          .send({ login: 'token.masul', password })
          .expect(200)
      ).body.data.accessToken as string;

      await setShared(mUuid, false, operator).expect(403);
      await http
        .post(`/api/v1/devices/${mUuid}/shared-token`)
        .send({ allow: false })
        .expect(401);
      await http
        .post(`/api/v1/devices/${mUuid}/shared-token`)
        .set(auth())
        .send({ allow: 'false' })
        .expect(400);
    });
  });
});
