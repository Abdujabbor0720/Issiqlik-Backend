import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from './base.entity';
import { Boiler } from './boiler.entity';
import { requiredNumericTransformer } from './column-transformers';
import { Device } from './device.entity';

/**
 * QO'LDA BOSHQARILADIGAN KOTYOL — graduslarni bosh administrator beradi.
 *
 * Har qatorga bitta sun'iy plata (`device_id`) biriktirilgan. Server har
 * daqiqada shu plata nomidan o'lchov yozadi (`simulation-feed.job.ts`) va
 * o'lchov ODDIY telemetriya yo'lidan o'tadi: holat, ogohlantirish, XAVF,
 * xarita va grafik haqiqiy platadagidek ishlaydi.
 *
 * ⚠️⚠️ Qator — «bu kotyol sun'iy» degan YAGONA belgi. Telegram xabarlari
 * shu jadvalga qarab o'chiriladi (`SIMULATED_BOILER_SQL`), aks holda soxta
 * XAVF tuman mas'ulining telefoniga borardi.
 *
 * ⚠️ Kotyolga HAQIQIY plata ulansa, sun'iy o'lchov TO'XTAYDI (qator
 * qoladi, sahifada belgi chiqadi): ikki manbaning graduslari bitta grafikda
 * aralashib ketmasligi kerak.
 */
@Entity('boiler_simulations')
export class BoilerSimulation extends BaseEntity {
  @Index('UQ_boiler_simulations_boiler_id', { unique: true })
  @Column({ type: 'uuid', name: 'boiler_id' })
  boilerId!: string;

  @ManyToOne(() => Boiler, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'boiler_id' })
  boiler!: Boiler;

  /** Sun'iy plata (`devices.id`) — o'lchovlar shu nomdan yoziladi. */
  @Index('UQ_boiler_simulations_device_id', { unique: true })
  @Column({ type: 'uuid', name: 'device_id' })
  deviceId!: string;

  @ManyToOne(() => Device, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'device_id' })
  device!: Device;

  /** Bosh administrator bergan CHIQISH (podacha) harorati, °C. */
  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    name: 'target_outlet_c',
    transformer: requiredNumericTransformer,
  })
  targetOutletC!: number;

  /** Bosh administrator bergan KIRISH (obratka) harorati, °C. */
  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    name: 'target_inlet_c',
    transformer: requiredNumericTransformer,
  })
  targetInletC!: number;

  /**
   * JORIY ASOS — maqsadga asta-sekin yaqinlashadi (shovqinsiz).
   *
   * ⚠️ Maqsad o'zgarganda o'lchov sakramaydi: chiziq bir necha daqiqada
   * egilib yangi qiymatga yetadi (`approach`, τ = 3 daqiqa).
   */
  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    name: 'current_outlet_c',
    transformer: requiredNumericTransformer,
  })
  currentOutletC!: number;

  @Column({
    type: 'numeric',
    precision: 5,
    scale: 2,
    name: 'current_inlet_c',
    transformer: requiredNumericTransformer,
  })
  currentInletC!: number;

  /** «Aloqa bor» — `false` bo'lsa plata jim, kotyol «Aloqa yo'q». */
  @Column({ type: 'boolean', default: true })
  connected!: boolean;

  /** Oxirgi sun'iy o'lchov qachon yozilgan (keyingisi shundan ~60 s keyin). */
  @Column({ type: 'timestamptz', name: 'last_tick_at', nullable: true })
  lastTickAt!: Date | null;

  /** Kim oxirgi marta o'zgartirgan (audit jurnalida to'liq iz bor). */
  @Column({
    type: 'varchar',
    length: 160,
    name: 'updated_by_label',
    nullable: true,
  })
  updatedByLabel!: string | null;
}
