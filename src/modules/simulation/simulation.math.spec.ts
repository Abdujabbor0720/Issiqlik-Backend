import { BoilerStatus } from '../../common/constants/enums';
import { resolveBoilerStatus } from '../../helpers/boiler-status.helper';
import {
  approach,
  clampToBand,
  naturalStatuses,
  randomOutletFor,
  sampleReading,
  seededRandom,
  targetFor,
  type SimulationThresholds,
} from './simulation.math';

const T: SimulationThresholds = {
  activeMinC: 50,
  mediumMinC: 40,
  criticalMinC: 20,
  overheatC: 95,
  minDeltaC: 3,
};
const STATUS_T = {
  activeMinC: 50,
  mediumMinC: 40,
  criticalMinC: 20,
  offlineAfterMinutes: 15,
};

const statusOf = (temperature: number): BoilerStatus => {
  const at = new Date('2026-12-07T10:00:00Z');
  return resolveBoilerStatus(
    { temperature, lastReadingAt: at, now: at },
    STATUS_T,
  );
};

describe('naturalStatuses', () => {
  it('30 ta kotyol: hammasi taqsimlanadi, ko‘pchilik faol, har holatdan bor', () => {
    for (let seed = 1; seed <= 50; seed += 1) {
      const list = naturalStatuses(30, seededRandom(seed));
      const count = (status: BoilerStatus) =>
        list.filter((item) => item === status).length;
      expect(list).toHaveLength(30);
      expect(count(BoilerStatus.ACTIVE)).toBeGreaterThanOrEqual(15);
      expect(count(BoilerStatus.MEDIUM)).toBeGreaterThanOrEqual(1);
      expect(count(BoilerStatus.INACTIVE)).toBeGreaterThanOrEqual(1);
      expect(count(BoilerStatus.OFFLINE)).toBeGreaterThanOrEqual(1);
    }
  });

  it('ulushlar har safar bir xil emas (qo‘lda yozilgandek ko‘rinmasin)', () => {
    const shapes = new Set(
      Array.from({ length: 20 }, (_, seed) =>
        naturalStatuses(30, seededRandom(seed + 1))
          .slice()
          .sort()
          .join(','),
      ),
    );
    expect(shapes.size).toBeGreaterThan(1);
  });

  it('ro‘yxat aralashtirilgan — holatlar ketma-ket blok bo‘lib turmaydi', () => {
    const list = naturalStatuses(30, seededRandom(7));
    const firstNonActive = list.findIndex((s) => s !== BoilerStatus.ACTIVE);
    expect(firstNonActive).toBeLessThan(20);
  });
});

describe('randomOutletFor / targetFor', () => {
  it('tanlangan harorat AYNAN shu holatni beradi', () => {
    const rnd = seededRandom(42);
    for (let i = 0; i < 200; i += 1) {
      for (const status of [
        BoilerStatus.ACTIVE,
        BoilerStatus.MEDIUM,
        BoilerStatus.INACTIVE,
      ]) {
        expect(statusOf(randomOutletFor(status, T, rnd))).toBe(status);
      }
    }
  });

  it('chegara sozlamadan olinadi (faol = 55 °C)', () => {
    const rnd = seededRandom(3);
    for (let i = 0; i < 100; i += 1) {
      expect(
        randomOutletFor(BoilerStatus.ACTIVE, { ...T, activeMinC: 55 }, rnd),
      ).toBeGreaterThanOrEqual(55);
    }
  });

  it('«Aloqa yo‘q» — aloqa uziladi, kirish chiqishdan sovuqroq', () => {
    const target = targetFor(BoilerStatus.OFFLINE, T, seededRandom(5));
    expect(target.connected).toBe(false);
    expect(target.inletC).toBeLessThan(target.outletC);
  });
});

describe('clampToBand', () => {
  it('qiymat maqsad holati oralig‘idan chiqmaydi', () => {
    expect(clampToBand(48.7, 51, T)).toBe(50.4);
    expect(clampToBand(41, 45, T)).toBe(41);
    expect(clampToBand(39.2, 45, T)).toBe(40.4);
    expect(clampToBand(51, 45, T)).toBe(49.6);
  });
});

describe('approach', () => {
  it('maqsadga asta yaqinlashadi va yetganda unga tenglashadi', () => {
    const tau = 3 * 60_000;
    const oneMin = approach(64, 31, 60_000, tau);
    expect(oneMin).toBeLessThan(64);
    expect(oneMin).toBeGreaterThan(50);
    expect(approach(64, 31, 30 * 60_000, tau)).toBe(31);
    expect(approach(64, 31, 0, tau)).toBe(64);
  });
});

describe('sampleReading', () => {
  it('maqsadga yetgan kotyolning o‘lchovi holatidan chiqmaydi (tun ham, kun ham)', () => {
    const rnd = seededRandom(11);
    for (let minute = 0; minute < 24 * 60; minute += 7) {
      const at = new Date(Date.UTC(2026, 11, 7, 0, minute));
      const { outlet, inlet } = sampleReading({
        at,
        phaseKey: 'boiler-1',
        baseOutlet: 50.8,
        baseInlet: 39,
        targetOutlet: 50.8,
        targetInlet: 39,
        thresholds: T,
        rnd,
      });
      expect(statusOf(outlet)).toBe(BoilerStatus.ACTIVE);
      // ⚠️ Sirkulyatsiya bor: farq «Suv aylanmayapti» chegarasidan katta.
      expect(outlet - inlet).toBeGreaterThan(T.minDeltaC);
    }
  });
});
