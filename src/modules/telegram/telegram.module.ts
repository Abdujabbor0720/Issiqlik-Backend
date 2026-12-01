import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Incident } from '../../database/entities/incident.entities';
import {
  TelegramChat,
  TelegramLink,
  TelegramOutbox,
} from '../../database/entities/telegram.entities';
import { AuthModule } from '../auth/auth.module';
import { TelegramApiClient } from './telegram-api.client';
import { TelegramBotService } from './telegram-bot.service';
import { TelegramLinksService } from './telegram-links.service';
import { TelegramNotifyService } from './telegram-notify.service';
import { TelegramOutboxService } from './telegram-outbox.service';
import { TelegramController } from './telegram.controller';

/**
 * TELEGRAM BILDIRISHNOMALARI — XAVF qatlami ustidagi QO'SHIMCHA kanal.
 *
 * ⚠️⚠️ BIR TOMONLAMA bog'liqlik: XAVF (`IncidentsModule`), foydalanuvchilar
 * va javobgarlar shu modulni chaqiradi; bu modul ularni import QILMAYDI
 * (jadvallarni o'zi o'qiydi). Aks holda halqali bog'liqlik paydo bo'lib,
 * Telegram'dagi xato XAVF dvigatelini ishga tushirmay qo'yardi.
 *
 * ⚠️ `TELEGRAM_BOT_TOKEN` bo'sh bo'lsa hammasi «jim»: bot ulanmaydi,
 * navbatga yozilmaydi, avtomatik ulash ishlamaydi.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      TelegramChat,
      TelegramLink,
      TelegramOutbox,
      Incident,
    ]),
    AuthModule,
  ],
  controllers: [TelegramController],
  providers: [
    TelegramApiClient,
    TelegramOutboxService,
    TelegramNotifyService,
    TelegramLinksService,
    TelegramBotService,
  ],
  exports: [TelegramNotifyService, TelegramLinksService],
})
export class TelegramModule {}
