/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090): i pezzi comuni a chi compra e alla fioreria.
 *
 * - `evaluateCareBookingTx`: fasce «Disponible» o no (mai i posti), prezzo dalle tariffe di adesso
 *   (traslado dalla distanza in linea d'aria), prima visita, il problema se c'è. Nel contesto della
 *   fioreria (RLS attiva): lo usano il modulo della vetrina, l'invio, la scheda della fioreria,
 *   «Accetta» e «Proponi».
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
  careBookingEarliestStart,
  careBookingFirstVisitDate,
  careBookingPlantCount,
  careBookingProblem,
  careBookingSlotAvailable,
  carePortalInviteExpiresAt,
  careTravelForDistance,
  formatServiceRequestNumber,
  formatTimeOfDay,
  freshCoordinates,
  quoteCareBooking,
  quoteCareTravel,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
  type CareBookingPlants,
  type CareBookingProblem,
  type CareBookingQuote,
  type CareBookingQuoteProblem,
  type CareFrequency,
  type Coordinates,
} from '@floral/domain';
import { recordAudit } from '../audit';
import type { TenantContext } from '../context';
import { openSlotBook } from './care-booking';
import { careFeesOf, loadCareSettings, loadCareTravelTiers, loadShopPlace } from './care-internals';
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

export interface CareBookingEvaluation {
  readonly settings: CareSettings;
  /** Tutte le fasce attive della fioreria, con la disponibilità. */
  readonly slots: readonly CareBookingSlotOption[];
  readonly quote: CareBookingQuote | null;
  readonly quoteProblem: CareBookingQuoteProblem | null;
  /** Il primo problema della prenotazione (scelte, posti, primo giorno, termini, raggio). */
  readonly problem: Exclude<CareBookingProblem, null> | CareBookingQuoteProblem | null;
  readonly firstVisit: CalendarDate | null;
  readonly earliest: CalendarDate;
  readonly maxDate: CalendarDate;
  readonly hasTerms: boolean;
}

export interface CareBookingChoice {
  readonly plants: CareBookingPlants;
  readonly frequency: CareFrequency;
  readonly slotIds: readonly string[];
  /** null = non scelto (il modulo appena aperto): la disponibilità si guarda dal primo giorno possibile. */
  readonly startDate: CalendarDate | null;
  readonly termsAccepted: boolean;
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
  const { choice } = input;
  const from = choice.startDate ?? earliest;
  const book = await openSlotBook(
    tx,
    tenantId,
    { from, until: addDays(from, 70) },
    { lock: input.lock ?? false },
  );
  const rows = await tx.careSlot.findMany({
    where: { tenantId, status: 'ACTIVE' },
    orderBy: [{ weekday: 'asc' }, { startMinutes: 'asc' }],
    select: { id: true, weekday: true, startMinutes: true, endMinutes: true },
  });
  const slots = rows.map((slot) => ({
    id: slot.id,
    weekday: slot.weekday,
    start: formatTimeOfDay(slot.startMinutes),
    end: formatTimeOfDay(slot.endMinutes),
    available: careBookingSlotAvailable({
      frequency: choice.frequency,
      slot,
      startDate: from,
      free: (date) => book.free(slot.id, date),
    }),
  }));
  const chosenIds = new Set(choice.slotIds);
  const chosen = slots.filter((slot) => chosenIds.has(slot.id));

  const [place, tiers] = await Promise.all([
    loadShopPlace(tx, tenantId),
    loadCareTravelTiers(tx, tenantId),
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
      today,
      earliest,
      hasTerms,
      termsAccepted: choice.termsAccepted,
    }) ?? quoteProblem;
  return {
    settings,
    slots,
    quote,
    quoteProblem,
    problem,
    firstVisit:
      chosen.length > 0
        ? careBookingFirstVisitDate({
            frequency: choice.frequency,
            slots: chosen,
            startDate: from,
          })
        : null,
    earliest,
    maxDate,
    hasTerms,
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
  const same = await tx.customerAddress.findFirst({
    where: {
      tenantId: ctx.tenantId,
      customerId: customer.id,
      status: 'ACTIVE',
      addressLine1: row.addressLine1,
      postalCode: row.postalCode,
    },
    select: { id: true, coordinatesAt: true },
  });
  const position = requestDestination(row);
  if (same) {
    // Quello in rubrica senza posizione la prende dalla richiesta (la distanza del contratto).
    if (!same.coordinatesAt && position) {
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
  /** `YYYY-MM-DD`. */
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
    readonly monthMinMinor: number;
    readonly monthMaxMinor: number;
  };
  /** null = distanza sconosciuta: il traslado lo conferma la fioreria. */
  readonly distanceKm: number | null;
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
  const firstVisit = careBookingFirstVisitDate({
    frequency: row.frequency,
    slots,
    startDate,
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
    },
    distanceKm: row.distanceMeters === null ? null : Math.round(row.distanceMeters / 100) / 10,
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
