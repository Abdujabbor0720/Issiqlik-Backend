import express from 'express';
import request from 'supertest';
import { clientIpOf, normalizeClientIp, parseTrustProxy } from './trust-proxy';

/**
 * ⚠️⚠️ Bu test 2026-11-23 dagi nosozlikni qo'riqlaydi: `trust proxy`
 * sozlanmagani uchun `req.ip` doim `127.0.0.1` edi va IP bo'yicha chegara
 * butun viloyat parkini bitta chelakka tiqardi. Ikkinchi tomon — soxta
 * `X-Forwarded-For` bilan IP tanlash imkoni ham bo'lmasligi kerak.
 */
describe('parseTrustProxy', () => {
  it('sukut — loopback (nginx shu serverda)', () => {
    expect(parseTrustProxy(undefined)).toEqual(['loopback']);
    expect(parseTrustProxy('')).toEqual(['loopback']);
    expect(parseTrustProxy('  ')).toEqual(['loopback']);
  });

  it.each(['true', 'TRUE', '*', 'all', 'on'])(
    '«%s» — RAD ETILADI (mijoz IP manzilini o‘zi tanlab olardi)',
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow(/taqiqlangan/);
    },
  );

  it('butun internet (0.0.0.0/0, ::/0) — rad etiladi', () => {
    expect(() => parseTrustProxy('0.0.0.0/0')).toThrow(/taqiqlangan/);
    expect(() => parseTrustProxy('loopback, ::/0')).toThrow(/taqiqlangan/);
  });

  it('o‘chirish: false / 0 / off', () => {
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy('off')).toBe(false);
  });

  it('hop soni 1…5', () => {
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
    expect(() => parseTrustProxy('9')).toThrow(/1…5/);
  });

  it('IP, CIDR va nomlar ro‘yxati', () => {
    expect(
      parseTrustProxy('loopback, 172.18.0.0/16, 10.0.0.5, fd00::/8'),
    ).toEqual(['loopback', '172.18.0.0/16', '10.0.0.5', 'fd00::/8']);
  });

  it.each(['localhost', '300.1.1.1', '10.0.0.0/33', '10.0.0.1/8/1', 'x,y'])(
    'tushunarsiz «%s» — rad etiladi (ilova ishga tushmaydi)',
    (value) => {
      expect(() => parseTrustProxy(value)).toThrow(/TRUST_PROXY/);
    },
  );
});

describe('normalizeClientIp', () => {
  it('IPv4-mapped IPv6 → oddiy IPv4', () => {
    expect(normalizeClientIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeClientIp('::FFFF:10.1.2.3')).toBe('10.1.2.3');
  });

  it('IPv6 o‘zgarishsiz, bo‘sh qiymat — null', () => {
    expect(normalizeClientIp('2001:db8::1')).toBe('2001:db8::1');
    expect(normalizeClientIp('')).toBeNull();
    expect(normalizeClientIp(undefined)).toBeNull();
  });
});

/**
 * HAQIQIY EXPRESS bilan: `req.ip` aynan qaysi qiymatni beradi.
 * supertest `127.0.0.1` dan ulanadi — ya'ni «nginx» rolida.
 */
describe('Express trust proxy — haqiqiy req.ip', () => {
  const ipThrough = async (
    trust: string,
    forwardedFor: string,
  ): Promise<string | null> => {
    const app = express();
    app.set('trust proxy', parseTrustProxy(trust));
    app.get('/ip', (req, res) => {
      res.json({ ip: clientIpOf(req) });
    });
    const res = await request(app)
      .get('/ip')
      .set('X-Forwarded-For', forwardedFor)
      .expect(200);
    return (res.body as { ip: string | null }).ip;
  };

  it('loopback: nginx qo‘shgan oxirgi XFF qiymati — haqiqiy mijoz', async () => {
    // Caddy → nginx (real_ip) → Node: nginx `$proxy_add_x_forwarded_for` qo'shadi.
    expect(await ipThrough('loopback', '203.0.113.7')).toBe('203.0.113.7');
  });

  it('loopback: mijoz yozgan soxta chap qiymat (1.2.3.4) OLINMAYDI', async () => {
    // Hujumchi `X-Forwarded-For: 1.2.3.4` yubordi; zanjir haqiqiy IP'ni o'ngga qo'shdi.
    expect(await ipThrough('loopback', '1.2.3.4, 203.0.113.7')).toBe(
      '203.0.113.7',
    );
  });

  it('loopback: Caddy ham shu hostda (ikkala hop loopback) — mijoz topiladi', async () => {
    expect(await ipThrough('loopback', '203.0.113.7, 127.0.0.1')).toBe(
      '203.0.113.7',
    );
  });

  it('ishonchsiz manzildan kelgan XFF e‘tiborsiz — soket manzili olinadi', async () => {
    // nginx boshqa manzilda (10.9.9.9) deb sozlangan, so'rov esa 127.0.0.1 dan:
    // ya'ni kimdir Node portiga to'g'ridan-to'g'ri ulangan.
    expect(await ipThrough('10.9.9.9', '1.2.3.4')).toBe('127.0.0.1');
  });

  it('o‘chiq (false): XFF umuman o‘qilmaydi', async () => {
    expect(await ipThrough('false', '1.2.3.4')).toBe('127.0.0.1');
  });
});
