import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Boiler } from '../../database/entities/boiler.entity';
import { Room, RoomReading } from '../../database/entities/room.entity';
import { Device } from '../../database/entities/device.entity';
import { AlertsModule } from '../alerts/alerts.module';
import { DevicesModule } from '../devices/devices.module';
import { GeoModule } from '../geo/geo.module';
import { RoomModulesService } from './room-modules.service';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Room, RoomReading, Boiler, Device]),
    AlertsModule,
    // ⚠️ Modulni biriktirish qoidalari (tuman, arxiv) — `DevicesService` da.
    DevicesModule,
    GeoModule,
    // ⚠️ `SettingsModule` import qilinmaydi — u `@Global()`.
  ],
  controllers: [RoomsController],
  providers: [RoomsService, RoomModulesService],
  // ⚠️ Telemetriya (`ingest`) va dashboard (`summary`) undan foydalanadi.
  exports: [RoomsService],
})
export class RoomsModule {}
