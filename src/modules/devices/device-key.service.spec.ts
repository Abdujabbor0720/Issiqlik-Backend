import {
  DEVICE_API_KEY_PATTERN,
  DeviceKeyService,
  isValidDeviceApiKey,
} from './device-key.service';

/**
 * ⚠️ Proshivka `T<token>` buyrug'ida faqat 16–128 belgili `[A-Za-z0-9_-]`
 * tokenni qabul qiladi. Panel boshqa formatdagi kalitni saqlasa yoki
 * generatsiya qilsa, uni qurilmaga yozib bo'lmasdi.
 */
describe('DeviceKeyService — kalit formati', () => {
  const keys = new DeviceKeyService();

  it('generatsiya qilingan kalit proshivka formatiga mos (32 belgili hex)', () => {
    for (let i = 0; i < 50; i += 1) {
      const key = keys.generate();
      expect(key).toMatch(/^[0-9a-f]{32}$/);
      expect(isValidDeviceApiKey(key)).toBe(true);
    }
  });

  it.each([
    'a'.repeat(16),
    'A'.repeat(128),
    'Qx7mN2pLk9vRtY4wZ8aBc3dEf5gHj6i',
    'e2e-kotyol-token_0123456789',
  ])('qabul qilinadi: %s', (key) => {
    expect(isValidDeviceApiKey(key)).toBe(true);
  });

  it.each([
    ['15 belgi', 'a'.repeat(15)],
    ['129 belgi', 'a'.repeat(129)],
    ['bo‘shliq', 'abcdefgh ijklmnop'],
    ['nuqta', 'abcdefgh.ijklmnop'],
    ['base64 belgisi', 'abcdefghijklmnop+/='],
    ['kirill', 'абвгдеёжзийклмноп'],
  ])('rad etiladi: %s', (_label, key) => {
    expect(isValidDeviceApiKey(key)).toBe(false);
  });

  it('naqsh langarlangan (qisman moslik o‘tmaydi)', () => {
    expect(DEVICE_API_KEY_PATTERN.test(`ok-${'a'.repeat(20)} !`)).toBe(false);
  });

  it('hash — kalit formatiga bog‘liq emas (qurilma tokeni rad etilmaydi)', () => {
    // ⚠️ Qurilmadan kelgan eski formatli token ham solishtiriladi.
    const legacy = 'eski token/+=';
    expect(keys.matches(legacy, keys.hash(legacy))).toBe(true);
  });
});
