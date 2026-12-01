import {
  formatPhone,
  normalizePhone,
  normalizeUsername,
} from './telegram-identity';

describe('telegram-identity', () => {
  describe('normalizePhone', () => {
    it('har xil yozuv → bitta shakl (998XXXXXXXXX)', () => {
      for (const input of [
        '+998 90 123 45 67',
        '+998(90)123-45-67',
        '998901234567',
        '90 123 45 67',
        '901234567',
        ' +998 90 123.45.67 ',
      ]) {
        expect(normalizePhone(input)).toBe('998901234567');
      }
    });

    it('bo‘sh → null (maydon tozalanadi)', () => {
      expect(normalizePhone('')).toBeNull();
      expect(normalizePhone('   ')).toBeNull();
      expect(normalizePhone(null)).toBeNull();
      expect(normalizePhone(undefined)).toBeNull();
    });

    it('⚠️ harf aralashgan yoki chala raqam — undefined (jimgina kesilmaydi)', () => {
      expect(normalizePhone('90-ABC-12-34')).toBeUndefined();
      expect(normalizePhone('12345')).toBeUndefined();
      expect(normalizePhone('1234567890123456')).toBeUndefined();
    });

    it('boshqa davlat raqami (E.164) — o‘zgarmaydi', () => {
      expect(normalizePhone('+7 912 345 67 89')).toBe('79123456789');
    });
  });

  it('formatPhone', () => {
    expect(formatPhone('998901234567')).toBe('+998 90 123 45 67');
    expect(formatPhone('79123456789')).toBe('+79123456789');
    expect(formatPhone(null)).toBe('—');
  });

  describe('normalizeUsername', () => {
    it('@, havola va registr — bitta shakl', () => {
      for (const input of [
        '@Ali_Valiyev',
        'ali_valiyev',
        't.me/ali_valiyev',
        'https://t.me/Ali_Valiyev/',
        'http://telegram.me/ali_valiyev',
      ]) {
        expect(normalizeUsername(input)).toBe('ali_valiyev');
      }
    });

    it('bo‘sh → null', () => {
      expect(normalizeUsername('')).toBeNull();
      expect(normalizeUsername(null)).toBeNull();
    });

    it('Telegram qoidasiga zid → undefined', () => {
      expect(normalizeUsername('@ab')).toBeUndefined(); // juda qisqa
      expect(normalizeUsername('1ali_valiyev')).toBeUndefined(); // raqam bilan boshlanadi
      expect(normalizeUsername('ali valiyev')).toBeUndefined(); // bo'shliq
      expect(normalizeUsername('али_валиев')).toBeUndefined(); // kirill
      expect(normalizeUsername('a'.repeat(33))).toBeUndefined(); // juda uzun
    });
  });
});
