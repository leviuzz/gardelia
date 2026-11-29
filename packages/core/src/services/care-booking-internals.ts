/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090): i pezzi comuni a chi compra e alla fioreria.
 *
 * - `evaluateCareBookingTx`: fasce «Disponible» o no (mai i posti), prezzo dalle tariffe di adesso
 *   (traslado dalla distanza in linea d'aria), prima visita, il problema se c'è. Con «Fechas que tú
 *   eliges» (M6-2b) il posto di ogni data scelta e le fasce del giorno guardato nel calendario. Nel
 *   contesto della fioreria (RLS attiva): lo usano il modulo della vetrina, l'invio, la scheda della
 *   fioreria, «Accetta» e «Proponi».
 * - `careAddressFromRequestTx`: l'indirizzo della richiesta nella rubrica del cliente (trovato o
 *   aggiunto, con la posizione se è ancora fresca).
 * - `grantBookingPortalAccessTx`: Mi Floral Care per chi ha prenotato, con un invito già accettato
 *   (stesse tabelle e CHECK dell'invito per email, ADR-084).
 */
import type { CareSettings, TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_PORTAL_LIMITS,
  CUSTOMER_LIMITS,
  addDays,
  careBookingDatesMax,
  careBookingEarliestStart,
  careBookingFirstVisitDate,
  careBookingPlantCount,
  careBookingProblem,
  careBookingSlotAvailable,
  carePortalInviteExpiresAt,
  careTravelForDistance,
  compareDates,
  dayOfWeek,
  formatServiceRequestNumber,
  formatTimeOfDay,
  freshCoordinates,
  isRepeatingCareFrequency,
  quoteCareBooking,
  quoteCareTravel,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
  type CareBookingPlants,
  type CareBookingProblem,
  type CareBookingQuote,
  type CareBookingQuoteProblem,
  type CareCustomDate,
  type CareFrequency,
  type Coordinates,
  type CareAssistantOffer,
} from '@floral/domain';
import { recordAudit } from '../audit';
import type { TenantContext } from '../context';
import { openSlotBook } from './care-booking';
import { careFeesOf, loadCareSettings, loadCareTravelTiers, loadShopPlace } from './care-internals';
import { careAssistantOfferTx } from './plant-assistant';
import { dateToParts } from './quote-internals';

export interface CareBookingSlotOption {
  readonly id: string;
  readonly weekday: number;
  /** `HH:MM` nell'ora della fioreria. */
  readonly start: string;
  readonly end: string;
  /** C'è posto in tutte le visite del primo mese (con questa frequenza e questo primo giorno). */
  readonly available: boolean;
}

/** M6-2b: una data scelta a mano, con la sua fascia e il posto di adesso. */
export interface CareBookingDateOption {
  /** `AAAA-MM-GG`. */
  readonly date: string;
  readonly slotId: string;
  readonly weekday: number;
  /** `HH:MM`; vuoto se la fascia non è (più) fra quelle attive. */
  readonly start: string;
  readonly end: string;
  /** C'è un posto quel giorno nella sua fascia. */
  readonly available: boolean;
}

export interface CareBookingEvaluation {
  readonly settings: CareSettings;
  /** Tutte le fasce attive della fioreria, con la disponibilità (per le frequenze che si ripetono). */
  readonly slots: readonly CareBookingSlotOption[];
  /** M6-2b: le date scelte con il posto di adesso (vuoto per le altre frequenze). */
  readonly dates: readonly CareBookingDateOption[];
  /** M6-2b: le fasce del giorno guardato nel calendario delle date, con «Disponible». */
  readonly daySlots: readonly CareBookingSlotOption[];
  /** M6-2b: l'ultimo giorno per le date (12 mesi da oggi). */
  readonly datesMaxDate: CalendarDate;
  readonly quote: CareBookingQuote | null;
  readonly quoteProblem: CareBookingQuoteProblem | null;
  /** Il primo problema della prenotazione (scelte, posti, primo giorno, termini, raggio). */
  readonly problem: Exclude<CareBookingProblem, null> | CareBookingQuoteProblem | null;
  readonly firstVisit: CalendarDate | null;
  readonly earliest: CalendarDate;
  readonly maxDate: CalendarDate;
  readonly hasTerms: boolean;
  /** M6-3: l'offerta dell'assistente di adesso (null se la fioreria non la fa o è spento). */
  readonly assistantOffer: CareAssistantOffer | null;
}

export interface CareBookingChoice {
  readonly plants: CareBookingPlants;
  readonly frequency: CareFrequency;
  readonly slotIds: readonly string[];
  /** M6-2b: le date scelte a mano con la loro fascia (contano solo con `CUSTOM`). */
  readonly customDates: readonly CareCustomDate[];
  /** null = non scelto (il modulo appena aperto): la disponibilità si guarda dal primo giorno possibile. */
  readonly startDate: CalendarDate | null;
  readonly termsAccepted: boolean;
  /** M6-2b: il giorno guardato nel calendario delle date (per le sue fasce), o null. */
  readonly pickDate?: CalendarDate | null;
  /** M6-3: l'Asistente de plantas con l'offerta della fioreria. */
  readonly assistant?: boolean;
}

/** Il periodo del libro dei posti per le date scelte: dal primo giorno o dalla prima data all'ultima. */
function datesBookRange(
  earliest: CalendarDate,
  days: readonly CalendarDate[],
): { readonly from: CalendarDate; readonly until: CalendarDate } {
  const all = [earliest, ...days].sort(compareDates);
  return { from: all[0]!, until: all[all.length - 1]! };
}

/**
 * Valuta una prenotazione con l'offerta di adesso. `destination` = la posizione dell'indirizzo
 * (null se non c'è); senza, `savedDistanceMeters` (la distanza misurata all'invio). `lock` blocca
 * le fasce (per «Accetta», che poi prende i posti); il modulo e l'invio leggono e basta. Null se la
 * fioreria non ha l'offerta di Floral Care.
 */
export async function evaluateCareBookingTx(
  tx: TransactionClient,
  tenantId: string,
  input: {
    readonly timezone: string;
    readonly choice: CareBookingChoice;
    readonly destination: Coordinates | null;
    readonly savedDistanceMeters?: number | null;
    readonly lock?: boolean;
  },
): Promise<CareBookingEvaluation | null> {
  const settings = await loadCareSettings(tx, tenantId);
  if (!settings) return null;
  const today = todayInTimeZone(input.timezone);
  const earliest = careBookingEarliestStart(today, settings.minNoticeHours);
  const maxDate = addDays(today, 90);
  const datesMaxDate = careBookingDatesMax(today);
  const { choice } = input;
  const from = choice.startDate ?? earliest;
  // M6-2b: con le date scelte a mano contano le date (e il giorno guardato nel calendario).
  const customDates = choice.frequency === 'CUSTOM' ? choice.customDates : [];
  const pickDate =
    choice.frequency === 'CUSTOM' &&
    choice.pickDate &&
    compareDates(choice.pickDate, earliest) >= 0 &&
    compareDates(choice.pickDate, datesMaxDate) <= 0
      ? choice.pickDate
      : null;
  const book = await openSlotBook(
    tx,
    tenantId,
    choice.frequency === 'CUSTOM'
      ? datesBookRange(earliest, [
          ...customDates.map((item) => item.date),
          ...(pickDate ? [pickDate] : []),
        ])
      : { from, until: addDays(from, 70) },
    { lock: input.lock ?? false },
  );
  const rows = await tx.careSlot.findMany({
    where: { tenantId, status: 'ACTIVE' },
    orderBy: [{ weekday: 'asc' }, { startMinutes: 'asc' }],
    select: { id: true, weekday: true, startMinutes: true, endMinutes: true },
  });
  const { frequency } = choice;
  const slots = rows.map((slot) => ({
    id: slot.id,
    weekday: slot.weekday,
    start: formatTimeOfDay(slot.startMinutes),
    end: formatTimeOfDay(slot.endMinutes),
    available: isRepeatingCareFrequency(frequency)
      ? careBookingSlotAvailable({
          frequency,
          slot,
          startDate: from,
          free: (date) => book.free(slot.id, date),
        })
      : false,
  }));
  const chosenIds = new Set(
    frequency === 'CUSTOM' ? customDates.map((item) => item.slotId) : choice.slotIds,
  );
  const chosen = slots.filter((slot) => chosenIds.has(slot.id));
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  const dates: CareBookingDateOption[] = customDates.map((item) => {
    const slot = byId.get(item.slotId);
    return {
      date: toIsoDate(item.date),
      slotId: item.slotId,
      weekday: slot?.weekday ?? dayOfWeek(item.date),
      start: slot?.start ?? '',
      end: slot?.end ?? '',
      available: slot ? book.free(slot.id, item.date) >= 1 : false,
    };
  });
  const daySlots = pickDate
    ? slots
        .filter((slot) => slot.weekday === dayOfWeek(pickDate))
        .map((slot) => ({ ...slot, available: book.free(slot.id, pickDate) >= 1 }))
    : [];

  const [place, tiers, assistantOffer] = await Promise.all([
    loadShopPlace(tx, tenantId),
    loadCareTravelTiers(tx, tenantId),
    careAssistantOfferTx(tx, tenantId),
  ]);
  const travel = input.destination
    ? quoteCareTravel({
        tiers,
        maxDistanceKm: settings.maxDistanceKm,
        from: place.origin,
        to: input.destination,
      })
    : careTravelForDistance({
        tiers,
        maxDistanceKm: settings.maxDistanceKm,
        distanceKm:
          input.savedDistanceMeters === null || input.savedDistanceMeters === undefined
            ? null
            : input.savedDistanceMeters / 1000,
      });
  const priced =
    careBookingPlantCount(choice.plants) > 0
      ? quoteCareBooking({
          rates: { visitFeeMinor: settings.visitFeeMinor, careFees: careFeesOf(settings) },
          plants: choice.plants,
          travel,
          frequency: choice.frequency,
          weekdayCount: new Set(chosen.map((slot) => slot.weekday)).size,
          dateCount: customDates.length,
        })
      : null;
  const quote = priced?.ok ? priced.quote : null;
  const quoteProblem = priced && !priced.ok ? priced.error : null;
  const hasTerms = (settings.termsText ?? '').trim() !== '';
  const problem =
    careBookingProblem({
      plants: choice.plants,
      frequency: choice.frequency,
      offeredFrequencies: settings.frequencies,
      chosenSlotIds: [...chosenIds],
      slots: chosen,
      startDate: from,
      customDates: customDates.map((item, index) => ({
        ...item,
        available: dates[index]?.available ?? false,
      })),
      today,
      earliest,
      hasTerms,
      termsAccepted: choice.termsAccepted,
      assistant: { chosen: choice.assistant === true, offered: assistantOffer !== null },
    }) ?? quoteProblem;
  return {
    settings,
    slots,
    dates,
    daySlots,
    datesMaxDate,
    quote,
    quoteProblem,
    problem,
    firstVisit:
      chosen.length > 0
        ? careBookingFirstVisitDate({
            frequency: choice.frequency,
            slots: chosen,
            startDate: from,
            customDates: customDates.map((item) => item.date),
          })
        : null,
    earliest,
    maxDate,
    hasTerms,
    assistantOffer,
  };
}

/** La distanza in metri di una valutazione (null = sconosciuta). */
export function bookingDistanceMeters(quote: CareBookingQuote | null): number | null {
  return quote?.distanceKm === null || quote?.distanceKm === undefined
    ? null
    : Math.round(quote.distanceKm * 1000);
}

/** La posizione salvata sulla richiesta, se è ancora fresca (le coordinate durano 30 giorni). */
export function requestDestination(row: {
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly coordinatesAt: Date | null;
}): Coordinates | null {
  return freshCoordinates(row, new Date());
}

/**
 * L'indirizzo uguale (via e CAP) già nella rubrica del cliente, quello che il contratto userà: il
 * più vecchio, così la scelta è sempre la stessa.
 */
async function sameCustomerAddressTx(
  tx: TransactionClient,
  tenantId: string,
  customerId: string,
  row: { readonly addressLine1: string; readonly postalCode: string },
) {
  return tx.customerAddress.findFirst({
    where: {
      tenantId,
      customerId,
      status: 'ACTIVE',
      addressLine1: row.addressLine1,
      postalCode: row.postalCode,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, latitude: true, longitude: true, coordinatesAt: true },
  });
}

/**
 * Revisione di M6: la posizione che darà il traslado del contratto, la stessa per il prezzo che la
 * fioreria vede, per la proposta e per «Accetta». Un indirizzo uguale nella rubrica con la sua
 * posizione vale per primo, perché il contratto userà quello (`careAddressFromRequestTx`); se no la
 * posizione della richiesta, che entra nella rubrica. Senza nessuna delle due il prezzo usa la
 * distanza misurata all'invio (anche il contratto).
 */
export async function bookingDestinationTx(
  tx: TransactionClient,
  tenantId: string,
  input: {
    readonly customerId: string | null;
    readonly row: {
      readonly addressLine1: string | null;
      readonly postalCode: string | null;
      readonly latitude: number | null;
      readonly longitude: number | null;
      readonly coordinatesAt: Date | null;
    };
  },
): Promise<Coordinates | null> {
  const position = requestDestination(input.row);
  const { addressLine1, postalCode } = input.row;
  if (!input.customerId || !addressLine1 || !postalCode) return position;
  const same = await sameCustomerAddressTx(tx, tenantId, input.customerId, {
    addressLine1,
    postalCode,
  });
  return (same ? freshCoordinates(same, new Date()) : null) ?? position;
}

export interface RequestAddressRow {
  readonly addressLine1: string | null;
  readonly addressLine2: string | null;
  readonly neighborhood: string | null;
  readonly city: string | null;
  readonly region: string | null;
  readonly postalCode: string | null;
  readonly addressNotes: string | null;
  readonly contactPhone: string;
  readonly placeId: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly coordinatesAt: Date | null;
}

/**
 * L'indirizzo della richiesta nella rubrica del cliente: quello uguale (stessa via e CP) o uno
 * nuovo «Floral Care» con la posizione se è fresca. Null se la richiesta non ha un indirizzo
 * completo o la rubrica è piena (allora il fiorista lo sceglie nel modulo).
 */
export async function careAddressFromRequestTx(
  tx: TransactionClient,
  ctx: TenantContext,
  input: {
    readonly requestNumber: number;
    readonly customer: { readonly id: string; readonly displayName: string };
    readonly row: RequestAddressRow;
  },
): Promise<string | null> {
  const { row, customer } = input;
  if (!row.addressLine1 || !row.city || !row.region || !row.postalCode) return null;
  const same = await sameCustomerAddressTx(tx, ctx.tenantId, customer.id, {
    addressLine1: row.addressLine1,
    postalCode: row.postalCode,
  });
  const position = requestDestination(row);
  if (same) {
    // Quello in rubrica senza una posizione valida la prende dalla richiesta (la distanza del
    // contratto, la stessa di `bookingDestinationTx`).
    if (!freshCoordinates(same, new Date()) && position) {
      await tx.customerAddress.update({
        where: { id: same.id, tenantId: ctx.tenantId },
        data: {
          placeId: row.placeId,
          latitude: position.latitude,
          longitude: position.longitude,
          coordinatesAt: row.coordinatesAt,
        },
      });
    }
    return same.id;
  }
  const active = await tx.customerAddress.count({
    where: { tenantId: ctx.tenantId, customerId: customer.id, status: 'ACTIVE' },
  });
  if (active >= CUSTOMER_LIMITS.addressesPerCustomer) return null;
  const address = await tx.customerAddress.create({
    data: {
      tenantId: ctx.tenantId,
      customerId: customer.id,
      label: 'Floral Care',
      recipientName: customer.displayName,
      recipientPhone: row.contactPhone,
      addressLine1: row.addressLine1,
      addressLine2: row.addressLine2,
      neighborhood: row.neighborhood,
      city: row.city,
      region: row.region,
      postalCode: row.postalCode,
      deliveryNotes: row.addressNotes,
      countryCode: ctx.country,
      isDefault: active === 0,
      ...(position
        ? {
            placeId: row.placeId,
            latitude: position.latitude,
            longitude: position.longitude,
            coordinatesAt: row.coordinatesAt,
          }
        : { placeId: row.placeId }),
    },
    select: { id: true },
  });
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.customerAddressAdded,
    entityType: 'CustomerAddress',
    entityId: address.id,
    metadata: {
      customerId: customer.id,
      serviceRequest: formatServiceRequestNumber(input.requestNumber),
    },
  });
  return address.id;
}

/**
 * Mi Floral Care aperto per chi ha prenotato (il contratto, con prezzi e addebiti): un invito già
 * accettato e l'accesso, come se avesse aperto il link dell'email. Niente se ha eliminato il conto
 * o la fioreria ha già 20 accessi per questo cliente. True = accesso dato.
 */
export async function grantBookingPortalAccessTx(
  tx: TransactionClient,
  ctx: TenantContext,
  input: {
    readonly customerId: string;
    readonly subscriptionId: string;
    readonly buyerUserId: string | null;
  },
): Promise<boolean> {
  if (!input.buyerUserId) return false;
  const user = await tx.user.findUnique({
    where: { id: input.buyerUserId },
    select: { email: true },
  });
  if (!user) return false;
  const people = await tx.carePortalAccess.count({
    where: { tenantId: ctx.tenantId, customerId: input.customerId, revokedAt: null },
  });
  if (people >= CARE_PORTAL_LIMITS.accesses) return false;
  const now = new Date();
  const invite = await tx.carePortalInvite.create({
    data: {
      tenantId: ctx.tenantId,
      customerId: input.customerId,
      subscriptionId: input.subscriptionId,
      email: user.email.trim().toLowerCase(),
      canSeeMoney: true,
      // Già accettato: la scadenza serve solo al CHECK dell'invito (dopo la creazione).
      expiresAt: carePortalInviteExpiresAt(now),
      createdById: ctx.userId,
      status: 'ACCEPTED',
      acceptedAt: now,
      acceptedUserId: input.buyerUserId,
    },
    select: { id: true },
  });
  const access = await tx.carePortalAccess.create({
    data: {
      tenantId: ctx.tenantId,
      customerId: input.customerId,
      subscriptionId: input.subscriptionId,
      userId: input.buyerUserId,
      inviteId: invite.id,
      canSeeMoney: true,
    },
    select: { id: true },
  });
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.carePortalAccessGranted,
    entityType: 'CarePortalAccess',
    entityId: access.id,
    metadata: { scope: 'CONTRACT', canSeeMoney: true, fromBooking: true },
  });
  return true;
}

export interface CareBookingViewDto {
  readonly id: string;
  readonly plantsSmall: number;
  readonly plantsMedium: number;
  readonly plantsLarge: number;
  readonly frequency: CareFrequency;
  /** Le fasce scelte (o proposte), come sono adesso nelle Impostazioni. */
  readonly slots: readonly {
    readonly id: string;
    readonly weekday: number;
    readonly start: string;
    readonly end: string;
  }[];
  /** M6-2b: con «Fechas que tú eliges», le date con la loro fascia, in ordine. */
  readonly dates: readonly {
    /** `YYYY-MM-DD`. */
    readonly date: string;
    readonly slotId: string;
    readonly weekday: number;
    readonly start: string;
    readonly end: string;
  }[];
  /** `YYYY-MM-DD` (con le date, la prima data). */
  readonly startDate: string;
  /** La prima visita con queste fasce dal primo giorno (`YYYY-MM-DD`). */
  readonly firstVisit: string | null;
  /** Il prezzo visto da chi compra (o quello della proposta). */
  readonly price: {
    readonly currency: string;
    readonly visitFeeMinor: number;
    readonly careMinor: number;
    readonly travelSurchargeMinor: number;
    readonly perVisitMinor: number;
    /** Al mese da–a; null con le date scelte a mano. */
    readonly monthMinMinor: number | null;
    readonly monthMaxMinor: number | null;
    /** Con le date scelte a mano: il totale delle date (per visita × date). */
    readonly datesTotalMinor: number | null;
  };
  /** null = distanza sconosciuta: il traslado lo conferma la fioreria. */
  readonly distanceKm: number | null;
  /** M6-3: l'Asistente de plantas scelto, con l'offerta vista (domande al mese e canone). */
  readonly assistant: { readonly monthlyCredits: number; readonly monthlyFeeMinor: number } | null;
  readonly termsAcceptedAt: Date | null;
  readonly proposal: {
    readonly round: number;
    readonly message: string | null;
    readonly proposedAt: Date;
    readonly answer: 'ACCEPTED' | 'DECLINED' | null;
    readonly answeredAt: Date | null;
    readonly declineReason: string | null;
  } | null;
  readonly subscriptionId: string | null;
}

/** La prenotazione di una richiesta, per le pagine (chi compra dalla guardia, la fioreria). */
export async function readCareBookingViewTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
): Promise<CareBookingViewDto | null> {
  const row = await tx.careBookingRequest.findFirst({ where: { tenantId, requestId } });
  if (!row) return null;
  const slots = await tx.careSlot.findMany({
    where: { tenantId, id: { in: row.slotIds } },
    orderBy: [{ weekday: 'asc' }, { startMinutes: 'asc' }],
    select: { id: true, weekday: true, startMinutes: true, endMinutes: true },
  });
  const startDate = dateToParts(row.startDate)!;
  // M6-2b: le date scelte a mano, ognuna con la fascia nella stessa posizione di `slotIds`.
  const slotById = new Map(slots.map((slot) => [slot.id, slot]));
  const customDates = row.customDates.map((value) => dateToParts(value)!);
  const dates = customDates.map((date, index) => {
    const slotId = row.slotIds[index] ?? '';
    const slot = slotById.get(slotId);
    return {
      date: toIsoDate(date),
      slotId,
      weekday: slot?.weekday ?? dayOfWeek(date),
      start: slot ? formatTimeOfDay(slot.startMinutes) : '',
      end: slot ? formatTimeOfDay(slot.endMinutes) : '',
    };
  });
  const firstVisit = careBookingFirstVisitDate({
    frequency: row.frequency,
    slots,
    startDate,
    customDates,
  });
  return {
    id: row.id,
    plantsSmall: row.plantsSmall,
    plantsMedium: row.plantsMedium,
    plantsLarge: row.plantsLarge,
    frequency: row.frequency,
    slots: slots.map((slot) => ({
      id: slot.id,
      weekday: slot.weekday,
      start: formatTimeOfDay(slot.startMinutes),
      end: formatTimeOfDay(slot.endMinutes),
    })),
    dates,
    startDate: toIsoDate(startDate),
    firstVisit: firstVisit ? toIsoDate(firstVisit) : null,
    price: {
      currency: row.currency,
      visitFeeMinor: row.visitFeeMinor,
      careMinor: row.careMinor,
      travelSurchargeMinor: row.travelSurchargeMinor,
      perVisitMinor: row.perVisitMinor,
      monthMinMinor: row.monthMinMinor,
      monthMaxMinor: row.monthMaxMinor,
      datesTotalMinor: row.frequency === 'CUSTOM' ? row.perVisitMinor * dates.length : null,
    },
    distanceKm: row.distanceMeters === null ? null : Math.round(row.distanceMeters / 100) / 10,
    assistant:
      row.assistant && row.assistantMonthlyCredits !== null && row.assistantMonthlyFeeMinor !== null
        ? {
            monthlyCredits: row.assistantMonthlyCredits,
            monthlyFeeMinor: row.assistantMonthlyFeeMinor,
          }
        : null,
    termsAcceptedAt: row.termsAcceptedAt,
    proposal:
      row.proposalRound > 0 && row.proposedAt
        ? {
            round: row.proposalRound,
            message: row.proposalMessage,
            proposedAt: row.proposedAt,
            answer: row.proposalAnswer as 'ACCEPTED' | 'DECLINED' | null,
            answeredAt: row.proposalAnsweredAt,
            declineReason: row.proposalDeclineReason,
          }
        : null,
    subscriptionId: row.subscriptionId,
  };
}

/**
 * M6-3: l'assistente da salvare sulla prenotazione: scelto e offerto adesso, con l'offerta vista;
 * se la fioreria non lo offre più resta senza (la proposta lo toglie, l'invio si ferma prima).
 */
export function bookingAssistantData(chosen: boolean, offer: CareAssistantOffer | null) {
  return chosen && offer
    ? {
        assistant: true,
        assistantMonthlyCredits: offer.monthlyCredits,
        assistantMonthlyFeeMinor: offer.monthlyFeeMinor,
      }
    : { assistant: false, assistantMonthlyCredits: null, assistantMonthlyFeeMinor: null };
}

/**
 * M6-3: l'assistente visto prenotando è ancora l'offerta di adesso (domande e canone): se no la
 * fioreria non accetta direttamente e propone (come per il prezzo).
 */
export function sameBookingAssistant(
  seen: CareBookingViewDto['assistant'],
  offer: CareAssistantOffer | null,
): boolean {
  if (seen === null) return true;
  return (
    offer !== null &&
    offer.monthlyCredits === seen.monthlyCredits &&
    offer.monthlyFeeMinor === seen.monthlyFeeMinor
  );
}

/** Il prezzo di una valutazione da salvare sulla prenotazione. */
export function bookingPriceData(quote: CareBookingQuote) {
  return {
    visitFeeMinor: quote.visitFeeMinor,
    careMinor: quote.careMinor,
    travelSurchargeMinor: quote.travelSurchargeMinor,
    perVisitMinor: quote.perVisitMinor,
    monthMinMinor: quote.monthMinMinor,
    monthMaxMinor: quote.monthMaxMinor,
    distanceMeters: bookingDistanceMeters(quote),
  };
}
