import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../common/constants/permissions';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { IdParamDto } from '../../common/dto/id-param.dto';
import type { AndijonPreview, AndijonReport } from './andijon-seed';
import { UpdateSimulationDto } from './dto/simulation.dto';
import {
  SimulationService,
  type AndijonRemovalJob,
  type AndijonRemovalState,
  type SimulationList,
  type SimulationRow,
} from './simulation.service';

/**
 * QO'LDA BOSHQARISH — faqat bosh administrator (`simulation.manage`).
 *
 * ⚠️ O'QISH ham shu ruxsat bilan: qaysi kotyol sun'iy ekanini ko'rish
 * ham faqat uni boshqaradigan odamga kerak.
 */
@ApiTags('Qo‘lda boshqarish')
@ApiBearerAuth('bearer')
@Controller('simulation')
@RequirePermissions(PERMISSIONS.SIMULATION_MANAGE)
export class SimulationController {
  constructor(private readonly service: SimulationService) {}

  @Get()
  @ApiOperation({ summary: 'Qo‘lda boshqariladigan kotyollar' })
  list(): Promise<SimulationList> {
    return this.service.list();
  }

  @Post('randomize')
  @ApiOperation({ summary: 'Holatlarni tasodifiy, tabiiy ulushda taqsimlash' })
  randomize(@CurrentUser() user: AuthUser): Promise<SimulationList> {
    return this.service.randomize(user);
  }

  @Get('andijon/preview')
  @ApiOperation({ summary: 'Andijon obyektlari: nima qo‘shiladi (yozmaydi)' })
  previewAndijon(): Promise<AndijonPreview> {
    return this.service.previewAndijon();
  }

  @Post('andijon')
  @ApiOperation({ summary: 'Andijon tumanining 30 obyektini qo‘shish' })
  seedAndijon(@CurrentUser() user: AuthUser): Promise<AndijonReport> {
    return this.service.seedAndijon(user);
  }

  @Get('andijon/removal')
  @ApiOperation({
    summary:
      'Andijon demo ma’lumotlari: nima o‘chadi, nima qoladi (yozmaydi) + ish holati',
  })
  andijonRemoval(): Promise<AndijonRemovalState> {
    return this.service.andijonRemoval();
  }

  @Post('andijon/removal')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Andijon demo ma’lumotlarini olib tashlash (fonda; haqiqiy obyektlarga tegmaydi)',
  })
  startAndijonRemoval(@CurrentUser() user: AuthUser): AndijonRemovalJob {
    return this.service.startAndijonRemoval(user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Gradus, aloqa yoki holat tugmasi' })
  update(
    @Param() params: IdParamDto,
    @Body() dto: UpdateSimulationDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SimulationRow> {
    return this.service.update(params.id, dto, user);
  }
}
