import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { clientIpOf } from '../../config/trust-proxy';
import {
  DeviceRateLimiter,
  tooManyRequests,
} from './device-rate-limiter.service';

/**
 * QURILMA YO'LLARI — IP BO'YICHA HIMOYA TO'RI (autentifikatsiyadan OLDIN).
 *
 * ⚠️ Bu guard faqat KATTA chegara (sukut 1000/daqiqa) qo'yadi. Asosiy,
 * qurilma bo'yicha chegara `DeviceAuthService.authenticate()` ichida —
 * token tekshiruvidan KEYIN (`DeviceRateLimiter.consumeDevice`).
 *
 * ⚠️ IP — `trust proxy` qo'llangan `req.ip` (`TRUST_PROXY`, sukut
 * `loopback`): nginx (`set_real_ip_from` Caddy) aniqlagan haqiqiy mijoz.
 * Mijoz yuborgan soxta `X-Forwarded-For` bu yerga yetmaydi.
 *
 * ⚠️ Global `ThrottlerGuard` qurilma kontrollerlarida o'chirilgan
 * (`@SkipThrottle()`): uning chelagi har yo'l uchun alohida va
 * `X-RateLimit-*` sarlavhalari qurilmaga keraksiz.
 *
 * Holat (sanoqchi) guard'da EMAS, `DeviceRateLimiter` singleton'ida:
 * telemetriya va OTA AYNI chelakdan foydalanadi.
 */
@Injectable()
export class DeviceIpThrottlerGuard implements CanActivate {
  constructor(private readonly limiter: DeviceRateLimiter) {}

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const decision = this.limiter.checkIp(clientIpOf(req));
    if (decision.allowed) return true;

    http
      .getResponse<Response>()
      .setHeader('Retry-After', String(decision.retryAfterSec));
    throw tooManyRequests(decision);
  }
}
