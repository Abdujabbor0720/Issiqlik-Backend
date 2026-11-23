import { HttpException, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  DeviceRateLimiter,
  RATE_WINDOW_MS,
  SlidingWindowCounter,
} from './device-rate-limiter.service';

describe('SlidingWindowCounter', () => {
  let now: number;
  const clock = () => now;

  beforeEach(() => {
    now = 1_000_000;
  });

  it('aniq chegara: 20 ta o‘tadi, 21-si rad etiladi', () => {
    const counter = new SlidingWindowCounter(RATE_WINDOW_MS, 100, clock);
    for (let i = 0; i < 20; i += 1) {
      expect(counter.hit('dev', 20).allowed).toBe(true);
    }
    const denied = counter.hit('dev', 20);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSec).toBeGreaterThan(0);
  });

  it('rad etilgan so‘rov SANALMAYDI — keyingi oynada jazo yo‘q', () => {
    const counter = new SlidingWindowCounter(RATE_WINDOW_MS, 100, clock);
    for (let i = 0; i < 25; i += 1) counter.hit('dev', 20);
    // 2 oyna o'tdi — tarix butunlay tozalanadi.
    now += 2 * RATE_WINDOW_MS;
    for (let i = 0; i < 20; i += 1) {
      expect(counter.hit('dev', 20).allowed).toBe(true);
    }
  });

  it('siljuvchi: oyna chetida ikki baravar so‘rov o‘tib ketmaydi', () => {
    const counter = new SlidingWindowCounter(RATE_WINDOW_MS, 100, clock);
    for (let i = 0; i < 20; i += 1) counter.hit('dev', 20);
    // Keyingi oynaning boshi: oldingi 20 ta hali deyarli to'liq hisobda.
    now += RATE_WINDOW_MS + 1_000;
    expect(counter.hit('dev', 20).allowed).toBe(false);
    // Oynaning yarmida — taxminan yarmi bo'shaydi.
    now += RATE_WINDOW_MS / 2;
    let passed = 0;
    while (counter.hit('dev', 20).allowed) passed += 1;
    expect(passed).toBeGreaterThanOrEqual(9);
    expect(passed).toBeLessThanOrEqual(11);
  });

  it('kalitlar mustaqil', () => {
    const counter = new SlidingWindowCounter(RATE_WINDOW_MS, 100, clock);
    for (let i = 0; i < 5; i += 1) counter.hit('a', 5);
    expect(counter.hit('a', 5).allowed).toBe(false);
    expect(counter.hit('b', 5).allowed).toBe(true);
  });

  it('xotira chegarasi: yangi kalitlar Map ni cheksiz o‘stirmaydi', () => {
    const counter = new SlidingWindowCounter(RATE_WINDOW_MS, 50, clock);
    for (let i = 0; i < 500; i += 1) counter.hit(`k${i}`, 10);
    expect(counter.size).toBeLessThanOrEqual(50);
  });
});

describe('DeviceRateLimiter', () => {
  const limiter = (perDevice = 20, perIp = 1000) =>
    new DeviceRateLimiter({
      get: (key: string) =>
        ({
          'deviceRateLimit.perDevicePerMinute': perDevice,
          'deviceRateLimit.perIpPerMinute': perIp,
        })[key],
    } as unknown as ConfigService);

  it('qurilma chegarasidan oshsa — 429 (400/422 EMAS: qurilma qayta yuboradi)', () => {
    const service = limiter();
    for (let i = 0; i < 20; i += 1) service.consumeDevice('esp32-aa');
    let error: unknown;
    try {
      service.consumeDevice('esp32-aa');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
  });

  it('bitta IP ortida 500 ta turli qurilma (daqiqada 1 tadan) — 429 YO‘Q', () => {
    const service = limiter();
    for (let i = 0; i < 500; i += 1) {
      expect(service.checkIp('203.0.113.7').allowed).toBe(true);
      expect(() => service.consumeDevice(`esp32-${i}`)).not.toThrow();
    }
  });

  it('IP to‘ri: 1000 tadan keyin to‘xtatadi', () => {
    const service = limiter();
    for (let i = 0; i < 1000; i += 1) {
      expect(service.checkIp('198.51.100.9').allowed).toBe(true);
    }
    expect(service.checkIp('198.51.100.9').allowed).toBe(false);
    // Boshqa IP ga ta'sir qilmaydi.
    expect(service.checkIp('198.51.100.10').allowed).toBe(true);
  });
});
