/**
 * «BU KOTYOL HOZIR SUN'IY» — SQL SHARTI (yagona manba).
 *
 * Kotyol qo'lda boshqarilayotgan (`boiler_simulations` da qatori bor) VA
 * unga HAQIQIY plata ulanmagan bo'lsa — rost.
 *
 * ⚠️⚠️ Haqiqiy plata sharti MAJBURIY: kotyolga keyin haqiqiy ESP32
 * ulansa, sun'iy oqim to'xtaydi va uning haqiqiy XAVFi odatdagidek
 * Telegram'ga ketishi kerak. Faqat «qator bormi» deb tekshirilsa, haqiqiy
 * sovuq kotyol haqida mas'ul hech qachon bilmay qolardi.
 *
 * ⚠️ Telegram moduli simulyatsiya modulini import QILMAYDI (halqa yo'q) —
 * shuning uchun shart matn ko'rinishida, jadvallarni o'zi o'qiydi.
 *
 * @param boilerIdExpr kotyol identifikatori ifodasi (`i.boiler_id`, `$1`).
 */
export function simulatedBoilerSql(boilerIdExpr: string): string {
  return `EXISTS (
    SELECT 1 FROM boiler_simulations sim
     WHERE sim.boiler_id = ${boilerIdExpr}
       AND NOT EXISTS (
         SELECT 1 FROM devices real_device
          WHERE real_device.boiler_id = sim.boiler_id
            AND real_device.id <> sim.device_id
            AND real_device.is_active
       )
  )`;
}
