# Zaxira nusxa

`scripts/backup.sh` bazani va proshivka fayllarini nusxalaydi, nusxani
o'qib tekshiradi va 14 kundan eskilarini o'chiradi. Server to'xtatilmaydi.

## Serverda yoqish (bir marta)

Server vaqti UTC bo'lsa, 22:00 — Toshkentda 03:00.

```bash
cd <backend papkasi>
bash scripts/backup.sh                 # avval qo'lda sinang
crontab -e                             # keyin har kunga qo'ying:
0 22 * * * cd <backend papkasi> && bash scripts/backup.sh >> "$HOME/issiqlik-zaxira.log" 2>&1
```

`pg_dump` versiyasi baza versiyasidan past bo'lmasligi kerak.

⚠️ Nusxa shu serverning o'zida qolsa, disk buzilganda u ham yo'qoladi.
`BACKUP_DIR` dagi fayllarni boshqa kompyuter yoki bulutga ham ko'chiring.
Faylda shaxsiy ma'lumot va parol xeshlari bor — ochiq joyga qo'ymang.

## Tiklash

⚠️ Avval ALOHIDA bo'sh bazaga tiklab tekshiring, ishchi bazaga emas:

```bash
createdb issiqlik_tiklash
pg_restore --no-owner -f - issiqlik-baza-<sana>.dump \
  | sed '/^SET transaction_timeout/d' \
  | psql -v ON_ERROR_STOP=1 -q -d issiqlik_tiklash
```

(`sed` — nusxa olgan dastur bazadan yangiroq bo'lsa, eski baza tanimaydigan
bitta sozlama qatorini olib tashlaydi; ma'lumotga tegmaydi.)

Hammasi joyida bo'lsa, `.env` dagi `DB_NAME` ni shu bazaga o'zgartirib,
serverni qayta ishga tushiring. Oyda bir marta shunday sinab turing:
tiklab ko'rilmagan nusxa — nusxa emas.
