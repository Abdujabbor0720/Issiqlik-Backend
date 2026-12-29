import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSIONS } from '../../common/constants/permissions';
import {
  CurrentUser,
  type AuthUser,
} from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import {
  AddBotUserDto,
  BotUserParamDto,
  SetAccessCodeDto,
} from './dto/registry-bot-access.dto';
import {
  type BotAccessOverview,
  RegistryBotAccessService,
} from './registry-bot-access.service';
import {
  RegistryBotService,
  type RegistryBotStatus,
} from './registry-bot.service';

export type RegistryBotOverview = BotAccessOverview & {
  status: RegistryBotStatus;
};

/**
 * BOT SOZLAMALARI — faqat bosh administrator (`registry_bot.manage`).
 *
 * ⚠️ O'QISH ham shu ruxsat bilan: javobda kirish kodining o'zi bor.
 * ⚠️ `no-store` — kod brauzer yoki proksi keshida qolmasin.
 */
@ApiTags('Bot sozlamalari')
@ApiBearerAuth('bearer')
@Controller('registry-bot')
@RequirePermissions(PERMISSIONS.REGISTRY_BOT_MANAGE)
export class RegistryBotController {
  constructor(
    private readonly access: RegistryBotAccessService,
    private readonly bot: RegistryBotService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Bot holati, kirish kodi va ruxsat etilganlar' })
  overview(): Promise<RegistryBotOverview> {
    return this.current();
  }

  @Put('access-code')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Kirish kodini almashtirish',
    description: 'Eski kod bilan kirganlar darhol chiqariladi.',
  })
  async setCode(
    @Body() dto: SetAccessCodeDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RegistryBotOverview> {
    await this.access.setCode(dto.code, actor);
    return this.current();
  }

  @Post('users')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Telegram foydalanuvchisiga ruxsat berish' })
  async addUser(
    @Body() dto: AddBotUserDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RegistryBotOverview> {
    await this.access.addUser(dto.userId, dto.label, actor);
    return this.current();
  }

  @Delete('users/:userId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Ruxsatni olib tashlash (darhol uziladi)' })
  async removeUser(
    @Param() params: BotUserParamDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RegistryBotOverview> {
    await this.access.removeUser(params.userId, actor);
    return this.current();
  }

  private async current(): Promise<RegistryBotOverview> {
    return { status: this.bot.status(), ...(await this.access.overview()) };
  }
}
