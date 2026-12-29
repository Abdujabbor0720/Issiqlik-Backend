import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RegistryBotSession } from '../../database/entities/registry-bot-session.entity';
import { AdminApiModule } from '../admin-api/admin-api.module';
import { RegistryBotAccessService } from './registry-bot-access.service';
import { RegistryBotApi } from './registry-bot.api';
import { RegistryBotController } from './registry-bot.controller';
import { RegistryBotDialog } from './registry-bot.dialog';
import { RegistryBotScreens } from './registry-bot.screens';
import { RegistryBotService } from './registry-bot.service';

/**
 * SOZLAR BOTI (`SOZLAR_BOT_TOKEN`) — qurilma pasportini tahrirlash.
 * Kirish kodi va ruxsat etilganlar — panelda, «Bot sozlamalari».
 *
 * ⚠️ XAVF botiga (`TelegramModule`) BOG'LIQ EMAS: undan faqat holatsiz
 * yordamchilar (Bot API mijozi klassi, `escapeHtml`) olinadi.
 */
@Module({
  imports: [TypeOrmModule.forFeature([RegistryBotSession]), AdminApiModule],
  controllers: [RegistryBotController],
  providers: [
    RegistryBotAccessService,
    RegistryBotApi,
    RegistryBotScreens,
    RegistryBotDialog,
    RegistryBotService,
  ],
})
export class RegistryBotModule {}
