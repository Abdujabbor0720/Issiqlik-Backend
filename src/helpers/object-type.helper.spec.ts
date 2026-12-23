import type { Repository } from 'typeorm';
import type { ObjectType } from '../database/entities/catalog.entities';
import { ObjectTypeDirectoryService } from '../modules/geo/object-type-directory.service';
import { isSpecializedSchoolName } from './object-type.helper';

describe('isSpecializedSchoolName', () => {
  it.each([
    '54-idum',
    '54-IDUM',
    'IDUM 3',
    '12-maktab, IDUM',
    '7-ИДУМ',
    'Ixtisoslashtirilgan davlat umumta‘lim maktabi',
    'Ихтисослаштирилган мактаб',
  ])('«%s» — IDUM', (name) => {
    expect(isSpecializedSchoolName(name)).toBe(true);
  });

  it.each([
    '12-maktab',
    '5-sonli Maktabgacha ta‘lim muassasasi',
    'Vidumov nomli maktab',
    'придумать',
    '',
    null,
    undefined,
  ])('«%s» — IDUM emas', (name) => {
    expect(isSpecializedSchoolName(name)).toBe(false);
  });
});

describe('ObjectTypeDirectoryService — IDUM maktab qatorida', () => {
  const SCHOOL = { id: 'type-school', code: 'school', name: 'Maktab' };
  const OTHER = { id: 'type-other', code: 'other', name: 'Boshqa' };
  const COLLEGE = { id: 'type-college', code: 'college', name: 'Kollej' };

  function directory(rows = [SCHOOL, OTHER, COLLEGE]) {
    const repo = { find: jest.fn().mockResolvedValue(rows) };
    return new ObjectTypeDirectoryService(
      repo as unknown as Repository<ObjectType>,
    );
  }

  it('plata yuborgan `idum` kaliti maktabga moslanadi', async () => {
    await expect(directory().resolve('idum')).resolves.toEqual(SCHOOL);
    await expect(directory().resolve('IDUM')).resolves.toEqual(SCHOOL);
  });

  it('katalogda aynan shu kodli tur bo‘lsa — u ustun', async () => {
    const idum = { id: 'type-idum', code: 'idum', name: 'IDUM' };
    await expect(
      directory([SCHOOL, OTHER, idum]).resolve('idum'),
    ).resolves.toEqual(idum);
  });

  it('noma‘lum kalit avvalgidek e‘tiborsiz', async () => {
    await expect(directory().resolve('stadium')).resolves.toBeNull();
  });

  it('turi yo‘q yoki «Boshqa» IDUM — maktab', async () => {
    const service = directory();
    await expect(service.forInstitution('54-idum', null)).resolves.toBe(
      SCHOOL.id,
    );
    await expect(service.forInstitution('54-idum', OTHER.id)).resolves.toBe(
      SCHOOL.id,
    );
  });

  it('admin tanlagan boshqa turga tegilmaydi', async () => {
    await expect(
      directory().forInstitution('54-idum', COLLEGE.id),
    ).resolves.toBe(COLLEGE.id);
  });

  it('IDUM bo‘lmagan nom o‘zgarmaydi', async () => {
    const service = directory();
    await expect(service.forInstitution('12-maktab', OTHER.id)).resolves.toBe(
      OTHER.id,
    );
    await expect(service.forInstitution('12-maktab', null)).resolves.toBeNull();
  });

  it('maktab turi katalogda yo‘q bo‘lsa — berilgani qaytadi', async () => {
    await expect(
      directory([OTHER]).forInstitution('54-idum', OTHER.id),
    ).resolves.toBe(OTHER.id);
  });
});
