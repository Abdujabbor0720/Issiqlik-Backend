import {
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  PayloadTooLargeException,
  type Type,
  mixin,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import { OTA_PARTITION_MAX_BYTES } from '../../database/entities/firmware.entities';

/** `1966080` → `1 966 080` (xabarda o'qish oson bo'lsin). */
function groupDigits(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * OTA BO'LIMIDAN KATTA FAYL — yagona xato.
 *
 * ⚠️ 413 + JSON. Multer o'zi `PayloadTooLargeException('File too large')`
 * tashlaydi: inglizcha matn panelda tushunarsiz va qaysi chegara
 * ekanini aytmaydi. Servisdagi qo'shimcha tekshiruv ham AYNI xatoni
 * qaytaradi — panel ikkala yo'ldan bir xil javob oladi.
 */
export function firmwareTooLarge(size?: number): PayloadTooLargeException {
  const actual = size === undefined ? '' : `: ${groupDigits(size)} bayt,`;
  return new PayloadTooLargeException({
    code: 'FIRMWARE_TOO_LARGE',
    message:
      `Fayl OTA bo‘limidan katta${actual} ` +
      `ruxsat etilgan eng katta hajm ${groupDigits(OTA_PARTITION_MAX_BYTES)} bayt`,
  });
}

/**
 * `.bin` YUKLASH INTERSEPTORI — `FileInterceptor('file')` + o'zbekcha 413.
 *
 * ⚠️⚠️ CHEGARA AYNAN OTA BO'LIMI (`OTA_PARTITION_MAX_BYTES` = 1 966 080).
 * Haqiqiy proshivkalar ~1.18 MB. Proksi chegarasi
 * (`deploy/nginx/issiqlik-api.conf`, 4m) bundan KATTA bo'lishi shart:
 * aks holda katta fayl Node'ga yetmay, nginx'ning HTML 413 sahifasi
 * qaytadi va panel uni JSON sifatida o'qiy olmaydi (2026-11-23 dagi
 * nosozlik — nginx sukutdagi `client_max_body_size 1m` bilan turgan).
 *
 * ⚠️ Fayl XOTIRADA qabul qilinadi (`memoryStorage`): SHA-256 va belgi
 * qidiruvi baribir butun buferni talab qiladi, chegara esa 1.9 MB.
 */
export function FirmwareFileInterceptor(): Type<NestInterceptor> {
  const Base = FileInterceptor('file', {
    limits: { fileSize: OTA_PARTITION_MAX_BYTES, files: 1 },
  });

  class FirmwareFileMixin extends Base {
    async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<unknown>> {
      try {
        return await super.intercept(context, next);
      } catch (error) {
        // ⚠️ Faqat hajm xatosi almashtiriladi; qolganlari o'zgarishsiz o'tadi.
        if (error instanceof PayloadTooLargeException) throw firmwareTooLarge();
        throw error;
      }
    }
  }

  return mixin(FirmwareFileMixin);
}
