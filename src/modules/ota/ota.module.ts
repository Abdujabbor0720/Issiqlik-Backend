import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Device } from '../../database/entities/device.entity';
import {
  FirmwareBlock,
  FirmwareRelease,
  FirmwareRollout,
  OtaEvent,
} from '../../database/entities/firmware.entities';
import { DevicesModule } from '../devices/devices.module';
import { FirmwareController } from './firmware.controller';
import { FirmwareService } from './firmware.service';
import { OtaController } from './ota.controller';
import { OtaService } from './ota.service';

/**
 * MASOFADAN YANGILASH (OTA) MODULI.
 *
 * ⚠️ IKKI KONTROLLER, chunki ikki MUTLAQO boshqa iste'molchi bor:
 *   • `OtaController`      — QURILMA (tokensiz emas: qurilma tokeni
 *     bilan, global prefiksdan tashqarida, qotirilgan yo'llar);
 *   • `FirmwareController` — ADMIN KABINETI (JWT + ruxsat kalitlari).
 * Bitta kontrollerda bo'lsa, `@Public()` va `@RequirePermissions()`
 * bir faylda aralashib, bir kuni qurilma yo'liga admin tekshiruvi
 * (yoki eng yomoni — teskarisi) qo'shilib ketishi mumkin edi.
 *
 * ⚠️ Qurilma chegaralari (`DeviceRateLimiter`, `DeviceIpThrottlerGuard`)
 * `DevicesModule` dan keladi — telemetriya bilan AYNI singleton, ya'ni
 * bitta qurilma ikki chelakdan «ovqatlanmaydi».
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      FirmwareRelease,
      FirmwareRollout,
      FirmwareBlock,
      OtaEvent,
      Device,
    ]),
    DevicesModule,
  ],
  controllers: [OtaController, FirmwareController],
  providers: [OtaService, FirmwareService],
  exports: [OtaService, FirmwareService],
})
export class OtaModule {}
