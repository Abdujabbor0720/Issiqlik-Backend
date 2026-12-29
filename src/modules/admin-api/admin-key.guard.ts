import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  type OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { resolveAdminApiKey } from '../../config/registry-bot.config';

/**
 * ADMIN API KALITI — `X-Admin-Key`.
 *
 * ⚠️⚠️ Qurilma tokeni ham, panel login/paroli ham BU YERDA O'TMAYDI va
 * aksincha: kalit sizib chiqsa, u bilan telemetriya yuborib yoki panelga
 * kirib bo'lmaydi.
 * ⚠️ Kalit sozlanmagan — API butunlay yopiq (401), «ochiq» emas.
 * ⚠️ Solishtirish hash orqali va o'zgarmas vaqtda: kalit uzunligi ham,
 * mos kelgan belgilar soni ham javob vaqtidan bilinmaydi.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(AdminKeyGuard.name);
  private readonly keyHash: Buffer | null;
  private readonly problem: string | null;

  constructor(config: ConfigService) {
    const { key, problem } = resolveAdminApiKey({
      key: config.get<string>('adminApi.key') ?? '',
      otherSecrets: [
        config.get<string>('telemetry.sharedDeviceToken') ?? '',
        config.get<string>('admin.password') ?? '',
      ],
    });
    this.keyHash = key ? digest(key) : null;
    this.problem = problem;
  }

  onModuleInit(): void {
    if (this.problem) {
      this.logger.error(`Admin API YOPIQ: ${this.problem}`);
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const header = context.switchToHttp().getRequest<Request>().headers[
      'x-admin-key'
    ];
    const given = typeof header === 'string' ? header.trim() : '';
    if (
      !this.keyHash ||
      !given ||
      !timingSafeEqual(digest(given), this.keyHash)
    ) {
      throw new UnauthorizedException(
        'X-Admin-Key noto‘g‘ri yoki yuborilmagan',
      );
    }
    return true;
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
