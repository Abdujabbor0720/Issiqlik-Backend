/**
 * `device-contract.e2e-spec.ts` UCHUN QO'SHIMCHA MUHIT — spec'ning BIRINCHI
 * importi, ya'ni `AppModule` yuklanishidan OLDIN ishlaydi.
 *
 * ⚠️ Umumiy `e2e-env.ts` umumiy tokenni o'chirib qo'yadi. Bu spec esa
 * «umumiy token bilan kelgan YANGI qurilma avtomatik ro'yxatga olinmaydi»
 * xatti-harakatini tekshiradi — buning uchun token yoqilgan bo'lishi shart.
 * Jest har test faylini alohida `process.env` nusxasida yuritadi: boshqa
 * spec'larga ta'sir qilmaydi.
 */
export const SHARED_DEVICE_TOKEN = 'contract-shared-token-0123456789';

process.env.DEVICE_SHARED_TOKEN = SHARED_DEVICE_TOKEN;
process.env.TRUST_PROXY = 'loopback';
process.env.DEVICE_RATE_LIMIT_PER_MIN = '20';
process.env.DEVICE_IP_RATE_LIMIT_PER_MIN = '1000';
