import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * SOZLAR BOTI SESSIYASI — bitta Telegram foydalanuvchisi, bitta qator.
 *
 * ⚠️ XAVF botining `telegram_chats` jadvalidan ALOHIDA: u yerda qator —
 * «bildirishnoma oluvchi», bu yerda — «pasportni tahrirlovchi». Bitta
 * jadvalda bo'lsa, bir botdan chiqish ikkinchisini ham uzib qo'yardi.
 *
 * ⚠️ Holat BAZADA: server qayta ishga tushganda kiritilayotgan qoralama
 * yo'qolmaydi va noto'g'ri kod bloki ham restart bilan yechilib ketmaydi.
 */
@Entity('registry_bot_sessions')
export class RegistryBotSession {
  /** Telegram `user_id` (shaxsiy suhbatda `chat_id` bilan bir xil). */
  @PrimaryColumn({ type: 'bigint', name: 'user_id' })
  userId!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  username!: string | null;

  @Column({ type: 'varchar', length: 128, name: 'full_name', nullable: true })
  fullName!: string | null;

  /** Ketma-ket noto'g'ri kodlar soni. */
  @Column({ type: 'int', default: 0 })
  failures!: number;

  @Column({ type: 'timestamptz', name: 'blocked_until', nullable: true })
  blockedUntil!: Date | null;

  @Column({ type: 'timestamptz', name: 'authorized_until', nullable: true })
  authorizedUntil!: Date | null;

  /** Sessiya kirish kodining qaysi versiyasi bilan ochilgan. */
  @Column({ type: 'int', name: 'code_version', nullable: true })
  codeVersion!: number | null;

  /**
   * To'g'ri kod kiritgan, lekin ruxsati yo'q — paneldagi «Ruxsat
   * so'raganlar» ro'yxatida ko'rinadi.
   */
  @Column({ type: 'timestamptz', name: 'requested_at', nullable: true })
  requestedAt!: Date | null;

  /** Suhbat holati: qadam, tanlovlar va saqlanmagan qoralama. */
  @Column({ type: 'jsonb', nullable: true })
  state!: Record<string, unknown> | null;

  /**
   * EKRAN RAQAMI — har chizishda oshadi va har tugmaga yoziladi.
   * Eski ekrandagi (yoki ikki marta bosilgan) tugma shu bilan rad etiladi.
   */
  @Column({ type: 'int', default: 0 })
  rev!: number;

  @Column({ type: 'bigint', name: 'screen_message_id', nullable: true })
  screenMessageId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
