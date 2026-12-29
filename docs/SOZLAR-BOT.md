# Sozlar boti, admin API va qurilma pasporti

Qurilma pasporti — muassasa, manzil, nuqta, kotyol ma'lumoti va mas'ul shaxs.
Uni Telegram bot yoki `/api/admin/*` orqali tahrirlash mumkin. Ikkalasi bitta
servisdan (`RegistryService`) o'tadi, tekshiruv qoidalari bir xil.

Telemetriya, qurilma tokeni va OTA o'zgarmagan: qurilma tomonida hech narsa
qilish kerak emas.

## 1. Ishga tushirish

Serverning muhit o'zgaruvchilariga (deploy menejerida) faqat shular qo'shiladi:

| O'zgaruvchi | Ma'nosi |
|---|---|
| `SOZLAR_BOT_TOKEN` | Yangi bot tokeni. `TELEGRAM_BOT_TOKEN` (XAVF boti) dan boshqa |
| `ADMIN_API_KEY` | Faqat tashqi dastur uchun: `openssl rand -hex 32`. Bo'sh — API yopiq |

1. OTA tarqatish ketmayotganini tekshiring (`DEPLOY-2026-11-23.md`, 0-bo'lim).
2. Bazadan zaxira nusxa oling (`ZAXIRA-NUSXA.md`).
3. Avval backend, keyin frontend joylanadi. Migratsiya `npm run start:prod`
   oldidan o'zi ishlaydi va faqat yangi jadvallar qo'shadi: `device_passports`,
   `registry_bot_sessions`, `registry_bot_settings`, `registry_bot_users`.
4. Panelda **Sozlamalar → Bot sozlamalari** ni oching (faqat bosh
   administrator). U yerda bot holati ko'rinadi. Kirish kodini o'rnating.
5. Botga `/start` yozib, kodni kiriting. Ruxsati yo'q odam paneldagi «Ruxsat
   so'raganlar» ro'yxatiga tushadi: «Ruxsat berish» ni bosing, keyin u kodni
   qayta yozadi. ID raqamini oldindan qo'lda qo'shish ham mumkin.

⚠️ Bitta token bilan bitta server ishlaydi. Production tokeni lokal `.env` da
ham tursa va ikkalasi birga ishlasa, Telegram 409 qaytaradi.

Orqaga qaytarish: eski kodni joylash kifoya, u yangi jadvallarni o'qimaydi.
Faqat botni o'chirish uchun `SOZLAR_BOT_TOKEN` ni bo'shating.

## 2. Botda ishlash

`/start` → kod → hudud → muassasa turi → muassasa (yoki «➕ Qo'shish») →
qurilma (yoki biriktirish) → maydonlar → ko'rib chiqish → «✅ Saqlash».

- «✅ Saqlash» bosilmaguncha pasport o'zgarmaydi. Muassasa qo'shish va
  qurilmani biriktirish esa o'z qadamida darhol yoziladi.
- Mas'ul shaxs va telefoni majburiy.
- Sessiya 24 soat. 5 marta ketma-ket xato kod — 15 daqiqa blok.
- Kirish kodi botda ham, audit jurnalida ham ko'rinmaydi. Kod yozilgan xabar
  suhbatdan o'chiriladi.
- Kod almashtirilsa, hamma botdan chiqadi va yangi kod bilan qayta kiradi.
- Odamni chiqarish: «Bot sozlamalari» da uning ruxsatini olib tashlang — darhol
  uziladi. Kod va ruxsat o'zgarishi restart talab qilmaydi.
- «Muassasa nomi» katalogdagi nomni o'zgartiradi, ya'ni shu muassasadagi hamma
  qurilmada. Bot nechta qurilma ekanini oldindan aytadi.
- Kim va qachon o'zgartirgani audit jurnalida va paneldagi «Pasport» oynasida.

## 3. Qaysi qiymat ko'rinadi

- Plata yuborgan qiymatlar alohida ustunlarda (`devices.reported_*`) turadi va
  pasportni hech qachon bosmaydi.
- Kotyolga ulangan kotyol moduli saqlanganda kotyol yozuvi ham yangilanadi:
  xarita, Excel va kotyol kartasi bir xil bo'lsin. Keyin panelda tuzatilsa,
  paneldagi oxirgi qiymat ko'rinadi.
- `device_kind` faqat ko'rsatish uchun. OTA platani o'zi aytgan tur
  (`devices.device_type`) bo'yicha yangilaydi.
- `install_year`, `power_kw` va shu kabilar bo'sh bo'lsa — `null`.

## 4. Admin API

Har so'rovda `X-Admin-Key`. Ixtiyoriy `X-Admin-Actor` — auditga yoziladigan
ism. Javob o'ramsiz JSON.

| So'rov | Vazifasi |
|---|---|
| `GET /api/admin/districts` | Hududlar |
| `GET /api/admin/object-types` | Muassasa turlari |
| `GET /api/admin/fuel-types`, `/boiler-brands` | Tanlov ro'yxatlari |
| `GET /api/admin/institutions?district=&type=` | Muassasalar |
| `POST /api/admin/institutions` `{district,type,name}` | Qo'shish (bori bo'lsa o'sha `id`) |
| `GET /api/admin/devices?institution_id=` | Muassasadagi qurilmalar |
| `GET /api/admin/devices/unassigned?query=` | Biriktirilmaganlar |
| `GET /api/admin/devices/{device_id}` | Pasport, qo'lda belgilari, xom qiymatlar |
| `POST /api/admin/devices/{device_id}/assign` `{institution_id}` | Biriktirish |
| `PATCH /api/admin/devices/{device_id}` | Pasportni tahrirlash |

Xatolar: `401` kalit, `404` topilmadi, `409` ziddiyat (boshqa muassasaga
biriktirilgan, nom band), `422` qiymat yaroqsiz yoki mas'ul ko'rsatilmagan.

```bash
curl -X PATCH "https://<api-domen>/api/admin/devices/<device_id>" \
  -H "X-Admin-Key: $ADMIN_API_KEY" -H 'Content-Type: application/json' \
  -d '{"address":"…","responsible_name":"…","responsible_phone":"+998…"}'
```

## 5. Keyingi bosqich: imzolangan OTA (hali QILINMAGAN)

Proshivka o'zgarishini talab qiladi, shuning uchun alohida bajariladi:

1. Imzo kaliti serverdan TASHQARIDA yaratiladi va saqlanadi. Kalit serverda
   tursa, server buzilganda imzo ham himoya qilmaydi.
2. Oraliq proshivka: ichida ochiq kalit bor, imzoni tekshiradi, lekin
   imzosizini ham qabul qiladi (faqat xabar beradi). Oddiy OTA bilan
   1 ta qurilma → bosqichlar → hammasi tartibida tarqatiladi.
3. Server relizga imzoni saqlaydi va OTA javobiga YANGI ixtiyoriy maydon
   sifatida qo'shadi. Eski proshivkalar uni e'tiborsiz qoldirishi avval bitta
   qurilmada tekshiriladi.
4. Hamma qurilma oraliq versiyaga o'tgach, imzosizni rad etadigan yakuniy
   proshivka xuddi shu tartibda tarqatiladi.

⚠️ Kalit yo'qolsa 4-bosqichdan keyin faqat USB orqali yangilash mumkin —
zaxira nusxasi va ikkinchi (zaxira) ochiq kalit boshidan ko'zda tutilsin.
