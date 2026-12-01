import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TelegramApiClient } from './telegram-api.client';
import { TelegramBotService } from './telegram-bot.service';

@ApiTags('Telegram')
@ApiBearerAuth('bearer')
@Controller('telegram')
export class TelegramController {
  constructor(
    private readonly api: TelegramApiClient,
    private readonly bot: TelegramBotService,
  ) {}

  /**
   * BOT HOLATI — formalarda «botni oching: @…» ko'rsatmasi uchun.
   *
   * ⚠️ Faqat tizimga kirgan foydalanuvchiga (global JWT guard). Token,
   * chat id va boshqa ichki qiymatlar QAYTARILMAYDI.
   */
  @Get('status')
  @ApiOperation({ summary: 'Telegram bot holati (yoqilganmi, username)' })
  status() {
    const username = this.bot.username;
    return {
      enabled: this.api.enabled,
      /** `null` — bot o'chiq yoki hali Telegram'ga ulanmagan. */
      botUsername: username,
      botLink: username ? `https://t.me/${username}` : null,
    };
  }
}
