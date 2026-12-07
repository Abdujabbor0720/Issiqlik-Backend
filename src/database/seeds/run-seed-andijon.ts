/**
 * ANDIJON TUMANI: 11 BOG'CHA + 19 MAKTAB — QO'LDA BOSHQARISHGA.
 *
 *   npm run seed:andijon              # qo'shish (qayta ishga tushirish xavfsiz)
 *   npm run seed:andijon -- --remove  # olib tashlash (platalar, o'lchovlar, XAVF, obyektlar)
 *
 * Prodda (build'dan keyin):
 *   node dist/database/seeds/run-seed-andijon.js [--remove]
 *
 * ⚠️ Xuddi shu ishni «Qo'lda boshqarish» sahifasidagi tugma ham bajaradi —
 * yadro bitta (`modules/simulation/andijon-seed.ts`). Graduslarni keyin
 * server o'zi yozadi (`simulation-feed.job.ts`), alohida skript kerak emas.
 *
 * ⚠️ Holatlar TASODIFIY va tabiiy ulushda: ko'pchilik faol, qolgani o'rta /
 * ishlamayapti / aloqa yo'q. Haqiqiy platasi bor kotyolga tegilmaydi.
 */
import { AppDataSource } from '../../config/data-source';
import type { ImportActor } from '../../modules/boilers/import/boiler-import.core';
import {
  applyAndijon,
  removeAndijon,
} from '../../modules/simulation/andijon-seed';
import { BOILER_STATUS_LABELS } from '../../helpers/boiler-status.helper';

const ACTOR: ImportActor = { userId: null, label: 'seed:andijon' };

async function add(): Promise<void> {
  const report = await applyAndijon(AppDataSource, ACTOR);
  console.log(
    `✔ ${report.organizationsCreated} muassasa, ${report.boilersCreated} qozonxona yaratildi`,
  );
  for (const item of report.simulated) {
    console.log(
      `  ✚ ${item.name.padEnd(34)} ${BOILER_STATUS_LABELS[item.status]}`,
    );
  }
  if (report.placed) {
    console.log(`✔ Xaritaga joylashtirildi: ${report.placed} ta kotyol`);
  }
  for (const item of report.skipped) {
    console.log(`  · ${item.name.padEnd(34)} ${item.reason}`);
  }
  console.log(
    `\n⚑ Qo‘lda boshqarishga qo‘shildi: ${report.simulated.length} ta. ` +
      'Graduslarni server o‘zi yozadi — panel: Boshqaruv → «Qo‘lda boshqarish».',
  );
}

async function main(): Promise<void> {
  await AppDataSource.initialize();
  try {
    if (process.argv.includes('--remove')) {
      const log = await removeAndijon(AppDataSource, ACTOR);
      console.log(log.join('\n'));
    } else {
      await add();
    }
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(
    '✖ seed:andijon bajarilmadi:',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
