import { applyDecorators } from '@nestjs/common';
import { MaxLength, MinLength, registerDecorator } from 'class-validator';
import { passwordProblem } from '../../helpers/password-policy.helper';

/**
 * YANGI PAROL — yaratish, almashtirish va admin tomonidan tiklashda.
 *
 * ⚠️ `LoginDto` ga QO'YILMAYDI: eski (zaifroq) parolli xodim tizimga kira
 * olmay qolardi. Qoida faqat yangi parolga tegishli.
 */
export function IsSafePassword(): PropertyDecorator {
  return applyDecorators(
    MinLength(8, { message: 'Parol kamida 8 belgi bo‘lishi kerak' }),
    MaxLength(128),
    (target: object, propertyName: string | symbol) =>
      registerDecorator({
        name: 'isSafePassword',
        target: target.constructor,
        propertyName: String(propertyName),
        validator: {
          validate: (value: unknown) =>
            typeof value === 'string' && passwordProblem(value) === null,
          defaultMessage: (args) =>
            (typeof args?.value === 'string' && passwordProblem(args.value)) ||
            'Parol noto‘g‘ri',
        },
      }),
  );
}
