import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserRole } from '../../common/constants/enums';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { Firm, Organization } from '../../database/entities/catalog.entities';
import { User } from '../../database/entities/user.entity';
import { maskEmail, maskPhone } from '../../helpers/incident-rules.helper';
import { ResponsiblesService } from '../responsibles/responsibles.service';
import { BoilersService } from './boilers.service';

/** Tuman mas'uli (`operator` hisobi) — kotyol kartasida. */
export interface DistrictResponsibleContact {
  id: string;
  fullName: string;
  login: string;
  position: string | null;
  phone: string | null;
  email: string | null;
  lastLoginAt: Date | null;
}

/** Obyekt javobgari — `ResponsiblesService.presentSnapshot` shakli. */
export type ObjectResponsibleContact = ReturnType<
  ResponsiblesService['presentSnapshot']
>;

export interface BoilerAccountability {
  district: { id: string; name: string } | null;
  /** Tumanning FAOL mas'ullari — XAVF shu hisoblarga boradi. */
  districtResponsibles: DistrictResponsibleContact[];
  /** Reyestrdagi javobgarlar (obyektga yoki muassasaga biriktirilgan). */
  objectResponsibles: ObjectResponsibleContact[];
  /** Xizmat ko'rsatuvchi (DXSH) firma — katalogdan to'liq. */
  firm: {
    id: string;
    name: string;
    directorName: string | null;
    phone: string | null;
    tin: string | null;
  } | null;
  organization: {
    id: string;
    name: string;
    objectType: string | null;
    mahalla: string | null;
    phone: string | null;
  } | null;
  /** Muassasa qarashli boshqarma — XAVF uning mas'ullariga ham boradi. */
  agency: { id: string; name: string; phone: string | null } | null;
  /** Shaxslarning telefoni/emaili niqoblanganmi (`responsibles.contacts` yo'q). */
  contactsMasked: boolean;
}

/**
 * KOTYOLGA KIM JAVOB BERADI — bitta javobda.
 *
 * ⚠️⚠️ Uch xil «mas'ul» BIR JOYDA, lekin ARALASHMAYDI:
 *   • TUMAN MAS'ULI — panel hisobi (`operator`), tumanning hamma kotyoli
 *     va XAVFlari unga boradi;
 *   • OBYEKT JAVOBGARI — reyestrdagi shaxs (direktor, xo'jalik mudiri,
 *     texnik), ko'pincha panelga kirmaydi, lekin unga qo'ng'iroq qilinadi;
 *   • XIZMAT KO'RSATUVCHI FIRMA (DXSH) — kotyolni boshqaradigan tashkilot.
 * Ular bitta «Mas'ul shaxs» qatoriga yig'ilsa, tuman mas'uli o'zining
 * hisobi bilan direktorning telefonini farqlay olmasdi.
 *
 * ⚠️ Kirish chegarasi `BoilersService.findOne` dan o'tadi: tuman mas'uli
 * boshqa tumanning kotyoli uchun bu ma'lumotni ham ololmaydi (404).
 *
 * ⚠️ Shaxslarning telefoni `responsibles.contacts` ruxsatiga bog'liq —
 * javobgarlar reyestri bilan AYNI qoida (`ResponsiblesService`). Firma va
 * muassasa telefoni — xizmat raqami, u kotyollar ro'yxatida ham ochiq.
 */
@Injectable()
export class BoilerAccountabilityService {
  constructor(
    private readonly boilers: BoilersService,
    private readonly responsibles: ResponsiblesService,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Firm) private readonly firms: Repository<Firm>,
    @InjectRepository(Organization)
    private readonly organizations: Repository<Organization>,
  ) {}

  async forBoiler(id: string, user: AuthUser): Promise<BoilerAccountability> {
    const boiler = await this.boilers.findOne(id, user);
    const canSee = this.responsibles.canSeeContacts(user);

    const [operators, responsibleMap, firm, organization] = await Promise.all([
      /*
       * ⚠️ Faqat FAOL hisoblar: faolsizlantirilgan mas'ul tizimga kira
       * olmaydi va XAVF ham unga bormaydi (`IncidentNotifierService`).
       * Kartada uni «mas'ul» deb ko'rsatish yolg'on xotirjamlik berardi.
       */
      this.users.find({
        where: {
          role: UserRole.OPERATOR,
          districtId: boiler.districtId,
          isActive: true,
        },
        select: {
          id: true,
          fullName: true,
          login: true,
          position: true,
          phone: true,
          email: true,
          lastLoginAt: true,
        },
        order: { fullName: 'ASC' },
      }),
      this.responsibles.forBoilers([boiler.id]),
      boiler.firmId
        ? this.firms.findOne({ where: { id: boiler.firmId } })
        : Promise.resolve(null),
      boiler.organizationId
        ? this.organizations.findOne({
            where: { id: boiler.organizationId },
            relations: { objectType: true, mahalla: true, agency: true },
          })
        : Promise.resolve(null),
    ]);

    const snapshots = responsibleMap.get(boiler.id)?.snapshots ?? [];

    return {
      district: boiler.district
        ? { id: boiler.district.id, name: boiler.district.name }
        : null,
      districtResponsibles: operators.map((operator) => ({
        id: operator.id,
        fullName: operator.fullName,
        login: operator.login,
        position: operator.position,
        phone: canSee ? operator.phone : maskPhone(operator.phone),
        email: canSee ? operator.email : maskEmail(operator.email),
        lastLoginAt: operator.lastLoginAt,
      })),
      objectResponsibles: snapshots.map((snapshot) =>
        this.responsibles.presentSnapshot(snapshot, user),
      ),
      firm: firm
        ? {
            id: firm.id,
            name: firm.name,
            directorName: firm.directorName,
            phone: firm.phone,
            tin: firm.tin,
          }
        : null,
      organization: organization
        ? {
            id: organization.id,
            name: organization.name,
            objectType: organization.objectType?.name ?? null,
            mahalla: organization.mahalla?.name ?? null,
            phone: organization.phone,
          }
        : null,
      agency: organization?.agency
        ? {
            id: organization.agency.id,
            name: organization.agency.name,
            phone: organization.agency.phone,
          }
        : null,
      contactsMasked: !canSee,
    };
  }
}
