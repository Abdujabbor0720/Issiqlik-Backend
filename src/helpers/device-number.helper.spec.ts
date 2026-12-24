import { formatDeviceNumber, parseDeviceNumber } from './device-number.helper';

describe('modul nomeri', () => {
  it('uch xonali, «ID» bilan; 999 dan oshsa kesilmaydi', () => {
    expect(formatDeviceNumber(1)).toBe('ID001');
    expect(formatDeviceNumber(42)).toBe('ID042');
    expect(formatDeviceNumber(999)).toBe('ID999');
    expect(formatDeviceNumber(1000)).toBe('ID1000');
  });

  it('tumani noma‘lum modulda nomer yo‘q', () => {
    expect(formatDeviceNumber(null)).toBe('—');
    expect(formatDeviceNumber(undefined)).toBe('—');
  });

  it.each(['ID001', 'id001', 'id 1', 'ID-001', '№1', '№ 1', '1', '00001'])(
    'qidiruv: «%s» → 1',
    (search) => expect(parseDeviceNumber(search)).toBe(1),
  );

  it.each(['', 'ID', 'idum 1', 'esp32-001', '1a', '-1', '1234567890'])(
    'nomer emas: «%s»',
    (search) => expect(parseDeviceNumber(search)).toBeNull(),
  );
});
