import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { DataSource } from 'typeorm';
import { AuditAction } from '../../common/constants/enums';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import {
  RegistryBotSetting,
  RegistryBotUser,
} from '../../database/entities/registry-bot-access.entities';
import { User } from '../../database/entities/user.entity';
import { AuditService } from '../audit/audit.service';

/** Bot har yangilanishda so'raydigan holat. */
export interface BotAccess {
  /** `null` — kod hali o'rnatilmagan, hech kim kira olmaydi. */
  code: string | null;
  codeVersion: number;
  allowed: boolean;
}

export interface BotUserRow {
  userId: string;
  label: string | null;
  /** Telegram'dagi ism va username (botga yozgan bo'lsa). */
  telegramName: string | null;
  username: string | null;
  addedBy: string | null;
  createdAt: Date;
  /** Hozir botga kirgan holatdami. */
  active: boolean;
}

export interface BotRequestRow {
  userId: string;
  telegramName: string | null;
  username: string | null;
  requestedAt: Date;
}

export interface BotAccessOverview {
  code: string | null;
  codeUpdatedAt: Date | null;
  codeUpdatedBy: string | null;
  users: BotUserRow[];
  /** To'g'ri kod kiritgan, lekin ruxsati yo'q odamlar. */
  requests: BotRequestRow[];
}

const SETTING_ID = 1;

/**
 * SOZLAR BOTIGA KIRISH — kod va ruxsat etilganlar (paneldan boshqariladi).
 *
 * ⚠️⚠️ KESH YO'Q: bot har yangilanishda bazadan o'qiydi. Shuning uchun kod
 * almashishi va ruxsat olinishi restart'siz, DARHOL va serverning hamma
 * nusxasida kuchga kiradi.
 * ⚠️⚠️ KODNING O'ZI auditga ham, jurnalga ham yozilmaydi: ularni bosh
 * administrator bo'lmaganlar ham o'qiydi.
 */
@Injectable()
export class RegistryBotAccessService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  async check(userId: string): Promise<BotAccess> {
    const rows = await this.dataSource.query<
      Array<{ code: string | null; version: number | null; allowed: boolean }>
    >(
      `SELECT s.access_code AS code, s.code_version AS version,
              EXISTS (SELECT 1 FROM registry_bot_users u WHERE u.user_id = $1) AS allowed
         FROM (SELECT 1) one
         LEFT JOIN registry_bot_settings s ON s.id = ${SETTING_ID}`,
      [userId],
    );
    const row = rows[0];
    return {
      code: row?.code ?? null,
      codeVersion: row?.version ?? 0,
      allowed: row?.allowed ?? false,
    };
  }

  async overview(): Promise<BotAccessOverview> {
    const [setting, users, requests] = await Promise.all([
      this.dataSource
        .getRepository(RegistryBotSetting)
        .findOne({ where: { id: SETTING_ID } }),
      this.dataSource.query<BotUserRow[]>(
        `SELECT u.user_id AS "userId", u.label, u.added_by AS "addedBy",
                u.created_at AS "createdAt",
                s.full_name AS "telegramName", s.username,
                COALESCE(s.authorized_until > now()
                  AND s.code_version = (SELECT code_version FROM registry_bot_settings WHERE id = ${SETTING_ID}),
                  false) AS active
           FROM registry_bot_users u
           LEFT JOIN registry_bot_sessions s ON s.user_id = u.user_id
          ORDER BY u.created_at, u.user_id`,
      ),
      this.dataSource.query<BotRequestRow[]>(
        `SELECT s.user_id AS "userId", s.full_name AS "telegramName",
                s.username, s.requested_at AS "requestedAt"
           FROM registry_bot_sessions s
          WHERE s.requested_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM registry_bot_users u WHERE u.user_id = s.user_id)
          ORDER BY s.requested_at DESC
          LIMIT 50`,
      ),
    ]);
    return {
      code: setting?.accessCode ?? null,
      codeUpdatedAt: setting?.codeUpdatedAt ?? null,
      codeUpdatedBy: setting?.codeUpdatedBy ?? null,
      users,
      requests,
    };
  }

  /** ⚠️ Aynan o'sha kod qayta saqlansa — hech kim botdan chiqarilmaydi. */
  async setCode(code: string, actor: AuthUser): Promise<void> {
    await this.assertNotPanelPassword(code, actor);
    const [changed] = await this.dataSource.query<Array<{ version: number }>>(
      `INSERT INTO registry_bot_settings
              (id, access_code, code_version, code_updated_at, code_updated_by)
       VALUES (${SETTING_ID}, $1, 1, now(), $2)
       ON CONFLICT (id) DO UPDATE
          SET access_code = EXCLUDED.access_code,
              code_version = registry_bot_settings.code_version + 1,
              code_updated_at = EXCLUDED.code_updated_at,
              code_updated_by = EXCLUDED.code_updated_by
        WHERE registry_bot_settings.access_code IS DISTINCT FROM EXCLUDED.access_code
       RETURNING code_version AS version`,
      [code, actorName(actor)],
    );
    if (!changed) return;
    await this.audit.log({
      actor,
      action: AuditAction.UPDATE,
      entityName: 'RegistryBotSetting',
      // ⚠️ Kodning o'zi YOZILMAYDI.
      summary: 'Sozlar bot: kirish kodi almashtirildi',
    });
  }

  async addUser(
    userId: string,
    label: string | undefined,
    actor: AuthUser,
  ): Promise<void> {
    const result = await this.dataSource
      .createQueryBuilder()
      .insert()
      .into(RegistryBotUser)
      .values({ userId, label: label || null, addedBy: actorName(actor) })
      .orIgnore()
      .returning('user_id')
      .execute();
    if ((result.raw as unknown[]).length === 0) {
      throw new ConflictException(`${userId} ro‘yxatda allaqachon bor`);
    }
    await this.audit.log({
      actor,
      action: AuditAction.CREATE,
      entityName: 'RegistryBotUser',
      summary: `Sozlar bot: ${userId} ga ruxsat berildi`,
      after: { userId, label: label || null },
    });
  }

  /** ⚠️ Odam o'sha zahoti uziladi: bot ruxsatni har xabarda tekshiradi. */
  async removeUser(userId: string, actor: AuthUser): Promise<void> {
    const result = await this.dataSource
      .getRepository(RegistryBotUser)
      .delete({ userId });
    if (!result.affected) {
      throw new NotFoundException(`${userId} ro‘yxatda yo‘q`);
    }
    // Eski so'rovi bilan «Ruxsat so'raganlar» ga qaytib qolmasin.
    await this.dataSource.query(
      `UPDATE registry_bot_sessions
          SET requested_at = NULL, authorized_until = NULL
        WHERE user_id = $1`,
      [userId],
    );
    await this.audit.log({
      actor,
      action: AuditAction.DELETE,
      entityName: 'RegistryBotUser',
      summary: `Sozlar bot: ${userId} ruxsati olib tashlandi`,
      before: { userId },
    });
  }

  /**
   * ⚠️ Kirish kodi panel parolidan BOSHQA bo'lishi shart: kod bir necha
   * odamga aytiladi, parol esa — butun tizimning kaliti.
   */
  private async assertNotPanelPassword(
    code: string,
    actor: AuthUser,
  ): Promise<void> {
    const user = await this.dataSource
      .getRepository(User)
      .createQueryBuilder('user')
      .select(['user.id'])
      .addSelect('user.passwordHash')
      .where('user.id = :id', { id: actor.id })
      .getOne();
    const envPassword = this.config.get<string>('admin.password') ?? '';
    if (
      sameText(code, envPassword) ||
      (user && (await bcrypt.compare(code, user.passwordHash)))
    ) {
      throw new BadRequestException(
        'Kirish kodi panel parolidan BOSHQA bo‘lishi shart',
      );
    }
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function actorName(actor: AuthUser): string {
  return `${actor.fullName} (${actor.login})`.slice(0, 200);
}
