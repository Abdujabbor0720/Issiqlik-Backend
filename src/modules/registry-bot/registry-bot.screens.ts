import { Injectable } from '@nestjs/common';
import { DeviceType, FuelType } from '../../common/constants/enums';
import { formatDateTimeUz } from '../../helpers/date.helpers';
import {
  BOILER_ONLY_FIELDS,
  FUEL_LABEL,
  isClearable,
  KIND_LABEL,
  type PassportField,
  type PassportValues,
} from '../../helpers/device-passport.helper';
import { normalizeInstitutionName } from '../../helpers/device-profile.helper';
import {
  type DeviceListItem,
  RegistryService,
} from '../admin-api/registry.service';
import { escapeHtml as esc } from '../telegram/telegram-messages';
import type { BotField, BotState, Button, Screen } from './registry-bot.types';

const PAGE_SIZE = 8;
const ONLINE_MS = 5 * 60_000;

/** Kartadagi tartib — topshiriqdagi tartib bilan AYNI. */
export const FIELD_ORDER: readonly BotField[] = [
  'org_name',
  'boiler_brand',
  'fuel_type',
  'address',
  'location',
  'power_kw',
  'install_year',
  'responsible_name',
  'responsible_phone',
  'device_kind',
];

export const FIELD_LABEL: Record<BotField, string> = {
  org_name: 'Tashkilot nomi',
  boiler_brand: 'Kotyol markasi',
  fuel_type: 'Yoqilg‘i turi',
  address: 'Manzil',
  location: 'Geolokatsiya',
  power_kw: 'Kotyol quvvati (kVt)',
  install_year: 'O‘rnatilgan yili',
  responsible_name: 'Mas‘ul shaxs',
  responsible_phone: 'Mas‘ul telefoni',
  device_kind: 'Qurilma turi',
};

const FIELD_ICON: Record<BotField, string> = {
  org_name: '🏫',
  boiler_brand: '🏷',
  fuel_type: '⛽️',
  address: '🏠',
  location: '📍',
  power_kw: '⚡️',
  install_year: '📅',
  responsible_name: '👤',
  responsible_phone: '📞',
  device_kind: '📟',
};

const FIELD_PROMPT: Partial<Record<BotField, string>> = {
  org_name: 'Tashkilotning to‘liq nomini yozing.',
  address: 'Muassasa manzilini yozing.\nMasalan: Navoiy ko‘chasi, 12-uy',
  location:
    'Pastdagi «📍 Lokatsiya yuborish» tugmasini bosing (binoning yonida turib) yoki 📎 → Lokatsiya orqali nuqtani yuboring.\nKoordinatani yozish ham mumkin: <code>40.7821, 72.3442</code>',
  power_kw: 'Kotyol quvvatini kVt da yozing.\nMasalan: 250',
  install_year: 'Kotyol o‘rnatilgan yilni yozing.\nMasalan: 2015',
  responsible_name:
    'Mas‘ul shaxsning (direktor yoki zavxoz) ism-familiyasini yozing.',
  responsible_phone:
    'Mas‘ul shaxs telefonini yozing yoki kontaktini yuboring.\nMasalan: +998 90 123 45 67',
};

export const BACK: Button = { text: '⬅️ Orqaga', data: 'back' };
export const CANCEL: Button = { text: '✖️ Bekor', data: 'cancel' };

/**
 * EKRANLAR — holatdan matn va tugmalar yasaydi. O'zgartirish YO'Q, faqat
 * o'qish (`RegistryService`).
 *
 * ⚠️⚠️ Bazadan va qurilmadan kelgan HAR BIR matn `esc()` dan o'tadi:
 * Telegram xabari HTML rejimida va `<` li nom butun xabarni 400 bilan
 * rad ettirardi. (Tugma matni HTML emas — u xom yoziladi.)
 */
@Injectable()
export class RegistryBotScreens {
  constructor(private readonly registry: RegistryService) {}

  async render(state: BotState): Promise<Screen> {
    switch (state.step) {
      case 'idle':
        return {
          text: 'Bekor qilindi — hech narsa saqlanmadi.',
          buttons: [[{ text: '▶️ Boshidan boshlash', data: 'restart' }]],
        };
      case 'district':
        return this.districts();
      case 'type':
        return this.types(state);
      case 'institution':
        return this.institutions(state);
      case 'institution_new':
        return {
          text:
            `<b>➕ Yangi muassasa</b>\n${this.path(state)}\n\n` +
            'Muassasa nomini yozing.\nMasalan: 12-umumta’lim maktabi',
          buttons: [[BACK, CANCEL]],
        };
      case 'device':
        return this.devices(state);
      case 'unassigned':
        return this.unassigned(state);
      case 'assign':
        return {
          text:
            '<b>🔗 Qurilmani biriktirish</b>\n\n' +
            `📟 <code>${esc(state.deviceId)}</code>\n` +
            `➡️ ${esc(state.institution?.name)} (${esc(state.district?.name)})\n\n` +
            'Biriktirilsinmi? Keyin boshqa muassasaga faqat panelda ko‘chiriladi.',
          buttons: [
            [{ text: '✅ Ha, biriktirish', data: 'yes' }],
            [BACK, CANCEL],
          ],
        };
      case 'card':
        return this.card(state);
      case 'field':
        return this.field(state);
      case 'preview':
        return this.preview(state);
    }
  }

  // ═══════════════════ Tanlash ═══════════════════

  private async districts(): Promise<Screen> {
    const items = await this.registry.districts();
    return {
      text: '<b>1. Hududni tanlang</b>',
      options: items.map((item) => item.key),
      buttons: [
        ...grid(
          items.map((item) => item.name),
          2,
        ),
        [CANCEL],
      ],
    };
  }

  private async types(state: BotState): Promise<Screen> {
    const items = await this.registry.objectTypes();
    return {
      text: `<b>2. Muassasa turini tanlang</b>\n${this.path(state)}`,
      options: items.map((item) => item.key),
      buttons: [
        ...grid(
          items.map((item) => item.name),
          2,
        ),
        [BACK, CANCEL],
      ],
    };
  }

  private async institutions(state: BotState): Promise<Screen> {
    const all = await this.registry.institutions(
      state.district?.key,
      state.type?.key,
    );
    const needle = normalizeInstitutionName(state.search);
    const items = needle
      ? all.filter((item) =>
          normalizeInstitutionName(item.name).includes(needle),
        )
      : all;
    const page = paginate(items, state.page);
    return {
      text:
        `<b>3. Muassasani tanlang</b>\n${this.path(state)}\n` +
        searchLine(state, items.length, 'nomining bir qismini') +
        (all.length === 0
          ? '\nBu turda muassasa hali yo‘q — «➕ Qo‘shish» ni bosing.'
          : ''),
      options: page.items.map((item) => item.id),
      buttons: [
        ...grid(
          page.items.map((item) => item.name),
          1,
        ),
        ...page.nav,
        [{ text: '➕ Qo‘shish', data: 'new' }],
        [BACK, CANCEL],
      ],
    };
  }

  private async devices(state: BotState): Promise<Screen> {
    const items = await this.registry.devicesOf(state.institution?.id);
    const page = paginate(items, state.page);
    return {
      text:
        `<b>4. Qurilmani tanlang</b>\n${this.path(state)}\n🏫 ${esc(state.institution?.name)}\n` +
        (items.length === 0
          ? '\nBu muassasaga qurilma biriktirilmagan — «🔗 Qurilma biriktirish» ni bosing.'
          : `\nBiriktirilgan: ${items.length} ta. 🟢 — hozir aloqada.`),
      options: page.items.map((item) => item.device_id),
      buttons: [
        ...grid(page.items.map(deviceLabel), 1),
        ...page.nav,
        [{ text: '🔗 Qurilma biriktirish', data: 'attach' }],
        [BACK, CANCEL],
      ],
    };
  }

  private async unassigned(state: BotState): Promise<Screen> {
    const items = await this.registry.unassigned(
      state.search,
      state.district?.key,
    );
    const page = paginate(items, state.page);
    const names = page.items
      .filter((item) => item.reported_institution)
      .map(
        (item) =>
          `• <code>${esc(item.device_id)}</code> — platada: ${esc(item.reported_institution)}`,
      );
    return {
      text:
        `<b>🔗 Biriktirilmagan qurilmalar</b>\n🏫 ${esc(state.institution?.name)} (${esc(state.district?.name)})\n` +
        searchLine(
          state,
          items.length,
          '<code>device_id</code> ning bir qismini',
        ) +
        (names.length > 0 ? `\n\n${names.join('\n')}` : ''),
      options: page.items.map((item) => item.device_id),
      buttons: [
        ...grid(page.items.map(deviceLabel), 1),
        ...page.nav,
        [BACK, CANCEL],
      ],
    };
  }

  // ═══════════════════ Pasport ═══════════════════

  private async card(state: BotState): Promise<Screen> {
    const view = await this.registry.device(state.deviceId ?? '');
    const values = { ...view.values, ...state.draft };
    const fields = visibleFields(values);
    const lines = fields.map((field) => {
      const drafted = keysOf(field).some((key) => key in state.draft);
      const manual = keysOf(field).some((key) => key in view.manual);
      const mark = drafted ? ' ✍️' : manual ? ' ✋' : '';
      const value = displayValue(field, values);
      const missing = value === null && isRequired(field) ? '❗️ majburiy' : '—';
      return `${FIELD_ICON[field]} ${FIELD_LABEL[field]}: <b>${value === null ? missing : esc(value)}</b>${mark}`;
    });
    const hasDraft = Object.keys(state.draft).length > 0;
    return {
      text:
        `<b>5. Pasport</b> · 📟 <code>${esc(view.deviceId)}</code>${view.name ? ` (${esc(view.name)})` : ''}\n` +
        `📍 ${esc(view.district?.name ?? '—')} · ${esc(view.objectType?.name ?? '—')}\n` +
        `🕒 Oxirgi signal: ${view.lastSeenAt ? formatDateTimeUz(view.lastSeenAt) : '—'}\n\n` +
        `${lines.join('\n')}\n\n` +
        (hasDraft
          ? '✍️ — hali SAQLANMAGAN. Tugatgach «👁 Ko‘rib chiqish» ni bosing.'
          : 'O‘zgartirish uchun maydonni tanlang. ✋ — qo‘lda kiritilgan.'),
      buttons: [
        ...chunk(
          fields.map((field) => ({
            text: `${FIELD_ICON[field]} ${FIELD_LABEL[field]}`,
            data: `f:${field}`,
          })),
          2,
        ),
        ...(hasDraft ? [[{ text: '👁 Ko‘rib chiqish', data: 'preview' }]] : []),
        [BACK, CANCEL],
      ],
    };
  }

  private async field(state: BotState): Promise<Screen> {
    const field = state.field as BotField;
    const view = await this.registry.device(state.deviceId ?? '');
    const values = { ...view.values, ...state.draft };
    const current = displayValue(field, values);
    const head =
      `<b>${FIELD_ICON[field]} ${FIELD_LABEL[field]}</b>${isRequired(field) ? ' — majburiy' : ''}\n` +
      `Hozir: ${current === null ? '—' : esc(current)}\n\n`;
    const clear: Button[][] =
      current !== null && isClearable(keysOf(field)[0])
        ? [[{ text: '🗑 Tozalash', data: 'clear' }]]
        : [];
    const foot = [...clear, [BACK, CANCEL]];

    if (field === 'fuel_type') {
      const keys = Object.values(FuelType);
      return {
        text: `${head}Yoqilg‘i turini tanlang.`,
        options: keys,
        buttons: [
          ...grid(
            keys.map((key) => FUEL_LABEL[key]),
            2,
          ),
          ...foot,
        ],
      };
    }
    if (field === 'device_kind') {
      const keys = Object.values(DeviceType);
      return {
        text:
          `${head}Qurilma turini tanlang.\n` +
          `Plata o‘zini «${KIND_LABEL[view.hardwareKind]}» deb aytyapti. Bu yerdagi tanlov faqat paneldagi ko‘rinish uchun — qurilma ishi va masofadan yangilash o‘zgarmaydi.`,
        options: keys,
        buttons: [
          ...grid(
            keys.map((key) => KIND_LABEL[key]),
            2,
          ),
          ...foot,
        ],
      };
    }
    if (field === 'boiler_brand') {
      if (state.typing) {
        return {
          text: `${head}Kotyol markasini yozing.\nMasalan: Buderus`,
          buttons: [[BACK, CANCEL]],
        };
      }
      const all = await this.registry.boilerBrands();
      const needle = normalizeInstitutionName(state.search);
      const items = all.filter((item) =>
        normalizeInstitutionName(item.name).includes(needle),
      );
      const page = paginate(items, state.page);
      return {
        text: `${head}Markani tanlang. ${searchLine(state, items.length, 'nomining bir qismini')}`,
        options: page.items.map((item) => item.name),
        buttons: [
          ...grid(
            page.items.map((item) => item.name),
            2,
          ),
          ...page.nav,
          [{ text: '✍️ Ro‘yxatda yo‘q', data: 'type' }],
          ...foot,
        ],
      };
    }
    const shared =
      field === 'org_name' && (view.institution?.devicesCount ?? 0) > 1
        ? `\n\n⚠️ Bu muassasada ${view.institution?.devicesCount} ta qurilma bor — nom hammasida o‘zgaradi.`
        : '';
    return { text: head + (FIELD_PROMPT[field] ?? '') + shared, buttons: foot };
  }

  private async preview(state: BotState): Promise<Screen> {
    const view = await this.registry.device(state.deviceId ?? '');
    const values = { ...view.values, ...state.draft };
    const changed = FIELD_ORDER.filter((field) =>
      keysOf(field).some((key) => key in state.draft),
    );
    const lines = changed.map((field) => {
      const before = displayValue(field, view.values);
      const after = displayValue(field, values);
      const title = `${FIELD_ICON[field]} ${FIELD_LABEL[field]}:`;
      return before === after
        ? `${title} <b>${esc(after ?? '—')}</b> (tasdiqlandi)`
        : `${title} <s>${esc(before ?? '—')}</s> → <b>${esc(after ?? '—')}</b>`;
    });
    const missing = missingRequired(values);
    const renamed =
      state.draft.org_name !== undefined &&
      state.draft.org_name !== view.values.org_name;
    return {
      text:
        `<b>👁 Ko‘rib chiqish</b>\n📟 <code>${esc(view.deviceId)}</code> · 🏫 ${esc(view.values.org_name ?? '—')}\n\n` +
        lines.join('\n') +
        (renamed && (view.institution?.devicesCount ?? 0) > 1
          ? `\n\n⚠️ Muassasa nomi undagi ${view.institution?.devicesCount} ta qurilmaning hammasida o‘zgaradi.`
          : '') +
        (missing.length > 0
          ? `\n\n❗️ Saqlash uchun to‘ldiring: ${missing.map((f) => FIELD_LABEL[f]).join(', ')}`
          : ''),
      buttons: [
        ...(missing.length > 0
          ? missing.map((field) => [
              {
                text: `${FIELD_ICON[field]} ${FIELD_LABEL[field]}`,
                data: `f:${field}`,
              },
            ])
          : [[{ text: '✅ Saqlash', data: 'save' }]]),
        [BACK, CANCEL],
      ],
    };
  }

  private path(state: BotState): string {
    return `📍 ${[state.district?.name, state.type?.name]
      .filter(Boolean)
      .map((name) => esc(name))
      .join(' · ')}`;
  }
}

// ═══════════════════ Sof yordamchilar ═══════════════════

export function keysOf(field: BotField): PassportField[] {
  return field === 'location' ? ['lat', 'lng'] : [field];
}

function isRequired(field: BotField): boolean {
  return field === 'responsible_name' || field === 'responsible_phone';
}

export function missingRequired(values: PassportValues): BotField[] {
  return FIELD_ORDER.filter(
    (field) => isRequired(field) && displayValue(field, values) === null,
  );
}

/** Xona modulida kotyol maydonlari (marka, yoqilg'i, quvvat, yil) yo'q. */
export function visibleFields(
  values: Pick<PassportValues, 'device_kind'>,
): BotField[] {
  return FIELD_ORDER.filter(
    (field) =>
      values.device_kind !== DeviceType.XONA ||
      !BOILER_ONLY_FIELDS.has(keysOf(field)[0]),
  );
}

function displayValue(field: BotField, values: PassportValues): string | null {
  switch (field) {
    case 'location':
      return values.lat !== null && values.lng !== null
        ? `${values.lat}, ${values.lng}`
        : null;
    case 'fuel_type':
      return values.fuel_type && FUEL_LABEL[values.fuel_type];
    case 'device_kind':
      return values.device_kind && KIND_LABEL[values.device_kind];
    default: {
      const value = values[field];
      return value === null ? null : String(value);
    }
  }
}

function deviceLabel(item: DeviceListItem): string {
  const online =
    item.last_seen !== null &&
    Date.now() - new Date(item.last_seen).getTime() < ONLINE_MS;
  return `${online ? '🟢' : '⚪️'} ${item.device_id} · ${KIND_LABEL[item.kind]}${item.name ? ` · ${item.name}` : ''}`;
}

function searchLine(state: BotState, count: number, what: string): string {
  return state.search
    ? `🔎 «${esc(state.search)}» — ${count} ta topildi. Boshqasini yozing yoki «⬅️ Orqaga».`
    : count > PAGE_SIZE
      ? `Tez topish uchun ${what} yozing.`
      : '';
}

/** Ro'yxat tugmalari: `o:<tartib>` — qiymati `state.options` da. */
function grid(labels: string[], columns: number): Button[][] {
  return chunk(
    labels.map((text, index) => ({
      text: Array.from(text).slice(0, 60).join(''),
      data: `o:${index}`,
    })),
    columns,
  );
}

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
}

function paginate<T>(
  items: T[],
  requested: number,
): { items: T[]; nav: Button[][] } {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(Math.max(requested, 0), pages - 1);
  const nav: Button[] = [];
  if (page > 0) nav.push({ text: '◀️', data: `p:${page - 1}` });
  if (pages > 1)
    nav.push({ text: `${page + 1} / ${pages}`, data: `p:${page}` });
  if (page < pages - 1) nav.push({ text: '▶️', data: `p:${page + 1}` });
  return {
    items: items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
    nav: nav.length > 0 ? [nav] : [],
  };
}
