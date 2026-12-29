import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { RegistryBotSession } from '../../database/entities/registry-bot-session.entity';
import {
  parsePassportPatch,
  type PassportPatch,
} from '../../helpers/device-passport.helper';
import {
  actorLabel,
  type RegistryActor,
  RegistryService,
} from '../admin-api/registry.service';
import type { TgUser } from '../telegram/telegram-api.client';
import { escapeHtml as esc } from '../telegram/telegram-messages';
import {
  type BotAccess,
  RegistryBotAccessService,
} from './registry-bot-access.service';
import { RegistryBotApi } from './registry-bot.api';
import {
  FIELD_ORDER,
  keysOf,
  missingRequired,
  RegistryBotScreens,
  visibleFields,
} from './registry-bot.screens';
import {
  type BotField,
  type BotState,
  emptyState,
  type RbCallback,
  type RbMessage,
  type RbUpdate,
  type Screen,
} from './registry-bot.types';

export const SESSION_TTL_MS = 24 * 60 * 60_000;
export const MAX_FAILURES = 5;
export const BLOCK_MS = 15 * 60_000;
/** Bitta odamdan daqiqasiga ko'pi bilan shuncha yangilanish. */
const FLOOD_LIMIT_PER_MIN = 60;

const LOCATION_KEYBOARD = {
  keyboard: [[{ text: '📍 Lokatsiya yuborish', request_location: true }]],
  resize_keyboard: true,
  one_time_keyboard: true,
};

const TEXT = {
  askCode:
    '🔐 <b>Issiqlik — qurilma pasportlari</b>\n\nDavom etish uchun kirish kodini yozing.',
  expired: '⌛️ Sessiya tugadi. Kirish kodini qayta yozing.',
  notReady:
    '⏳ Botga kirish hali sozlanmagan. Tizim administratoriga murojaat qiling.',
  loggedOut: 'Siz chiqdingiz. Qayta kirish uchun kodni yozing.',
  help:
    'Bu bot qurilma pasportini to‘ldiradi: hudud → muassasa → qurilma → maydonlar → saqlash.\n\n' +
    '/start — boshidan boshlash\n/bekor — bekor qilish\n/chiqish — botdan chiqish',
  failed: '⚠️ Kutilmagan xatolik. Birozdan keyin qayta urinib ko‘ring.',
  stale: 'Bu tugma eskirgan — pastdagi oxirgi xabardan foydalaning',
};

/**
 * SOZLAR BOTI SUHBATI — kirish, qadamlar, saqlash.
 *
 * ⚠️⚠️ Bazaga (qurilma, muassasa, kotyol) bu yerdan YOZILMAYDI: faqat
 * `RegistryService` chaqiriladi. Bu servis o'zining sessiya jadvalinigina
 * yozadi.
 *
 * ⚠️⚠️ RUXSAT HAR YANGILANISHDA tekshiriladi (sessiya muddati, kod versiyasi
 * VA ro'yxat): ro'yxatdan olingan yoki eski kod bilan kirgan odam 24 soat
 * kutmasdan, darhol uziladi.
 * ⚠️ Kirish kodi botning HECH QAYSI xabarida ko'rsatilmaydi.
 */
@Injectable()
export class RegistryBotDialog {
  private readonly logger = new Logger(RegistryBotDialog.name);
  private readonly flood = new Map<string, { count: number; since: number }>();

  constructor(
    @InjectRepository(RegistryBotSession)
    private readonly sessions: Repository<RegistryBotSession>,
    private readonly api: RegistryBotApi,
    private readonly screens: RegistryBotScreens,
    private readonly registry: RegistryService,
    private readonly access: RegistryBotAccessService,
  ) {}

  async handle(update: RbUpdate): Promise<void> {
    if (update.callback_query) return this.onCallback(update.callback_query);
    const message = update.message;
    // ⚠️ Faqat shaxsiy suhbat: guruhda kod ham, telefonlar ham hammaga ko'rinardi.
    if (!message?.from || message.from.is_bot) return;
    if (message.chat.type !== 'private') return;
    if (this.isFlooding(String(message.from.id))) {
      // ⚠️ Tashlangan xabar ham kirish kodi bo'lishi mumkin — suhbatda qolmasin.
      const session = await this.load(message.from);
      if (message.text && !(await this.isAuthorized(session))) {
        await this.api.remove(session.userId, message.message_id);
      }
      return;
    }
    const session = await this.load(message.from);
    try {
      await this.onMessage(session, message);
    } catch (error) {
      await this.onFailure(session, error);
    }
  }

  // ═══════════════════════ Kirish ═══════════════════════

  private async onMessage(
    session: RegistryBotSession,
    message: RbMessage,
  ): Promise<void> {
    const text = (message.text ?? '').trim();
    const access = await this.access.check(session.userId);
    if (!isOpen(session, access)) {
      return this.onLocked(session, access, message, text);
    }
    const command = /^\/([a-z_]+)(?:@\w+)?(?:\s|$)/i.exec(text)?.[1];
    switch (command?.toLowerCase()) {
      case undefined:
        return this.onInput(session, message, text);
      case 'start':
        return this.show(session, this.next(session, emptyState()));
      case 'bekor':
      case 'cancel':
        return this.show(session, this.next(session, emptyState('idle')));
      case 'chiqish':
      case 'stop':
        return this.logout(session);
      default:
        await this.api.send(session.userId, TEXT.help);
    }
  }

  /** Kirilmagan holat: kod tekshiruvi, urinishlar hisobi, bloklash. */
  private async onLocked(
    session: RegistryBotSession,
    access: BotAccess,
    message: RbMessage,
    text: string,
  ): Promise<void> {
    const now = Date.now();
    const isCommand = text.startsWith('/');
    // ⚠️ Yozilgan kod suhbat tarixida qolmaydi (to'g'risi ham, xatosi ham).
    if (text && !isCommand) {
      await this.api.remove(session.userId, message.message_id);
    }
    // ⚠️ Kod o'rnatilmagan — urinish sanalmaydi va hech qanday kod o'tmaydi.
    if (!access.code) {
      await this.api.send(session.userId, TEXT.notReady);
      return;
    }
    if (session.blockedUntil && session.blockedUntil.getTime() > now) {
      const minutes = Math.ceil(
        (session.blockedUntil.getTime() - now) / 60_000,
      );
      await this.api.send(
        session.userId,
        `⛔️ Kod ko‘p marta noto‘g‘ri kiritildi. ${minutes} daqiqadan keyin urinib ko‘ring.`,
      );
      return;
    }
    if (session.authorizedUntil) {
      /*
       * ⚠️ Sessiya endigina tugagan (yoki kod almashtirilgan): odam manzil yozayotgan bo'lishi mumkin —
       * bu matn noto'g'ri KOD deb sanalmaydi.
       */
      session.authorizedUntil = null;
      await this.sessions.save(session);
      await this.api.send(session.userId, TEXT.expired);
      return;
    }
    if (!text || isCommand) {
      await this.api.send(session.userId, TEXT.askCode);
      return;
    }

    if (!timingSafeEqual(digest(text), digest(access.code))) {
      session.failures += 1;
      const blocked = session.failures >= MAX_FAILURES;
      if (blocked) {
        session.blockedUntil = new Date(now + BLOCK_MS);
        session.failures = 0;
        this.logger.warn(
          `Sozlar bot: ${session.userId} — ${MAX_FAILURES} marta noto‘g‘ri kod, ${BLOCK_MS / 60_000} daqiqaga bloklandi`,
        );
      }
      // ⚠️ Avval BAZAGA: xabar yuborilmasa ham urinish hisobda qolsin.
      await this.sessions.save(session);
      await this.api.send(
        session.userId,
        blocked
          ? `⛔️ Kod ${MAX_FAILURES} marta noto‘g‘ri kiritildi. ${BLOCK_MS / 60_000} daqiqaga bloklandingiz.`
          : `❌ Kod noto‘g‘ri. Qolgan urinish: ${MAX_FAILURES - session.failures} ta.`,
      );
      return;
    }

    session.failures = 0;
    session.blockedUntil = null;
    if (!access.allowed) {
      // Paneldagi «Ruxsat so'raganlar» ro'yxatiga tushadi.
      session.requestedAt = new Date(now);
      await this.sessions.save(session);
      this.logger.warn(
        `Sozlar bot: ${session.userId} to‘g‘ri kod kiritdi, lekin ruxsati yo‘q`,
      );
      await this.api.send(
        session.userId,
        `⛔️ Sizga ruxsat berilmagan.\n\nSizning ID raqamingiz: <code>${session.userId}</code>\nTizim administratoriga ayting. Ruxsat berilgach, kodni qayta yozing.`,
      );
      return;
    }
    session.requestedAt = null;
    session.codeVersion = access.codeVersion;
    session.authorizedUntil = new Date(now + SESSION_TTL_MS);
    this.logger.log(`Sozlar bot: ${this.actor(session).label} kirdi`);
    // ⚠️ Sessiya ish o'rtasida tugagan bo'lsa — qoralama o'z joyidan davom etadi.
    const state = this.state(session);
    await this.show(
      session,
      this.next(session, state.step === 'idle' ? emptyState() : state),
      '✅ Xush kelibsiz!',
    );
  }

  private async isAuthorized(session: RegistryBotSession): Promise<boolean> {
    return isOpen(session, await this.access.check(session.userId));
  }

  private async logout(session: RegistryBotSession): Promise<void> {
    const hadKeyboard = this.state(session).locationKeyboard;
    const screen = session.screenMessageId;
    session.authorizedUntil = null;
    session.state = null;
    session.rev += 1;
    session.screenMessageId = null;
    await this.sessions.save(session);
    if (screen) await this.api.remove(session.userId, screen);
    await this.api.send(
      session.userId,
      TEXT.loggedOut,
      hadKeyboard ? { remove_keyboard: true } : undefined,
    );
  }

  // ═══════════════════════ Tugmalar ═══════════════════════

  private async onCallback(callback: RbCallback): Promise<void> {
    if (callback.from.is_bot || callback.message?.chat.type !== 'private') {
      return this.api.answer(callback.id);
    }
    if (this.isFlooding(String(callback.from.id))) {
      return this.api.answer(callback.id, 'Sekinroq — birozdan keyin bosing');
    }
    const session = await this.load(callback.from);
    if (!(await this.isAuthorized(session))) {
      await this.api.answer(callback.id);
      session.authorizedUntil = null;
      await this.sessions.save(session);
      await this.api.send(session.userId, TEXT.expired);
      return;
    }
    /*
     * ⚠️ Tugmada ekran raqami bor: eski xabardagi yoki IKKI MARTA bosilgan
     * tugma ikkinchi amalni bajarmaydi (masalan ikkinchi bosish keyingi
     * ekranda boshqa muassasani tanlab yubormaydi).
     */
    const [rev, ...rest] = (callback.data ?? '').split('|');
    if (Number(rev) !== session.rev) {
      return this.api.answer(callback.id, TEXT.stale);
    }
    await this.api.answer(callback.id);
    try {
      await this.onAction(session, rest.join('|'));
    } catch (error) {
      await this.onFailure(session, error, true);
    }
  }

  private async onAction(
    session: RegistryBotSession,
    action: string,
  ): Promise<void> {
    const state = this.state(session);
    const go = (patch: Partial<BotState>, notice?: string) =>
      this.show(
        session,
        this.next(session, { ...state, ...patch }),
        notice,
        true,
      );

    if (action === 'restart') return go(emptyState());
    if (action === 'cancel') return go(emptyState('idle'));
    if (action === 'back') return go(back(state));
    if (action.startsWith('p:'))
      return go({ page: Number(action.slice(2)) || 0 });
    if (action.startsWith('o:')) {
      const value = state.options[Number(action.slice(2))];
      return value === undefined ? go({}) : this.onPick(session, state, value);
    }
    if (
      action.startsWith('f:') &&
      (state.step === 'card' || state.step === 'preview')
    ) {
      const field = action.slice(2) as BotField;
      return FIELD_ORDER.includes(field)
        ? go({ step: 'field', field, typing: false, search: '', page: 0 })
        : go({});
    }
    switch (`${state.step}:${action}`) {
      case 'institution:new':
        return go({ step: 'institution_new' });
      case 'device:attach':
        return go({ step: 'unassigned', search: '', page: 0 });
      case 'assign:yes': {
        await this.registry.assign(
          state.deviceId ?? '',
          state.institution?.id,
          this.actor(session),
        );
        return go({ step: 'card', draft: {} }, '✅ Qurilma biriktirildi.');
      }
      case 'field:type':
        return go({ typing: true });
      case 'field:clear':
        return this.accept(
          session,
          state,
          Object.fromEntries(
            keysOf(state.field as BotField).map((key) => [key, null]),
          ),
          true,
        );
      case 'card:preview':
        return this.preview(session, state);
      case 'preview:save':
        return this.save(session, state);
      default:
        return go({});
    }
  }

  private async onPick(
    session: RegistryBotSession,
    state: BotState,
    value: string,
  ): Promise<void> {
    const go = (patch: Partial<BotState>) =>
      this.show(
        session,
        this.next(session, { ...state, search: '', page: 0, ...patch }),
        undefined,
        true,
      );
    switch (state.step) {
      case 'district': {
        const district = (await this.registry.districts()).find(
          (item) => item.key === value,
        );
        return district
          ? go({
              step: 'type',
              district: { key: district.key, name: district.name },
            })
          : go({});
      }
      case 'type': {
        const type = (await this.registry.objectTypes()).find(
          (item) => item.key === value,
        );
        return type ? go({ step: 'institution', type }) : go({});
      }
      case 'institution': {
        const institution = (
          await this.registry.institutions(state.district?.key, state.type?.key)
        ).find((item) => item.id === value);
        return institution ? go({ step: 'device', institution }) : go({});
      }
      case 'device':
        return go({
          step: 'card',
          deviceId: value,
          // ⚠️ Boshqa qurilmaning qoralamasi bu qurilmaga o'tib ketmasin.
          draft: value === state.deviceId ? state.draft : {},
        });
      case 'unassigned':
        return go({ step: 'assign', deviceId: value, draft: {} });
      case 'field':
        return this.accept(
          session,
          state,
          { [state.field as string]: value },
          true,
        );
      default:
        return go({});
    }
  }

  // ═══════════════════════ Matn / lokatsiya / kontakt ═══════════════════════

  private async onInput(
    session: RegistryBotSession,
    message: RbMessage,
    text: string,
  ): Promise<void> {
    const state = this.state(session);
    const go = (patch: Partial<BotState>, notice?: string) =>
      this.show(session, this.next(session, { ...state, ...patch }), notice);

    if (state.step === 'institution' || state.step === 'unassigned') {
      return go({ search: text.slice(0, 64), page: 0 });
    }
    if (state.step === 'institution_new' && text) {
      const created = await this.registry.createInstitution(
        { district: state.district?.key, type: state.type?.key, name: text },
        this.actor(session),
      );
      return go(
        {
          step: 'device',
          institution: { id: created.id, name: created.name },
          search: '',
          page: 0,
        },
        created.created
          ? '✅ Muassasa qo‘shildi.'
          : 'ℹ️ Bu muassasa ro‘yxatda bor ekan — o‘shani tanladim.',
      );
    }
    if (state.step === 'field' && state.field) {
      return this.onFieldInput(session, state, state.field, message, text);
    }
    return go({}, 'ℹ️ Tugmalardan birini tanlang.');
  }

  private async onFieldInput(
    session: RegistryBotSession,
    state: BotState,
    field: BotField,
    message: RbMessage,
    text: string,
  ): Promise<void> {
    if (field === 'location') {
      const point = message.location
        ? { lat: message.location.latitude, lng: message.location.longitude }
        : parsePoint(text);
      if (!point) {
        return this.show(
          session,
          this.next(session, state),
          '❌ Lokatsiya yuboring yoki «40.7821, 72.3442» ko‘rinishida yozing.',
        );
      }
      return this.accept(session, state, point);
    }
    if (field === 'boiler_brand' && !state.typing) {
      return this.show(
        session,
        this.next(session, { ...state, search: text.slice(0, 64), page: 0 }),
      );
    }
    if (field === 'fuel_type' || field === 'device_kind') {
      return this.show(
        session,
        this.next(session, state),
        'ℹ️ Tugmalardan birini tanlang.',
      );
    }
    const value =
      field === 'responsible_phone' && message.contact
        ? message.contact.phone_number
        : text;
    if (!value) {
      return this.show(
        session,
        this.next(session, state),
        'ℹ️ Matn ko‘rinishida yozing.',
      );
    }
    return this.accept(session, state, { [field]: value });
  }

  /**
   * QIYMATNI QORALAMAGA OLISH. Tekshiruv saqlashdagi bilan AYNI funksiya —
   * odam xatoni oxirida emas, shu zahoti ko'radi.
   */
  private async accept(
    session: RegistryBotSession,
    state: BotState,
    raw: Record<string, unknown>,
    viaButton = false,
  ): Promise<void> {
    const { value, errors } = parsePassportPatch(raw);
    if (errors.length > 0) {
      return this.show(
        session,
        this.next(session, state),
        `❌ ${esc(errors[0].message)}`,
        viaButton,
      );
    }
    const draft: PassportPatch = { ...state.draft, ...value };
    // ⚠️ Ism yangilandi-yu telefon yo'q — ikkisi birga MAJBURIY, darhol so'raladi.
    if (state.field === 'responsible_name') {
      const view = await this.registry.device(state.deviceId ?? '');
      const missing = missingRequired({ ...view.values, ...draft });
      if (missing.includes('responsible_phone')) {
        return this.show(
          session,
          this.next(session, { ...state, draft, field: 'responsible_phone' }),
          undefined,
          viaButton,
        );
      }
    }
    return this.show(
      session,
      this.next(session, {
        ...state,
        step: 'card',
        field: null,
        typing: false,
        search: '',
        page: 0,
        draft,
      }),
      undefined,
      viaButton,
    );
  }

  private async preview(
    session: RegistryBotSession,
    state: BotState,
  ): Promise<void> {
    const view = await this.registry.device(state.deviceId ?? '');
    // ⚠️ Tur «xona» ga o'zgargan bo'lsa, unda ko'rinmaydigan maydonlar yuborilmaydi.
    const visible = new Set(
      visibleFields({ ...view.values, ...state.draft }).flatMap(keysOf),
    );
    const draft = Object.fromEntries(
      Object.entries(state.draft).filter(([key]) =>
        visible.has(key as keyof PassportPatch),
      ),
    ) as PassportPatch;
    return this.show(
      session,
      this.next(session, {
        ...state,
        draft,
        step: Object.keys(draft).length > 0 ? 'preview' : 'card',
      }),
      undefined,
      true,
    );
  }

  private async save(
    session: RegistryBotSession,
    state: BotState,
  ): Promise<void> {
    const view = await this.registry.patch(
      state.deviceId ?? '',
      state.draft,
      this.actor(session),
    );
    return this.show(
      session,
      this.next(session, {
        ...state,
        step: 'card',
        draft: {},
        // Nom o'zgargan bo'lsa, keyingi ekranlarda yangisi tursin.
        institution: view.institution
          ? { id: view.institution.id, name: view.institution.name }
          : state.institution,
      }),
      '✅ Saqlandi.',
      true,
    );
  }

  // ═══════════════════════ Ekran ═══════════════════════

  /** Yangi holatni sessiyaga qo'yadi (saqlash — `show` da). */
  private next(session: RegistryBotSession, state: BotState): BotState {
    session.state = state as unknown as Record<string, unknown>;
    return state;
  }

  private state(session: RegistryBotSession): BotState {
    return { ...emptyState(), ...(session.state as Partial<BotState> | null) };
  }

  /**
   * EKRANNI CHIZISH. Tugma bosilgan bo'lsa — xabar JOYIDA yangilanadi, matn
   * yozilgan bo'lsa — eskisi o'chirilib, pastga yangisi yuboriladi (aks holda
   * ekran odam yozgan xabarlar ustida qolib ketardi).
   */
  private async show(
    session: RegistryBotSession,
    state: BotState,
    notice?: string,
    viaButton = false,
  ): Promise<void> {
    const wantsLocation = state.step === 'field' && state.field === 'location';
    const closeKeyboard = state.locationKeyboard && !wantsLocation;
    const openKeyboard = wantsLocation && !state.locationKeyboard;

    const screen: Screen = await this.screens.render(state);
    state.options = screen.options ?? [];
    state.locationKeyboard = wantsLocation;
    session.rev += 1;
    this.next(session, state);
    // ⚠️ Holat xabardan OLDIN yoziladi: tugma raqami bazadagidan oldinda bo'lmasin.
    await this.sessions.save(session);

    const markup = {
      inline_keyboard: screen.buttons.map((row) =>
        row.map((button) => ({
          text: button.text,
          callback_data: `${session.rev}|${button.data}`,
        })),
      ),
    };
    const text = notice ? `${notice}\n\n${screen.text}` : screen.text;

    if (closeKeyboard) {
      await this.api.send(session.userId, '⌨️ Lokatsiya tugmasi yopildi.', {
        remove_keyboard: true,
      });
    }
    const old = session.screenMessageId;
    if (old && viaButton && !closeKeyboard) {
      if (await this.api.edit(session.userId, old, text, markup)) {
        if (openKeyboard) await this.openLocationKeyboard(session.userId);
        return;
      }
    }
    if (old) await this.api.remove(session.userId, old);
    const messageId = await this.api.send(session.userId, text, markup);
    session.screenMessageId = String(messageId);
    await this.sessions.save(session);
    if (openKeyboard) await this.openLocationKeyboard(session.userId);
  }

  private async openLocationKeyboard(chatId: string): Promise<void> {
    await this.api.send(
      chatId,
      '👇 Lokatsiyani shu tugma bilan yuboring.',
      LOCATION_KEYBOARD,
    );
  }

  /**
   * XATO: kutilgani (422/409/404) — sababi bilan, kutilmagani — umumiy matn
   * (tafsilot jurnalda). Foydalanuvchi har doim ishlaydigan ekranda qoladi.
   */
  private async onFailure(
    session: RegistryBotSession,
    error: unknown,
    viaButton = false,
  ): Promise<void> {
    let notice = TEXT.failed;
    if (error instanceof HttpException && error.getStatus() < 500) {
      notice = `❌ ${esc(messageOf(error))}`;
    } else {
      this.logger.error(
        'Sozlar bot: xabar qayta ishlanmadi',
        error instanceof Error ? error.stack : String(error),
      );
    }
    // ⚠️ Bazaning o'zi yiqilgan bo'lsa ham odam javobsiz qolmasin.
    if (!(await this.isAuthorized(session).catch(() => false))) {
      await this.api.send(session.userId, notice);
      return;
    }
    const state = this.state(session);
    // ⚠️ Qurilma yo'qolgan bo'lsa (404) uning kartasini qayta chizib bo'lmaydi.
    const gone = error instanceof HttpException && error.getStatus() === 404;
    try {
      await this.show(
        session,
        this.next(
          session,
          gone
            ? { ...emptyState(), locationKeyboard: state.locationKeyboard }
            : state,
        ),
        notice,
        viaButton,
      );
    } catch (nested) {
      this.logger.error(
        'Sozlar bot: xato ekrani chizilmadi',
        nested instanceof Error ? nested.stack : String(nested),
      );
      await this.api.send(session.userId, notice).catch(() => undefined);
    }
  }

  // ═══════════════════════ Yordamchilar ═══════════════════════

  private async load(user: TgUser): Promise<RegistryBotSession> {
    const userId = String(user.id);
    const session =
      (await this.sessions.findOne({ where: { userId } })) ??
      this.sessions.create({
        userId,
        failures: 0,
        blockedUntil: null,
        authorizedUntil: null,
        codeVersion: null,
        requestedAt: null,
        state: null,
        rev: 0,
        screenMessageId: null,
      });
    session.username = user.username?.slice(0, 64) ?? null;
    session.fullName =
      [user.first_name, user.last_name]
        .filter(Boolean)
        .join(' ')
        .slice(0, 128) || null;
    return session;
  }

  /** ⚠️ `user_id` OLDINDA: uzun ism kesilganda ham kimligi yo'qolmaydi. */
  private actor(session: RegistryBotSession): RegistryActor {
    const username = session.username ? ` @${session.username}` : '';
    return {
      label: actorLabel(
        `Sozlar bot: id ${session.userId}${username} ${session.fullName ?? ''}`,
      ),
    };
  }

  private isFlooding(userId: string): boolean {
    const now = Date.now();
    const entry = this.flood.get(userId);
    if (!entry || now - entry.since > 60_000) {
      if (this.flood.size > 5_000) this.flood.clear();
      this.flood.set(userId, { count: 1, since: now });
      return false;
    }
    entry.count += 1;
    return entry.count > FLOOD_LIMIT_PER_MIN;
  }
}

/** Sessiya ochiqmi: muddati o'tmagan, joriy kod bilan kirilgan, ruxsat bor. */
function isOpen(session: RegistryBotSession, access: BotAccess): boolean {
  return (
    access.allowed &&
    access.code !== null &&
    session.codeVersion === access.codeVersion &&
    session.authorizedUntil !== null &&
    session.authorizedUntil.getTime() > Date.now()
  );
}

/** «⬅️ Orqaga» — oldingi qadam. Qoralama saqlanib qoladi. */
function back(state: BotState): BotState {
  const base = { ...state, search: '', page: 0 };
  // Qidiruv ochiq bo'lsa — avval to'liq ro'yxatga qaytadi.
  if (state.search) return base;
  switch (state.step) {
    case 'type':
      return { ...base, step: 'district' };
    case 'institution':
      return { ...base, step: 'type' };
    case 'institution_new':
    case 'device':
      return { ...base, step: 'institution' };
    case 'unassigned':
    case 'card':
      return { ...base, step: 'device' };
    case 'assign':
      return { ...base, step: 'unassigned', deviceId: null };
    case 'field':
      return state.typing
        ? { ...base, typing: false }
        : { ...base, step: 'card', field: null };
    case 'preview':
      return { ...base, step: 'card' };
    default:
      return { ...base, step: 'district' };
  }
}

function parsePoint(text: string): { lat: string; lng: string } | null {
  const match = /^(-?\d{1,3}\.\d+)[\s,;]+(-?\d{1,3}\.\d+)$/.exec(text);
  return match ? { lat: match[1], lng: match[2] } : null;
}

function messageOf(error: HttpException): string {
  const response = error.getResponse();
  const raw =
    typeof response === 'string'
      ? response
      : (response as { message?: unknown }).message;
  if (Array.isArray(raw)) return raw.map(String).join('; ');
  return typeof raw === 'string' ? raw : error.message;
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
