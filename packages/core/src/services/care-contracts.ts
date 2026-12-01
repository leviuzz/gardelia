/**
 * Contratti di Floral Care (ADR-075, blocco 1). Si parte da una bozza (sede, frequenza e fasce,
 * primo giorno, servizi, dati pratici) a cui si aggiungono le piante della diagnosi, anche a
 * gruppi. Il prezzo lo calcola il server alla conferma e si copia nel contratto: poi le visite si
 * creano da sole per 60 giorni.
 *
 * Dopo la conferma si possono cambiare calendario, prezzo e fine. Ogni cambio che tocca visite già
 * fissate chiede "Sí, avisé al cliente" (decisione del founder del 24/11/2026). Niente si cancella:
 * una bozza scartata resta CANCELLED, un contratto finito resta ENDED.
 *
 * «Date scelte a mano» (M6-2b, ADR-090): al posto di fasce e primo giorno, le date una per una con
 * la loro fascia; nella bozza non tengono posti, «Conferma contratto» crea una visita per data e
 * dopo «Aggiungi date» le crea subito (con i controlli stretti).
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_CHARGE_LIMITS,
  CARE_CUSTOM_LIMITS,
  careAssistantOfferColumns,
  type CareAssistantOffer,
  CARE_VISIT_HOLDING_STATUSES,
  CARE_PORTAL_LIMITS,
  CARE_LIMITS,
  CARE_PAGE_SIZE,
  addDays,
  careAddDatesSchema,
  careContractDetailsSchema,
  careContractListFiltersSchema,
  careContractSchema,
  type CareContractInput,
  careEndSchema,
  careNoticeSchema,
  carePlantSchema,
  careScheduleChangeSchema,
  careScheduleProblem,
  careServiceName,
  careSiteContact,
  careCustomDatesMax,
  careCustomDatesProblem,
  careCustomMonths,
  careDateField,
  careTravelForDistance,
  compareDates,
  dayOfWeek,
  formatSubscriptionNumber,
  formatTimeOfDay,
  isRepeatingCareFrequency,
  isUuid,
  parseCareServiceTranslations,
  speciesOption,
  toFieldErrors,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
  type CareContractAssistantFilter,
  type CareContractPriceFilter,
  type CareCustomDate,
  type CareContractView,
  type CareFrequency,
  type CareServicePricing,
  type CareServiceUnit,
  type CareTravelQuote,
  type CareExtraFee,
  type CareExtraKind,
  type CareVisitCancelReason,
  type CareVisitPrice,
  type CareVisitStatus,
  type CustomerSubscriptionStatus,
  type DeadPlantPolicy,
  type MissedVisitPolicy,
  type PlantLight,
  type PlantSize,
} from '@floral/domain';
import type { CareSettings } from '@floral/db';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { currentPauseTx, currentPausesTx } from '../delivery-subscription-internals';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { memberScope } from '../scope';
import { requireEntitlement } from './billing';
import { lockCareSlots, openSlotBook } from './care-booking';
import { catchUpCareChargesTx, overdueCareContractIdsTx } from './care-charges';
import {
  busyDays,
  cancelOpenVisitsTx,
  createCareDateVisitsTx,
  extendCareVisitsTx,
  pausedDays,
  pausedOnTx,
  type CareGenerationResult,
} from './care-generation';
import {
  carePauseDtoTx,
  carePauseFormTx,
  type CarePauseDto,
  type CarePauseFormDto,
} from './care-pauses';
import {
  addressLineOf,
  dbDate,
  earlierDate,
  isoOf,
  laterDate,
  loadCareSettings,
  loadCareTravelTiers,
  lockSubscription,
  measureSiteDistance,
  openVisitsFrom,
  priceContractNow,
  refreshServiceSnapshots,
  requireCareSettings,
  requiredParts,
} from './care-internals';
import {
  activePlantsBySizeTx,
  careMonthlyEstimate,
  currentPriceSnapshot,
  handleDeclinedPriceChangesTx,
  latestPriceChangeTx,
  withdrawIfPlantsChangedTx,
  withdrawOpenPriceChangesTx,
  withdrawPendingPriceChangeTx,
  writeContractPriceTx,
  type CarePriceChangeView,
} from './care-price-internals';
import { portalMoneyCountTx } from './care-message-internals';
import {
  cancelPendingAssistantPacksTx,
  returnAssistantCreditsTx,
} from './assistant-credits-internals';
import { careAssistantOfferTx, grantAssistantMonthNow } from './plant-assistant';
import { revokeContractPortalInvitesTx } from './care-portal-internals';
import { dateToParts, nextTenantCounter } from './quote-internals';

export type { CareGenerationResult } from './care-generation';

// -----------------------------------------------------------------------------
// DTO
// -----------------------------------------------------------------------------

export interface CarePlantDto {
  readonly id: string;
  readonly name: string;
  readonly speciesId: string | null;
  /** Nome della specie nella lingua di chi guarda. */
  readonly speciesName: string | null;
  readonly quantity: number;
  readonly size: PlantSize;
  readonly location: string | null;
  readonly light: PlantLight | null;
  readonly watering: string | null;
  readonly instructions: string | null;
  /** Pianta del cambio di stagione: fuori dal prezzo, si archivia al ritiro (ADR-078). */
  readonly seasonal: boolean;
}

export interface CareContractSlotDto {
  readonly id: string;
  readonly weekday: number;
  readonly start: string;
  readonly end: string;
  readonly active: boolean;
}

export interface CareContractServiceDto {
  readonly serviceId: string;
  readonly name: string;
  readonly pricing: CareServicePricing;
  readonly unit: CareServiceUnit;
  readonly priceMinor: number;
}

export interface CareVisitSummaryDto {
  readonly id: string;
  readonly status: CareVisitStatus;
  /** Giorno programmato; null per "Por reprogramar". */
  readonly date: string | null;
  readonly originalDate: string;
  readonly start: string | null;
  readonly end: string | null;
  readonly isExtra: boolean;
  /** Visita extra (ADR-078): perché e quale costo. */
  readonly extraKind: CareExtraKind | null;
  readonly extraFee: CareExtraFee | null;
  readonly assigneeName: string | null;
  readonly cancelReason: CareVisitCancelReason | null;
}

/** Il prezzo salvato alla conferma (o all'ultimo aggiornamento). */
export interface CareSavedPriceDto {
  readonly visitFeeMinor: number;
  readonly travelSurchargeMinor: number;
  readonly perVisitMinor: number;
  readonly oneTimeMinor: number;
  /** Al mese da–a; null con le date scelte a mano (conta il mese delle visite, `dateMonths`). */
  readonly monthly: { readonly minMinor: number; readonly maxMinor: number } | null;
}

/** Il prezzo con l'offerta, le piante e i servizi di oggi. */
export interface CareCurrentPriceDto extends CareVisitPrice {
  /** Al mese da–a; null con le date scelte a mano. */
  readonly monthly: { readonly minMinor: number; readonly maxMinor: number } | null;
}

/** M6-2b: una data scelta a mano della bozza, con la sua fascia. */
export interface CareContractDateDto {
  /** `AAAA-MM-GG`. */
  readonly date: string;
  readonly slotId: string;
  readonly weekday: number;
  readonly start: string;
  readonly end: string;
  /** La fascia è ancora attiva (archiviata: la bozza va sistemata prima di confermare). */
  readonly active: boolean;
}

/** M6-2b: le visite di un mese di un contratto a date e il loro totale. */
export interface CareDateMonthDto {
  readonly year: number;
  readonly month: number;
  readonly visits: number;
  readonly totalMinor: number;
}

export interface CareContractDetailDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly status: CustomerSubscriptionStatus;
  readonly customer: { readonly id: string; readonly name: string; readonly archived: boolean };
  readonly address: {
    readonly id: string;
    readonly label: string | null;
    readonly line: string;
    readonly city: string;
  } | null;
  readonly frequency: CareFrequency | null;
  readonly seats: number;
  readonly startDate: string;
  readonly endDate: string | null;
  readonly slots: readonly CareContractSlotDto[];
  readonly services: readonly CareContractServiceDto[];
  readonly plants: readonly CarePlantDto[];
  readonly plantCount: number;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly accessNotes: string | null;
  readonly notes: string | null;
  readonly saved: CareSavedPriceDto | null;
  /** Null se l'offerta non c'è o il prezzo non si può calcolare. */
  readonly current: CareCurrentPriceDto | null;
  /** Il prezzo salvato non corrisponde più a piante, servizi e tariffe di oggi. */
  readonly priceOutdated: boolean;
  readonly travel: CareTravelQuote | null;
  readonly outOfRange: boolean;
  /** Prossime visite (da oggi), comprese quelle "Por reprogramar". */
  readonly upcoming: readonly CareVisitSummaryDto[];
  readonly upcomingCount: number;
  readonly toReschedule: number;
  /** Ultime visite chiuse o cancellate. */
  readonly recent: readonly CareVisitSummaryDto[];
  readonly scheduleVersion: number;
  readonly priceVersion: number;
  readonly confirmedAt: Date | null;
  readonly endedAt: Date | null;
  readonly createdAt: Date;
  readonly currency: string;
  /** Cosa va sistemato prima di confermare o cambiare: fasce archiviate, frequenza non offerta. */
  readonly issues: {
    readonly archivedSlots: boolean;
    readonly frequencyUnavailable: boolean;
    readonly addressArchived: boolean;
  };
  readonly canWrite: boolean;
  readonly canVisit: boolean;
  /** Regole copiate alla conferma (ADR-082); null per le bozze. */
  readonly rules: {
    readonly missedVisitPolicy: MissedVisitPolicy;
    readonly deadPlantPolicy: DeadPlantPolicy;
    /** Cancelación del cliente: si paga con meno di queste ore di preavviso; 0 = mai. */
    readonly lateCancelHours: number;
    /** "Cambiar fecha" dalla pagina del cliente: fino a queste ore prima (ADR-084). */
    readonly minNoticeHours: number;
  } | null;
  /** Chi guarda vede e registra i soldi (cargos, pagamenti). */
  readonly canPayments: boolean;
  /** M6-2a: l'ultimo prezzo nuovo mandato al cliente, se c'è ancora qualcosa da dire. */
  readonly priceChange: CarePriceChangeView | null;
  /** Quante persone del cliente vedono i prezzi in Mi Floral Care (ricevono il prezzo nuovo). */
  readonly priceRecipients: number;
  /** Si può mandare il prezzo nuovo: prezzo diverso, nessuno aperto, qualcuno che risponde. */
  readonly canSendPrice: boolean;
  /** M6-2b: le date scelte a mano della bozza, in ordine (vuoto dopo la conferma). */
  readonly customDates: readonly CareContractDateDto[];
  /**
   * M6-2b, contratto a date: le visite per mese (da oggi, comprese quelle da riprogrammare) con il
   * prezzo salvato; nella bozza, le date con il prezzo di adesso.
   */
  readonly dateMonths: readonly CareDateMonthDto[];
  /** M6-2b: «Aggiungi date» (contratto a date attivo, per chi può scrivere). */
  readonly canAddDates: boolean;
  /** M6-3: l'Asistente de plantas nel contratto (con l'offerta copiata). */
  readonly assistantEnabled: boolean;
  /** Le date ammesse da «Aggiungi date» e dal modulo: da oggi a 12 mesi (`AAAA-MM-GG`). */
  readonly datesMin: string;
  readonly datesMax: string;
  /** ADR-097: la pausa in corso o in programma di un contratto attivo, o null. */
  readonly pause: CarePauseDto | null;
  /** «Metti in pausa» (contratto attivo senza pausa, per chi può scrivere), o null. */
  readonly pauseForm: CarePauseFormDto | null;
  /** «Riprendi» o, prima che cominci, «Annulla la pausa». */
  readonly canResume: boolean;
}

export interface CareContractListItemDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly status: CustomerSubscriptionStatus;
  readonly customerId: string;
  readonly customerName: string;
  readonly addressLine: string | null;
  readonly frequency: CareFrequency | null;
  /** Prezzo salvato di una visita; null per le bozze. */
  readonly perVisitMinor: number | null;
  readonly currency: string;
  readonly nextVisit: string | null;
  readonly toReschedule: number;
  readonly plantCount: number;
  /** Ha un cargo vencido (solo per chi gestisce i soldi, ADR-082). */
  readonly overdue: boolean;
  /** Il cliente ha detto no al prezzo nuovo e la fioreria non l'ha ancora gestito (M6-2a). */
  readonly priceDeclined: boolean;
  /** Il cliente ha chiesto un pacchetto dell'assistente, ancora da approvare (M6-3b). */
  readonly packRequested: boolean;
  /** ADR-097: «In pausa» (già cominciata) o «Pausa in programma»; null senza pausa. */
  readonly pause: 'RUNNING' | 'SCHEDULED' | null;
}

export interface CareContractListResult {
  readonly items: readonly CareContractListItemDto[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly view: CareContractView;
  /** Il filtro «No al prezzo nuovo» (M6-2a), o null. */
  readonly price: CareContractPriceFilter | null;
  /** Il filtro «Domande da approvare» (M6-3b), o null. */
  readonly assistant: CareContractAssistantFilter | null;
  readonly counts: Readonly<Record<CareContractView, number>>;
  readonly canWrite: boolean;
}

export interface CareContractFormDto {
  readonly configured: boolean;
  /** Telefono in E.164, per «Usa i dati del cliente» quando la sede non ha un destinatario. */
  readonly customer: { readonly id: string; readonly name: string; readonly phone: string | null };
  readonly addresses: readonly {
    readonly id: string;
    readonly label: string | null;
    readonly line: string;
    readonly city: string;
    /** «Usa i dati del cliente» per questa sede: persona e telefono (E.164) proposti. */
    readonly contactName: string;
    readonly contactPhone: string | null;
  }[];
  readonly frequencies: readonly CareFrequency[];
  readonly slots: readonly {
    readonly id: string;
    readonly weekday: number;
    readonly start: string;
    readonly end: string;
    readonly capacity: number;
  }[];
  readonly services: readonly CareContractServiceDto[];
  /** "AAAA-MM-GG": primo giorno possibile, ultimo, proposto. */
  readonly startMin: string;
  readonly startMax: string;
  readonly startDefault: string;
  /** M6-2b, date scelte a mano: da oggi a 12 mesi (`AAAA-MM-GG`), fino a 24 per volta. */
  readonly datesMin: string;
  readonly datesMax: string;
  readonly datesLimit: number;
  readonly maxDistanceKm: number | null;
  readonly currency: string;
  /** M6-3: l'offerta dell'assistente di oggi (null se non c'è o se l'assistente è spento). */
  readonly assistantOffer: CareAssistantOffer | null;
}

const STATUSES_BY_VIEW: Readonly<Record<CareContractView, readonly CustomerSubscriptionStatus[]>> =
  {
    active: ['ACTIVE', 'PAUSED'],
    draft: ['DRAFT'],
    closed: ['ENDED', 'CANCELLED'],
  };

const EDITABLE: readonly CustomerSubscriptionStatus[] = ['DRAFT', 'ACTIVE', 'PAUSED'];

// -----------------------------------------------------------------------------
// Controlli comuni
// -----------------------------------------------------------------------------

function startBounds(today: CalendarDate) {
  return { min: today, max: addDays(today, CARE_LIMITS.startDaysMax) };
}

function assertStartInRange(date: CalendarDate, today: CalendarDate): void {
  const bounds = startBounds(today);
  if (compareDates(date, bounds.min) < 0 || compareDates(date, bounds.max) > 0) {
    throw new ValidationError({ startDate: 'care_start_out_of_range' });
  }
}

/** Il primo giorno di un calendario che si ripete (lo schema lo chiede già: qui per i tipi). */
function repeatingStart(input: { readonly startDate?: CalendarDate | undefined }): CalendarDate {
  if (!input.startDate) throw new ValidationError({ startDate: 'required' });
  return input.startDate;
}

/** M6-2b: le date ammesse (da oggi a 12 mesi, nel fuso della fioreria). */
function customDateBounds(today: CalendarDate) {
  return { min: today, max: careCustomDatesMax(today, CARE_CUSTOM_LIMITS.monthsAhead) };
}

/**
 * M6-2b: le date scelte a mano vanno bene? Da oggi a 12 mesi, ognuna in una fascia attiva della
 * fioreria e del suo giorno della settimana. I posti si guardano alla conferma (la bozza non tiene
 * posti) o subito («Aggiungi date»).
 */
async function resolveCustomDates(
  tx: TransactionClient,
  tenantId: string,
  dates: readonly CareCustomDate[],
  today: CalendarDate,
): Promise<void> {
  const ids = [...new Set(dates.map((item) => item.slotId))];
  const slots = await tx.careSlot.findMany({
    where: { tenantId, id: { in: ids } },
    select: { id: true, weekday: true, status: true },
  });
  const problem = careCustomDatesProblem({
    dates,
    today,
    ...customDateBounds(today),
    slots: new Map(
      slots.map((slot) => [slot.id, { weekday: slot.weekday, active: slot.status === 'ACTIVE' }]),
    ),
  });
  if (problem) throw new ValidationError({ customDates: problem.problem });
}

/** M6-2b: le date della bozza (tolte quelle di prima, scritte le nuove; vuoto = nessuna). */
async function replaceDraftDates(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  dates: readonly CareCustomDate[],
): Promise<void> {
  await tx.careContractDate.deleteMany({ where: { tenantId, subscriptionId } });
  if (dates.length === 0) return;
  await tx.careContractDate.createMany({
    data: dates.map((item) => ({
      tenantId,
      subscriptionId,
      date: dbDate(item.date),
      slotId: item.slotId,
    })),
  });
}

/** Il calendario della bozza: le date (con le date scelte a mano) e il primo giorno. */
function draftSchedule(input: CareContractInput): {
  readonly dates: readonly CareCustomDate[];
  readonly startDate: CalendarDate;
} {
  if (input.frequency !== 'CUSTOM') return { dates: [], startDate: repeatingStart(input) };
  const first = input.customDates[0];
  if (!first) throw new ValidationError({ customDates: 'care_dates_required' });
  // Le date arrivano in ordine: il primo giorno della bozza è la prima data (alla conferma il
  // contratto parte dal giorno della conferma).
  return { dates: input.customDates, startDate: first.date };
}

/** Frequenza offerta, fasce attive e giuste per la frequenza. */
async function resolveSlots(
  tx: TransactionClient,
  tenantId: string,
  settings: CareSettings,
  input: { readonly frequency: CareFrequency; readonly slotIds: readonly string[] },
): Promise<{ id: string; weekday: number }[]> {
  if (!settings.frequencies.includes(input.frequency)) {
    throw new ValidationError({ frequency: 'care_frequency_unavailable' });
  }
  // Con le date scelte a mano il contratto non ha fasce sue: ogni data ha la sua.
  const ids = input.frequency === 'CUSTOM' ? [] : [...new Set(input.slotIds)];
  const slots = await tx.careSlot.findMany({
    where: { tenantId, id: { in: ids }, status: 'ACTIVE' },
    select: { id: true, weekday: true },
  });
  if (slots.length !== ids.length) throw new ValidationError({ slotIds: 'invalid_option' });
  const problem = careScheduleProblem(input.frequency, slots);
  if (problem) throw new ValidationError({ slotIds: problem });
  return slots;
}

/** Nome di un servizio (o della sua copia) nella lingua di chi guarda (ADR-042). */
function localServiceName(
  service: { readonly name: string; readonly translations: Prisma.JsonValue },
  ctx: TenantContext,
): string {
  return careServiceName(
    { name: service.name, translations: parseCareServiceTranslations(service.translations) },
    ctx.locale,
  );
}

/** Servizi attivi (o già nel contratto, anche se poi archiviati). */
async function resolveServices(
  tx: TransactionClient,
  tenantId: string,
  serviceIds: readonly string[],
  linked: ReadonlySet<string>,
) {
  const ids = [...new Set(serviceIds)];
  const services = await tx.careService.findMany({
    where: { tenantId, id: { in: ids } },
    select: {
      id: true,
      name: true,
      translations: true,
      pricing: true,
      unit: true,
      priceMinor: true,
      status: true,
    },
  });
  if (
    services.length !== ids.length ||
    services.some((service) => service.status !== 'ACTIVE' && !linked.has(service.id))
  ) {
    throw new ValidationError({ serviceIds: 'invalid_option' });
  }
  return services;
}

/** Sede del cliente, attiva; distanza misurata (o salvata) e controllo del raggio. */
async function resolveSite(
  tx: TransactionClient,
  tenantId: string,
  settings: CareSettings,
  input: {
    readonly customerId: string;
    readonly customerAddressId: string;
    readonly outOfRangeConfirmed: boolean;
    readonly savedMeters: number | null;
  },
): Promise<{ distanceMeters: number | null; outOfRange: boolean }> {
  const address = await tx.customerAddress.findFirst({
    where: {
      tenantId,
      id: input.customerAddressId,
      customerId: input.customerId,
      status: 'ACTIVE',
    },
    select: { id: true },
  });
  if (!address) throw new ValidationError({ customerAddressId: 'invalid_option' });
  const distanceKm = await measureSiteDistance(tx, tenantId, {
    customerAddressId: address.id,
    savedMeters: input.savedMeters,
  });
  const travel = careTravelForDistance({
    tiers: await loadCareTravelTiers(tx, tenantId),
    maxDistanceKm: settings.maxDistanceKm,
    distanceKm,
  });
  if (travel.kind === 'out_of_range' && !input.outOfRangeConfirmed) {
    throw new ValidationError({ outOfRangeConfirmed: 'care_out_of_range' });
  }
  return {
    distanceMeters: distanceKm === null ? null : Math.round(distanceKm * 1000),
    outOfRange: travel.kind === 'out_of_range',
  };
}

async function replaceSlotLinks(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  slotIds: readonly string[],
): Promise<void> {
  await tx.customerSubscriptionSlot.deleteMany({ where: { tenantId, subscriptionId } });
  await tx.customerSubscriptionSlot.createMany({
    data: slotIds.map((slotId) => ({ tenantId, subscriptionId, slotId })),
  });
}

/**
 * Servizi del contratto: tolti quelli non più scelti, aggiunti i nuovi con nome, traduzioni e
 * prezzo di oggi.
 */
async function replaceServiceLinks(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  services: readonly {
    readonly id: string;
    readonly name: string;
    readonly translations: Prisma.JsonValue;
    readonly pricing: CareServicePricing;
    readonly unit: CareServiceUnit;
    readonly priceMinor: number;
  }[],
): Promise<void> {
  const ids = services.map((service) => service.id);
  await tx.customerSubscriptionService.deleteMany({
    where: { tenantId, subscriptionId, serviceId: { notIn: ids } },
  });
  const existing = await tx.customerSubscriptionService.findMany({
    where: { tenantId, subscriptionId },
    select: { serviceId: true },
  });
  const kept = new Set(existing.map((link) => link.serviceId));
  const added = services.filter((service) => !kept.has(service.id));
  if (added.length === 0) return;
  await tx.customerSubscriptionService.createMany({
    data: added.map((service) => ({
      tenantId,
      subscriptionId,
      serviceId: service.id,
      name: service.name,
      translations: parseCareServiceTranslations(service.translations),
      pricing: service.pricing,
      unit: service.unit,
      priceMinor: service.priceMinor,
    })),
  });
}

/** Alla conferma e all'aggiornamento del prezzo: nome, traduzioni e prezzo copiati da oggi. */
function readNotice(rawInput: unknown): boolean {
  const parsed = careNoticeSchema.safeParse(rawInput ?? {});
  return parsed.success ? parsed.data.customerNotified : false;
}

function requireNotice(touched: number, notified: boolean): void {
  if (touched > 0 && !notified) {
    throw new ValidationError({ customerNotified: 'care_notice_required' });
  }
}

async function loadSubscription(tx: TransactionClient, ctx: TenantContext, id: string) {
  return tx.customerSubscription.findFirst({
    where: { tenantId: ctx.tenantId, id, kind: 'CARE' },
    include: { slots: { include: { slot: true } } },
  });
}

// -----------------------------------------------------------------------------
// Bozza
// -----------------------------------------------------------------------------

/** Cosa serve al modulo del contratto: sedi del cliente, frequenze, fasce e servizi offerti. */
export async function getCareContractForm(
  ctx: TenantContext,
  customerId: string,
): Promise<CareContractFormDto> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(customerId)) throw new NotFoundError('Customer');
  const today = todayInTimeZone(ctx.timezone);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const customer = await tx.customer.findFirst({
      where: { tenantId: ctx.tenantId, id: customerId },
      select: { id: true, displayName: true, phone: true },
    });
    if (!customer) return null;
    const [settings, addresses, slots, services, assistantOffer] = await Promise.all([
      loadCareSettings(tx, ctx.tenantId),
      tx.customerAddress.findMany({
        where: { tenantId: ctx.tenantId, customerId: customer.id, status: 'ACTIVE' },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          label: true,
          addressLine1: true,
          neighborhood: true,
          city: true,
          recipientName: true,
          recipientPhone: true,
        },
      }),
      tx.careSlot.findMany({
        where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
        orderBy: [{ weekday: 'asc' }, { startMinutes: 'asc' }],
      }),
      tx.careService.findMany({
        where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      careAssistantOfferTx(tx, ctx.tenantId),
    ]);
    return { customer, settings, addresses, slots, services, assistantOffer };
  });
  if (!found) return notFound(ctx, 'Customer', customerId);
  const bounds = startBounds(today);
  return {
    configured: found.settings !== null,
    customer: {
      id: found.customer.id,
      name: found.customer.displayName,
      phone: found.customer.phone,
    },
    addresses: found.addresses.map((address) => {
      const contact = careSiteContact(
        { name: found.customer.displayName, phone: found.customer.phone },
        address,
      );
      return {
        id: address.id,
        label: address.label,
        line: addressLineOf(address),
        city: address.city,
        contactName: contact.name,
        contactPhone: contact.phone,
      };
    }),
    frequencies: found.settings?.frequencies ?? [],
    slots: found.slots.map((slot) => ({
      id: slot.id,
      weekday: slot.weekday,
      start: formatTimeOfDay(slot.startMinutes),
      end: formatTimeOfDay(slot.endMinutes),
      capacity: slot.capacity,
    })),
    services: found.services.map((service) => ({
      serviceId: service.id,
      // Nella lingua di chi guarda: il contratto copia il nome principale e le traduzioni.
      name: localServiceName(service, ctx),
      pricing: service.pricing,
      unit: service.unit,
      priceMinor: service.priceMinor,
    })),
    startMin: toIsoDate(bounds.min),
    startMax: toIsoDate(bounds.max),
    startDefault: toIsoDate(addDays(today, 1)),
    datesMin: toIsoDate(customDateBounds(today).min),
    datesMax: toIsoDate(customDateBounds(today).max),
    datesLimit: CARE_CUSTOM_LIMITS.datesMax,
    maxDistanceKm: found.settings?.maxDistanceKm ?? null,
    currency: ctx.currency,
    assistantOffer: found.assistantOffer,
  };
}

/**
 * M6-3: l'offerta da copiare nella bozza quando si sceglie l'assistente; senza offerta (o con
 * l'assistente spento) la casella non va.
 */
async function draftAssistantOfferTx(
  tx: TransactionClient,
  tenantId: string,
  chosen: boolean,
): Promise<CareAssistantOffer | null> {
  if (!chosen) return null;
  const offer = await careAssistantOfferTx(tx, tenantId);
  if (!offer) throw new ValidationError({ assistant: 'assistant_not_offered' });
  return offer;
}

/** Nuova bozza dalla scheda del cliente. Il prezzo arriva alla conferma, dopo le piante. */
export async function createCareContract(
  ctx: TenantContext,
  customerId: string,
  rawInput: unknown,
): Promise<{ id: string }> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(customerId)) throw new NotFoundError('Customer');
  const parsed = careContractSchema(ctx.country).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const today = todayInTimeZone(ctx.timezone);
  if (isRepeatingCareFrequency(input.frequency)) assertStartInRange(repeatingStart(input), today);
  const created = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    return createCareDraftTx(tx, ctx, customerId, input);
  });
  if (!created) return notFound(ctx, 'Customer', customerId);
  return { id: created };
}

/**
 * La bozza nella transazione del chiamante (permessi, piano e data già controllati): la usano
 * «Nuovo contratto» e l'accettazione di una prenotazione (M6-1). Null = cliente non trovato.
 * `savedDistanceMeters`: la distanza da usare se l'indirizzo non ha una posizione valida (la
 * prenotazione passa quella misurata all'invio, la stessa del suo prezzo: revisione di M6).
 */
export async function createCareDraftTx(
  tx: TransactionClient,
  ctx: TenantContext,
  customerId: string,
  input: CareContractInput,
  options: { readonly savedDistanceMeters?: number | null } = {},
): Promise<string | null> {
  const customer = await tx.customer.findFirst({
    where: { tenantId: ctx.tenantId, id: customerId },
    select: { id: true, status: true },
  });
  if (!customer) return null;
  if (customer.status !== 'ACTIVE') throw new ConflictError('care_customer_archived');
  const settings = await requireCareSettings(tx, ctx.tenantId);
  const site = await resolveSite(tx, ctx.tenantId, settings, {
    customerId: customer.id,
    customerAddressId: input.customerAddressId,
    outOfRangeConfirmed: input.outOfRangeConfirmed,
    savedMeters: options.savedDistanceMeters ?? null,
  });
  const slots = await resolveSlots(tx, ctx.tenantId, settings, input);
  const schedule = draftSchedule(input);
  if (schedule.dates.length > 0) {
    await resolveCustomDates(tx, ctx.tenantId, schedule.dates, todayInTimeZone(ctx.timezone));
  }
  const services = await resolveServices(tx, ctx.tenantId, input.serviceIds, new Set());
  const assistant = await draftAssistantOfferTx(tx, ctx.tenantId, input.assistant);
  const number = await nextTenantCounter(tx, ctx.tenantId, 'subscription');
  const subscription = await tx.customerSubscription.create({
    data: {
      tenantId: ctx.tenantId,
      number,
      customerId: customer.id,
      kind: 'CARE',
      status: 'DRAFT',
      customerAddressId: input.customerAddressId,
      frequency: input.frequency,
      seats: input.seats,
      startDate: dbDate(schedule.startDate),
      currency: ctx.currency,
      distanceMeters: site.distanceMeters,
      outOfRange: site.outOfRange,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      accessNotes: input.accessNotes,
      notes: input.notes,
      assistantEnabled: assistant !== null,
      ...careAssistantOfferColumns(assistant),
      createdById: ctx.userId,
    },
  });
  await replaceSlotLinks(
    tx,
    ctx.tenantId,
    subscription.id,
    slots.map((slot) => slot.id),
  );
  await replaceDraftDates(tx, ctx.tenantId, subscription.id, schedule.dates);
  await replaceServiceLinks(tx, ctx.tenantId, subscription.id, services);
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.subscriptionCreated,
    entityType: 'CustomerSubscription',
    entityId: subscription.id,
    metadata: {
      number: formatSubscriptionNumber(number),
      kind: 'CARE',
      frequency: input.frequency,
      slots: slots.length,
      ...(schedule.dates.length > 0 ? { dates: schedule.dates.length } : {}),
      services: services.length,
      ...(assistant ? { assistant: true } : {}),
    },
  });
  return subscription.id;
}

/** Cambia tutto della bozza (stesso modulo della creazione). */
export async function updateCareContractDraft(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = careContractSchema(ctx.country).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const today = todayInTimeZone(ctx.timezone);
  if (isRepeatingCareFrequency(input.frequency)) assertStartInRange(repeatingStart(input), today);
  const schedule = draftSchedule(input);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return false;
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return false;
    if (subscription.status !== 'DRAFT') throw new ConflictError('care_contract_not_editable');
    const settings = await requireCareSettings(tx, ctx.tenantId);
    const sameSite = subscription.customerAddressId === input.customerAddressId;
    const site = await resolveSite(tx, ctx.tenantId, settings, {
      customerId: subscription.customerId,
      customerAddressId: input.customerAddressId,
      outOfRangeConfirmed: input.outOfRangeConfirmed,
      savedMeters: sameSite ? subscription.distanceMeters : null,
    });
    const slots = await resolveSlots(tx, ctx.tenantId, settings, input);
    if (schedule.dates.length > 0) {
      await resolveCustomDates(tx, ctx.tenantId, schedule.dates, today);
    }
    const linked = await tx.customerSubscriptionService.findMany({
      where: { tenantId: ctx.tenantId, subscriptionId },
      select: { serviceId: true },
    });
    const services = await resolveServices(
      tx,
      ctx.tenantId,
      input.serviceIds,
      new Set(linked.map((link) => link.serviceId)),
    );
    const assistant = await draftAssistantOfferTx(tx, ctx.tenantId, input.assistant);
    await tx.customerSubscription.update({
      where: { id: subscription.id, tenantId: ctx.tenantId },
      data: {
        customerAddressId: input.customerAddressId,
        frequency: input.frequency,
        seats: input.seats,
        startDate: dbDate(schedule.startDate),
        distanceMeters: site.distanceMeters,
        outOfRange: site.outOfRange,
        contactName: input.contactName,
        contactPhone: input.contactPhone,
        accessNotes: input.accessNotes,
        notes: input.notes,
        assistantEnabled: assistant !== null,
        ...careAssistantOfferColumns(assistant),
      },
    });
    await replaceSlotLinks(
      tx,
      ctx.tenantId,
      subscription.id,
      slots.map((slot) => slot.id),
    );
    await replaceDraftDates(tx, ctx.tenantId, subscription.id, schedule.dates);
    await replaceServiceLinks(tx, ctx.tenantId, subscription.id, services);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionUpdated,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        draft: true,
        frequency: input.frequency,
        slots: slots.length,
        ...(schedule.dates.length > 0 ? { dates: schedule.dates.length } : {}),
        services: services.length,
        siteChanged: !sameSite,
        assistant: assistant !== null,
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'CustomerSubscription', subscriptionId);
}

/** Il prezzo di adesso non è più quello mandato al cliente (o non si può calcolare). */
async function priceDiffersTx(
  tx: TransactionClient,
  tenantId: string,
  subscription: {
    readonly id: string;
    readonly customerAddressId: string | null;
    readonly distanceMeters: number | null;
  },
  after: {
    readonly perVisitMinor: number;
    readonly parts: { readonly oneTimeMinor: number };
  } | null,
): Promise<boolean> {
  const settings = await loadCareSettings(tx, tenantId);
  if (!after || !settings) return true;
  try {
    const pricing = await priceContractNow(tx, tenantId, subscription, settings);
    return (
      pricing.price.perVisitMinor !== after.perVisitMinor ||
      pricing.price.oneTimeMinor !== after.parts.oneTimeMinor
    );
  } catch (error) {
    if (error instanceof ValidationError) return true;
    throw error;
  }
}

/**
 * Servizi e dati pratici della sede di un contratto confermato. Nessuna visita cambia; se i servizi
 * cambiano il prezzo, la scheda lo segnala e il fiorista lo aggiorna (`repriceCareContract`).
 */
export async function updateCareContractDetails(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = careContractDetailsSchema(ctx.country).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return false;
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return false;
    if (!EDITABLE.includes(subscription.status)) {
      throw new ConflictError('care_contract_not_editable');
    }
    const linked = await tx.customerSubscriptionService.findMany({
      where: { tenantId: ctx.tenantId, subscriptionId },
      select: { serviceId: true },
    });
    const linkedIds = new Set(linked.map((link) => link.serviceId));
    const services = await resolveServices(tx, ctx.tenantId, input.serviceIds, linkedIds);
    await tx.customerSubscription.update({
      where: { id: subscription.id, tenantId: ctx.tenantId },
      data: {
        contactName: input.contactName,
        contactPhone: input.contactPhone,
        accessNotes: input.accessNotes,
        notes: input.notes,
      },
    });
    await replaceServiceLinks(tx, ctx.tenantId, subscription.id, services);
    const nextIds = new Set(services.map((service) => service.id));
    const servicesAdded = [...nextIds].filter((id) => !linkedIds.has(id)).length;
    const servicesRemoved = [...linkedIds].filter((id) => !nextIds.has(id)).length;
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionUpdated,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        servicesAdded,
        servicesRemoved,
      },
    });
    if (servicesAdded + servicesRemoved > 0) {
      // Servizi diversi: il prezzo nuovo mandato si ritira se adesso il prezzo è un altro (M6-2a).
      await withdrawPendingPriceChangeTx(tx, memberScope(ctx), subscription, 'services', (after) =>
        priceDiffersTx(tx, ctx.tenantId, subscription, after),
      );
    }
    return true;
  });
  if (!found) await notFound(ctx, 'CustomerSubscription', subscriptionId);
}

/** Una bozza che non andrà avanti: resta nell'elenco dei chiusi come "Descartado". */
export async function discardCareContract(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return false;
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return false;
    if (subscription.status !== 'DRAFT') throw new ConflictError('care_contract_not_editable');
    await tx.customerSubscription.update({
      where: { id: subscription.id, tenantId: ctx.tenantId },
      data: { status: 'CANCELLED' },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionDiscarded,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: { number: formatSubscriptionNumber(subscription.number) },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'CustomerSubscription', subscriptionId);
}

// -----------------------------------------------------------------------------
// Piante
// -----------------------------------------------------------------------------

async function checkSpecies(tx: TransactionClient, speciesId: string | null): Promise<void> {
  if (speciesId === null) return;
  const species = await tx.canonicalFlower.findUnique({
    where: { id: speciesId },
    select: { id: true },
  });
  if (!species) throw new ValidationError({ canonicalFlowerId: 'invalid_option' });
}

/** Una riga di piante (anche un gruppo: "12 potos en jardinera"), in bozza o a contratto attivo. */
export async function addCarePlant(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<{ id: string }> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = carePlantSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const created = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return null;
    if (!EDITABLE.includes(subscription.status)) {
      throw new ConflictError('care_contract_not_editable');
    }
    await checkSpecies(tx, input.canonicalFlowerId);
    const [count, last] = await Promise.all([
      tx.carePlant.count({
        where: { tenantId: ctx.tenantId, subscriptionId, status: 'ACTIVE' },
      }),
      tx.carePlant.findFirst({
        where: { tenantId: ctx.tenantId, subscriptionId },
        orderBy: { sortOrder: 'desc' },
        select: { sortOrder: true },
      }),
    ]);
    if (count >= CARE_LIMITS.plants) throw new ConflictError('care_plant_limit');
    const plant = await tx.carePlant.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId,
        name: input.name,
        canonicalFlowerId: input.canonicalFlowerId,
        quantity: input.quantity,
        size: input.size,
        location: input.location,
        light: input.light,
        watering: input.watering,
        instructions: input.instructions,
        seasonal: input.seasonal,
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.carePlantAdded,
      entityType: 'CarePlant',
      entityId: plant.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        quantity: plant.quantity,
        size: plant.size,
      },
    });
    // Un prezzo nuovo mandato con altre piante non vale più (M6-2a): si ritira.
    await withdrawIfPlantsChangedTx(tx, memberScope(ctx), subscription);
    return plant.id;
  });
  if (!created) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return { id: created };
}

async function lockPlant(tx: TransactionClient, ctx: TenantContext, plantId: string) {
  const plant = await tx.carePlant.findFirst({
    where: { tenantId: ctx.tenantId, id: plantId, status: 'ACTIVE' },
    select: { id: true, subscriptionId: true },
  });
  if (!plant) return null;
  await lockSubscription(tx, ctx.tenantId, plant.subscriptionId);
  const subscription = await loadSubscription(tx, ctx, plant.subscriptionId);
  if (!subscription) return null;
  if (!EDITABLE.includes(subscription.status)) {
    throw new ConflictError('care_contract_not_editable');
  }
  const current = await tx.carePlant.findFirst({
    where: { tenantId: ctx.tenantId, id: plantId, status: 'ACTIVE' },
  });
  return current ? { plant: current, subscription } : null;
}

export async function updateCarePlant(
  ctx: TenantContext,
  plantId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(plantId)) throw new NotFoundError('CarePlant');
  const parsed = carePlantSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const locked = await lockPlant(tx, ctx, plantId);
    if (!locked) return false;
    await checkSpecies(tx, input.canonicalFlowerId);
    const { plant, subscription } = locked;
    await tx.carePlant.update({
      where: { id: plant.id, tenantId: ctx.tenantId },
      data: {
        name: input.name,
        canonicalFlowerId: input.canonicalFlowerId,
        quantity: input.quantity,
        size: input.size,
        location: input.location,
        light: input.light,
        watering: input.watering,
        instructions: input.instructions,
        seasonal: input.seasonal,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.carePlantUpdated,
      entityType: 'CarePlant',
      entityId: plant.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        quantity: { from: plant.quantity, to: input.quantity },
        size: { from: plant.size, to: input.size },
      },
    });
    await withdrawIfPlantsChangedTx(tx, memberScope(ctx), subscription);
    return true;
  });
  if (!found) await notFound(ctx, 'CarePlant', plantId);
}

/** La riga esce dal contratto (resta archiviata): conta per il prezzo da quando si aggiorna. */
export async function removeCarePlant(ctx: TenantContext, plantId: string): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(plantId)) throw new NotFoundError('CarePlant');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const locked = await lockPlant(tx, ctx, plantId);
    if (!locked) return false;
    await tx.carePlant.update({
      where: { id: locked.plant.id, tenantId: ctx.tenantId },
      data: { status: 'ARCHIVED' },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.carePlantRemoved,
      entityType: 'CarePlant',
      entityId: locked.plant.id,
      metadata: {
        number: formatSubscriptionNumber(locked.subscription.number),
        quantity: locked.plant.quantity,
        size: locked.plant.size,
      },
    });
    await withdrawIfPlantsChangedTx(tx, memberScope(ctx), locked.subscription);
    return true;
  });
  if (!found) await notFound(ctx, 'CarePlant', plantId);
}

// -----------------------------------------------------------------------------
// Conferma, prezzo, calendario, fine
// -----------------------------------------------------------------------------

/**
 * Conferma la bozza: il server calcola il prezzo con l'offerta di oggi e lo copia nel contratto,
 * poi crea le visite dei prossimi 60 giorni nelle fasce scelte (con le date scelte a mano, una
 * visita per data).
 */
export async function confirmCareContract(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<CareGenerationResult> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    return confirmCareDraftTx(tx, ctx, subscriptionId);
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  // M6-3: le domande di questo mese, dopo il commit (lock della fioreria prima del contratto).
  await grantAssistantMonthNow(ctx, subscriptionId);
  return result;
}

/**
 * La conferma nella transazione del chiamante (permessi e piano già controllati): la usano
 * «Conferma il contratto» e l'accettazione di una prenotazione (M6-1). Null = non trovato.
 */
export async function confirmCareDraftTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscriptionId: string,
): Promise<CareGenerationResult | null> {
  if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
  const subscription = await loadSubscription(tx, ctx, subscriptionId);
  if (!subscription) return null;
  if (subscription.status !== 'DRAFT') throw new ConflictError('care_contract_not_editable');
  const settings = await requireCareSettings(tx, ctx.tenantId);
  const slots = subscription.slots.map((link) => link.slot);
  const custom = subscription.frequency === 'CUSTOM';
  const today = todayInTimeZone(ctx.timezone);
  // M6-2b: le date della bozza, ancora tutte da oggi in poi e nelle loro fasce attive.
  const dates = custom ? await draftDatesTx(tx, ctx.tenantId, subscriptionId) : [];
  const address = subscription.customerAddressId
    ? await tx.customerAddress.findFirst({
        where: {
          tenantId: ctx.tenantId,
          id: subscription.customerAddressId,
          status: 'ACTIVE',
        },
        select: { id: true },
      })
    : null;
  if (
    !subscription.frequency ||
    !address ||
    !settings.frequencies.includes(subscription.frequency) ||
    slots.some((slot) => slot.status !== 'ACTIVE') ||
    careScheduleProblem(subscription.frequency, slots) !== null ||
    dates.some((item) => !item.active || item.weekday !== dayOfWeek(item.date))
  ) {
    throw new ConflictError('care_schedule_outdated');
  }
  if (custom && dates.length === 0) throw new ConflictError('care_no_dates');
  if (dates.some((item) => compareDates(item.date, today) < 0)) {
    throw new ConflictError('care_draft_date_past');
  }
  const plants = await tx.carePlant.count({
    where: { tenantId: ctx.tenantId, subscriptionId, status: 'ACTIVE' },
  });
  if (plants === 0) throw new ConflictError('care_no_plants');
  const pricing = await priceContractNow(tx, ctx.tenantId, subscription, settings);
  if (pricing.travel.kind === 'out_of_range' && !subscription.outOfRange) {
    throw new ConflictError('care_out_of_range');
  }
  // M6-3: l'assistente scelto prende l'offerta di adesso (come le regole); se non c'è più, si dice.
  const assistant = subscription.assistantEnabled
    ? await careAssistantOfferTx(tx, ctx.tenantId)
    : null;
  if (subscription.assistantEnabled && !assistant) throw new ConflictError('assistant_not_offered');
  await refreshServiceSnapshots(tx, ctx.tenantId, subscriptionId);
  // Il contratto a date parte dal giorno della conferma: l'addebito del mese conta le sue visite.
  const start = custom ? today : laterDate(requiredParts(subscription.startDate), today);
  await tx.customerSubscription.update({
    where: { id: subscription.id, tenantId: ctx.tenantId },
    data: {
      status: 'ACTIVE',
      confirmedAt: new Date(),
      confirmedById: ctx.userId,
      startDate: dbDate(start),
      visitFeeMinor: pricing.price.visitFeeMinor,
      careFeeSmallMinor: settings.careFeeSmallMinor,
      careFeeMediumMinor: settings.careFeeMediumMinor,
      careFeeLargeMinor: settings.careFeeLargeMinor,
      travelSurchargeMinor: pricing.price.travelSurchargeMinor,
      perVisitMinor: pricing.price.perVisitMinor,
      oneTimeMinor: pricing.price.oneTimeMinor,
      distanceMeters: pricing.distanceMeters,
      outOfRange: pricing.travel.kind === 'out_of_range',
      // Le regole di oggi valgono per tutto il contratto (ADR-082): poi la fioreria può
      // cambiarle senza toccare quello che ha firmato con il cliente.
      missedVisitPolicy: settings.missedVisitPolicy,
      deadPlantPolicy: settings.deadPlantPolicy,
      lateCancelHours: settings.lateCancelHours,
      // "Cambiar fecha" dalla pagina del cliente (ADR-084).
      minNoticeHours: settings.minNoticeHours,
      ...(assistant ? careAssistantOfferColumns(assistant) : {}),
    },
  });
  const scope = memberScope(ctx);
  const generated = custom
    ? await createCareDateVisitsTx(
        tx,
        scope,
        {
          id: subscription.id,
          seats: subscription.seats,
          scheduleVersion: subscription.scheduleVersion,
          endDate: dateToParts(subscription.endDate),
        },
        dates,
        { strict: false },
      )
    : await extendCareVisitsTx(tx, scope, subscription.id);
  // Il cargo del mese in corso con le visite che restano (se il contratto parte già adesso).
  const chargesIssued = await catchUpCareChargesTx(tx, scope, subscription.id);
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.subscriptionConfirmed,
    entityType: 'CustomerSubscription',
    entityId: subscription.id,
    metadata: {
      number: formatSubscriptionNumber(subscription.number),
      perVisitMinor: pricing.price.perVisitMinor,
      oneTimeMinor: pricing.price.oneTimeMinor,
      startDate: toIsoDate(start),
      ...(custom ? { dates: dates.length } : {}),
      ...generated,
      chargesIssued,
    },
  });
  return generated;
}

/** M6-2b: le date della bozza in ordine, con la loro fascia (attiva o no, e il suo giorno). */
async function draftDatesTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<(CareCustomDate & { readonly weekday: number; readonly active: boolean })[]> {
  const rows = await tx.careContractDate.findMany({
    where: { tenantId, subscriptionId },
    orderBy: { date: 'asc' },
    select: { date: true, slotId: true, slot: { select: { weekday: true, status: true } } },
  });
  return rows.map((row) => ({
    date: requiredParts(row.date),
    slotId: row.slotId,
    weekday: row.slot.weekday,
    active: row.slot.status === 'ACTIVE',
  }));
}

/**
 * Aggiorna il prezzo salvato con piante, servizi e tariffe di oggi (nuova versione del prezzo).
 * Cambia quanto paga il cliente: serve "Sí, avisé al cliente".
 */
export async function repriceCareContract(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<{ changed: boolean }> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const notified = readNotice(rawInput);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE' && subscription.status !== 'PAUSED') {
      throw new ConflictError('care_contract_not_editable');
    }
    const settings = await requireCareSettings(tx, ctx.tenantId);
    const plants = await tx.carePlant.count({
      where: { tenantId: ctx.tenantId, subscriptionId, status: 'ACTIVE' },
    });
    if (plants === 0) throw new ConflictError('care_no_plants');
    const pricing = await priceContractNow(tx, ctx.tenantId, subscription, settings);
    const same =
      pricing.price.perVisitMinor === subscription.perVisitMinor &&
      pricing.price.oneTimeMinor === subscription.oneTimeMinor &&
      pricing.price.visitFeeMinor === subscription.visitFeeMinor &&
      pricing.price.travelSurchargeMinor === subscription.travelSurchargeMinor;
    if (same) return { changed: false };
    requireNotice(1, notified);
    // Un prezzo accettato dal cliente in Mi Floral Care lo applica il lavoro di ogni giorno
    // (M6-2a): non si sovrascrive con un altro.
    const accepted = await tx.carePriceChange.count({
      where: { tenantId: ctx.tenantId, subscriptionId: subscription.id, status: 'ACCEPTED' },
    });
    if (accepted > 0) throw new ConflictError('care_price_change_accepted');
    const scope = memberScope(ctx);
    // Il prezzo concordato a voce supera quello mandato nell'app e gestisce un «no».
    await withdrawPendingPriceChangeTx(tx, scope, subscription, 'reprice');
    await handleDeclinedPriceChangesTx(tx, scope, subscription.id);
    const price = currentPriceSnapshot(
      pricing,
      settings,
      subscription.frequency,
      subscription.slots.length,
      await activePlantsBySizeTx(tx, ctx.tenantId, subscription.id),
    );
    // Il prezzo nuovo vale dal mese dopo (ADR-082): il mese in corso si emette prima, se manca.
    await writeContractPriceTx(tx, scope, subscription, price, { catchUp: true });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionRepriced,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        priceVersion: subscription.priceVersion + 1,
        perVisitMinor: { from: subscription.perVisitMinor, to: pricing.price.perVisitMinor },
        oneTimeMinor: { from: subscription.oneTimeMinor, to: pricing.price.oneTimeMinor },
        customerNotified: true,
      },
    });
    return { changed: true };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}

export interface CareScheduleChangeResult extends CareGenerationResult {
  /** Visite già fissate cancellate e sostituite dal calendario nuovo. */
  readonly cancelled: number;
}

/**
 * Nuova frequenza o nuove fasce da un giorno in poi ("A partir de"): le visite ancora da fare da
 * quel giorno si cancellano e si creano quelle del calendario nuovo (nuova versione). Un contratto
 * che non è ancora iniziato prende anche il nuovo primo giorno.
 */
export async function changeCareSchedule(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<CareScheduleChangeResult> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = careScheduleChangeSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const today = todayInTimeZone(ctx.timezone);
  const toDates = input.frequency === 'CUSTOM';
  if (!toDates) assertStartInRange(repeatingStart(input), today);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    // Ordine dei blocchi (care-booking.ts): contratto, fasce, visite. Le visite si cancellano
    // prima di crearne di nuove: senza le fasce già bloccate un cambio di fascia insieme si
    // fermerebbe sulle stesse righe.
    await lockCareSlots(tx, ctx.tenantId);
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE') throw new ConflictError('care_contract_not_editable');
    // ADR-097: durante una pausa il calendario non cambia (la ripresa rimette le visite della
    // pausa con la versione di prima): prima si riprende o si annulla la pausa.
    if (await currentPauseTx(tx, ctx.tenantId, subscription.id, today)) {
      throw new ConflictError('care_pause_schedule');
    }
    const settings = await requireCareSettings(tx, ctx.tenantId);
    const slots = await resolveSlots(tx, ctx.tenantId, settings, input);
    // M6-2b: verso le date scelte a mano le visite in agenda restano e non se ne creano altre.
    if (toDates) return switchToDatesTx(tx, ctx, subscription, input.seats, today);
    const startDate = repeatingStart(input);
    const contractStart = requiredParts(subscription.startDate);
    const notStarted = compareDates(contractStart, today) > 0;
    const from = notStarted ? startDate : laterDate(startDate, contractStart);
    const end = dateToParts(subscription.endDate);
    if (end && compareDates(from, end) > 0) {
      throw new ValidationError({ startDate: 'care_start_out_of_range' });
    }
    const before = {
      frequency: subscription.frequency,
      seats: subscription.seats,
      slotIds: subscription.slots.map((link) => link.slotId).sort(),
    };
    const after = {
      frequency: input.frequency,
      seats: input.seats,
      slotIds: slots.map((slot) => slot.id).sort(),
    };
    const same =
      before.frequency === after.frequency &&
      before.seats === after.seats &&
      before.slotIds.join(',') === after.slotIds.join(',') &&
      (!notStarted || compareDates(contractStart, from) === 0);
    if (same) return { cancelled: 0, scheduled: 0, toReschedule: 0, cancelledByBlock: 0 };
    // Le visite extra restano: sono state fissate a parte (ADR-078).
    const where = openVisitsFrom(ctx.tenantId, subscription.id, from, { includeExtra: false });
    const touched = await tx.careVisit.count({ where });
    requireNotice(touched, input.customerNotified);
    const scope = memberScope(ctx);
    const cancelled = await cancelOpenVisitsTx(tx, scope, where, 'SCHEDULE_CHANGE');
    await replaceSlotLinks(tx, ctx.tenantId, subscription.id, after.slotIds);
    await tx.customerSubscription.update({
      where: { id: subscription.id, tenantId: ctx.tenantId },
      data: {
        frequency: input.frequency,
        seats: input.seats,
        scheduleVersion: subscription.scheduleVersion + 1,
        // Le visite nuove partono da `from`: le vecchie prima di quel giorno restano.
        generatedUntil: dbDate(addDays(from, -1)),
        ...(notStarted ? { startDate: dbDate(from) } : {}),
      },
    });
    const generated = await extendCareVisitsTx(tx, scope, subscription.id);
    // Il prezzo al mese mandato al cliente non vale più con il calendario nuovo (M6-2a).
    await withdrawPendingPriceChangeTx(tx, scope, subscription, 'schedule');
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionScheduleChanged,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        from: before,
        to: after,
        effectiveFrom: toIsoDate(from),
        scheduleVersion: subscription.scheduleVersion + 1,
        cancelled,
        ...generated,
        customerNotified: touched > 0,
      },
    });
    return { cancelled, ...generated };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}

/**
 * M6-2b: un contratto passa alle date scelte a mano. Le visite già in agenda restano (anche quelle
 * del calendario di prima) e non se ne creano altre: le date si aggiungono con «Aggiungi date».
 * Nuova versione del calendario (le date nuove non si scontrano con le visite di prima); il prezzo
 * al mese mandato al cliente non vale più (M6-2a). Nessuna visita toccata: niente avviso.
 */
async function switchToDatesTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscription: {
    readonly id: string;
    readonly number: number;
    readonly frequency: CareFrequency | null;
    readonly seats: number;
    readonly scheduleVersion: number;
    readonly slots: readonly { readonly slotId: string }[];
  },
  seats: number,
  today: CalendarDate,
): Promise<CareScheduleChangeResult> {
  const nothing = { cancelled: 0, scheduled: 0, toReschedule: 0, cancelledByBlock: 0 };
  const already = subscription.frequency === 'CUSTOM';
  if (already && subscription.seats === seats) return nothing;
  const scope = memberScope(ctx);
  await replaceSlotLinks(tx, ctx.tenantId, subscription.id, []);
  await tx.customerSubscription.update({
    where: { id: subscription.id, tenantId: ctx.tenantId },
    data: {
      frequency: 'CUSTOM',
      seats,
      ...(already ? {} : { scheduleVersion: subscription.scheduleVersion + 1 }),
    },
  });
  if (!already) await withdrawPendingPriceChangeTx(tx, scope, subscription, 'schedule');
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.subscriptionScheduleChanged,
    entityType: 'CustomerSubscription',
    entityId: subscription.id,
    metadata: {
      number: formatSubscriptionNumber(subscription.number),
      from: {
        frequency: subscription.frequency,
        seats: subscription.seats,
        slotIds: subscription.slots.map((link) => link.slotId).sort(),
      },
      to: { frequency: 'CUSTOM', seats, slotIds: [] },
      effectiveFrom: toIsoDate(today),
      scheduleVersion: already ? subscription.scheduleVersion : subscription.scheduleVersion + 1,
      ...nothing,
      customerNotified: false,
    },
  });
  return nothing;
}

/**
 * M6-2b «Aggiungi date» a un contratto a date: le visite nascono subito, una per data, nella fascia
 * scelta. I controlli sono stretti: un giorno passato o oltre 12 mesi (o dopo l'ultimo giorno del
 * contratto), una data già in programma (anche una visita annullata: la stessa data non si
 * rimette), una fascia piena o un giorno chiuso fermano tutto. Cambia quanto paga il cliente:
 * serve «Sì, ho avvisato il cliente»; l'addebito dopo conta le visite nuove.
 */
export async function addCareContractDates(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<CareGenerationResult> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = careAddDatesSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  if (!input.customerNotified) {
    throw new ValidationError({ customerNotified: 'care_notice_required' });
  }
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    const subscription = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: {
        id: true,
        number: true,
        status: true,
        frequency: true,
        seats: true,
        scheduleVersion: true,
        endDate: true,
      },
    });
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE') throw new ConflictError('care_contract_not_editable');
    if (subscription.frequency !== 'CUSTOM') throw new ConflictError('care_contract_not_custom');
    await resolveCustomDates(tx, ctx.tenantId, input.customDates, today);
    const end = dateToParts(subscription.endDate);
    if (end && input.customDates.some((item) => compareDates(item.date, end) > 0)) {
      throw new ValidationError({ customDates: 'care_date_after_end' });
    }
    // ADR-097: nessuna data nei giorni di pausa del contratto.
    const paused =
      (
        await pausedDays(tx, ctx.tenantId, [subscription.id], {
          from: input.customDates[0]!.date,
          until: input.customDates[input.customDates.length - 1]!.date,
        })
      ).get(subscription.id) ?? new Set<string>();
    if (input.customDates.some((item) => paused.has(toIsoDate(item.date)))) {
      throw new ValidationError({ customDates: 'care_date_paused' });
    }
    const days = input.customDates.map((item) => dbDate(item.date));
    const used = await tx.careVisit.count({
      where: {
        tenantId: ctx.tenantId,
        subscriptionId,
        isExtra: false,
        OR: [
          // La chiave delle visite: la stessa data della stessa versione non si rimette.
          { scheduleVersion: subscription.scheduleVersion, originalDate: { in: days } },
          // Una visita del contratto già in quel giorno.
          { status: { in: [...CARE_VISIT_HOLDING_STATUSES] }, scheduledDate: { in: days } },
        ],
      },
    });
    if (used > 0) throw new ValidationError({ customDates: 'care_date_used' });
    const generated = await createCareDateVisitsTx(
      tx,
      memberScope(ctx),
      {
        id: subscription.id,
        seats: subscription.seats,
        scheduleVersion: subscription.scheduleVersion,
        endDate: end,
      },
      input.customDates,
      { strict: true },
    );
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionDatesAdded,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        dates: input.customDates.length,
        first: toIsoDate(input.customDates[0]!.date),
        last: toIsoDate(input.customDates[input.customDates.length - 1]!.date),
        ...generated,
        customerNotified: true,
      },
    });
    return generated;
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}

/** M6-2b: le fasce di un giorno per il calendario delle date, con il posto («C'è posto», «Piena»). */
export interface CareDateSlotsDto {
  /** `AAAA-MM-GG`. */
  readonly date: string;
  readonly slots: readonly {
    readonly id: string;
    readonly start: string;
    readonly end: string;
    readonly available: boolean;
  }[];
  /** Il giorno è chiuso con un blocco di tutto il giorno. */
  readonly closed: boolean;
  /** Il contratto ha già una visita quel giorno (o la data è già stata usata). */
  readonly used: boolean;
  /** ADR-097: quel giorno il contratto è in pausa (nessuna visita). */
  readonly paused: boolean;
}

/**
 * M6-2b: le fasce attive di un giorno con il posto di adesso per `seats` posti (il calendario del
 * modulo e di «Aggiungi date»). Solo lettura, senza bloccare le fasce: chi salva ricontrolla. Con
 * `subscriptionId` dice anche se il contratto ha già quel giorno. Null se la data non è valida o
 * fuori dai 12 mesi.
 */
export async function previewCareDateSlots(
  ctx: TenantContext,
  input: { readonly date: unknown; readonly seats?: unknown; readonly subscriptionId?: unknown },
): Promise<CareDateSlotsDto | null> {
  requirePermission(ctx, 'subscriptions:write');
  const date = careDateField.safeParse(input.date);
  if (!date.success) return null;
  const seatsValue = Number(input.seats);
  const seats =
    Number.isInteger(seatsValue) && seatsValue >= 1 && seatsValue <= CARE_LIMITS.visitSeats
      ? seatsValue
      : 1;
  const subscriptionId =
    input.subscriptionId === undefined ||
    input.subscriptionId === null ||
    input.subscriptionId === ''
      ? null
      : String(input.subscriptionId);
  if (subscriptionId !== null && !isUuid(subscriptionId)) {
    throw new NotFoundError('CustomerSubscription');
  }
  const today = todayInTimeZone(ctx.timezone);
  const bounds = customDateBounds(today);
  if (compareDates(date.data, bounds.min) < 0 || compareDates(date.data, bounds.max) > 0) {
    return null;
  }
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    let used = false;
    let paused = false;
    let contractSeats = seats;
    if (subscriptionId) {
      const subscription = await tx.customerSubscription.findFirst({
        where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
        select: { id: true, seats: true, scheduleVersion: true },
      });
      if (!subscription) return null;
      contractSeats = subscription.seats;
      const busy = await busyDays(tx, ctx.tenantId, [subscription.id], {
        from: date.data,
        until: date.data,
      });
      const sameDay = await tx.careVisit.count({
        where: {
          tenantId: ctx.tenantId,
          subscriptionId: subscription.id,
          isExtra: false,
          scheduleVersion: subscription.scheduleVersion,
          originalDate: dbDate(date.data),
        },
      });
      used = Boolean(busy.get(subscription.id)?.has(toIsoDate(date.data))) || sameDay > 0;
      paused = await pausedOnTx(tx, ctx.tenantId, subscription.id, date.data);
    }
    const book = await openSlotBook(
      tx,
      ctx.tenantId,
      { from: date.data, until: date.data },
      { lock: false },
    );
    const weekday = dayOfWeek(date.data);
    const slots = book
      .activeSlots()
      .filter((slot) => slot.weekday === weekday)
      .map((slot) => ({
        id: slot.id,
        start: formatTimeOfDay(slot.startMinutes),
        end: formatTimeOfDay(slot.endMinutes),
        available:
          !book.blockFor(slot.id, date.data) && book.free(slot.id, date.data) >= contractSeats,
      }));
    return { slots, closed: book.dayBlock(date.data) !== null, used, paused };
  });
  if (found === null) {
    return subscriptionId ? notFound(ctx, 'CustomerSubscription', subscriptionId) : null;
  }
  return { date: toIsoDate(date.data), ...found };
}

export interface CareEndResult {
  readonly cancelled: number;
  /** true se l'ultimo giorno è già passato: il contratto è chiuso adesso. */
  readonly ended: boolean;
}

/**
 * Fine del contratto: l'ultimo giorno di servizio. Le visite ancora da fare dopo quel giorno si
 * cancellano (con "Sí, avisé al cliente" se ce n'è almeno una); se il giorno è già passato il
 * contratto si chiude subito, altrimenti lo chiude la manutenzione il giorno dopo.
 */
export async function endCareContract(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<CareEndResult> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = careEndSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    await lockCareSlots(tx, ctx.tenantId);
    const subscription = await loadSubscription(tx, ctx, subscriptionId);
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE' && subscription.status !== 'PAUSED') {
      throw new ConflictError('care_contract_not_editable');
    }
    const start = requiredParts(subscription.startDate);
    if (
      compareDates(input.endDate, start) < 0 ||
      compareDates(input.endDate, addDays(today, 365)) > 0
    ) {
      throw new ValidationError({ endDate: 'care_end_out_of_range' });
    }
    const doneAfter = await tx.careVisit.count({
      where: {
        tenantId: ctx.tenantId,
        subscriptionId,
        status: { in: ['IN_PROGRESS', 'DONE', 'NOT_DONE'] },
        scheduledDate: { gt: dbDate(input.endDate) },
      },
    });
    if (doneAfter > 0) throw new ValidationError({ endDate: 'care_end_before_done' });
    const endsNow = compareDates(input.endDate, today) < 0;
    const after = addDays(input.endDate, 1);
    const where: Prisma.CareVisitWhereInput = endsNow
      ? {
          tenantId: ctx.tenantId,
          subscriptionId,
          OR: [
            { status: 'SCHEDULED', scheduledDate: { gte: dbDate(after) } },
            { status: 'TO_RESCHEDULE' },
          ],
        }
      : openVisitsFrom(ctx.tenantId, subscriptionId, after, { includeExtra: true });
    const touched = await tx.careVisit.count({ where });
    requireNotice(touched, input.customerNotified);
    const cancelled = await cancelOpenVisitsTx(tx, memberScope(ctx), where, 'CONTRACT_END');
    const generated = dateToParts(subscription.generatedUntil);
    await tx.customerSubscription.update({
      where: { id: subscription.id, tenantId: ctx.tenantId },
      data: {
        endDate: dbDate(input.endDate),
        generatedUntil: generated ? dbDate(earlierDate(generated, input.endDate)) : null,
        ...(endsNow ? { status: 'ENDED', endedAt: new Date() } : {}),
      },
    });
    // ADR-097: una pausa che comincerebbe dopo l'ultimo giorno non ci sarà mai: si annulla (vuota).
    const pause = await currentPauseTx(tx, ctx.tenantId, subscription.id, today);
    if (pause && compareDates(pause.startDate, input.endDate) > 0) {
      await tx.customerSubscriptionPause.updateMany({
        where: { tenantId: ctx.tenantId, id: pause.id, endedAt: null },
        data: {
          resumeDate: dbDate(pause.startDate),
          endedAt: new Date(),
          endedByKind: 'SHOP',
          endedById: ctx.userId,
        },
      });
    }
    // Un contratto finito non si apre più con un invito (la pagina del cliente, ADR-084), e i
    // crediti dell'assistente non usati tornano alla fioreria (ADR-085).
    let returned = 0;
    if (endsNow) {
      await revokeContractPortalInvitesTx(tx, ctx.tenantId, subscription.id);
      returned = await returnAssistantCreditsTx(tx, ctx.tenantId, subscription.id, ctx.userId);
      // I pacchetti chiesti e non ancora decisi si annullano (M6-3b).
      await cancelPendingAssistantPacksTx(
        tx,
        memberScope(ctx),
        subscription.id,
        formatSubscriptionNumber(subscription.number),
      );
      // Un prezzo nuovo in attesa, o accettato e non ancora applicato, non vale più (M6-2a).
      await withdrawOpenPriceChangesTx(tx, memberScope(ctx), subscription);
    }
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionEnded,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        endDate: toIsoDate(input.endDate),
        ended: endsNow,
        cancelled,
        customerNotified: touched > 0,
        ...(returned > 0 ? { assistantCreditsReturned: returned } : {}),
      },
    });
    return { cancelled, ended: endsNow };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}

// -----------------------------------------------------------------------------
// Letture
// -----------------------------------------------------------------------------

const visitSummarySelect = {
  id: true,
  status: true,
  scheduledDate: true,
  originalDate: true,
  startMinutes: true,
  endMinutes: true,
  isExtra: true,
  extraKind: true,
  extraFee: true,
  cancelReason: true,
  assignedTo: { select: { user: { select: { name: true } } } },
} satisfies Prisma.CareVisitSelect;

type VisitSummaryRow = Prisma.CareVisitGetPayload<{ select: typeof visitSummarySelect }>;

function toVisitSummary(row: VisitSummaryRow): CareVisitSummaryDto {
  return {
    id: row.id,
    status: row.status,
    date: isoOf(row.scheduledDate),
    originalDate: isoOf(row.originalDate) ?? '',
    start: row.startMinutes === null ? null : formatTimeOfDay(row.startMinutes),
    end: row.endMinutes === null ? null : formatTimeOfDay(row.endMinutes),
    isExtra: row.isExtra,
    extraKind: row.extraKind,
    extraFee: row.extraFee,
    assigneeName: row.assignedTo?.user.name ?? null,
    cancelReason: row.cancelReason,
  };
}

/** Scheda del contratto: sede, calendario, servizi, piante, prezzo salvato e di oggi, visite. */
export async function getCareContract(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<CareContractDetailDto> {
  requirePermission(ctx, 'subscriptions:read');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const today = todayInTimeZone(ctx.timezone);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const subscription = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      include: {
        customer: { select: { id: true, displayName: true, status: true } },
        customerAddress: {
          select: {
            id: true,
            label: true,
            addressLine1: true,
            neighborhood: true,
            city: true,
            status: true,
          },
        },
        slots: { include: { slot: true } },
        services: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!subscription) return null;
    const plants = await tx.carePlant.findMany({
      where: { tenantId: ctx.tenantId, subscriptionId, status: 'ACTIVE' },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: {
        species: {
          select: { id: true, category: true, scientificName: true, names: true, synonyms: true },
        },
      },
    });
    const open = {
      tenantId: ctx.tenantId,
      subscriptionId,
      OR: [
        { status: { in: ['SCHEDULED', 'IN_PROGRESS'] }, scheduledDate: { gte: dbDate(today) } },
        { status: 'TO_RESCHEDULE' },
      ],
    } satisfies Prisma.CareVisitWhereInput;
    const [upcoming, upcomingCount, toReschedule, recent] = await Promise.all([
      tx.careVisit.findMany({
        where: open,
        orderBy: [
          { scheduledDate: { sort: 'asc', nulls: 'first' } },
          { startMinutes: 'asc' },
          { originalDate: 'asc' },
        ],
        take: 8,
        select: visitSummarySelect,
      }),
      tx.careVisit.count({ where: open }),
      tx.careVisit.count({
        where: { tenantId: ctx.tenantId, subscriptionId, status: 'TO_RESCHEDULE' },
      }),
      tx.careVisit.findMany({
        where: {
          tenantId: ctx.tenantId,
          subscriptionId,
          OR: [
            { status: { in: ['DONE', 'NOT_DONE'] } },
            { status: 'CANCELLED', cancelReason: { in: ['SHOP', 'CUSTOMER'] } },
          ],
        },
        orderBy: [{ scheduledDate: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
        take: 5,
        select: visitSummarySelect,
      }),
    ]);
    const settings = await loadCareSettings(tx, ctx.tenantId);
    let current: CareCurrentPriceDto | null = null;
    let travel: CareTravelQuote | null = null;
    const slotCount = subscription.slots.length;
    if (settings && plants.length > 0) {
      try {
        const pricing = await priceContractNow(tx, ctx.tenantId, subscription, settings);
        travel = pricing.travel;
        current = {
          ...pricing.price,
          monthly: careMonthlyEstimate(
            pricing.price.perVisitMinor,
            subscription.frequency,
            slotCount,
          ),
        };
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
      }
    }
    const priceChange = await latestPriceChangeTx(tx, ctx.tenantId, subscriptionId, ctx.timezone);
    const priceRecipients = subscription.confirmedAt
      ? await portalMoneyCountTx(tx, ctx.tenantId, subscriptionId, subscription.customerId)
      : 0;
    // M6-2b: le date della bozza; dopo la conferma, le visite da fare per il mese.
    const custom = subscription.frequency === 'CUSTOM';
    const [draftDates, dateVisits] = await Promise.all([
      custom && subscription.status === 'DRAFT'
        ? tx.careContractDate.findMany({
            where: { tenantId: ctx.tenantId, subscriptionId },
            orderBy: { date: 'asc' },
            include: { slot: true },
          })
        : Promise.resolve([]),
      custom && subscription.status !== 'DRAFT'
        ? tx.careVisit.findMany({
            where: { ...open, isExtra: false },
            select: { scheduledDate: true, originalDate: true },
          })
        : Promise.resolve([]),
    ]);
    // ADR-097: la pausa di un contratto attivo; il modulo solo senza pausa e per chi può scrivere.
    const active = subscription.status === 'ACTIVE';
    const pause = active ? await carePauseDtoTx(tx, ctx.tenantId, subscriptionId, today) : null;
    const pauseForm =
      active && pause === null && hasPermission(ctx, 'subscriptions:write')
        ? await carePauseFormTx(
            tx,
            ctx.tenantId,
            subscriptionId,
            today,
            dateToParts(subscription.endDate),
          )
        : null;
    return {
      subscription,
      plants,
      upcoming,
      upcomingCount,
      toReschedule,
      recent,
      settings,
      current,
      travel,
      priceChange,
      priceRecipients,
      draftDates,
      dateVisits,
      pause,
      pauseForm,
    };
  });
  if (!found) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  const { subscription, plants, settings, current } = found;
  const confirmed = subscription.confirmedAt !== null;
  const slotCount = subscription.slots.length;
  const saved: CareSavedPriceDto | null = confirmed
    ? {
        visitFeeMinor: subscription.visitFeeMinor,
        travelSurchargeMinor: subscription.travelSurchargeMinor,
        perVisitMinor: subscription.perVisitMinor,
        oneTimeMinor: subscription.oneTimeMinor,
        monthly: careMonthlyEstimate(subscription.perVisitMinor, subscription.frequency, slotCount),
      }
    : null;
  const dateMonths = confirmed
    ? careCustomMonths(
        found.dateVisits.map((visit) => requiredParts(visit.scheduledDate ?? visit.originalDate)),
        subscription.perVisitMinor,
      )
    : careCustomMonths(
        found.draftDates.map((row) => requiredParts(row.date)),
        current?.perVisitMinor ?? 0,
      );
  const datesBounds = customDateBounds(today);
  const live = EDITABLE.includes(subscription.status);
  const open = subscription.status === 'ACTIVE' || subscription.status === 'PAUSED';
  const priceChangeOpen =
    found.priceChange?.status === 'PENDING' || found.priceChange?.status === 'ACCEPTED';
  return {
    id: subscription.id,
    numberLabel: formatSubscriptionNumber(subscription.number),
    status: subscription.status,
    customer: {
      id: subscription.customer.id,
      name: subscription.customer.displayName,
      archived: subscription.customer.status !== 'ACTIVE',
    },
    address: subscription.customerAddress
      ? {
          id: subscription.customerAddress.id,
          label: subscription.customerAddress.label,
          line: addressLineOf(subscription.customerAddress),
          city: subscription.customerAddress.city,
        }
      : null,
    frequency: subscription.frequency,
    seats: subscription.seats,
    startDate: isoOf(subscription.startDate) ?? '',
    endDate: isoOf(subscription.endDate),
    slots: subscription.slots
      .map((link) => link.slot)
      .sort((a, b) => a.weekday - b.weekday || a.startMinutes - b.startMinutes)
      .map((slot) => ({
        id: slot.id,
        weekday: slot.weekday,
        start: formatTimeOfDay(slot.startMinutes),
        end: formatTimeOfDay(slot.endMinutes),
        active: slot.status === 'ACTIVE',
      })),
    services: subscription.services.map((service) => ({
      serviceId: service.serviceId,
      name: localServiceName(service, ctx),
      pricing: service.pricing,
      unit: service.unit,
      priceMinor: service.priceMinor,
    })),
    plants: plants.map((plant) => ({
      id: plant.id,
      name: plant.name,
      speciesId: plant.canonicalFlowerId,
      speciesName: plant.species
        ? speciesOption(
            {
              id: plant.species.id,
              category: plant.species.category,
              scientificName: plant.species.scientificName,
              names: plant.species.names,
              synonyms: plant.species.synonyms,
            },
            ctx.locale,
          ).name
        : null,
      quantity: plant.quantity,
      size: plant.size,
      location: plant.location,
      light: plant.light,
      watering: plant.watering,
      instructions: plant.instructions,
      seasonal: plant.seasonal,
    })),
    plantCount: plants.reduce((total, plant) => total + plant.quantity, 0),
    contactName: subscription.contactName,
    contactPhone: subscription.contactPhone,
    accessNotes: subscription.accessNotes,
    notes: subscription.notes,
    saved,
    current,
    priceOutdated:
      saved !== null &&
      current !== null &&
      live &&
      (current.perVisitMinor !== saved.perVisitMinor ||
        current.oneTimeMinor !== saved.oneTimeMinor),
    travel: found.travel,
    outOfRange: subscription.outOfRange,
    upcoming: found.upcoming.map(toVisitSummary),
    upcomingCount: found.upcomingCount,
    toReschedule: found.toReschedule,
    recent: found.recent.map(toVisitSummary),
    scheduleVersion: subscription.scheduleVersion,
    priceVersion: subscription.priceVersion,
    confirmedAt: subscription.confirmedAt,
    endedAt: subscription.endedAt,
    createdAt: subscription.createdAt,
    currency: subscription.currency,
    issues: {
      archivedSlots:
        live &&
        (subscription.slots.some((link) => link.slot.status !== 'ACTIVE') ||
          found.draftDates.some((row) => row.slot.status !== 'ACTIVE')),
      frequencyUnavailable:
        live &&
        settings !== null &&
        subscription.frequency !== null &&
        !settings.frequencies.includes(subscription.frequency),
      addressArchived: live && subscription.customerAddress?.status !== 'ACTIVE',
    },
    canWrite: hasPermission(ctx, 'subscriptions:write') && live,
    canVisit: hasPermission(ctx, 'care:visit'),
    rules:
      subscription.missedVisitPolicy && subscription.deadPlantPolicy
        ? {
            missedVisitPolicy: subscription.missedVisitPolicy,
            deadPlantPolicy: subscription.deadPlantPolicy,
            lateCancelHours:
              subscription.lateCancelHours ?? CARE_CHARGE_LIMITS.lateCancelHoursDefault,
            minNoticeHours: subscription.minNoticeHours ?? CARE_PORTAL_LIMITS.defaultNoticeHours,
          }
        : null,
    canPayments: hasPermission(ctx, 'subscriptions:payments') && confirmed,
    priceChange: found.priceChange,
    priceRecipients: found.priceRecipients,
    canSendPrice:
      hasPermission(ctx, 'subscriptions:write') &&
      open &&
      saved !== null &&
      current !== null &&
      current.perVisitMinor !== saved.perVisitMinor &&
      !priceChangeOpen &&
      found.priceRecipients > 0,
    customDates: found.draftDates.map((row) => ({
      date: isoOf(row.date) ?? '',
      slotId: row.slotId,
      weekday: row.slot.weekday,
      start: formatTimeOfDay(row.slot.startMinutes),
      end: formatTimeOfDay(row.slot.endMinutes),
      active: row.slot.status === 'ACTIVE',
    })),
    dateMonths: subscription.frequency === 'CUSTOM' ? dateMonths : [],
    canAddDates:
      hasPermission(ctx, 'subscriptions:write') &&
      subscription.status === 'ACTIVE' &&
      subscription.frequency === 'CUSTOM',
    assistantEnabled: subscription.assistantEnabled,
    datesMin: toIsoDate(datesBounds.min),
    datesMax: toIsoDate(datesBounds.max),
    pause: found.pause,
    pauseForm: found.pauseForm,
    canResume:
      hasPermission(ctx, 'subscriptions:write') &&
      subscription.status === 'ACTIVE' &&
      found.pause !== null,
  };
}

function listWhere(
  ctx: TenantContext,
  view: CareContractView,
  q: string,
  customerId: string | null,
  price: CareContractPriceFilter | null = null,
  assistant: CareContractAssistantFilter | null = null,
): Prisma.CustomerSubscriptionWhereInput {
  const number = /^(?:sus-?)?0*(\d{1,9})$/i.exec(q)?.[1];
  return {
    tenantId: ctx.tenantId,
    kind: 'CARE',
    status: { in: [...STATUSES_BY_VIEW[view]] },
    ...(customerId ? { customerId } : {}),
    ...(price === 'declined'
      ? { priceChanges: { some: { status: 'DECLINED', handledAt: null } } }
      : {}),
    ...(assistant === 'requested'
      ? { assistantCreditRequests: { some: { status: 'PENDING' } } }
      : {}),
    ...(q
      ? {
          OR: [
            { customer: { displayName: { contains: q, mode: 'insensitive' } } },
            ...(number ? [{ number: Number(number) }] : []),
          ],
        }
      : {}),
  };
}

async function toListItems(
  tx: TransactionClient,
  ctx: TenantContext,
  rows: readonly Prisma.CustomerSubscriptionGetPayload<{
    include: {
      customer: { select: { displayName: true } };
      customerAddress: { select: { addressLine1: true; neighborhood: true } };
    };
  }>[],
): Promise<CareContractListItemDto[]> {
  const ids = rows.map((row) => row.id);
  const today = todayInTimeZone(ctx.timezone);
  const activeIds = rows.filter((row) => row.status === 'ACTIVE').map((row) => row.id);
  const [next, pending, plants, overdue, declined, packs, pauses] = await Promise.all([
    tx.careVisit.groupBy({
      by: ['subscriptionId'],
      where: {
        tenantId: ctx.tenantId,
        subscriptionId: { in: ids },
        status: 'SCHEDULED',
        scheduledDate: { gte: dbDate(today) },
      },
      _min: { scheduledDate: true },
    }),
    tx.careVisit.groupBy({
      by: ['subscriptionId'],
      where: { tenantId: ctx.tenantId, subscriptionId: { in: ids }, status: 'TO_RESCHEDULE' },
      _count: { _all: true },
    }),
    tx.carePlant.groupBy({
      by: ['subscriptionId'],
      where: { tenantId: ctx.tenantId, subscriptionId: { in: ids }, status: 'ACTIVE' },
      _sum: { quantity: true },
    }),
    overdueCareContractIdsTx(tx, ctx, ids),
    tx.carePriceChange.findMany({
      where: {
        tenantId: ctx.tenantId,
        subscriptionId: { in: ids },
        status: 'DECLINED',
        handledAt: null,
      },
      select: { subscriptionId: true },
    }),
    tx.assistantCreditRequest.findMany({
      where: { tenantId: ctx.tenantId, subscriptionId: { in: ids }, status: 'PENDING' },
      select: { subscriptionId: true },
    }),
    currentPausesTx(tx, ctx.tenantId, activeIds, today),
  ]);
  const declinedIds = new Set(declined.map((row) => row.subscriptionId));
  const packIds = new Set(packs.map((row) => row.subscriptionId));
  const nextBy = new Map(next.map((row) => [row.subscriptionId, isoOf(row._min.scheduledDate)]));
  const pendingBy = new Map(pending.map((row) => [row.subscriptionId, row._count._all]));
  const plantsBy = new Map(plants.map((row) => [row.subscriptionId, row._sum.quantity ?? 0]));
  return rows.map((row) => ({
    id: row.id,
    numberLabel: formatSubscriptionNumber(row.number),
    status: row.status,
    customerId: row.customerId,
    customerName: row.customer.displayName,
    addressLine: row.customerAddress ? addressLineOf(row.customerAddress) : null,
    frequency: row.frequency,
    perVisitMinor: row.confirmedAt ? row.perVisitMinor : null,
    currency: row.currency,
    nextVisit: nextBy.get(row.id) ?? null,
    toReschedule: pendingBy.get(row.id) ?? 0,
    plantCount: plantsBy.get(row.id) ?? 0,
    overdue: overdue.has(row.id),
    priceDeclined: declinedIds.has(row.id),
    packRequested: packIds.has(row.id),
    pause: pauseState(pauses.get(row.id), today),
  }));
}

/** ADR-097: il segno della pausa nell'elenco (una pausa vuota o finita non c'è già più). */
function pauseState(
  pause: { readonly startDate: CalendarDate } | undefined,
  today: CalendarDate,
): CareContractListItemDto['pause'] {
  if (!pause) return null;
  return compareDates(pause.startDate, today) <= 0 ? 'RUNNING' : 'SCHEDULED';
}

const listInclude = {
  customer: { select: { displayName: true } },
  customerAddress: { select: { addressLine1: true, neighborhood: true } },
} as const;

/** Elenco dei contratti (Suscripciones): attivi, borradores o chiusi, con ricerca per cliente o numero. */
export async function listCareContracts(
  ctx: TenantContext,
  rawFilters: unknown,
): Promise<CareContractListResult> {
  requirePermission(ctx, 'subscriptions:read');
  const filters = careContractListFiltersSchema.parse(rawFilters ?? {});
  return withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const count = (view: CareContractView) =>
      tx.customerSubscription.count({ where: listWhere(ctx, view, '', null) });
    const counts = {
      active: await count('active'),
      draft: await count('draft'),
      closed: await count('closed'),
    };
    const where = listWhere(ctx, filters.view, filters.q, null, filters.price, filters.assistant);
    const total =
      filters.q || filters.price || filters.assistant
        ? await tx.customerSubscription.count({ where })
        : counts[filters.view];
    const pageCount = Math.max(1, Math.ceil(total / CARE_PAGE_SIZE));
    const page = Math.min(filters.page, pageCount);
    const rows = await tx.customerSubscription.findMany({
      where,
      include: listInclude,
      orderBy:
        filters.view === 'closed'
          ? [{ updatedAt: 'desc' }, { number: 'desc' }]
          : [{ number: 'desc' }],
      skip: (page - 1) * CARE_PAGE_SIZE,
      take: CARE_PAGE_SIZE,
    });
    return {
      items: await toListItems(tx, ctx, rows),
      total,
      page,
      pageCount,
      view: filters.view,
      price: filters.price,
      assistant: filters.assistant,
      counts,
      canWrite: hasPermission(ctx, 'subscriptions:write'),
    };
  });
}

/** I contratti di un cliente (scheda del cliente), dai più recenti; senza le bozze scartate. */
export async function listCustomerCareContracts(
  ctx: TenantContext,
  customerId: string,
): Promise<readonly CareContractListItemDto[]> {
  requirePermission(ctx, 'subscriptions:read');
  if (!isUuid(customerId)) throw new NotFoundError('Customer');
  return withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const rows = await tx.customerSubscription.findMany({
      where: {
        tenantId: ctx.tenantId,
        kind: 'CARE',
        customerId,
        status: { not: 'CANCELLED' },
      },
      include: listInclude,
      orderBy: [{ number: 'desc' }],
      take: 20,
    });
    return toListItems(tx, ctx, rows);
  });
}
