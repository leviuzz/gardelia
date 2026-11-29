/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090), dalla parte di chi compra: il modulo della
 * vetrina (fasce e prezzo dal server, mai dal browser), l'anteprima che si aggiorna a ogni scelta
 * (senza scrivere niente) e la risposta alla proposta della fioreria («Aceptar» / «No, gracias»),
 * solo dalla guardia della richiesta (`withBuyerRequest`).
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_BOOKING_LIMITS,
  CARE_FREQUENCIES,
  careBookingAnswerSchema,
  careBookingPriceFrom,
  careBookingShape,
  careDateField,
  formatServiceRequestNumber,
  freshCoordinates,
  isUuid,
  nextStoredPlace,
  toFieldErrors,
  toIsoDate,
  type CareBookingQuote,
  type CareFrequency,
  type Coordinates,
  type CareAssistantOffer,
} from '@floral/domain';
import type { BuyerContext } from './services/buyer-account';
import { withBuyerRequest } from './buyer-service-requests';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import { sendOrderMails, type OrderMailDeps } from './order-mail';
import { readPublishedServiceTx, publishedTenantId } from './public-store';
import { shopCareBookingAnsweredMailsTx } from './service-request-mail';
import { careFeesOf } from './services/care-internals';
import {
  evaluateCareBookingTx,
  readCareBookingViewTx,
  type CareBookingChoice,
  type CareBookingDateOption,
  type CareBookingSlotOption,
  type CareBookingViewDto,
} from './services/care-booking-internals';

export interface CareBookingFormDto {
  readonly frequencies: readonly CareFrequency[];
  /** Le fasce attive con «Disponible» per la prima frequenza dal primo giorno possibile. */
  readonly slots: readonly CareBookingSlotOption[];
  /** Il primo giorno possibile e l'ultimo (`YYYY-MM-DD`, ora della fioreria). */
  readonly earliestDate: string;
  readonly maxDate: string;
  /** M6-2b «Fechas que tú eliges»: l'ultimo giorno per le date (12 mesi) e quante al massimo. */
  readonly datesMaxDate: string;
  readonly datesLimit: number;
  /** I termini di Floral Care della fioreria (da accettare), o null. */
  readonly termsText: string | null;
  /** «Desde $X por visita» (unità minime). */
  readonly priceFromMinor: number;
  readonly currency: string;
  /** I lavori compresi in ogni visita (nella lingua del mercato). */
  readonly includedServices: readonly string[];
  /** M6-3: l'Asistente de plantas offerto dalla fioreria (domande al mese e canone), o null. */
  readonly assistantOffer: CareBookingAssistantOfferDto | null;
}

/** M6-3: quello che chi compra vede dell'offerta dell'assistente (il pacchetto si vede dopo). */
export interface CareBookingAssistantOfferDto {
  readonly monthlyCredits: number;
  readonly monthlyFeeMinor: number;
}

function assistantOfferDto(offer: CareAssistantOffer | null): CareBookingAssistantOfferDto | null {
  return offer
    ? { monthlyCredits: offer.monthlyCredits, monthlyFeeMinor: offer.monthlyFeeMinor }
    : null;
}

/** Il modulo della prenotazione nel contesto della fioreria; null senza l'offerta. */
export async function getCareBookingFormTx(
  tx: TransactionClient,
  tenantId: string,
  tenant: { readonly timezone: string; readonly currency: string },
): Promise<CareBookingFormDto | null> {
  const first = await evaluateCareBookingTx(tx, tenantId, {
    timezone: tenant.timezone,
    choice: {
      plants: { plantsSmall: 0, plantsMedium: 0, plantsLarge: 0 },
      frequency: CARE_FREQUENCIES[0],
      slotIds: [],
      customDates: [],
      startDate: null,
      termsAccepted: false,
    },
    destination: null,
  });
  if (!first) return null;
  const frequencies = CARE_FREQUENCIES.filter((frequency) =>
    first.settings.frequencies.includes(frequency),
  );
  const evaluation =
    frequencies[0] && frequencies[0] !== CARE_FREQUENCIES[0]
      ? await evaluateCareBookingTx(tx, tenantId, {
          timezone: tenant.timezone,
          choice: {
            plants: { plantsSmall: 0, plantsMedium: 0, plantsLarge: 0 },
            frequency: frequencies[0],
            slotIds: [],
            customDates: [],
            startDate: null,
            termsAccepted: false,
          },
          destination: null,
        })
      : first;
  const services = await tx.careService.findMany({
    where: { tenantId, status: 'ACTIVE', pricing: 'INCLUDED' },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { name: true },
  });
  const settings = (evaluation ?? first).settings;
  const terms = (settings.termsText ?? '').trim();
  return {
    frequencies,
    slots: (evaluation ?? first).slots,
    earliestDate: toIsoDate(first.earliest),
    maxDate: toIsoDate(first.maxDate),
    datesMaxDate: toIsoDate(first.datesMaxDate),
    datesLimit: CARE_BOOKING_LIMITS.datesMax,
    termsText: terms === '' ? null : terms,
    priceFromMinor: careBookingPriceFrom({
      visitFeeMinor: settings.visitFeeMinor,
      careFees: careFeesOf(settings),
    }),
    currency: tenant.currency,
    includedServices: services.map((service) => service.name),
    assistantOffer: assistantOfferDto((evaluation ?? first).assistantOffer),
  };
}

/** Le scelte del modulo, anche a metà (l'anteprima non rifiuta: mostra quello che può). */
export function previewChoice(
  raw: Record<string, unknown>,
  offered: readonly CareFrequency[],
): CareBookingChoice {
  const count = (value: unknown) => {
    const parsed = careBookingShape.plantsSmall.safeParse(value);
    return parsed.success ? parsed.data : 0;
  };
  const frequency = careBookingShape.frequency.safeParse(raw.frequency);
  const slots = careBookingShape.slotIds.safeParse(raw.slotIds);
  const dates = careBookingShape.customDates.safeParse(raw.customDates);
  const start = careBookingShape.startDate.safeParse(raw.startDate);
  const pick = careDateField.safeParse(raw.pickDate);
  return {
    plants: {
      plantsSmall: count(raw.plantsSmall),
      plantsMedium: count(raw.plantsMedium),
      plantsLarge: count(raw.plantsLarge),
    },
    frequency:
      frequency.success && offered.includes(frequency.data)
        ? frequency.data
        : (offered[0] ?? CARE_FREQUENCIES[0]),
    slotIds: slots.success ? slots.data : [],
    // A metà (una data ripetuta o una di troppo) l'anteprima non le guarda: lo dice l'invio.
    customDates: dates.success ? dates.data : [],
    startDate: start.success ? (start.data ?? null) : null,
    termsAccepted: careBookingShape.termsAccepted.safeParse(raw.termsAccepted).data ?? false,
    pickDate: pick.success ? pick.data : null,
    assistant: careBookingShape.assistant.safeParse(raw.assistant).data ?? false,
  };
}

/**
 * La posizione dell'indirizzo della prenotazione: quella di un indirizzo salvato nel conto (se è
 * fresca) o quella che il modulo manda da Google per un indirizzo nuovo.
 */
export async function bookingPlaceTx(
  tx: TransactionClient,
  buyer: BuyerContext,
  raw: Record<string, unknown>,
  buyerAddressId: string | null,
): Promise<{
  readonly placeId: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly coordinatesAt: Date | null;
}> {
  const now = new Date();
  if (buyerAddressId) {
    const saved = await tx.buyerAddress.findFirst({
      where: { id: buyerAddressId, userId: buyer.userId, status: 'ACTIVE' },
      select: { placeId: true, latitude: true, longitude: true, coordinatesAt: true },
    });
    if (!saved) return { placeId: null, latitude: null, longitude: null, coordinatesAt: null };
    const fresh = freshCoordinates(saved, now);
    return fresh
      ? { ...fresh, placeId: saved.placeId, coordinatesAt: saved.coordinatesAt }
      : { placeId: saved.placeId, latitude: null, longitude: null, coordinatesAt: null };
  }
  return nextStoredPlace(raw, null, now);
}

function destinationOf(place: {
  readonly latitude: number | null;
  readonly longitude: number | null;
}): Coordinates | null {
  return place.latitude !== null && place.longitude !== null
    ? { latitude: place.latitude, longitude: place.longitude }
    : null;
}

export interface CareBookingPreviewDto {
  readonly slots: readonly CareBookingSlotOption[];
  /** M6-2b: le date scelte con il posto di adesso. */
  readonly dates: readonly CareBookingDateOption[];
  /** M6-2b: le fasce del giorno guardato nel calendario delle date. */
  readonly daySlots: readonly CareBookingSlotOption[];
  readonly quote: CareBookingQuote | null;
  /** Il codice del problema di adesso (per il testo accanto al pulsante), o null. */
  readonly problem: string | null;
  /** `YYYY-MM-DD`. */
  readonly firstVisit: string | null;
  /** M6-3: l'offerta dell'assistente di adesso (può cambiare mentre il modulo è aperto). */
  readonly assistantOffer: CareBookingAssistantOfferDto | null;
}

/**
 * L'anteprima del modulo: fasce «Disponible», prezzo (traslado dalla posizione), prima visita e il
 * problema. Non scrive niente; null se il servizio non è più in vetrina.
 */
export async function previewCareBooking(
  buyer: BuyerContext,
  slug: unknown,
  serviceId: unknown,
  raw: Record<string, unknown>,
): Promise<CareBookingPreviewDto | null> {
  if (!isUuid(serviceId)) return null;
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  return withTenantContext(getDb(), { tenantId, userId: buyer.userId }, async (tx) => {
    const service = await readPublishedServiceTx(tx, tenantId, serviceId);
    if (!service || service.kind !== 'CARE') return null;
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const settings = await tx.careSettings.findUnique({
      where: { tenantId },
      select: { frequencies: true },
    });
    const buyerAddressId = isUuid(raw.buyerAddressId) ? raw.buyerAddressId : null;
    const place = await bookingPlaceTx(tx, buyer, raw, buyerAddressId);
    const evaluation = await evaluateCareBookingTx(tx, tenantId, {
      timezone: tenant.timezone,
      choice: previewChoice(raw, settings?.frequencies ?? []),
      destination: destinationOf(place),
    });
    if (!evaluation) return null;
    return {
      slots: evaluation.slots,
      dates: evaluation.dates,
      daySlots: evaluation.daySlots,
      quote: evaluation.quote,
      problem: evaluation.problem,
      firstVisit: evaluation.firstVisit ? toIsoDate(evaluation.firstVisit) : null,
      assistantOffer: assistantOfferDto(evaluation.assistantOffer),
    };
  });
}

export { destinationOf as bookingDestination };

export interface BuyerCareBookingDto extends CareBookingViewDto {
  /** «Aceptar» e «No, gracias» alla proposta. */
  readonly canAnswerProposal: boolean;
}

/** La prenotazione nella pagina della richiesta di chi compra (dalla guardia). */
export async function readBuyerCareBookingTx(
  tx: TransactionClient,
  tenantId: string,
  request: { readonly id: string; readonly status: string },
): Promise<BuyerCareBookingDto | null> {
  const view = await readCareBookingViewTx(tx, tenantId, request.id);
  if (!view) return null;
  return {
    ...view,
    canAnswerProposal:
      request.status === 'QUOTED' && view.proposal !== null && view.proposal.answer === null,
  };
}

/**
 * «Aceptar» o «No, gracias» alla fascia proposta dalla fioreria, sul giro visto. La prenotazione
 * torna alla fioreria (nuova): con «Aceptar» la fioreria la accetta con un tocco e il contratto
 * parte (PROPOSTO: il contratto lo fa partire sempre la fioreria); con «No» vede il motivo. Email a
 * proprietari e gerenti dopo il commit, senza il motivo.
 */
export async function answerCareBookingProposal(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  accepted: boolean,
  mail: OrderMailDeps | null,
): Promise<void> {
  const parsed = careBookingAnswerSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const result = await withBuyerRequest(buyer, requestId, async (tx, { shop, request }) => {
    const booking = await tx.careBookingRequest.findFirst({
      where: { tenantId: shop.tenantId, requestId: request.id },
      select: { id: true, proposalRound: true, proposalAnswer: true },
    });
    if (!booking) throw new NotFoundError('ServiceRequest');
    if (
      request.status !== 'QUOTED' ||
      booking.proposalRound !== input.round ||
      booking.proposalAnswer !== null
    ) {
      throw new ConflictError('care_booking_proposal_changed');
    }
    const now = new Date();
    await tx.careBookingRequest.update({
      where: { id: booking.id, tenantId: shop.tenantId },
      data: {
        proposalAnswer: accepted ? 'ACCEPTED' : 'DECLINED',
        proposalAnsweredAt: now,
        proposalDeclineReason: accepted ? null : input.reason,
      },
    });
    await tx.serviceRequest.update({
      where: { id: request.id, tenantId: shop.tenantId },
      data: { status: 'NEW', statusChangedAt: now },
    });
    await tx.auditLog.create({
      data: {
        tenantId: shop.tenantId,
        actorUserId: buyer.userId,
        action: accepted
          ? AUDIT_ACTIONS.careBookingProposalAccepted
          : AUDIT_ACTIONS.careBookingProposalDeclined,
        entityType: 'ServiceRequest',
        entityId: request.id,
        metadata: {
          number: formatServiceRequestNumber(request.number),
          round: input.round,
          ...(accepted ? {} : { withReason: input.reason !== null }),
        },
      },
    });
    const mails = mail
      ? await shopCareBookingAnsweredMailsTx(tx, shop.tenantId, request.id, accepted, mail)
      : [];
    return { tenantId: shop.tenantId, mails };
  });
  logger.info(
    { tenantId: result.tenantId, requestId },
    accepted ? 'fascia proposta accettata dal conto' : 'fascia proposta rifiutata dal conto',
  );
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}
