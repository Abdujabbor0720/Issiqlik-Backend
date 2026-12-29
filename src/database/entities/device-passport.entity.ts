import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { DeviceType, FuelType } from '../../common/constants/enums';
import { numericTransformer } from './column-transformers';
import { Device } from './device.entity';

/** Bitta maydonni kim va qachon qo'lda kiritgani. */
export interface PassportManualMark {
  /** ISO vaqt. */
  at: string;
  /** «Sozlar bot: Ali (@ali, id 123)» yoki «Admin API». */
  by: string;
}

/**
 * QURILMA PASPORTI — odam QO'LDA kiritgan ma'lumot (sozlar boti / admin API).
 *
 * ⚠️⚠️ ALOHIDA JADVAL — ataylab. Qurilma har daqiqada `devices` ga yozadi
 * (`reported_*`, `last_seen_at`, `device_type`); telemetriya, qurilma
 * autentifikatsiyasi va OTA kodi bu jadvalni UMUMAN bilmaydi. Shuning uchun
 * keyingi telemetriya odam kiritgan qiymatni bosib yuborishi strukturaviy
 * imkonsiz, plata yuborgan xom qiymat ham o'z ustunida qolaveradi.
 *
 * ⚠️ Hamma maydon `null` bo'lishi mumkin: `null` — «qo'lda kiritilmagan».
 */
@Entity('device_passports')
export class DevicePassport {
  @PrimaryColumn({ type: 'uuid', name: 'device_id' })
  deviceId!: string;

  @OneToOne(() => Device, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'device_id' })
  device!: Device;

  /** Kotyol markasi — katalogdagi nom bilan AYNI yozuvda. */
  @Column({
    type: 'varchar',
    length: 180,
    name: 'boiler_brand',
    nullable: true,
  })
  boilerBrand!: string | null;

  @Column({ type: 'varchar', length: 16, name: 'fuel_type', nullable: true })
  fuelType!: FuelType | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  address!: string | null;

  @Column({
    type: 'numeric',
    precision: 10,
    scale: 7,
    nullable: true,
    transformer: numericTransformer,
  })
  lat!: number | null;

  @Column({
    type: 'numeric',
    precision: 10,
    scale: 7,
    nullable: true,
    transformer: numericTransformer,
  })
  lng!: number | null;

  @Column({
    type: 'numeric',
    precision: 10,
    scale: 2,
    name: 'power_kw',
    nullable: true,
    transformer: numericTransformer,
  })
  powerKw!: number | null;

  @Column({ type: 'int', name: 'install_year', nullable: true })
  installYear!: number | null;

  @Column({
    type: 'varchar',
    length: 160,
    name: 'responsible_name',
    nullable: true,
  })
  responsibleName!: string | null;

  @Column({
    type: 'varchar',
    length: 32,
    name: 'responsible_phone',
    nullable: true,
  })
  responsiblePhone!: string | null;

  /**
   * QO'LDA BELGILANGAN TUR — faqat KO'RSATISH uchun.
   *
   * ⚠️⚠️ OTA buni O'QIMAYDI: u `devices.device_type` (plata o'zi aytgan tur)
   * bilan ishlaydi. Aks holda botdagi bitta bosish xona platasiga kotyol
   * `.bin` faylini yo'llab, platani ishdan chiqarardi.
   */
  @Column({ type: 'varchar', length: 16, name: 'device_kind', nullable: true })
  deviceKind!: DeviceType | null;

  /**
   * «QO'LDA KIRITILGAN» BAYROG'I — maydon nomi → kim va qachon.
   * Kalitlar API dagi nomlar (`org_name`, `address`, …, `institution`).
   */
  @Column({ type: 'jsonb', name: 'manual_fields', default: () => `'{}'` })
  manualFields!: Record<string, PassportManualMark>;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
