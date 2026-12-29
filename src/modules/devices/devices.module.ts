import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Boiler } from '../../database/entities/boiler.entity';
import {
  ObjectType,
  Organization,
} from '../../database/entities/catalog.entities';
import { Device } from '../../database/entities/device.entity';
import { OtaEvent } from '../../database/entities/firmware.entities';
import { PendingDevice } from '../../database/entities/pending-device.entity';
import { BoilersModule } from '../boilers/boilers.module';
import { GeoModule } from '../geo/geo.module';
import { BoilerSetupController } from './boiler-setup.controller';
import { BoilerSetupService } from './boiler-setup.service';
import { DeviceAuthService } from './device-auth.service';
import { DeviceIpThrottlerGuard } from './device-ip-throttler.guard';
import { DeviceRateLimiter } from './device-rate-limiter.service';
import { DeviceKeyService } from './device-key.service';
import { DevicesController } from './devices.controller';
import { DevicePassportService } from './device-passport.service';
import { DevicesExportService } from './devices-export.service';
import { DevicesService } from './devices.service';
import { PendingDevicesService } from './pending-devices.service';

/**
 * ⚠️ `DeviceAuthService` EKSPORT QILINADI: uni telemetriya moduli ham,
 * OTA moduli ham ishlatadi. Qurilma tokenini tekshirish mantig'i
 * BUTUN tizimda bitta joyda bo'lishi — xavfsizlik talabi, qulaylik
 * emas: ikki nusxa bir-biridan ajralib ketganda, umumiy tokenni
 * taqiqlash bir yo'lda ishlab, ikkinchisida ishlamay qolishi mumkin.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Device,
      Boiler,
      PendingDevice,
      Organization,
      ObjectType,
      OtaEvent,
    ]),
    // ⚠️ «Kotyol + modul» kotyol tekshiruvlarini `BoilersService` dan oladi.
    BoilersModule,
    // ⚠️ Tuman / obyekt turi ma'lumotnomalari (kalit → yozuv, kesh bilan).
    GeoModule,
  ],
  controllers: [DevicesController, BoilerSetupController],
  providers: [
    BoilerSetupService,
    DevicesService,
    DevicesExportService,
    DeviceKeyService,
    DeviceAuthService,
    PendingDevicesService,
    DevicePassportService,
    /*
     * ⚠️ Sanoqchi XOTIRADA — YAGONA nusxa (singleton) bo'lishi shart:
     * telemetriya va OTA kontrollerlari AYNI chelakdan foydalanadi.
     * Guard'ning o'zi holatsiz, shuning uchun har modulda qayta
     * yaratilishi xavfsiz.
     */
    DeviceRateLimiter,
    DeviceIpThrottlerGuard,
  ],
  exports: [
    DevicesService,
    DeviceKeyService,
    DeviceAuthService,
    PendingDevicesService,
    DevicePassportService,
    DeviceRateLimiter,
    DeviceIpThrottlerGuard,
  ],
})
export class DevicesModule {}
