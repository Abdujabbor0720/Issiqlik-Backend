import { LoginThrottle } from './login-throttle.service';

describe('LoginThrottle — xato parol hisobi', () => {
  const T = 1_000_000;

  it('7 ta xatodan keyin faqat O‘SHA manzil kutadi', () => {
    const throttle = new LoginThrottle();
    for (let i = 0; i < 6; i += 1) throttle.fail('masul', '1.1.1.1', T);
    expect(throttle.secondsLeft('masul', '1.1.1.1', T)).toBe(0);
    expect(throttle.fail('Masul', '1.1.1.1', T)).toBe(7);
    expect(throttle.secondsLeft('masul', '1.1.1.1', T)).toBe(180);
    // Egasi boshqa joydan bemalol kiradi.
    expect(throttle.secondsLeft('masul', '2.2.2.2', T)).toBe(0);
    expect(throttle.secondsLeft('masul', '1.1.1.1', T + 180_000)).toBe(0);
  });

  it('to‘g‘ri parol va uzoq tanaffus hisobni tozalaydi', () => {
    const throttle = new LoginThrottle();
    throttle.fail('a', 'ip', T);
    throttle.clear('a', 'ip');
    expect(throttle.fail('a', 'ip', T)).toBe(1);
    expect(throttle.fail('a', 'ip', T + 16 * 60_000)).toBe(1);
  });
});
