import { AlertSeverity, IncidentKind } from '../../common/constants/enums';
import {
  escapeHtml,
  incidentAlert,
  incidentResolved,
  openButton,
  type IncidentAlertInput,
} from './telegram-messages';

function alertInput(
  overrides: Partial<IncidentAlertInput> = {},
): IncidentAlertInput {
  return {
    incident: {
      id: '11111111-1111-4111-8111-111111111111',
      number: '42',
      kind: IncidentKind.ROOM_LOW_TEMPERATURE,
      severity: AlertSeverity.CRITICAL,
      title: 'XAVF: HARORAT — Maktab <5> & bog‘cha',
      organizationName: 'Maktab <5> & bog‘cha',
      roomName: '2-sinf',
      deviceLabel: null,
      temperature: 12.34,
      currentTemperature: 11.96,
      threshold: 16,
      detectedAt: new Date('2026-12-01T03:15:00Z'),
      responsibleSnapshot: [
        {
          responsibleId: 'r1',
          fullName: 'Karimov Anvar',
          position: 'Direktor',
          employer: null,
          phone: '90 123 45 67',
          email: null,
          responsibilityType: 'director',
          isPrimary: true,
          via: 'organization',
        },
      ],
    },
    districtName: 'Asaka tumani',
    level: 0,
    showContacts: true,
    panelUrl: 'https://issiqlik.example.uz',
    ...overrides,
  };
}

describe('telegram-messages', () => {
  it('escapeHtml — HTML maxsus belgilari ekranlanadi', () => {
    expect(escapeHtml('a < b & "c" > d')).toBe(
      'a &lt; b &amp; &quot;c&quot; &gt; d',
    );
    expect(escapeHtml(null)).toBe('');
  });

  describe('incidentAlert', () => {
    it('⚠️ bazadagi matn ekranlanadi (aks holda Telegram 400 qaytarib, XAVF yo‘qolardi)', () => {
      const { text } = incidentAlert(alertInput());
      expect(text).toContain('Maktab &lt;5&gt; &amp; bog‘cha');
      expect(text).not.toContain('Maktab <5>');
    });

    it('asosiy ma’lumotlar: raqam, og‘irlik, xona, tuman, harorat, vaqt (Toshkent)', () => {
      const { text } = incidentAlert(alertInput());
      expect(text).toContain('YANGI XAVF');
      expect(text).toContain('№42');
      expect(text).toContain('Kritik');
      expect(text).toContain('2-sinf');
      expect(text).toContain('Asaka tumani');
      expect(text).toContain('12 °C'); // 11.96 → 12
      expect(text).toContain('me‘yor: 16 °C');
      expect(text).toContain('1-dekabr, 2026 08:15');
    });

    it('eskalatsiya darajasi sarlavhada', () => {
      const { text } = incidentAlert(alertInput({ level: 2 }));
      expect(text).toContain('ESKALATSIYA — 2-daraja');
    });

    it('⚠️ javobgar telefoni FAQAT kontakt ruxsati bilan', () => {
      expect(incidentAlert(alertInput()).text).toContain('+998 90 123 45 67');
      const hidden = incidentAlert(alertInput({ showContacts: false })).text;
      expect(hidden).toContain('Karimov Anvar');
      expect(hidden).not.toContain('123 45 67');
    });

    it('javobgari yo‘q obyekt — ochiq aytiladi', () => {
      const input = alertInput();
      input.incident.responsibleSnapshot = [];
      expect(incidentAlert(input).text).toContain(
        'javobgar shaxs biriktirilmagan',
      );
    });

    it('Telegram chegarasidan (4096) oshmaydi', () => {
      const input = alertInput();
      input.incident.organizationName = 'x'.repeat(10_000);
      expect(incidentAlert(input).text.length).toBeLessThanOrEqual(3800);
    });
  });

  describe('openButton', () => {
    it('https — tugma XAVF sahifasiga', () => {
      expect(openButton('https://panel.uz', 'abc')).toEqual({
        inline_keyboard: [
          [{ text: 'Panelda ochish', url: 'https://panel.uz/incidents/abc' }],
        ],
      });
    });

    it('⚠️ http / bo‘sh — tugma YO‘Q (Telegram butun xabarni rad etardi)', () => {
      expect(openButton('http://localhost:5173', 'abc')).toBeNull();
      expect(openButton('', 'abc')).toBeNull();
    });
  });

  it('incidentResolved — avtomatik/qo‘lda farqlanadi, izoh ekranlanadi', () => {
    const auto = incidentResolved({
      incident: { id: 'i', number: '7', title: 'T', resolution: 'auto' },
      note: null,
      panelUrl: '',
    });
    expect(auto.text).toContain('№7 bartaraf etildi');
    expect(auto.text).toContain('avtomatik');
    const manual = incidentResolved({
      incident: { id: 'i', number: '7', title: 'T', resolution: 'manual' },
      note: '<b>qozon</b> tozalandi',
      panelUrl: '',
    });
    expect(manual.text).toContain('&lt;b&gt;qozon&lt;/b&gt; tozalandi');
  });
});
