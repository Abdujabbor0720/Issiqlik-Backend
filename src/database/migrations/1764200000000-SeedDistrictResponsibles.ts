import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * TUMAN MAS'ULLARI — har bir tuman/shahar uchun BOSHLANG'ICH hisob
 * (`operator` roli, o'z tumani bilan cheklangan).
 *
 * ⚠️⚠️ Bu yerda faqat bcrypt XESHI turadi (cost 12), ochiq parol EMAS.
 * Repozitoriya ommaviy: parollar 12 belgili kriptografik tasodifiy qator
 * (≈70 bit) va xeshdan ularni tiklash amalda imkonsiz. Ochiq parollar
 * ro'yxati faqat administratorga topshirilgan — kodda ham, jurnalda ham yo'q.
 *
 * ⚠️ Login — TUMAN NOMIDAN (`masul.boston`), proshivka kalitidan emas
 * (`boz`): mas'ul o'z loginidan qaysi tumanniki ekanini tanishi kerak.
 * Shakl «Tuman mas'ulini biriktirish» oynasining taklifi bilan bir xil.
 *
 * ⚠️ MAVJUD HISOBGA TEGILMAYDI: login band bo'lsa (qo'lda yaratilgan),
 * qator o'tkazib yuboriladi va jurnalda aytiladi — boshqa birovning paroli
 * jimgina almashtirilmaydi. Tumanda boshqa mas'ul bo'lsa ham hisob
 * yaratiladi: bitta tumanda bir nechta mas'ul — odatiy hol.
 *
 * ⚠️ F.I.Sh. o'rnida «<tuman> mas'uli» turadi: haqiqiy ism, telefon, email
 * va lavozim keyin «Tuman mas'ullari» sahifasida tahrirlanadi.
 *
 * ⚠️ YANGI (bo'sh) BAZADA tumanlar migratsiyadan KEYIN (bootstrap'da)
 * yaratiladi — bu migratsiya u yerda hech narsa yozmaydi.
 *
 * ⚠️ Bir marta ishlaydi (migratsiya), bootstrap'da EMAS: admin o'chirgan
 * hisob har deploy'da qayta tirilib qolmasligi kerak.
 */
const ACCOUNTS: ReadonlyArray<{
  districtKey: string;
  login: string;
  passwordHash: string;
}> = [
  {
    districtKey: 'andijon-sh',
    login: 'masul.andijonsh',
    passwordHash:
      '$2b$12$5hyJ3TQGGnOKnVnqBoP8M.kr1nn5K0Q950usDu71q7h754z3vYU.e',
  },
  {
    districtKey: 'andijon',
    login: 'masul.andijon',
    passwordHash:
      '$2b$12$iUsP3e2trz2Va3W1ZNCCa.fA8ASdNp3fzH.hjRHCHY8yDrtp9bpDi',
  },
  {
    districtKey: 'asaka',
    login: 'masul.asaka',
    passwordHash:
      '$2b$12$HviyRqi2pnMrmVVe/P2XIerMPM0SHh1eoDbAN5TarjfAxXNL4yLFi',
  },
  {
    districtKey: 'baliqchi',
    login: 'masul.baliqchi',
    passwordHash:
      '$2b$12$E/uJxf427w20qDPfVFKLHOWEpaTG/Zi7rcMoZdFjiMU8.rIAZJSLi',
  },
  {
    districtKey: 'boz',
    login: 'masul.boston',
    passwordHash:
      '$2b$12$zoAbXEydZqCrGvI2kU8QK.0n2V267F2EKEw5frG2KFQe4H/SHeS/y',
  },
  {
    districtKey: 'buloqboshi',
    login: 'masul.buloqboshi',
    passwordHash:
      '$2b$12$kDMelInfT.ESm6VqAIBSe.u8I/Plnk7CqiRw8YAQUvuKzYc3ssjTK',
  },
  {
    districtKey: 'izboskan',
    login: 'masul.izboskan',
    passwordHash:
      '$2b$12$ypP..kL3I.vIvsg.XAtvyepkKSpYQBS5WuZrmKAnKCZLBtmTH5.SO',
  },
  {
    districtKey: 'jalaquduq',
    login: 'masul.jalaquduq',
    passwordHash:
      '$2b$12$.dJvG60HNxOFfSs.BBuEcegslhPCvmo7u6JfLC0cSsZO8cJRZvqdi',
  },
  {
    districtKey: 'marhamat',
    login: 'masul.marhamat',
    passwordHash:
      '$2b$12$HCrfRHLibeJ5y/ISsQsr0.JHtZIqTJIqQBJ4aAwZ8VQXaPR0Aa48S',
  },
  {
    districtKey: 'oltinkol',
    login: 'masul.oltinkol',
    passwordHash:
      '$2b$12$EVcAZfuou6CBFnaD/UM0GemWa7L15X/gMW0B9Es7drZPxrJdHIWny',
  },
  {
    districtKey: 'paxtaobod',
    login: 'masul.paxtaobod',
    passwordHash:
      '$2b$12$SvK4liwAHLoX.g8RD6EIfeAD9diBuD5J3UUIgzhPh65r6rD4jHZJO',
  },
  {
    districtKey: 'qorgontepa',
    login: 'masul.qorgontepa',
    passwordHash:
      '$2b$12$KqMIQrG3P7ZTO6yH3ik3RevQ1a13RcfAk4MtAwVbLRCIsP34l5GUy',
  },
  {
    districtKey: 'shahrixon',
    login: 'masul.shahrixon',
    passwordHash:
      '$2b$12$v1ZDSfz9u9YYTud/0TV1UO5elo1bdhgvjnZ/DE2YHISmoc6TV9Gsu',
  },
  {
    districtKey: 'ulugnor',
    login: 'masul.ulugnor',
    passwordHash:
      '$2b$12$bU/vIvp85sNyoxAk9STU..8ouvcYzjY4krFUoEt61VApyUZHKMrL2',
  },
  {
    districtKey: 'xonobod-sh',
    login: 'masul.xonobodsh',
    passwordHash:
      '$2b$12$QjFt7/iH95GCqGxlkR4aqOmGLF1Jo/5npSo5lBjWXS9i/bToXozB6',
  },
  {
    districtKey: 'xojaobod',
    login: 'masul.xojaobod',
    passwordHash:
      '$2b$12$gFk9JjmuCKbQ6srbAdWdBOpP6dbs6ArzPF.VmxD0YNfWwLh8ZOLLC',
  },
];

const ACTOR = 'Tizim (migratsiya)';

export class SeedDistrictResponsibles1764200000000 implements MigrationInterface {
  name = 'SeedDistrictResponsibles1764200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const total = (await queryRunner.query(
      `SELECT COUNT(*)::int AS n FROM "districts"`,
    )) as Array<{ n: number }>;
    if (!total[0]?.n) return;

    const created: string[] = [];
    const skipped: string[] = [];

    for (const account of ACCOUNTS) {
      const [district] = (await queryRunner.query(
        `SELECT "id", "name", "kind" FROM "districts" WHERE "key" = $1`,
        [account.districtKey],
      )) as Array<{ id: string; name: string; kind: string }>;
      if (!district) {
        skipped.push(
          `${account.login} — tuman topilmadi (${account.districtKey})`,
        );
        continue;
      }

      // ⚠️ Login yagonaligi katta-kichik harfsiz (`UsersService.assertLoginFree`).
      const taken = (await queryRunner.query(
        `SELECT 1 FROM "users" WHERE LOWER("login") = LOWER($1)`,
        [account.login],
      )) as unknown[];
      if (taken.length > 0) {
        skipped.push(`${account.login} — login band, mavjud hisobga tegilmadi`);
        continue;
      }

      const fullName = `${district.name} mas‘uli`;
      const position =
        district.kind === 'city'
          ? 'Shahar issiqlik ta‘minoti mas‘uli'
          : 'Tuman issiqlik ta‘minoti mas‘uli';
      const [user] = (await queryRunner.query(
        `INSERT INTO "users"
           ("login", "password_hash", "full_name", "position", "role", "district_id", "is_active")
         VALUES ($1, $2, $3, $4, 'operator', $5, true)
         RETURNING "id"`,
        [account.login, account.passwordHash, fullName, position, district.id],
      )) as Array<{ id: string }>;

      await queryRunner.query(
        `INSERT INTO "audit_logs"
           ("actor_label", "action", "entity_name", "entity_id", "summary", "after")
         VALUES ($1, 'create', 'User', $2, $3, $4)`,
        [
          ACTOR,
          user.id,
          `Tuman mas‘uli hisobi yaratildi: ${fullName} (${account.login})`,
          JSON.stringify({
            login: account.login,
            role: 'operator',
            district: district.name,
          }),
        ],
      );
      created.push(account.login);
    }

    console.log(
      `SeedDistrictResponsibles: ${created.length} ta tuman mas‘uli yaratildi` +
        (skipped.length ? `; o‘tkazib yuborildi: ${skipped.join('; ')}` : ''),
    );
  }

  /**
   * ⚠️ Faqat HECH QACHON KIRMAGAN hisoblar o'chiriladi: kirgan mas'ulning
   * hisobi XAVF tarixi va audit jurnalida ishlatilgan bo'ladi.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "users"
        WHERE "login" = ANY($1) AND "role" = 'operator' AND "last_login_at" IS NULL`,
      [ACCOUNTS.map((account) => account.login)],
    );
  }
}
