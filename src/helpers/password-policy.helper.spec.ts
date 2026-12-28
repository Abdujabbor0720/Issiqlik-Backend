import { isLeakedPassword, passwordProblem } from './password-policy.helper';

describe('parol qoidasi', () => {
  it.each(['faqatharflar', '1234567890'])('rad etiladi: %s', (value) => {
    expect(passwordProblem(value)).toContain('harf');
  });

  it.each(['Parol123', 'admin12345', 'Operator2026'])(
    'oson parol rad etiladi: %s',
    (value) => expect(passwordProblem(value)).toContain('oson'),
  );

  it('oddiy yaxshi parol o‘tadi (kirill harfi ham)', () => {
    expect(passwordProblem('kuzgi-olma-47')).toBeNull();
    expect(passwordProblem('олмазор47')).toBeNull();
  });

  it('ochiq kodda ko‘ringan parolni taniydi', () => {
    expect(isLeakedPassword('operator2026')).toBe(true);
    expect(isLeakedPassword('kuzgi-olma-47')).toBe(false);
  });
});
