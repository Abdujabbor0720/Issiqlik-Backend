import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Boiler } from '../../database/entities/boiler.entity';
import { BoilerSimulation } from '../../database/entities/boiler-simulation.entity';
import { AlertsModule } from '../alerts/alerts.module';
import { TelemetryModule } from '../telemetry/telemetry.module';
import { SimulationController } from './simulation.controller';
import { SimulationFeedJob } from './simulation-feed.job';
import { SimulationService } from './simulation.service';

/**
 * QO'LDA BOSHQARISH — sun'iy platalar (bosh administrator sahifasi).
 *
 * ⚠️ Bog'liqlik BIR TOMONLAMA: bu modul telemetriyani chaqiradi, telemetriya
 * va Telegram uni bilmaydi (Telegram `boiler_simulations` ni SQL bilan
 * o'qiydi — `simulatedBoilerSql`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([BoilerSimulation, Boiler]),
    TelemetryModule,
    AlertsModule,
  ],
  controllers: [SimulationController],
  providers: [SimulationService, SimulationFeedJob],
})
export class SimulationModule {}
