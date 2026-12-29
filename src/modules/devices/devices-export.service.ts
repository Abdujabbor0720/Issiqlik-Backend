import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { Response } from 'express';
import { DeviceType, OtaEventStatus } from '../../common/constants/enums';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { lotRef } from '../../helpers/boiler-label.helper';
import { formatDateTimeUz, formatDateUz } from '../../helpers/date.helpers';
import { DEVICE_NUMBER_XLSX_FORMAT } from '../../helpers/device-number.helper';
import { DevicesService, type DeviceRow } from './devices.service';
import type { DeviceQueryDto } from './dto/device.dto';

/*
 * ⚠️ Nomlar panel bilan AYNI (`device-type.ts`, `ota.ts`): ekranda
 * «Tasdiqlandi», faylda «ok» bo'lsa, ular ikki xil holat deb o'qilardi.
 */
const DEVICE_TYPE_LABEL: Record<DeviceType, string> = {
  [DeviceType.KOTYOL]: 'Kotyol moduli',
  [DeviceType.XONA]: 'Xona moduli',
};

const OTA_STATUS_LABEL: Record<OtaEventStatus, string> = {
  [OtaEventStatus.OFFERED]: 'Taklif qilindi',
  [OtaEventStatus.INSTALLED]: 'O‘rnatildi',
  [OtaEventStatus.OK]: 'Tasdiqlandi',
  [OtaEventStatus.FAILED]: 'Xato',
  [OtaEventStatus.ROLLED_BACK]: 'Qaytarildi',
};

const EMPTY = '—';

/** Amaldagi qiymat; bo'sh bo'lsa plata aytgani — «(taklif)» belgisi bilan. */
function located(
  value: string | null | undefined,
  suggested: string | null | undefined,
): string {
  if (value) return value;
  return suggested ? `${suggested} (taklif)` : EMPTY;
}

function otaText(ota: DeviceRow['lastOta']): string {
  if (!ota) return EMPTY;
  const label = OTA_STATUS_LABEL[ota.status as OtaEventStatus] ?? ota.status;
  const version = ota.targetVersion ? ` v${ota.targetVersion}` : '';
  return `${label}${version}, ${formatDateTimeUz(ota.at)}`;
}

/**
 * ESP32 MODULLARI — EXCEL EKSPORTI.
 *
 * ⚠️ API kalit (parchasi ham) va IP manzil faylga YOZILMAYDI: fayl
 * paneldan tashqarida qo'ldan qo'lga o'tadi.
 */
@Injectable()
export class DevicesExportService {
  constructor(private readonly devices: DevicesService) {}

  async toExcel(
    query: DeviceQueryDto,
    user: AuthUser,
    res: Response,
  ): Promise<void> {
    // ⚠️ Sarlavhalardan OLDIN: so'rov yiqilsa, JSON xato qaytsin.
    const rows = await this.devices.listForExport(query, user);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="esp32-modullari-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    );

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
    });
    const sheet = workbook.addWorksheet('ESP32 modullari', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    sheet.columns = [
      /* «T/r» — fayldagi qator tartibi, «ID raqam» — modulning tumandagi
         raqami. Son bo'lib yoziladi, ID001 ko'rinishini format beradi:
         matn bo'lsa Excel uni son sifatida saralay olmasdi. */
      { header: 'T/r', key: 'index', width: 6 },
      {
        header: 'ID raqam',
        key: 'seqNo',
        width: 10,
        style: {
          numFmt: DEVICE_NUMBER_XLSX_FORMAT,
          alignment: { horizontal: 'center' },
        },
      },
      { header: 'Tuman / shahar', key: 'district', width: 22 },
      { header: 'Qurilma identifikatori', key: 'deviceId', width: 28 },
      { header: 'Nomi', key: 'name', width: 30 },
      { header: 'Turi', key: 'type', width: 16 },
      { header: 'Obyekt turi', key: 'objectType', width: 18 },
      { header: 'Muassasa', key: 'institution', width: 36 },
      { header: 'Kotyol', key: 'boiler', width: 28 },
      { header: 'MFY (plata aytgan)', key: 'mfy', width: 24 },
      { header: 'Aloqa', key: 'online', width: 12 },
      { header: 'Oxirgi telemetriya', key: 'lastSeen', width: 26 },
      { header: 'Proshivka', key: 'firmware', width: 12 },
      { header: 'Oxirgi OTA', key: 'ota', width: 44 },
      { header: 'Qurilma holati', key: 'active', width: 16 },
      { header: 'Izoh', key: 'note', width: 34 },
      { header: 'Qo‘shilgan sana', key: 'createdAt', width: 20 },
    ];

    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF123E66' },
    };
    header.alignment = { vertical: 'middle', horizontal: 'center' };
    header.height = 24;
    header.commit();

    rows.forEach((device, index) => {
      const { location, suggestion, boiler } = device;
      sheet
        .addRow({
          index: index + 1,
          seqNo: device.seqNo ?? EMPTY,
          district: located(
            location.district?.name,
            suggestion?.district?.name,
          ),
          deviceId: device.deviceId,
          name: device.name ?? EMPTY,
          type: DEVICE_TYPE_LABEL[device.manualDeviceType ?? device.deviceType],
          objectType: located(
            location.objectType?.name,
            suggestion?.objectType?.name,
          ),
          institution: located(
            location.institution?.name,
            suggestion?.institutionMatch?.name,
          ),
          boiler: boiler
            ? lotRef(boiler.lotNumber, boiler.organization?.name)
            : 'Biriktirilmagan',
          mfy: device.reported.mfy ?? EMPTY,
          online: device.online ? 'Onlayn' : 'Oflayn',
          lastSeen: formatDateTimeUz(device.lastSeenAt),
          firmware: device.firmwareVersion
            ? `v${device.firmwareVersion}`
            : EMPTY,
          ota: otaText(device.lastOta),
          active: device.isActive ? 'Yoqilgan' : 'O‘chirilgan',
          note: device.note ?? EMPTY,
          createdAt: formatDateUz(device.createdAt),
        })
        .commit();
    });

    sheet.commit();
    await workbook.commit();
  }
}
