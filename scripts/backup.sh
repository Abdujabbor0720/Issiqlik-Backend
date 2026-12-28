#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# ZAXIRA NUSXA: baza + proshivka fayllari.
#
#   bash scripts/backup.sh            # nusxa oladi va tekshiradi
#
# Sozlama (.env yoki muhitdan): DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD,
# DB_NAME, FIRMWARE_DIR, BACKUP_DIR (sukut: ~/issiqlik-zaxira),
# BACKUP_KEEP_DAYS (sukut: 14).
#
# ⚠️ Faqat O'QIYDI: bazaga hech narsa yozmaydi, ishlab turgan server
# to'xtatilmaydi (`pg_dump` bitta izchil lahzani oladi).
# ⚠️ Eski nusxalar FAQAT yangisi tekshiruvdan o'tgandan keyin o'chiriladi.
# ──────────────────────────────────────────────────────────────
set -euo pipefail
umask 077 # nusxada shaxsiy ma'lumot bor — faqat egasi o'qisin

cd "$(dirname "$0")/.."

# ⚠️ `.env` `source` QILINMAYDI: undagi maxsus belgilar buyruq bo'lib
# bajarilib ketishi mumkin. Muhitdagi qiymat `.env` dagidan ustun.
setting() {
  local name="$1" fallback="${2:-}" value="${!1:-}"
  if [ -z "$value" ] && [ -f .env ]; then
    value="$(sed -n "s/^${name}=//p" .env | tail -n 1 | tr -d '\r')"
    value="${value%\"}"; value="${value#\"}"
    value="${value%\'}"; value="${value#\'}"
  fi
  printf '%s' "${value:-$fallback}"
}

DB_NAME="$(setting DB_NAME issiqlik_db)"
OUT="$(setting BACKUP_DIR "$HOME/issiqlik-zaxira")"
KEEP="$(setting BACKUP_KEEP_DAYS 14)"
FIRMWARE="$(setting FIRMWARE_DIR ./storage/firmware)"
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "✖ BACKUP_KEEP_DAYS musbat son bo'lishi kerak" >&2; exit 1; }

export PGHOST PGPORT PGUSER PGPASSWORD
PGHOST="$(setting DB_HOST localhost)"
PGPORT="$(setting DB_PORT 5432)"
PGUSER="$(setting DB_USERNAME postgres)"
PGPASSWORD="$(setting DB_PASSWORD)"

mkdir -p "$OUT"
STAMP="$(date +%Y%m%d-%H%M%S)"
DUMP="$OUT/issiqlik-baza-$STAMP.dump"
trap 'rm -f "$DUMP.qisman" "$OUT/issiqlik-proshivka-$STAMP.tar.gz.qisman"' EXIT

pg_dump --format=custom --no-owner --file="$DUMP.qisman" "$DB_NAME"

# ⚠️ Tekshiruv: fayl to'liq o'qiladimi va asosiy jadvallar ichida bormi.
LIST="$(pg_restore --list "$DUMP.qisman")"
for table in users boilers devices telemetry_readings; do
  grep -q "TABLE DATA public $table " <<<"$LIST" || {
    echo "✖ Nusxada «$table» jadvali yo'q — nusxa YAROQSIZ" >&2
    exit 1
  }
done
pg_restore --file=/dev/null "$DUMP.qisman"
mv "$DUMP.qisman" "$DUMP"
echo "✔ Baza: $DUMP ($(du -h "$DUMP" | cut -f1))"

if [ -d "$FIRMWARE" ]; then
  FW="$OUT/issiqlik-proshivka-$STAMP.tar.gz"
  tar -czf "$FW.qisman" -C "$FIRMWARE" .
  mv "$FW.qisman" "$FW"
  echo "✔ Proshivka: $FW"
fi

# Faqat SHU skript yozgan nomdagi eski fayllar.
find "$OUT" -maxdepth 1 -type f \
  \( -name 'issiqlik-baza-*.dump' -o -name 'issiqlik-proshivka-*.tar.gz' \) \
  -mtime "+$KEEP" -delete
echo "✔ Tayyor ($KEEP kundan eski nusxalar tozalandi)"
