import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from './base.entity';
import { ResponsiblePerson } from './responsible.entities';
import { User } from './user.entity';

/** Bot suhbatining kutish bosqichi (login + parol bilan kirish). */
export type TelegramChatState = 'await_login' | 'await_password';

/** Ulanish qanday isbotlangan. */
export type TelegramLinkMethod = 'login' | 'phone' | 'username';

export type TelegramOutboxStatus = 'pending' | 'sent' | 'failed';

/**
 * TELEGRAM SUHBATI — botni /start bilan ochgan har bir Telegram akkaunti.
 *
 * ⚠️⚠️ FAQAT SHAXSIY (private) suhbat: guruh yoki kanal hech qachon
 * yozilmaydi va ulanmaydi. Aks holda botni guruhga qo'shgan har kim XAVF
 * xabarlarini butun guruhga oqizib yuborardi.
 *
 * ⚠️ `phone` — FAQAT egasi o'zi yuborgan kontaktdan (`contact.user_id ===
 * from.id`), ya'ni Telegram tasdiqlagan raqam. Begonaning kontaktini
 * forward qilib, uning nomidan ulanib bo'lmaydi.
 *
 * ⚠️ `isBlocked` — foydalanuvchi botni bloklagan (403). Xabar yuborish
 * to'xtaydi; u qayta /start bossa — o'zi tiklanadi.
 */
@Entity('telegram_chats')
export class TelegramChat extends BaseEntity {
  /** Telegram chat id (shaxsiy suhbatda = foydalanuvchi id). `bigint` → matn. */
  @Index('UQ_telegram_chats_chat_id', { unique: true })
  @Column({ type: 'bigint', name: 'chat_id' })
  chatId!: string;

  /** Joriy username (kichik harfda), Telegram har xabarda yuboradi. */
  @Index('IDX_telegram_chats_username')
  @Column({ type: 'varchar', length: 32, nullable: true })
  username!: string | null;

  @Column({ type: 'varchar', length: 128, name: 'first_name', nullable: true })
  firstName!: string | null;

  @Column({ type: 'varchar', length: 128, name: 'last_name', nullable: true })
  lastName!: string | null;

  /** Tasdiqlangan raqam (`998901234567`). */
  @Index('IDX_telegram_chats_phone')
  @Column({ type: 'varchar', length: 16, nullable: true })
  phone!: string | null;

  @Column({ type: 'boolean', name: 'is_blocked', default: false })
  isBlocked!: boolean;

  @Column({ type: 'varchar', length: 16, nullable: true })
  state!: TelegramChatState | null;

  /**
   * Parol kutilayotganda — kiritilgan LOGIN (parol EMAS).
   * ⚠️ Parol hech qachon bazaga ham, jurnalga ham yozilmaydi.
   */
  @Column({ type: 'varchar', length: 64, name: 'state_login', nullable: true })
  stateLogin!: string | null;

  @Column({ type: 'timestamptz', name: 'state_expires_at', nullable: true })
  stateExpiresAt!: Date | null;

  /**
   * SUHBAT BO'YICHA URINISHLAR — parol tanlash hujumiga qarshi.
   *
   * ⚠️ Hisob bo'yicha cheklov (`users.failed_attempts`) ham ishlaydi, lekin
   * u bitta loginni himoyalaydi; bu esa bitta Telegram akkauntidan KO'P
   * loginni sinab chiqishni to'xtatadi.
   */
  @Column({ type: 'int', name: 'login_failures', default: 0 })
  loginFailures!: number;

  @Column({
    type: 'timestamptz',
    name: 'login_window_started_at',
    nullable: true,
  })
  loginWindowStartedAt!: Date | null;
}

/**
 * ULANISH — «shu Telegram suhbati shu foydalanuvchi YOKI javobgar shaxs».
 *
 * ⚠️⚠️ NISHON IKKI XIL (`responsible_assignments` bilan bir xil naqsh):
 * panel hisobi (`userId`) YOKI javobgar shaxs (`responsibleId`) — bittasi,
 * ikkalasi emas (bazada CHECK). Javobgar shaxs ko'pincha panelga
 * kirmaydi, lekin XAVF xabarini aynan u olishi kerak.
 *
 * ⚠️ Bitta nishon — BITTA suhbat (qisman yagona indeks). Boshqa
 * akkauntdan qayta ulansa, ulanish O'SHA qatorda ko'chadi va eski suhbatga
 * ogohlantirish boradi (o'g'irlik bo'lsa — darhol bilinadi).
 * Bitta suhbat esa bir nechta nishonga ulanishi mumkin (tuman mas'uli
 * ayni paytda biror maktabning javobgari ham bo'lsa).
 */
@Entity('telegram_links')
export class TelegramLink extends BaseEntity {
  @Index('IDX_telegram_links_chat_id')
  @Column({ type: 'uuid', name: 'chat_id' })
  chatId!: string;

  @ManyToOne(() => TelegramChat, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chat_id' })
  chat!: TelegramChat;

  @Column({ type: 'uuid', name: 'user_id', nullable: true })
  userId!: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'user_id' })
  user!: User | null;

  @Column({ type: 'uuid', name: 'responsible_id', nullable: true })
  responsibleId!: string | null;

  @ManyToOne(() => ResponsiblePerson, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'responsible_id' })
  responsible!: ResponsiblePerson | null;

  @Column({ type: 'varchar', length: 16 })
  method!: TelegramLinkMethod;
}

/**
 * YUBORISH NAVBATI (outbox).
 *
 * ⚠️⚠️ XAVF dvigateli Telegram'ni KUTMAYDI: xabar shu jadvalga yoziladi va
 * alohida jarayon uni yuboradi. To'g'ridan-to'g'ri yuborilsa, Telegram
 * sekinlashganda (yoki 429 berganda) butun XAVF sikli to'xtab qolardi,
 * server qayta ishga tushganda esa yuborilmagan xabar izsiz yo'qolardi.
 *
 * ⚠️ `dedupeKey` YAGONA: qayta baholash, ikki server nusxasi yoki qayta
 * urinish bitta suhbatga bitta xabarni ikki marta yubora olmaydi.
 */
@Entity('telegram_outbox')
export class TelegramOutbox extends BaseEntity {
  @Column({ type: 'uuid', name: 'chat_id' })
  chatId!: string;

  @ManyToOne(() => TelegramChat, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chat_id' })
  chat!: TelegramChat;

  @Index('UQ_telegram_outbox_dedupe_key', { unique: true })
  @Column({ type: 'varchar', length: 200, name: 'dedupe_key' })
  dedupeKey!: string;

  /** Qaysi XAVF haqida (hisobot va «bartaraf etildi» xabari uchun). */
  @Index('IDX_telegram_outbox_incident_id')
  @Column({ type: 'uuid', name: 'incident_id', nullable: true })
  incidentId!: string | null;

  /** `incident` — XAVF ogohlantirishi; qolganlari — xizmat xabarlari. */
  @Column({ type: 'varchar', length: 16, default: 'incident' })
  kind!: string;

  /** HTML (`parse_mode: HTML`), allaqachon ekranlangan. */
  @Column({ type: 'text' })
  text!: string;

  /** Inline tugmalar (`reply_markup`). */
  @Column({ type: 'jsonb', name: 'reply_markup', nullable: true })
  replyMarkup!: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status!: TelegramOutboxStatus;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({
    type: 'timestamptz',
    name: 'next_attempt_at',
    default: () => 'now()',
  })
  nextAttemptAt!: Date;

  @Column({ type: 'varchar', length: 300, name: 'last_error', nullable: true })
  lastError!: string | null;

  @Column({ type: 'timestamptz', name: 'sent_at', nullable: true })
  sentAt!: Date | null;
}
