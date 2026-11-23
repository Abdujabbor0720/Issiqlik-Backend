import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Boiler } from '../../database/entities/boiler.entity';
import { Device } from '../../database/entities/device.entity';
import { PendingDevice } from '../../database/entities/pending-device.entity';
import { TelemetryReading } from '../../database/entities/telemetry-reading.entity';
import { AlertsModule } from '../alerts/alerts.module';
import { DevicesModule } from '../devices/devices.module';
import { GeoModule } from '../geo/geo.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { RoomsModule } from '../rooms/rooms.module';
import { IngestController } from './ingest.controller';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([TelemetryReading, Device, Boiler, PendingDevice]),
    DevicesModule,
    AlertsModule,
    RealtimeModule,
    RoomsModule,
    // ⚠️ Plata yuborgan tumanni aniqlash (`DistrictDirectoryService`).
    GeoModule,
  ],
  controllers: [IngestController, TelemetryController],
  providers: [TelemetryService],
  exports: [TelemetryService],
})
export class TelemetryModule {}
