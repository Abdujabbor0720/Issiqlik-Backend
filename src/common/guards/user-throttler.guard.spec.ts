import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException, ThrottlerStorageService } from '@nestjs/throttler';
import { UserThrottlerGuard } from './user-throttler.guard';

/** Sinov uchun — hujjatlar diapazonidagi IP (RFC 5737). */
const OFFICE_IP = '203.0.113.7';
const LIMIT = 2;

class DashboardController {
  summary(this: void): void {}
  points(this: void): void {}
}

function contextFor(
  req: Record<string, unknown>,
  handler: () => void = DashboardController.prototype.summary,
): ExecutionContext {
  const res = { header: jest.fn() };
  return {
    getType: () => 'http',
    getClass: () => DashboardController,
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {}, ...req }),
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
}

describe('UserThrottlerGuard', () => {
  let storage: ThrottlerStorageService;
  let guard: UserThrottlerGuard;

  beforeEach(async () => {
    storage = new ThrottlerStorageService();
    guard = new UserThrottlerGuard(
      { throttlers: [{ ttl: 60_000, limit: LIMIT }] },
      storage,
      new Reflector(),
    );
    await guard.onModuleInit();
  });

  afterEach(() => storage.onApplicationShutdown());

  const hit = (req: Record<string, unknown>, handler?: () => void) =>
    guard.canActivate(contextFor(req, handler));

  it('bitta IP ortidagi ikki foydalanuvchi chelakni BO‘LISHMAYDI', async () => {
    const alice = { ip: OFFICE_IP, user: { id: 'u-1' } };
    const bob = { ip: OFFICE_IP, user: { id: 'u-2' } };

    for (let i = 0; i < LIMIT; i += 1)
      await expect(hit(alice)).resolves.toBe(true);
    await expect(hit(alice)).rejects.toBeInstanceOf(ThrottlerException);

    // Ofisdagi qo'shnisi baribir ishlaydi.
    for (let i = 0; i < LIMIT; i += 1)
      await expect(hit(bob)).resolves.toBe(true);
  });

  it('foydalanuvchi IP almashtirsa ham chelagi o‘sha', async () => {
    for (let i = 0; i < LIMIT; i += 1) {
      await expect(
        hit({ ip: `198.51.100.${i}`, user: { id: 'u-1' } }),
      ).resolves.toBe(true);
    }
    await expect(
      hit({ ip: '198.51.100.99', user: { id: 'u-1' } }),
    ).rejects.toBeInstanceOf(ThrottlerException);
  });

  it('kirmagan so‘rov (login) IP bo‘yicha qoladi', async () => {
    for (let i = 0; i < LIMIT; i += 1) {
      await expect(hit({ ip: OFFICE_IP })).resolves.toBe(true);
    }
    await expect(hit({ ip: OFFICE_IP })).rejects.toBeInstanceOf(
      ThrottlerException,
    );
    // Shu IP dagi kirgan foydalanuvchi anonim chelakka qo'shilmaydi.
    await expect(hit({ ip: OFFICE_IP, user: { id: 'u-1' } })).resolves.toBe(
      true,
    );
  });

  it('chelak har endpoint uchun alohida', async () => {
    const alice = { ip: OFFICE_IP, user: { id: 'u-1' } };
    for (let i = 0; i < LIMIT; i += 1) await hit(alice);
    await expect(hit(alice)).rejects.toBeInstanceOf(ThrottlerException);
    await expect(
      hit(alice, DashboardController.prototype.points),
    ).resolves.toBe(true);
  });
});
