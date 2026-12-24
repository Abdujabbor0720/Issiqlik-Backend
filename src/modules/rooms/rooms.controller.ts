import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../common/constants/permissions';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { IdParamDto } from '../../common/dto/id-param.dto';
import {
  BindRoomModuleDto,
  RoomHistoryQueryDto,
  RoomListQueryDto,
  RoomSummaryQueryDto,
  UpdateRoomDto,
} from './dto/room.dto';
import { RoomModulesService } from './room-modules.service';
import { RoomsService } from './rooms.service';

/**
 * XONALAR.
 *
 * ⚠️ Alohida ruxsat kaliti YO'Q — kotyolniki ishlatiladi: xona binoning
 * bir qismi va uni ko'rish/nomlash kotyolni ko'rish/tahrirlash bilan
 * bir xil qaror. Alohida kalit qo'shilsa, u backend
 * (`permissions.ts`) va frontend ro'yxatida qo'lda sinxron turishi
 * kerak bo'lardi va bir kuni tuman mas'uli o'z binosining xonalarini
 * ko'ra olmay qolardi.
 *
 * ⚠️ Tuman chegarasi SERVISDA (`assertBoilerVisible`,
 * `assertDistrictAccess`) — har yo'lda.
 */
@ApiTags('Xonalar (havo harorati)')
@ApiBearerAuth('bearer')
@Controller('rooms')
export class RoomsController {
  constructor(
    private readonly service: RoomsService,
    private readonly modules: RoomModulesService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.BOILERS_VIEW, PERMISSIONS.DEVICES_VIEW)
  @ApiOperation({ summary: '«Xona harorati»: xonalar va ularning modullari' })
  list(@Query() query: RoomListQueryDto, @CurrentUser() user: AuthUser) {
    return this.modules.list(query, user);
  }

  /*
   * ⚠️ IKKALA ruxsat: amal modulning joyini ham (`devices.update`), binoning
   * xonasini ham (`boilers.update`) o'zgartiradi. Bittasi yetsa, ikkinchi
   * yo'ldagi cheklov shu tugma orqali chetlab o'tilardi.
   */
  @Post('modules/:id/bind')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.DEVICES_UPDATE, PERMISSIONS.BOILERS_UPDATE)
  @ApiOperation({ summary: 'Xona modulini binodagi xonaga biriktirish' })
  bind(
    @Param() params: IdParamDto,
    @Body() dto: BindRoomModuleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.modules.bind(params.id, dto, user);
  }

  @Post('modules/:id/detach')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.DEVICES_UPDATE, PERMISSIONS.BOILERS_UPDATE)
  @ApiOperation({ summary: 'Xona modulini xonadan ajratish' })
  detach(@Param() params: IdParamDto, @CurrentUser() user: AuthUser) {
    return this.modules.detach(params.id, user);
  }

  /*
   * ⚠️ `summary` va `by-boiler` yo'llari `:id` DAN OLDIN — Express
   * yo'llarni e'lon tartibida solishtiradi.
   */

  @Get('summary')
  @RequirePermissions(PERMISSIONS.BOILERS_VIEW)
  @ApiOperation({ summary: 'Viloyat/tuman bo‘yicha xonalar holati' })
  summary(@Query() query: RoomSummaryQueryDto, @CurrentUser() user: AuthUser) {
    return this.service.summary(
      user,
      query.districtId ? [query.districtId] : undefined,
    );
  }

  @Get('by-boiler/:boilerId')
  @RequirePermissions(PERMISSIONS.BOILERS_VIEW)
  @ApiOperation({ summary: 'Kotyol (bino) xonalari — joriy harorat bilan' })
  listForBoiler(
    @Param('boilerId', new ParseUUIDPipe({ version: '4' })) boilerId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.listForBoiler(boilerId, user);
  }

  @Get('by-boiler/:boilerId/history')
  @RequirePermissions(PERMISSIONS.BOILERS_VIEW)
  @ApiOperation({ summary: 'Xonalar harorati tarixi (grafik)' })
  history(
    @Param('boilerId', new ParseUUIDPipe({ version: '4' })) boilerId: string,
    @Query() query: RoomHistoryQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.history(boilerId, query.hours ?? 24, user);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.BOILERS_UPDATE)
  @ApiOperation({ summary: 'Xonani nomlash / nazoratga olish' })
  update(
    @Param() params: IdParamDto,
    @Body() dto: UpdateRoomDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.update(params.id, dto, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions(PERMISSIONS.BOILERS_UPDATE)
  @ApiOperation({ summary: 'Xonani o‘chirish (tarixi bilan)' })
  remove(@Param() params: IdParamDto, @CurrentUser() user: AuthUser) {
    return this.service.remove(params.id, user);
  }
}
