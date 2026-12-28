import { decideSharedTokenChange } from './shared-token.helper';

describe('bitta qurilmada umumiy tokenni yopish / ochish', () => {
  const base = {
    current: true,
    lastTokenKind: 'personal' as const,
    sharedEnabled: true,
  };

  it('shaxsiy kalit bilan ulangan qurilmada — yopiladi', () => {
    expect(decideSharedTokenChange({ ...base, allow: false })).toEqual({
      kind: 'apply',
      allow: false,
    });
  });

  it('UMUMIY token bilan ulanayotgan qurilmada — yopilMAYDI (uzilib qolardi)', () => {
    expect(
      decideSharedTokenChange({
        ...base,
        allow: false,
        lastTokenKind: 'shared',
      }),
    ).toEqual({ kind: 'reject', reason: 'still_on_shared' });
  });

  it('hali ulanmagan qurilmada — yopilMAYDI (qaysi tokenda ekani noma‘lum)', () => {
    expect(
      decideSharedTokenChange({ ...base, allow: false, lastTokenKind: null }),
    ).toEqual({ kind: 'reject', reason: 'never_connected' });
  });

  it('qayta ochish — serverda umumiy token bo‘lsa', () => {
    expect(
      decideSharedTokenChange({
        ...base,
        current: false,
        allow: true,
        lastTokenKind: 'shared',
      }),
    ).toEqual({ kind: 'apply', allow: true });
  });

  it('qayta ochish — serverda umumiy token YO‘Q bo‘lsa rad etiladi', () => {
    expect(
      decideSharedTokenChange({
        ...base,
        current: false,
        allow: true,
        sharedEnabled: false,
      }),
    ).toEqual({ kind: 'reject', reason: 'shared_disabled' });
  });

  it.each([
    [true, true],
    [false, false],
  ])('holat o‘zgarmasa (%s → %s) — hech narsa yozilmaydi', (current, allow) => {
    expect(
      decideSharedTokenChange({
        current,
        allow,
        lastTokenKind: 'shared',
        sharedEnabled: false,
      }),
    ).toEqual({ kind: 'noop' });
  });
});
