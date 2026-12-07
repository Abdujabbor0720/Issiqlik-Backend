import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SimulationService } from './simulation.service';

/**
 * SUN'IY PLATALAR — har 10 soniyada «kimning navbati keldi» tekshiruvi.
 *
 * ⚠️ Har plata baribir ~60 s da BIR MARTA yozadi (`isDue`): 10 soniyalik
 * qadam faqat platalarni daqiqa ichida tarqatadi. Har daqiqada bir marta
 * ishlasa, hamma sun'iy plata aynan :00 soniyada yuborgan bo'lib qolardi.
 *
 * ⚠️ Oldingi sikl tugamagan bo'lsa — o'tkazib yuboriladi.
 */
@Injectable()
export class SimulationFeedJob {
  private readonly logger = new Logger(SimulationFeedJob.name);
  private running = false;

  constructor(private readonly simulation: SimulationService) {}

  @Cron('*/10 * * * * *', {
    name: 'simulation-feed',
    timeZone: 'Asia/Tashkent',
  })
  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.simulation.feed();
    } catch (error) {
      this.logger.error(
        'Sun’iy o‘lchovlar sikli yiqildi',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }
}
