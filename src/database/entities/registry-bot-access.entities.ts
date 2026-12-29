import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * SOZLAR BOTI SOZLAMASI — BITTA qator (`id = 1`, bazada CHECK).
 *
 * ⚠️ Kirish kodi OCHIQ saqlanadi: bosh administrator uni panelda ko'ra
 * olishi kerak (biznes qarori). Kodning o'zi yetarli emas — kirish uchun
 * `user_id` ham `registry_bot_users` da bo'lishi shart.
 * ⚠️ Kod jurnalga ham, auditga ham, botning xabariga ham YOZILMAYDI.
 */
@Entity('registry_bot_settings')
export class RegistryBotSetting {
  @PrimaryColumn({ type: 'smallint' })
  id!: number;

  @Column({ type: 'varchar', length: 64, name: 'access_code', nullable: true })
  accessCode!: string | null;

  /**
   * Kod har almashganda oshadi. Sessiya qaysi versiya bilan ochilganini
   * eslaydi — kod almashsa, eski kod bilan kirganlar DARHOL uziladi.
   */
  @Column({ type: 'int', name: 'code_version', default: 0 })
  codeVersion!: number;

  @Column({ type: 'timestamptz', name: 'code_updated_at', nullable: true })
  codeUpdatedAt!: Date | null;

  @Column({
    type: 'varchar',
    length: 200,
    name: 'code_updated_by',
    nullable: true,
  })
  codeUpdatedBy!: string | null;
}

/**
 * BOTGA RUXSAT ETILGANLAR — qator bor = ruxsat bor.
 *
 * ⚠️ `registry_bot_sessions` ichidagi ustun EMAS: bot sessiyani to'liq
 * saqlaydi va panelda endigina olib tashlangan ruxsatni qaytarib qo'yardi.
 */
@Entity('registry_bot_users')
export class RegistryBotUser {
  /** Telegram `user_id`. */
  @PrimaryColumn({ type: 'bigint', name: 'user_id' })
  userId!: string;

  /** Panelda yozilgan ism (bo'sh bo'lsa Telegram'dagisi ko'rsatiladi). */
  @Column({ type: 'varchar', length: 128, nullable: true })
  label!: string | null;

  @Column({ type: 'varchar', length: 200, name: 'added_by', nullable: true })
  addedBy!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;
}
