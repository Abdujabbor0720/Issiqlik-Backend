/**
 * ANDIJON TUMANI: 11 BOG'CHA + 19 MAKTAB — QO'LDA BOSHQARISHGA.
 *
 *   npm run seed:andijon                         # qo'shish (qayta ishga tushirish xavfsiz)
 *   npm run seed:andijon -- --remove --dry-run   # nima o'chishini ko'rsatish (hech narsa yozilmaydi)
 *   npm run seed:andijon -- --remove             # olib tashlash (faqat demo: platalar, o'lchovlar, XAVF, obyektlar)
 *
 * Prodda (build'dan keyin):
 *   node dist/database/seeds/run-seed-andijon.js [--remove [--dry-run]]
 *
 * ⚠️ Olib tashlash FAQAT shu kod yozgan demo ma'lumotni oladi va faqat
 * Andijon tumanida: oldindan bor (haqiqiy) qozonxonaga tegilmaydi — undan
 * faqat demo plata uziladi.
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
  previewAndijonRemoval,
  removeAndijon,
  type AndijonRemovalPlan,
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
      'Graduslarni server o‘zi yozadi — panel: Sozlamalar → «Boshqarish».',
  );
}

const KEPT_REASON: Record<
  AndijonRemovalPlan['boilersKept'][number]['reason'],
  string
> = {
  existing: 'oldindan bor edi — faqat demo plata uziladi',
  real_data: 'haqiqiy plata yoki o‘lchov bor — qoladi',
};

function printPlan(plan: AndijonRemovalPlan, done: boolean): void {
  const verb = done ? 'o‘chirildi' : 'o‘chiriladi';
  console.log(`Tuman: ${plan.district}`);
  console.log(`✔ Demo qozonxonalar ${verb}: ${plan.boilersRemoved.length}`);
  for (const boiler of plan.boilersRemoved) console.log(`  ✖ ${boiler.name}`);
  console.log(`✔ Muassasalar ${verb}: ${plan.organizationsRemoved}`);
  console.log(`✔ Sun’iy platalar ${verb}: ${plan.devices}`);
  console.log(`✔ O‘lchovlar ${verb}: ${plan.readings}`);
  console.log(`✔ Hodisalar ${verb}: ${plan.incidents}`);
  console.log(`✔ Ogohlantirishlar ${verb}: ${plan.alerts}`);
  if (plan.boilersKept.length) {
    console.log(`• Qoladigan qozonxonalar: ${plan.boilersKept.length}`);
    for (const boiler of plan.boilersKept) {
      console.log(
        `  · ${boiler.name.padEnd(34)} ${KEPT_REASON[boiler.reason]}`,
      );
    }
  }
  if (plan.outsideDistrict) {
    console.log(
      `⚠ Andijon tumanidan tashqarida ${plan.outsideDistrict} ta mos yozuv bor — TEGILMADI`,
    );
  }
}

async function main(): Promise<void> {
  await AppDataSource.initialize();
  try {
    if (process.argv.includes('--remove')) {
      if (process.argv.includes('--dry-run')) {
        printPlan(await previewAndijonRemoval(AppDataSource), false);
        console.log('\n(dry-run — bazaga hech narsa yozilmadi)');
      } else {
        printPlan(await removeAndijon(AppDataSource, ACTOR), true);
      }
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
