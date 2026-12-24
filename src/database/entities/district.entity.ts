import { Exclude } from 'class-transformer';
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
} from 'typeorm';
import { BaseEntity } from './base.entity';
import { Boiler } from './boiler.entity';
import { Region } from './region.entity';

/**
 * TUMAN / SHAHAR — xaritaning asosiy kesimi.
 *
 * ⚠️ Geometriya (`geometry`) AYNAN shu jadvalda, alohida «geo» xizmatida
 * emas: xaritadagi har bir ko'pburchak ustida kotyollar soni yoziladi va
 * ikkalasi bitta so'rovda olinishi kerak. Ajratilsa, frontend ikkita
 * manbani ID bo'yicha qo'lda birlashtirardi va bitta nomi o'zgargan
 * tuman jimgina «0 kotyol» bo'lib qolardi.
 */
@Entity('districts')
export class District extends BaseEntity {
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64 })
  code!: string;

  /**
   * PROSHIVKA KALITI — `andijon-sh`, `xonobod-sh`, `boz`, `asaka`, …
   *
   * ⚠️⚠️ Qurilma sozlash sahifasida tanlangan tuman aynan shu kalit bilan
   * keladi va kalitlar PROSHIVKADA QOTIRILGAN. Ichki `code`
   * (`andijon_sh`) bilan chalkashtirmang: u tarixiy, bu esa kontrakt.
   * Yangi jadvallar (`mahallas`, `organizations`) tumanga shu kalit orqali
   * bog'lanadi; eski jadvallar UUID orqali (PK almashtirilmagan).
   */
  @Index('UQ_districts_key', { unique: true })
  @Column({ type: 'varchar', length: 32 })
  key!: string;

  /** To'liq nom: «Jalaquduq tumani». */
  @Column({ type: 'varchar', length: 160 })
  name!: string;

  /** Xaritadagi qisqa yorliq: «Jalaquduq». */
  @Column({ type: 'varchar', length: 120, name: 'short_name' })
  shortName!: string;

  @Column({ type: 'varchar', length: 16, nullable: true })
  soato!: string | null;

  /** `city` — shahar, `district` — tuman. Xaritada yorliq shunga qarab. */
  @Column({ type: 'varchar', length: 24, default: 'district' })
  kind!: string;

  @Index()
  @Column({ type: 'uuid', name: 'region_id' })
  regionId!: string;

  @ManyToOne(() => Region, (region) => region.districts, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'region_id' })
  region!: Region;

  @Column({ type: 'double precision', name: 'center_lat' })
  centerLat!: number;

  @Column({ type: 'double precision', name: 'center_lng' })
  centerLng!: number;

  /**
   * GeoJSON geometriyasi (`Polygon` yoki `MultiPolygon`).
   *
   * ⚠️ PostGIS ISHLATILMAYDI va bu ataylab: tizimda birorta FAZOVIY
   * so'rov yo'q (kesishuv, masofa, ichida-tashqarida). Chegara faqat
   * CHIZISH uchun kerak, uni esa `jsonb` sifatida o'qib brauzerga
   * uzatish yetarli. PostGIS qo'shilsa, deploy har bir serverga
   * kengaytma o'rnatishni talab qilardi.
   */
  @Column({ type: 'jsonb', nullable: true })
  geometry!: Record<string, unknown> | null;

  /**
   * Shu tumanda berilgan OXIRGI modul nomeri (`Device.seqNo`).
   * ⚠️ Faqat bazadagi trigger oshiradi (`DeviceSeqNo` migratsiyasi) va hech
   * qachon kamaymaydi: o'chirilgan modul nomeri qayta berilmasin.
   */
  @Exclude()
  @Column({
    type: 'int',
    name: 'device_seq',
    default: 0,
    select: false,
    insert: false,
    update: false,
  })
  deviceSeq!: number;

  @OneToMany(() => Boiler, (boiler) => boiler.district)
  boilers!: Boiler[];
}
