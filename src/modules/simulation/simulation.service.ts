import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditAction, BoilerStatus } from '../../common/constants/enums';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { Boiler } from '../../database/entities/boiler.entity';
import { BoilerSimulation } from '../../database/entities/boiler-simulation.entity';
import { BOILER_STATUS_LABELS } from '../../helpers/boiler-status.helper';
import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { SettingsService } from '../settings/settings.service';
import { TelemetryService } from '../telemetry/telemetry.service';
import {
  AndijonRemovalBusyError,
  SIMULATION_FEED_LOCK,
  applyAndijon,
  previewAndijon,
  previewAndijonRemoval,
  removeAndijon,
  type AndijonPreview,
  type AndijonRemovalPlan,
  type AndijonRemovalReport,
  type AndijonReport,
} from './andijon-seed';
import type { UpdateSimulationDto } from './dto/simulation.dto';
import {
  APPROACH_TAU_MS,
  approach,
  naturalDelta,
  naturalStatuses,
  round2,
  sampleReading,
  targetFor,
  type SimulationThresholds,
} from './simulation.math';

/** Sahifadagi bitta qator. */
export interface SimulationRow {
  id: string;
  boilerId: string;
  /** Muassasa nomi («8-maktab (Andijon)»). */
  name: string;
  /** Obyekt turi kodi (`school`, `kindergarten`, …). */
  objectTypeCode: string | null;
  objectTypeName: string | null;
  districtName: string | null;
  /** Sun'iy plata identifikatori. */
  deviceCode: string;
  targetOutletC: number;
  targetInletC: number;
  /** Maqsadga yaqinlashayotgan joriy asos (shovqinsiz). */
  currentOutletC: number;
  connected: boolean;
  /** Haqiqiy plata ulangan — sun'iy o'lchov to'xtagan. */
  realDevice: boolean;
  /** Kotyolning HOZIRGI holati (xarita va dashboard bilan AYNI). */
  status: BoilerStatus;
  lastOutletC: number | null;
  lastInletC: number | null;
  lastReadingAt: string | null;
  statusChangedAt: string | null;
  updatedAt: string;
  updatedByLabel: string | null;
}

/**
 * ANDIJON DEMO MA'LUMOTLARINI OLIB TASHLASH — fon ishi.
 *
 * ⚠️ So'rov kutib turmaydi: o'lchovlar yuz minglab bo'lishi mumkin va
 * nginx 60 soniyada ulanishni uzardi. Holat shu yerda, oyna uni so'rab
 * turadi; server qayta ishga tushsa holat yo'qoladi, lekin `plan` bazadan
 * hisoblanadi — qolgani bo'lsa tugma qayta bosiladi (xavfsiz).
 */
export interface AndijonRemovalJob {
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  actorLabel: string;
  /** Hozirgacha o'chirilgan o'lchovlar — jarayon davomida o'sadi. */
  readingsDeleted: number;
  report: AndijonRemovalReport | null;
  error: string | null;
}

export interface AndijonRemovalState {
  plan: AndijonRemovalPlan;
  job: AndijonRemovalJob | null;
}

export interface SimulationList {
  items: SimulationRow[];
  thresholds: SimulationThresholds;
}

interface RawRow {
  id: string;
  boiler_id: string;
  device_id: string;
  target_outlet_c: string;
  target_inlet_c: string;
  current_outlet_c: string;
  current_inlet_c: string;
  connected: boolean;
  last_tick_at: Date | null;
  updated_at: Date;
  updated_by_label: string | null;
  device_code: string;
  device_active: boolean;
  current_status: BoilerStatus;
  last_outlet_temperature: string | null;
  last_inlet_temperature: string | null;
  last_reading_at: Date | null;
  status_changed_at: Date | null;
  lot_number: string | null;
  org_name: string | null;
  object_type_code: string | null;
  object_type_name: string | null;
  district_name: string | null;
  real_device: boolean;
}

/**
 * ⚠️ Haqiqiy plata kabi ~60 s da bir o'lchov. Ba'zan 70–80 s (tarmoq
 * kechikishi kabi) — hamma sun'iy plata bir xil soniyada yuborsa, bu
 * xom ma'lumotda darhol ko'zga tashlanardi.
 */
const MIN_INTERVAL_MS = 55_000;
const MAX_INTERVAL_MS = 75_000;
/** Server uzoq to'xtab turgan bo'lsa ham asos sakramasin — eng ko'pi 10 daqiqa. */
const MAX_APPROACH_MS = 10 * 60_000;
const FEED_LOCK = SIMULATION_FEED_LOCK;

const num = (value: string | null): number | null =>
  value === null || value === undefined ? null : Number(value);

const actorLabel = (actor: AuthUser): string =>
  (actor.fullName?.trim() || actor.login).slice(0, 160);

const SELECT_ROWS = `
  SELECT s.id, s.boiler_id, s.device_id,
         s.target_outlet_c, s.target_inlet_c, s.current_outlet_c, s.current_inlet_c,
         s.connected, s.last_tick_at, s.updated_at, s.updated_by_label,
         d.device_id AS device_code, d.is_active AS device_active,
         b.current_status, b.last_outlet_temperature, b.last_inlet_temperature,
         b.last_reading_at, b.status_changed_at, b.lot_number,
         o.name AS org_name, ot.code AS object_type_code, ot.name AS object_type_name,
         dist.name AS district_name,
         EXISTS (
           SELECT 1 FROM devices rd
            WHERE rd.boiler_id = s.boiler_id AND rd.id <> s.device_id AND rd.is_active
         ) AS real_device
    FROM boiler_simulations s
    JOIN boilers b ON b.id = s.boiler_id
    JOIN devices d ON d.id = s.device_id
    LEFT JOIN organizations o ON o.id = b.organization_id
    LEFT JOIN object_types ot ON ot.id = o.object_type_id
    LEFT JOIN districts dist ON dist.id = b.district_id
   WHERE NOT b.is_archived`;

/**
 * QO'LDA BOSHQARISH — sun'iy platalarning graduslari va aloqasi.
 *
 * ⚠️⚠️ O'lchov oddiy telemetriya yo'lidan o'tadi (`recordSimulated`):
 * holat, ogohlantirish, XAVF, xarita va grafik haqiqiy platadagidek. Bu
 * servis faqat «qaysi son, qachon» ni hal qiladi.
 */
@Injectable()
export class SimulationService {
  private readonly logger = new Logger(SimulationService.name);
  private seeding = false;
  private removal: AndijonRemovalJob | null = null;

  constructor(
    @InjectRepository(BoilerSimulation)
    private readonly sims: Repository<BoilerSimulation>,
    @InjectRepository(Boiler) private readonly boilers: Repository<Boiler>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly telemetry: TelemetryService,
    private readonly settings: SettingsService,
    private readonly alerts: AlertsService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  async thresholds(): Promise<SimulationThresholds> {
    const s = await this.settings.get();
    return {
      activeMinC: s.activeMinC,
      mediumMinC: s.mediumMinC,
      criticalMinC: s.criticalMinC,
      overheatC: s.overheatC,
      minDeltaC: s.minDeltaC,
    };
  }

  // ───────────────────────── O'qish ─────────────────────────

  async list(): Promise<SimulationList> {
    const [raw, thresholds] = await Promise.all([
      this.dataSource.query<RawRow[]>(SELECT_ROWS),
      this.thresholds(),
    ]);
    const items = raw
      .map(toRow)
      .sort(
        (a, b) =>
          (a.objectTypeName ?? '').localeCompare(
            b.objectTypeName ?? '',
            'uz',
          ) || a.name.localeCompare(b.name, 'uz', { numeric: true }),
      );
    return { items, thresholds };
  }

  private async row(id: string): Promise<SimulationRow> {
    const raw = await this.dataSource.query<RawRow[]>(
      `${SELECT_ROWS} AND s.id = $1`,
      [id],
    );
    if (!raw[0]) {
      throw new NotFoundException('Qo‘lda boshqariladigan kotyol topilmadi');
    }
    return toRow(raw[0]);
  }

  // ───────────────────────── O'zgartirish ─────────────────────────

  /**
   * GRADUS / ALOQA / HOLAT TUGMASI.
   *
   * ⚠️ Harorat SAKRAMAYDI: yangi maqsadga o'lchovlar bir necha daqiqada
   * egilib yetadi (`approach`). Aloqa esa DARHOL: uzilsa kotyol shu zahoti
   * «Aloqa yo'q», tiklansa birinchi o'lchov shu zahoti yoziladi.
   */
  async update(
    id: string,
    dto: UpdateSimulationDto,
    actor: AuthUser,
  ): Promise<SimulationRow> {
    const sim = await this.sims.findOne({ where: { id } });
    if (!sim) {
      throw new NotFoundException('Qo‘lda boshqariladigan kotyol topilmadi');
    }
    const before = await this.row(id);
    const next = this.applyDto(sim, dto, await this.thresholds());
    if (next.targetInletC > next.targetOutletC) {
      throw new BadRequestException(
        'Kirish (obratka) harorati chiqish haroratidan yuqori bo‘lmaydi',
      );
    }

    await this.save(sim.id, next, actor);
    await this.afterChange(
      { ...sim, ...next },
      before.deviceCode,
      sim.connected,
      new Date(),
    );

    const after = await this.row(id);
    await this.audit.log({
      actor,
      action: AuditAction.UPDATE,
      entityName: 'BoilerSimulation',
      entityId: sim.boilerId,
      summary: `Qo‘lda boshqarish: ${before.name} — ${describeChange(before, after)}`,
      before: auditSnapshot(before),
      after: auditSnapshot(after),
    });
    return after;
  }

  private applyDto(
    sim: BoilerSimulation,
    dto: UpdateSimulationDto,
    t: SimulationThresholds,
  ): Pick<BoilerSimulation, 'targetOutletC' | 'targetInletC' | 'connected'> {
    const next = {
      targetOutletC: sim.targetOutletC,
      targetInletC: sim.targetInletC,
      connected: sim.connected,
    };
    if (dto.preset) {
      // ⚠️ «Aloqa yo'q» — faqat aloqa uziladi, oxirgi graduslar o'z joyida.
      if (dto.preset === BoilerStatus.OFFLINE) {
        next.connected = false;
      } else {
        const target = targetFor(dto.preset, t, Math.random);
        next.targetOutletC = target.outletC;
        next.targetInletC = target.inletC;
        next.connected = true;
      }
      return next;
    }
    if (dto.outletC !== undefined) {
      next.targetOutletC = round2(dto.outletC);
      // Kirish berilmasa — chiqishga mos tabiiy farq bilan.
      if (dto.inletC === undefined) {
        next.targetInletC = round2(
          dto.outletC - naturalDelta(dto.outletC, t, Math.random),
        );
      }
    }
    if (dto.inletC !== undefined) next.targetInletC = round2(dto.inletC);
    if (dto.connected !== undefined) next.connected = dto.connected;
    return next;
  }

  private async save(
    id: string,
    next: Pick<
      BoilerSimulation,
      'targetOutletC' | 'targetInletC' | 'connected'
    >,
    actor: AuthUser,
  ): Promise<void> {
    /*
     * ⚠️ FAQAT maqsad va aloqa ustunlari yoziladi (`update`, `save` EMAS):
     * shu payt cron joriy asosni (`current_*`) yangilayotgan bo'lishi
     * mumkin va butun qatorni qayta yozish uni eski qiymat bilan bosardi.
     */
    await this.sims.update(id, {
      targetOutletC: next.targetOutletC,
      targetInletC: next.targetInletC,
      connected: next.connected,
      updatedByLabel: actorLabel(actor),
    });
  }

  private async afterChange(
    sim: BoilerSimulation,
    deviceCode: string,
    wasConnected: boolean,
    now: Date,
  ): Promise<void> {
    if (wasConnected && !sim.connected) {
      await this.markOffline(sim.boilerId, now);
    } else if (!wasConnected && sim.connected) {
      // ⚠️ Aloqa tiklandi — birinchi o'lchov shu zahoti, keyingilari cron'da.
      await this.feedOne(
        {
          id: sim.id,
          boilerId: sim.boilerId,
          deviceId: sim.deviceId,
          deviceCode,
          targetOutletC: sim.targetOutletC,
          targetInletC: sim.targetInletC,
          currentOutletC: sim.currentOutletC,
          currentInletC: sim.currentInletC,
          lastTickAt: sim.lastTickAt,
        },
        now,
        await this.thresholds(),
      );
    }
  }

  /**
   * ALOQA UZILDI — kotyol darhol «Aloqa yo'q».
   *
   * ⚠️ Haqiqiy platada bu `offlineAfterMinutes` (15 daqiqa) dan keyin holat
   * kuzatuvchisi bilan bo'lardi; bosh administrator esa natijani shu
   * zahoti ko'rishi kerak. Holat kuzatuvchisi uni qaytarmaydi: yangi
   * o'lchov kelmaguncha u joriy holatga tegmaydi (`status-watcher.job.ts`).
   */
  private async markOffline(boilerId: string, now: Date): Promise<void> {
    const boiler = await this.boilers.findOne({
      where: { id: boilerId },
      select: {
        id: true,
        lotNumber: true,
        districtId: true,
        currentStatus: true,
        lastTemperature: true,
      },
    });
    if (!boiler) return;
    if (boiler.currentStatus !== BoilerStatus.OFFLINE) {
      await this.boilers.update(boiler.id, {
        currentStatus: BoilerStatus.OFFLINE,
        statusChangedAt: now,
      });
      this.realtime.emitBoilerStatus({
        boilerId: boiler.id,
        districtId: boiler.districtId,
        lotNumber: boiler.lotNumber,
        status: BoilerStatus.OFFLINE,
        temperature: boiler.lastTemperature,
        at: now.toISOString(),
      });
    }
    try {
      await this.alerts.evaluate({
        boilerId: boiler.id,
        lotNumber: boiler.lotNumber,
        status: BoilerStatus.OFFLINE,
        temperature: boiler.lastTemperature,
        now,
      });
    } catch (error) {
      this.logger.warn(
        `Ogohlantirish yozilmadi (qo‘lda boshqarish): ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * TASODIFIY TAQSIMLASH — hamma qo'lda boshqariladigan kotyolga tabiiy
   * ulushda yangi holat (ko'pchilik faol, qolgani aralash).
   *
   * ⚠️ Haqiqiy plata ulangan kotyolga tegilmaydi.
   */
  async randomize(actor: AuthUser): Promise<SimulationList> {
    const t = await this.thresholds();
    const { items } = await this.list();
    const candidates = items.filter((item) => !item.realDevice);
    const statuses = naturalStatuses(candidates.length, Math.random);
    const now = new Date();
    const counts: Record<BoilerStatus, number> = {
      [BoilerStatus.ACTIVE]: 0,
      [BoilerStatus.MEDIUM]: 0,
      [BoilerStatus.INACTIVE]: 0,
      [BoilerStatus.OFFLINE]: 0,
    };

    for (const [index, item] of candidates.entries()) {
      const sim = await this.sims.findOne({ where: { id: item.id } });
      if (!sim) continue;
      const status = statuses[index];
      const target = targetFor(status, t, Math.random);
      const next = {
        targetOutletC: target.outletC,
        targetInletC: target.inletC,
        connected: target.connected,
      };
      await this.save(sim.id, next, actor);
      await this.afterChange(
        { ...sim, ...next },
        item.deviceCode,
        sim.connected,
        now,
      );
      counts[status] += 1;
    }

    await this.audit.log({
      actor,
      action: AuditAction.UPDATE,
      entityName: 'BoilerSimulation',
      summary:
        `Qo‘lda boshqarish: tasodifiy taqsimlandi (${candidates.length} ta) — ` +
        Object.entries(counts)
          .map(
            ([status, count]) =>
              `${BOILER_STATUS_LABELS[status as BoilerStatus]}: ${count}`,
          )
          .join(', '),
      after: counts,
    });
    return this.list();
  }

  // ───────────────────────── Andijon obyektlari ─────────────────────────

  previewAndijon(): Promise<AndijonPreview> {
    return previewAndijon(this.dataSource);
  }

  async seedAndijon(actor: AuthUser): Promise<AndijonReport> {
    if (this.seeding) {
      throw new ConflictException('Obyektlar hozir qo‘shilmoqda — kuting');
    }
    if (this.removal?.state === 'running') {
      throw new ConflictException(
        'Demo ma’lumotlar hozir olib tashlanmoqda — kuting',
      );
    }
    this.seeding = true;
    try {
      const report = await applyAndijon(this.dataSource, {
        userId: actor.id,
        label: actorLabel(actor),
      });
      await this.audit.log({
        actor,
        action: AuditAction.CREATE,
        entityName: 'BoilerSimulation',
        summary:
          `Qo‘lda boshqarishga Andijon tumani obyektlari qo‘shildi: ` +
          `${report.simulated.length} ta kotyol` +
          (report.organizationsCreated
            ? `, ${report.organizationsCreated} ta yangi muassasa`
            : '') +
          (report.skipped.length
            ? `; o‘tkazib yuborildi: ${report.skipped.length}`
            : ''),
        after: {
          simulated: report.simulated.length,
          organizationsCreated: report.organizationsCreated,
          boilersCreated: report.boilersCreated,
          skipped: report.skipped,
        },
      });
      return report;
    } finally {
      this.seeding = false;
    }
  }

  // ─────────────────── Andijon demo ma'lumotlarini olib tashlash ───────────────────

  /** Nima o'chadi / nima qoladi (bazadan) + oxirgi ishning holati. */
  async andijonRemoval(): Promise<AndijonRemovalState> {
    return {
      plan: await previewAndijonRemoval(this.dataSource),
      job: this.removal,
    };
  }

  /**
   * FONDA BOSHLASH — darhol qaytadi, natija `andijonRemoval()` da.
   *
   * ⚠️ Qo'shish bilan bir vaqtda ishlamaydi: yarmi yozilgan obyekt yarmi
   * o'chirilib qolardi.
   */
  startAndijonRemoval(actor: AuthUser): AndijonRemovalJob {
    if (this.seeding) {
      throw new ConflictException('Obyektlar hozir qo‘shilmoqda — kuting');
    }
    if (this.removal?.state === 'running') {
      throw new ConflictException(
        'Demo ma’lumotlar hozir olib tashlanmoqda — kuting',
      );
    }
    const job: AndijonRemovalJob = {
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      actorLabel: actorLabel(actor),
      readingsDeleted: 0,
      report: null,
      error: null,
    };
    this.removal = job;
    void this.runAndijonRemoval(job, actor);
    return job;
  }

  private async runAndijonRemoval(
    job: AndijonRemovalJob,
    actor: AuthUser,
  ): Promise<void> {
    try {
      job.report = await removeAndijon(
        this.dataSource,
        { userId: actor.id, label: actorLabel(actor) },
        { onProgress: (deleted) => (job.readingsDeleted = deleted) },
      );
      job.readingsDeleted = job.report.readings;
      job.state = 'done';
      this.logger.log(
        `Andijon demo olib tashlandi: ${job.report.boilersRemoved.length} qozonxona, ` +
          `${job.report.devices} plata, ${job.report.readings} o‘lchov ` +
          `(${job.actorLabel})`,
      );
    } catch (error) {
      job.state = 'failed';
      job.error =
        error instanceof AndijonRemovalBusyError
          ? error.message
          : 'Olib tashlash yakunlanmadi — qayta urinib ko‘ring';
      this.logger.error(
        'Andijon demo olib tashlash yiqildi',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  }

  // ───────────────────────── Sun'iy o'lchov (cron) ─────────────────────────

  /**
   * NAVBATDAGI O'LCHOVLAR — vaqti kelgan, aloqasi bor, haqiqiy platasi
   * yo'q kotyollar uchun.
   *
   * ⚠️⚠️ BITTA JARAYON: server bir nechta nusxada ishlasa, har biri o'z
   * o'lchovini yozib, grafikda nuqtalar ikki baravar bo'lardi. Advisory
   * lock olinmasa — bu sikl o'tkazib yuboriladi.
   *
   * @returns yozilgan o'lchovlar soni.
   */
  async feed(now = new Date()): Promise<number> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const lock = (await runner.query(
        `SELECT pg_try_advisory_lock(${FEED_LOCK}) AS locked`,
      )) as Array<{ locked: boolean }>;
      if (!lock[0]?.locked) return 0;
      try {
        const raw = await this.dataSource.query<RawRow[]>(
          `${SELECT_ROWS} AND s.connected AND d.is_active`,
        );
        const due = raw.filter(
          (row) => !row.real_device && isDue(row.last_tick_at, now),
        );
        if (due.length === 0) return 0;

        const t = await this.thresholds();
        let written = 0;
        for (const row of due) {
          const ok = await this.feedOne(
            {
              id: row.id,
              boilerId: row.boiler_id,
              deviceId: row.device_id,
              deviceCode: row.device_code,
              targetOutletC: Number(row.target_outlet_c),
              targetInletC: Number(row.target_inlet_c),
              currentOutletC: Number(row.current_outlet_c),
              currentInletC: Number(row.current_inlet_c),
              lastTickAt: row.last_tick_at,
            },
            now,
            t,
          );
          if (ok) written += 1;
        }
        return written;
      } finally {
        await runner.query(`SELECT pg_advisory_unlock(${FEED_LOCK})`);
      }
    } finally {
      await runner.release();
    }
  }

  /**
   * BITTA O'LCHOV: asos maqsadga yaqinlashadi, ustiga kunlik to'lqin va
   * shovqin. Xato YUTILADI — bitta kotyol qolganlarini to'xtatmasin.
   */
  private async feedOne(
    sim: {
      id: string;
      boilerId: string;
      deviceId: string;
      deviceCode: string;
      targetOutletC: number;
      targetInletC: number;
      currentOutletC: number;
      currentInletC: number;
      lastTickAt: Date | null;
    },
    now: Date,
    t: SimulationThresholds,
  ): Promise<boolean> {
    try {
      const elapsed = sim.lastTickAt
        ? Math.min(now.getTime() - sim.lastTickAt.getTime(), MAX_APPROACH_MS)
        : 0;
      const baseOutlet = approach(
        sim.currentOutletC,
        sim.targetOutletC,
        elapsed,
        APPROACH_TAU_MS,
      );
      const baseInlet = approach(
        sim.currentInletC,
        sim.targetInletC,
        elapsed,
        APPROACH_TAU_MS,
      );
      const sample = sampleReading({
        at: now,
        phaseKey: sim.boilerId,
        baseOutlet,
        baseInlet,
        targetOutlet: sim.targetOutletC,
        targetInlet: sim.targetInletC,
        thresholds: t,
        rnd: Math.random,
      });

      await this.sims.update(sim.id, {
        currentOutletC: baseOutlet,
        currentInletC: baseInlet,
        lastTickAt: now,
      });
      return await this.telemetry.recordSimulated({
        deviceUuid: sim.deviceId,
        deviceCode: sim.deviceCode,
        boilerId: sim.boilerId,
        inlet: sample.inlet,
        outlet: sample.outlet,
        at: now,
      });
    } catch (error) {
      this.logger.warn(
        `Sun’iy o‘lchov yozilmadi (${sim.deviceCode}): ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}

/** Vaqti keldimi: ~60 s, ba'zan 70–80 s (tabiiy titrash). */
function isDue(lastTickAt: Date | null, now: Date): boolean {
  if (!lastTickAt) return true;
  const elapsed = now.getTime() - new Date(lastTickAt).getTime();
  if (elapsed < MIN_INTERVAL_MS) return false;
  if (elapsed >= MAX_INTERVAL_MS) return true;
  return Math.random() < 0.8;
}

function toRow(raw: RawRow): SimulationRow {
  return {
    id: raw.id,
    boilerId: raw.boiler_id,
    name: raw.org_name ?? raw.lot_number ?? 'Nomsiz kotyol',
    objectTypeCode: raw.object_type_code,
    objectTypeName: raw.object_type_name,
    districtName: raw.district_name,
    deviceCode: raw.device_code,
    targetOutletC: Number(raw.target_outlet_c),
    targetInletC: Number(raw.target_inlet_c),
    currentOutletC: Number(raw.current_outlet_c),
    connected: raw.connected,
    realDevice: raw.real_device,
    status: raw.current_status,
    lastOutletC: num(raw.last_outlet_temperature),
    lastInletC: num(raw.last_inlet_temperature),
    lastReadingAt: raw.last_reading_at
      ? new Date(raw.last_reading_at).toISOString()
      : null,
    statusChangedAt: raw.status_changed_at
      ? new Date(raw.status_changed_at).toISOString()
      : null,
    updatedAt: new Date(raw.updated_at).toISOString(),
    updatedByLabel: raw.updated_by_label,
  };
}

function auditSnapshot(row: SimulationRow): Record<string, unknown> {
  return {
    outletC: row.targetOutletC,
    inletC: row.targetInletC,
    connected: row.connected,
  };
}

function describeChange(before: SimulationRow, after: SimulationRow): string {
  const parts: string[] = [];
  if (before.targetOutletC !== after.targetOutletC) {
    parts.push(`chiqish ${before.targetOutletC} → ${after.targetOutletC} °C`);
  }
  if (before.targetInletC !== after.targetInletC) {
    parts.push(`kirish ${before.targetInletC} → ${after.targetInletC} °C`);
  }
  if (before.connected !== after.connected) {
    parts.push(after.connected ? 'aloqa tiklandi' : 'aloqa uzildi');
  }
  return parts.length ? parts.join(', ') : 'o‘zgarish yo‘q';
}
