import { AlertSeverity, IncidentKind } from '../../common/constants/enums';
import type {
  Incident,
  ResponsibleSnapshot,
} from '../../database/entities/incident.entities';
import { formatDateTimeUz } from '../../helpers/date.helpers';
import { INCIDENT_KIND_LABELS } from '../../helpers/incident-rules.helper';
import type { TgReplyMarkup } from './telegram-api.client';
import { formatPhone, normalizePhone } from './telegram-identity';

/**
 * BOT MATNLARI — yagona joy.
 *
 * ⚠️⚠️ Xabar `parse_mode: HTML` bilan ketadi: bazadan kelgan HAR QANDAY
 * matn (muassasa nomi, F.I.Sh, izoh) `escapeHtml` dan o'tadi. Aks holda
 * «Maktab <5>» kabi nom Telegram'da 400 xato berib, xabar umuman
 * yetib bormasdi — ya'ni XAVF jimgina yo'qolardi.
 */
export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SEVERITY_BADGE: Record<AlertSeverity, string> = {
  [AlertSeverity.CRITICAL]: '🔴 Kritik',
  [AlertSeverity.WARNING]: '🟠 Ogohlantirish',
  [AlertSeverity.INFO]: '🔵 Ma‘lumot',
};

/** Telegram xabar chegarasi 4096 — zaxira bilan. */
const MAX_TEXT = 3800;
/** Kartada ko'pi bilan shuncha javobgar (qolgani — panelda). */
const MAX_RESPONSIBLES = 4;

export interface IncidentAlertInput {
  incident: Pick<
    Incident,
    | 'id'
    | 'number'
    | 'kind'
    | 'severity'
    | 'title'
    | 'organizationName'
    | 'roomName'
    | 'deviceLabel'
    | 'temperature'
    | 'currentTemperature'
    | 'threshold'
    | 'detectedAt'
    | 'responsibleSnapshot'
  >;
  districtName: string | null;
  /** 0 — dastlabki xabar, 1+ — eskalatsiya darajasi. */
  level: number;
  /**
   * ⚠️ Javobgarlarning telefoni FAQAT `responsibles.contacts` ruxsati
   * bor qabul qiluvchiga (panel bilan AYNI qoida, `maskPhone`).
   */
  showContacts: boolean;
  panelUrl: string;
}

/** XAVF OGOHLANTIRISHI. */
export function incidentAlert(input: IncidentAlertInput): {
  text: string;
  replyMarkup: TgReplyMarkup | null;
} {
  const { incident } = input;
  const lines: string[] = [];

  lines.push(
    input.level > 0
      ? `⬆️ <b>ESKALATSIYA — ${input.level}-daraja</b>`
      : '🚨 <b>YANGI XAVF</b>',
  );
  lines.push(
    `<b>№${escapeHtml(incident.number)}</b> · ${SEVERITY_BADGE[incident.severity] ?? escapeHtml(incident.severity)}`,
  );
  lines.push(
    `<b>${escapeHtml(INCIDENT_KIND_LABELS[incident.kind] ?? incident.kind)}</b>`,
  );
  lines.push('');

  lines.push(`🏫 ${escapeHtml(incident.organizationName ?? incident.title)}`);
  if (incident.roomName) {
    lines.push(`🚪 Xona: ${escapeHtml(incident.roomName)}`);
  } else if (incident.deviceLabel) {
    lines.push(`📟 Qurilma: ${escapeHtml(incident.deviceLabel)}`);
  }
  if (input.districtName) {
    lines.push(`📍 ${escapeHtml(input.districtName)}`);
  }

  const temperature = incident.currentTemperature ?? incident.temperature;
  if (temperature !== null && temperature !== undefined) {
    const threshold =
      incident.threshold !== null && incident.threshold !== undefined
        ? ` (${incident.kind === IncidentKind.OVERHEAT ? 'chegara' : 'me‘yor'}: ${formatTemperature(incident.threshold)})`
        : '';
    lines.push(
      `🌡 Harorat: <b>${formatTemperature(temperature)}</b>${threshold}`,
    );
  }
  lines.push(
    `🕒 Aniqlandi: ${escapeHtml(formatDateTimeUz(incident.detectedAt))}`,
  );

  const responsibles = incident.responsibleSnapshot ?? [];
  if (responsibles.length > 0) {
    lines.push('');
    lines.push('👤 <b>Javobgarlar:</b>');
    for (const person of responsibles.slice(0, MAX_RESPONSIBLES)) {
      lines.push(`• ${responsibleLine(person, input.showContacts)}`);
    }
    if (responsibles.length > MAX_RESPONSIBLES) {
      lines.push(
        `• … yana ${responsibles.length - MAX_RESPONSIBLES} kishi (panelda)`,
      );
    }
  } else {
    lines.push('');
    lines.push('⚠️ Obyektga javobgar shaxs biriktirilmagan');
  }

  return {
    text: clip(lines.join('\n')),
    replyMarkup: openButton(input.panelUrl, incident.id),
  };
}

function responsibleLine(
  person: ResponsibleSnapshot,
  showContacts: boolean,
): string {
  const parts = [`${escapeHtml(person.fullName)}`];
  if (person.position) parts.push(escapeHtml(person.position));
  let line = parts.join(' — ');
  if (showContacts && person.phone) {
    const normalized = normalizePhone(person.phone);
    line += `, ${escapeHtml(normalized ? formatPhone(normalized) : person.phone)}`;
  }
  if (person.isPrimary) line += ' <i>(asosiy)</i>';
  return line;
}

/** «Bartaraf etildi» — avval ogohlantirish olgan suhbatlarga. */
export function incidentResolved(input: {
  incident: Pick<Incident, 'id' | 'number' | 'title' | 'resolution'>;
  note: string | null;
  panelUrl: string;
}): { text: string; replyMarkup: TgReplyMarkup | null } {
  const lines = [
    `✅ <b>XAVF №${escapeHtml(input.incident.number)} bartaraf etildi</b>`,
    escapeHtml(input.incident.title),
  ];
  lines.push(
    input.incident.resolution === 'auto'
      ? 'Holat me‘yorga qaytdi (avtomatik).'
      : 'Mas‘ul «bartaraf etildi» deb belgiladi.',
  );
  if (input.note) lines.push(`📝 ${escapeHtml(input.note.slice(0, 500))}`);
  return {
    text: clip(lines.join('\n')),
    replyMarkup: openButton(input.panelUrl, input.incident.id),
  };
}

/** «Qayta ochildi» — muammo qaytdi. */
export function incidentReopened(input: {
  incident: Pick<Incident, 'id' | 'number' | 'title'>;
  note: string | null;
  panelUrl: string;
}): { text: string; replyMarkup: TgReplyMarkup | null } {
  const lines = [
    `🔁 <b>XAVF №${escapeHtml(input.incident.number)} qayta ochildi</b>`,
    escapeHtml(input.incident.title),
  ];
  if (input.note) lines.push(`📝 ${escapeHtml(input.note.slice(0, 500))}`);
  return {
    text: clip(lines.join('\n')),
    replyMarkup: openButton(input.panelUrl, input.incident.id),
  };
}

/**
 * «Panelda ochish» tugmasi.
 * ⚠️ Faqat `https://`: Telegram `http://localhost` kabi manzilli tugmani
 * rad etadi va BUTUN xabar 400 bilan qaytadi.
 */
export function openButton(
  panelUrl: string,
  incidentId: string,
): TgReplyMarkup | null {
  if (!/^https:\/\/[^\s/@]+/.test(panelUrl)) return null;
  return {
    inline_keyboard: [
      [
        {
          text: 'Panelda ochish',
          url: `${panelUrl}/incidents/${encodeURIComponent(incidentId)}`,
        },
      ],
    ],
  };
}

function formatTemperature(value: number): string {
  return `${(Math.round(Number(value) * 10) / 10).toString().replace('.', ',')} °C`;
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

// ════════════════════════ Suhbat matnlari ════════════════════════

/** Ulangan nishonning ko'rinishi (bot javoblarida). */
export interface LinkedSubjectLabel {
  fullName: string;
  /** «Tuman mas‘uli (masul.asaka)» yoki «Javobgar shaxs — Direktor». */
  caption: string;
}

export const BOT_TEXT = {
  contactButton: '📱 Telefon raqamni yuborish',
  loginButton: '🔑 Login va parol bilan kirish',

  welcome: (name: string | null) =>
    [
      `Assalomu alaykum${name ? `, <b>${escapeHtml(name)}</b>` : ''}!`,
      '',
      'Bu — <b>Issiqlik monitoring</b> tizimining rasmiy boti. Siz mas‘ul bo‘lgan obyektlarda xavf (sovuq xona, ishlamayotgan kotyol, uzilgan qurilma) aniqlansa, xabar shu yerga keladi.',
      '',
      'Ulanish uchun quyidagilardan birini tanlang:',
      '• <b>Telefon raqamni yuborish</b> — administrator sizni shu raqam bilan ro‘yxatga kiritgan bo‘lsa;',
      '• <b>Login va parol</b> — panelga kiradigan hisobingiz bo‘lsa.',
    ].join('\n'),

  askLogin:
    'Panelga kiradigan <b>loginingizni</b> yuboring.\n\nBekor qilish: /bekor',
  askPassword:
    '<b>Parolingizni</b> yuboring.\n🔒 Xavfsizlik uchun parol yozilgan xabar darhol o‘chiriladi.\n\nBekor qilish: /bekor',
  loginExpired: 'Kutish vaqti tugadi. Qaytadan boshlang: /login',
  loginFailed: (left: number) =>
    `❌ Login yoki parol noto‘g‘ri.${left > 0 ? ` Yana ${left} ta urinish qoldi.` : ''}\n\nQayta urinish: /login`,
  tooManyAttempts: (minutes: number) =>
    `⛔ Juda ko‘p noto‘g‘ri urinish. ${minutes} daqiqadan so‘ng qayta urinib ko‘ring.`,
  accountProblem: (message: string) => `❌ ${escapeHtml(message)}`,
  cancelled: 'Bekor qilindi.',
  passwordNotDeleted:
    '⚠️ Parol yozilgan xabarni o‘chira olmadim — iltimos, uni o‘zingiz o‘chiring.',

  foreignContact:
    '❌ Faqat <b>o‘zingizning</b> raqamingizni yuboring — pastdagi «Telefon raqamni yuborish» tugmasini bosing.',
  phoneNotFound: (phone: string) =>
    [
      `🔍 <b>${escapeHtml(phone)}</b> raqami tizimdagi mas‘ullar ro‘yxatida topilmadi.`,
      '',
      'Nima qilish mumkin:',
      '• administratorga murojaat qiling — u sizni «Tuman mas‘ullari» yoki «Javobgar shaxslar» bo‘limida shu raqam yoki Telegram username bilan kiritadi;',
      '• panelga kiradigan hisobingiz bo‘lsa — /login',
    ].join('\n'),

  linked: (subjects: LinkedSubjectLabel[]) =>
    [
      '✅ <b>Telegram ulandi.</b> Endi XAVF xabarlari shu yerga keladi.',
      '',
      ...subjects.map(
        (subject) =>
          `• <b>${escapeHtml(subject.fullName)}</b> — ${escapeHtml(subject.caption)}`,
      ),
      '',
      'Bu siz emasmisiz yoki xabar kerak emasmi? /chiqish',
    ].join('\n'),

  status: (subjects: LinkedSubjectLabel[]) =>
    subjects.length === 0
      ? 'Siz hali ulanmagansiz. Ulanish: /start'
      : [
          '🔔 <b>Bildirishnomalar yoqilgan</b>',
          '',
          ...subjects.map(
            (subject) =>
              `• <b>${escapeHtml(subject.fullName)}</b> — ${escapeHtml(subject.caption)}`,
          ),
          '',
          'Uzish: /chiqish',
        ].join('\n'),

  unlinked: (count: number) =>
    count > 0
      ? '🔕 Telegram uzildi — endi bu yerga XAVF xabarlari kelmaydi.\nQayta ulanish: /start'
      : 'Siz ulanmagansiz. Ulanish: /start',

  movedAway: (fullName: string) =>
    `⚠️ <b>${escapeHtml(fullName)}</b> hisobining bildirishnomalari boshqa Telegram akkauntiga o‘tkazildi. Bu siz qilmagan bo‘lsa — darhol administratorga xabar bering.`,

  unlinkedByAdmin: (fullName: string) =>
    `🔕 Administrator <b>${escapeHtml(fullName)}</b> uchun Telegram bildirishnomalarini uzdi.`,

  noNotificationsForRole:
    'ℹ️ Sizning rolingiz uchun XAVF xabarlari yuborilmaydi (faqat ko‘rish huquqi).',

  help: [
    '<b>Buyruqlar</b>',
    '/start — ulanish',
    '/login — login va parol bilan kirish',
    '/holat — kim sifatida ulangansiz',
    '/chiqish — bildirishnomalarni o‘chirish',
    '/bekor — joriy amalni bekor qilish',
  ].join('\n'),

  catchUp: (count: number) =>
    `📋 Hozir sizga tegishli <b>${count} ta</b> faol XAVF bor — ular quyida.`,
} as const;

/** Bot menyusidagi buyruqlar (`setMyCommands`). */
export const BOT_COMMANDS = [
  { command: 'start', description: 'Ulanish' },
  { command: 'login', description: 'Login va parol bilan kirish' },
  { command: 'holat', description: 'Kim sifatida ulanganman' },
  { command: 'chiqish', description: 'Bildirishnomalarni o‘chirish' },
  { command: 'yordam', description: 'Yordam' },
];
