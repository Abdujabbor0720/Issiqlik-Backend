import type {
  PassportField,
  PassportPatch,
} from '../../helpers/device-passport.helper';
import type { TgMessage, TgUser } from '../telegram/telegram-api.client';

export interface RbMessage extends TgMessage {
  location?: { latitude: number; longitude: number };
}

export interface RbCallback {
  id: string;
  from: TgUser;
  message?: { message_id: number; chat: TgMessage['chat'] };
  data?: string;
}

export interface RbUpdate {
  update_id: number;
  message?: RbMessage;
  callback_query?: RbCallback;
}

/** Botda bitta «maydon» — nuqta (`lat` + `lng`) bitta qadam. */
export type BotField = Exclude<PassportField, 'lat' | 'lng'> | 'location';

export type BotStep =
  | 'idle'
  | 'district'
  | 'type'
  | 'institution'
  | 'institution_new'
  | 'device'
  | 'unassigned'
  | 'assign'
  | 'card'
  | 'field'
  | 'preview';

/** Suhbat holati — `registry_bot_sessions.state` (jsonb). */
export interface BotState {
  step: BotStep;
  page: number;
  /** Ro'yxatda yozilgan qidiruv matni. */
  search: string;
  district: { key: string; name: string } | null;
  type: { key: string; name: string } | null;
  institution: { id: string; name: string } | null;
  deviceId: string | null;
  field: BotField | null;
  /** Marka qo'lda yozilyapti («ro'yxatda yo'q»). */
  typing: boolean;
  /** Hali SAQLANMAGAN o'zgarishlar. */
  draft: PassportPatch;
  /** Ekrandagi ro'yxat tugmalari qiymati: `o:0`, `o:1`… */
  options: string[];
  /** Lokatsiya klaviaturasi ochiq — chiqishda yopiladi. */
  locationKeyboard: boolean;
}

export const emptyState = (step: BotStep = 'district'): BotState => ({
  step,
  page: 0,
  search: '',
  district: null,
  type: null,
  institution: null,
  deviceId: null,
  field: null,
  typing: false,
  draft: {},
  options: [],
  locationKeyboard: false,
});

export interface Button {
  text: string;
  /** Amal; yuborishda oldiga ekran raqami qo'shiladi. */
  data: string;
}

export interface Screen {
  text: string;
  buttons: Button[][];
  options?: string[];
}
