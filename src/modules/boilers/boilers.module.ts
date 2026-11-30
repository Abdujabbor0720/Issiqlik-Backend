import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Boiler } from '../../database/entities/boiler.entity';
import { Firm, Organization } from '../../database/entities/catalog.entities';
import { District } from '../../database/entities/district.entity';
import { User } from '../../database/entities/user.entity';
import { ResponsiblesModule } from '../responsibles/responsibles.module';
import { BoilerAccountabilityService } from './boiler-accountability.service';
import { BoilersController } from './boilers.controller';
import { BoilersExportService } from './boilers-export.service';
import { BoilersService } from './boilers.service';
import { BoilerImportController } from './import/boiler-import.controller';
import { BoilerImportService } from './import/boiler-import.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Boiler, District, User, Firm, Organization]),
    // ⚠️ Kotyol kartasidagi «kim javob beradi» — reyestr shu modulda.
    ResponsiblesModule,
  ],
  controllers: [BoilersController, BoilerImportController],
  providers: [
    BoilersService,
    BoilersExportService,
    BoilerImportService,
    BoilerAccountabilityService,
  ],
  exports: [BoilersService],
})
export class BoilersModule {}
