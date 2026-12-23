import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { AuthUser } from '../decorators/current-user.decorator';

/**
 * PANEL SO'ROVLARI LIMITI — FOYDALANUVCHI BO'YICHA, IP bo'yicha EMAS.
 *
 * ⚠️⚠️ IP bo'yicha bo'lsa, bitta ofis (bitta tashqi IP, NAT) ortidagi
 * BARCHA operatorlar bitta chelakni bo'lishardi. Panel har 5 soniyada fonda
 * yangilanadi, ustiga soket hodisalari qo'shiladi: 15–20 kishi bitta
 * endpointda (`/dashboard/summary`) chegarani to'ldirib, HAMMAGA birdan 429
 * tushardi — aybdor kim ekanini ham bilib bo'lmasdi.
 *
 * ⚠️ `req.user` ga ishonish XAVFSIZ: global guard'lar tartibi
 * `JwtAuthGuard → PermissionsGuard → shu guard` (`app.module.ts`), ya'ni u
 * token imzosi tekshirilgandan KEYIN qo'yilgan. Tokenni bu yerda o'zimiz
 * o'qimaymiz — imzosiz o'qilsa, har so'rovga soxta `sub` bilan yangi chelak
 * olib, cheklovni butunlay chetlab o'tish mumkin bo'lardi.
 *
 * ⚠️ Ochiq yo'llar (`@Public()` — login, token yangilash) `req.user` siz
 * keladi va IP bo'yicha QOLADI: parol tanlash (brute force) himoyasi
 * o'zgarmaydi.
 *
 * Chelak baribir HAR ENDPOINT uchun alohida (kutubxona kaliti:
 * kontroller + metod + tracker) — bu yerda faqat «kim» o'zgaradi.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(
    req: Record<string, unknown>,
  ): Promise<string> {
    const user = req.user as AuthUser | undefined;
    if (user?.id) return `user:${user.id}`;
    return `ip:${await super.getTracker(req)}`;
  }
}
