import { DeviceType, FuelType } from '../common/constants/enums';
import {
  effectivePassport,
  parsePassportPatch,
} from './device-passport.helper';

const NOW = new Date('2026-12-29T10:00:00Z');
const parse = (raw: unknown) => parsePassportPatch(raw, NOW);
const fieldsOf = (raw: unknown) => parse(raw).errors.map((e) => e.field);

describe('parsePassportPatch', () => {
  it('to‘g‘ri qiymatlarni yagona shaklga keltiradi', () => {
    const { value, errors } = parse({
      org_name: '  12-maktab  ',
      boiler_brand: 'Buderus',
      fuel_type: 'gas',
      address: 'Navoiy ko‘chasi, 5',
      lat: '40.7821',
      lng: 72.3442,
      power_kw: '250,5',
      install_year: '2015',
      responsible_name: 'Ali Valiyev',
      responsible_phone: '90 123-45-67',
      device_kind: 'xona',
    });
    expect(errors).toEqual([]);
    expect(value).toEqual({
      org_name: '12-maktab',
      boiler_brand: 'Buderus',
      fuel_type: 'gas',
      address: 'Navoiy ko‘chasi, 5',
      lat: 40.7821,
      lng: 72.3442,
      power_kw: 250.5,
      install_year: 2015,
      responsible_name: 'Ali Valiyev',
      responsible_phone: '+998 90 123 45 67',
      device_kind: 'xona',
    });
  });

  it('HTML matn rad etilmaydi — u faqat chiqishda qochiriladi', () => {
    expect(parse({ org_name: '<b>test</b>' }).value.org_name).toBe(
      '<b>test</b>',
    );
  });

  it.each([
    [{ device_id: 'boshqa' }, 'device_id'],
    [{ token: 'x' }, 'token'],
    [{ responsible_phone: '12345' }, 'responsible_phone'],
    [{ responsible_phone: '99890123456' }, 'responsible_phone'],
    [{ responsible_phone: '90-ABC-45-67' }, 'responsible_phone'],
    [{ responsible_name: '901234567' }, 'responsible_name'],
    [{ responsible_name: null }, 'responsible_name'],
    [{ responsible_phone: '' }, 'responsible_phone'],
    [{ install_year: 2027 }, 'install_year'],
    [{ install_year: 1900 }, 'install_year'],
    [{ install_year: '2015.5' }, 'install_year'],
    [{ power_kw: 0 }, 'power_kw'],
    [{ power_kw: -5 }, 'power_kw'],
    [{ power_kw: 'ko‘p' }, 'power_kw'],
    [{ fuel_type: 'uran' }, 'fuel_type'],
    [{ device_kind: 'boiler' }, 'device_kind'],
    // Kenglik va uzunlik joyi almashgan.
    [{ lat: 72.3442, lng: 40.7821 }, 'lat'],
    [{ lat: 40.7821 }, 'lat'],
    [{ lat: 40.7821, lng: null }, 'lat'],
    [{ address: 'a'.repeat(301) }, 'address'],
    [{}, 'body'],
    [[], 'body'],
    [null, 'body'],
  ])('rad etadi: %j', (raw, field) => {
    expect(fieldsOf(raw)).toContain(field);
  });

  it('ixtiyoriy maydonni tozalash mumkin, nuqtani — juft', () => {
    const { value, errors } = parse({ address: '', lat: null, lng: null });
    expect(errors).toEqual([]);
    expect(value).toEqual({ address: null, lat: null, lng: null });
  });
});

describe('effectivePassport', () => {
  const base = { orgName: '12-maktab', deviceKind: DeviceType.KOTYOL };

  it('ulangan kotyol modulida kotyol yozuvi birinchi, bo‘shi pasportdan', () => {
    const view = effectivePassport({
      ...base,
      mirrorsBoiler: true,
      boiler: { address: 'Paneldagi', fuel_type: FuelType.COAL },
      passport: { address: 'Botdagi', power_kw: 100 },
    });
    expect(view.address).toBe('Paneldagi');
    expect(view.power_kw).toBe(100);
  });

  it('xona modulida pasport birinchi, kotyol markasi kotyoldan olinmaydi', () => {
    const view = effectivePassport({
      ...base,
      deviceKind: DeviceType.XONA,
      mirrorsBoiler: false,
      boiler: { address: 'Bino', boiler_brand: 'Buderus', lat: 40, lng: 72 },
      passport: { responsible_name: 'Ali', lat: 41, lng: null },
    });
    expect(view.address).toBe('Bino');
    expect(view.boiler_brand).toBeNull();
    expect(view.responsible_name).toBe('Ali');
    // Nuqta yarimta pasportdan emas, butun holda kotyoldan.
    expect([view.lat, view.lng]).toEqual([40, 72]);
  });

  it('qo‘lda belgilangan tur plata aytganidan ustun', () => {
    const view = effectivePassport({
      ...base,
      mirrorsBoiler: false,
      boiler: null,
      passport: { device_kind: DeviceType.XONA },
    });
    expect(view.device_kind).toBe('xona');
  });
});
