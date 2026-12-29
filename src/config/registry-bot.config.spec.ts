import {
  resolveAdminApiKey,
  resolveRegistryBotSettings,
} from './registry-bot.config';

// ⚠️ Sintetik — haqiqiy tokenlar EMAS.
const TOKEN = `123456789:${'FakeToken_'.repeat(4)}`;
const alertBotToken = `987654321:${'OtherFake_'.repeat(4)}`;

describe('resolveRegistryBotSettings', () => {
  it('token to‘g‘ri — bot yoqiladi', () => {
    expect(resolveRegistryBotSettings({ token: TOKEN, alertBotToken })).toEqual(
      { enabled: true, configured: true, problems: [] },
    );
  });

  it('token yo‘q — jim o‘chiq, xato emas (eski bot tokeni ham bo‘sh bo‘lsa)', () => {
    expect(
      resolveRegistryBotSettings({ token: '', alertBotToken: '' }),
    ).toEqual({ enabled: false, configured: false, problems: [] });
  });

  it.each([
    ['token shakli buzuq', 'abc', alertBotToken],
    ['eski bot tokeni bilan bir xil', TOKEN, TOKEN],
  ])('%s — faqat bot o‘chadi', (_name, token, alert) => {
    const settings = resolveRegistryBotSettings({
      token,
      alertBotToken: alert,
    });
    expect(settings.enabled).toBe(false);
    expect(settings.problems).toHaveLength(1);
    expect(settings.problems.join()).not.toContain(TOKEN);
  });
});

describe('resolveAdminApiKey', () => {
  const key = 'k'.repeat(40);
  it.each([
    ['bo‘sh', '', [], null, false],
    ['to‘g‘ri', key, ['boshqa'], key, false],
    ['qisqa', 'qisqa', [], null, true],
    ['boshqa sir bilan bir xil', key, [key], null, true],
  ])('%s', (_name, value, otherSecrets, expected, hasProblem) => {
    const result = resolveAdminApiKey({ key: value, otherSecrets });
    expect(result.key).toBe(expected);
    expect(result.problem !== null).toBe(hasProblem);
  });
});
