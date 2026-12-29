import { Module } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module';
import { GeoModule } from '../geo/geo.module';
import { AdminApiController } from './admin-api.controller';
import { AdminKeyGuard } from './admin-key.guard';
import { RegistryService } from './registry.service';

/** Reyestr (pasport) admin qatlami: HTTP va sozlar boti uchun umumiy. */
@Module({
  imports: [DevicesModule, GeoModule],
  controllers: [AdminApiController],
  providers: [RegistryService, AdminKeyGuard],
  exports: [RegistryService],
})
export class AdminApiModule {}
