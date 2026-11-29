/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090), dalla parte della fioreria: la scheda
 * «Prenotazione» nella pagina della richiesta (con posti e prezzo di adesso), «Accetta la
 * prenotazione» (indirizzo in rubrica, contratto con le piante dichiarate, confermato con visite e
 * addebito, Mi Floral Care aperto, richiesta chiusa: tutto in una transazione) e «Proponi un'altra
 * fascia». Con «Fechas que tú eliges» (M6-2b) si accetta solo se c'è ancora posto in tutte le date
 * (una visita per data), se no si propongono altre date. Proprietario e gerente (`requests:write` e
 * `subscriptions:write`), Floral Care nel piano.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  careBookingPlantCount,
  careBookingPlantRows,
  careBookingProposalSchema,
  formatMoney,
  formatServiceRequestNumber,
  formatSubscriptionNumber,
  formatTimeOfDay,
  isUuid,
  sameCareBookingPrice,
  toFieldErrors,
  toIsoDate,
  type CalendarDate,
  type CareBookingQuote,
  type CareCustomDate,
  type CurrencyCode,
  type PlantSize,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import { buyerCareBookingMailTx } from '../service-request-mail';
import { lockServiceRequestTx } from '../service-request-thread-internals';
import { getEntitlements, requireEntitlement } from './billing';
import {
  bookingAssistantData,
  bookingDestinationTx,
  bookingPriceData,
  careAddressFromRequestTx,
  evaluateCareBookingTx,
  grantBookingPortalAccessTx,
  readCareBookingViewTx,
  sameBookingAssistant,
  type CareBookingEvaluation,
  type CareBookingSlotOption,
  type CareBookingViewDto,
} from './care-booking-internals';
import { grantAssistantMonthNow } from './plant-assistant';
import { confirmCareDraftTx, createCareDraftTx } from './care-contracts';
import { dateToParts, partsToDate } from './quote-internals';

/** Il nome delle righe delle piante dichiarate (lingua del mercato: lo leggono anche i clienti). */
const PLANT_ROW_NAMES: Record<PlantSize, string> = {
  SMALL: 'Plantas chicas',
  MEDIUM: 'Plantas medianas',
  LARGE: 'Plantas grandes',
};

export interface ShopCareBookingDto extends CareBookingViewDto {
  /** Adesso: le fasce scelte hanno posto? il prezzo è quello visto? */
  readonly now: {
    readonly slotsAvailable: boolean;
    readonly quote: CareBookingQuote | null;
    readonly priceChanged: boolean;
    readonly problem: string | null;
  };
  /** Le fasce attive, con «c'è posto» dal primo giorno della prenotazione (per la proposta). */
  readonly options: readonly CareBookingSlotOption[];
  readonly earliestDate: string;
  readonly maxDate: string;
  /** M6-2b: l'ultimo giorno per proporre altre date (12 mesi). */
  readonly datesMaxDate: string;
  readonly canAccept: boolean;
  readonly canPropose: boolean;
  /** Il contratto nato dalla prenotazione. */
  readonly subscription: { readonly id: string; readonly numberLabel: string } | null;
}

async function evaluateBookingNowTx(
  tx: TransactionClient,
  ctx: TenantContext,
  requestId: string,
  view: CareBookingViewDto,
  lock: boolean,
): Promise<CareBookingEvaluation | null> {
  const row = await tx.serviceRequest.findFirstOrThrow({
    where: { tenantId: ctx.tenantId, id: requestId },
    select: {
      customerId: true,
      addressLine1: true,
      postalCode: true,
      latitude: true,
      longitude: true,
      coordinatesAt: true,
    },
  });
  const booking = await tx.careBookingRequest.findFirstOrThrow({
    where: { tenantId: ctx.tenantId, requestId },
    select: { slotIds: true, customDates: true, startDate: true, distanceMeters: true },
  });
  return evaluateCareBookingTx(tx, ctx.tenantId, {
    timezone: ctx.timezone,
    choice: {
      plants: view,
      frequency: view.frequency,
      slotIds: booking.slotIds,
      customDates: bookingDates(booking),
      startDate: dateToParts(booking.startDate),
      // I termini li ha già accettati inviando.
      termsAccepted: true,
      assistant: view.assistant !== null,
    },
    // La posizione che userà il contratto (revisione di M6).
    destination: await bookingDestinationTx(tx, ctx.tenantId, { customerId: row.customerId, row }),
    savedDistanceMeters: booking.distanceMeters,
    lock,
  });
}

/** M6-2b: le date della prenotazione, ognuna con la fascia nella stessa posizione. */
function bookingDates(booking: {
  readonly customDates: readonly Date[];
  readonly slotIds: readonly string[];
}): CareCustomDate[] {
  return booking.customDates.map((value, index) => ({
    date: dateToParts(value)!,
    slotId: booking.slotIds[index] ?? '',
  }));
}

/** La scheda «Prenotazione» nella pagina della richiesta (null se la richiesta non ne ha). */
export async function readShopCareBookingTx(
  tx: TransactionClient,
  ctx: TenantContext,
  request: { readonly id: string; readonly status: string; readonly customerId: string | null },
): Promise<ShopCareBookingDto | null> {
  const view = await readCareBookingViewTx(tx, ctx.tenantId, request.id);
  if (!view) return null;
  const evaluation = await evaluateBookingNowTx(tx, ctx, request.id, view, false);
  const subscription = view.subscriptionId
    ? await tx.customerSubscription.findFirst({
        where: { tenantId: ctx.tenantId, id: view.subscriptionId },
        select: { id: true, number: true },
      })
    : null;
  const quote = evaluation?.quote ?? null;
  // M6-3: anche l'offerta dell'assistente vista prenotando deve essere ancora quella.
  const priceChanged = quote
    ? !sameCareBookingPrice(view.price, quote) ||
      !sameBookingAssistant(view.assistant, evaluation?.assistantOffer ?? null)
    : false;
  const canWrite =
    hasPermission(ctx, 'requests:write') &&
    hasPermission(ctx, 'subscriptions:write') &&
    (await getEntitlements(ctx, tx)).floralCare;
  const open = request.status === 'NEW' && view.subscriptionId === null;
  const problem = evaluation ? evaluation.problem : 'care_not_configured';
  return {
    ...view,
    now: {
      slotsAvailable:
        problem !== 'care_booking_slot_unavailable' && problem !== 'care_booking_date_unavailable',
      quote,
      priceChanged,
      problem,
    },
    options: evaluation?.slots ?? [],
    earliestDate: evaluation ? toIsoDate(evaluation.earliest) : view.startDate,
    maxDate: evaluation ? toIsoDate(evaluation.maxDate) : view.startDate,
    datesMaxDate: evaluation ? toIsoDate(evaluation.datesMaxDate) : view.startDate,
    // Dopo un «No, gracias» la prenotazione porta la proposta rifiutata: si propone di nuovo o si
    // rifiuta, non si accetta (revisione di M6).
    canAccept:
      canWrite &&
      open &&
      problem === null &&
      !priceChanged &&
      request.customerId !== null &&
      view.proposal?.answer !== 'DECLINED',
    canPropose: canWrite && open,
    subscription: subscription
      ? { id: subscription.id, numberLabel: formatSubscriptionNumber(subscription.number) }
      : null,
  };
}

/** Il problema di adesso come errore per la fioreria. */
function bookingConflict(problem: string): ConflictError {
  if (problem === 'care_out_of_range') return new ConflictError('care_out_of_range');
  if (
    problem === 'care_booking_start_too_soon' ||
    problem === 'care_booking_start_too_far' ||
    problem === 'care_date_past' ||
    problem === 'care_date_too_soon'
  ) {
    return new ConflictError('care_booking_start_passed');
  }
  if (problem === 'care_booking_date_unavailable') {
    return new ConflictError('care_booking_date_unavailable');
  }
  // M6-3: l'assistente scelto prenotando non si offre più (Impostazioni o assistente spento).
  if (problem === 'care_booking_assistant_unavailable') {
    return new ConflictError('care_booking_assistant_unavailable');
  }
  return new ConflictError('care_booking_slot_unavailable');
}

/** I problemi del calendario che il modulo della proposta mostra sul suo campo. */
function proposalFieldError(problem: string): ValidationError | null {
  switch (problem) {
    case 'required':
    case 'care_one_slot':
    case 'care_repeated_weekday':
    case 'too_many_items':
      return new ValidationError({ slotIds: problem });
    case 'care_booking_start_too_soon':
    case 'care_booking_start_too_far':
      return new ValidationError({ startDate: problem });
    case 'care_dates_required':
    case 'care_date_past':
    case 'care_date_too_soon':
    case 'care_date_too_far':
    case 'care_date_slot':
    case 'care_slot_weekday':
    case 'care_booking_date_unavailable':
      return new ValidationError({ customDates: problem });
    default:
      return null;
  }
}

function priceLabel(quote: { readonly perVisitMinor: number }, currency: string): string {
  return `${formatMoney(quote.perVisitMinor, currency as CurrencyCode, 'es-MX')} por visita`;
}

/**
 * «Accetta la prenotazione»: con i posti e il prezzo di adesso uguali a quelli visti, in una sola
 * transazione l'indirizzo entra nella rubrica, nasce il contratto con le piante dichiarate (tre
 * righe da completare alla prima visita), si conferma come «Conferma il contratto» (visite,
 * addebito, regole copiate), chi ha prenotato entra in Mi Floral Care e la richiesta si chiude.
 * Doppio clic: la seconda volta la prenotazione non è più aperta.
 */
export async function acceptCareBooking(
  ctx: TenantContext,
  requestId: string,
  mail: OrderMailDeps | null = null,
): Promise<{ subscriptionId: string }> {
  requirePermission(ctx, 'requests:write');
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
    if (!request) return null;
    const view = await readCareBookingViewTx(tx, ctx.tenantId, requestId);
    if (!view) throw new ConflictError('service_request_not_care');
    if (request.status !== 'NEW' || view.subscriptionId !== null) {
      throw new ConflictError('care_booking_not_open');
    }
    // Il cliente ha detto no alla proposta: le fasce e il prezzo della prenotazione sono quelli che
    // ha rifiutato.
    if (view.proposal?.answer === 'DECLINED') {
      throw new ConflictError('care_booking_proposal_declined');
    }
    const customer = request.customerId
      ? await tx.customer.findFirst({
          where: { tenantId: ctx.tenantId, id: request.customerId, status: 'ACTIVE' },
          select: { id: true, displayName: true },
        })
      : null;
    if (!customer) throw new ConflictError('service_request_no_customer');
    // Le fasce si bloccano qui: due accettazioni insieme non prendono lo stesso ultimo posto.
    const evaluation = await evaluateBookingNowTx(tx, ctx, requestId, view, true);
    if (!evaluation) throw new ConflictError('care_not_configured');
    if (evaluation.problem) throw bookingConflict(evaluation.problem);
    if (
      !evaluation.quote ||
      !sameCareBookingPrice(view.price, evaluation.quote) ||
      !sameBookingAssistant(view.assistant, evaluation.assistantOffer)
    ) {
      throw new ConflictError('care_booking_price_changed');
    }
    const row = await tx.serviceRequest.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: {
        addressLine1: true,
        addressLine2: true,
        neighborhood: true,
        city: true,
        region: true,
        postalCode: true,
        addressNotes: true,
        contactPhone: true,
        placeId: true,
        latitude: true,
        longitude: true,
        coordinatesAt: true,
      },
    });
    const customerAddressId = await careAddressFromRequestTx(tx, ctx, {
      requestNumber: request.number,
      customer,
      row,
    });
    if (!customerAddressId) throw new ConflictError('care_booking_no_address');
    const included = await tx.careService.findMany({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE', pricing: 'INCLUDED' },
      select: { id: true },
    });
    const custom = view.frequency === 'CUSTOM';
    const measured = await tx.careBookingRequest.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: view.id },
      select: { distanceMeters: true },
    });
    const subscriptionId = await createCareDraftTx(
      tx,
      ctx,
      customer.id,
      {
        customerAddressId,
        frequency: view.frequency,
        slotIds: custom ? [] : view.slots.map((slot) => slot.id),
        // M6-2b: le date della prenotazione diventano le date della bozza (una visita per data).
        customDates: custom
          ? view.dates.map((item) => ({ date: isoParts(item.date), slotId: item.slotId }))
          : [],
        startDate: isoParts(view.startDate),
        seats: 1,
        serviceIds: included.map((service) => service.id),
        contactName: null,
        contactPhone: row.contactPhone,
        accessNotes: row.addressNotes,
        notes: null,
        outOfRangeConfirmed: false,
        // M6-3: l'assistente scelto prenotando, con l'offerta di adesso (uguale a quella vista).
        assistant: view.assistant !== null,
      },
      // Senza una posizione nell'indirizzo, la distanza misurata all'invio: la stessa del prezzo.
      { savedDistanceMeters: measured.distanceMeters },
    );
    if (!subscriptionId) throw new ConflictError('service_request_no_customer');
    await tx.carePlant.createMany({
      data: careBookingPlantRows(view).map((plant, index) => ({
        tenantId: ctx.tenantId,
        subscriptionId,
        name: PLANT_ROW_NAMES[plant.size],
        quantity: plant.quantity,
        size: plant.size,
        sortOrder: index,
      })),
    });
    await confirmCareDraftTx(tx, ctx, subscriptionId);
    // Il contratto nasce al prezzo che il cliente ha visto, mai a un altro (revisione di M6): se
    // non torna, tutto si annulla e la fioreria propone con il prezzo di adesso.
    const priced = await tx.customerSubscription.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: subscriptionId },
      select: { perVisitMinor: true },
    });
    if (priced.perVisitMinor !== evaluation.quote.perVisitMinor) {
      throw new ConflictError('care_booking_price_changed');
    }
    const portal = await grantBookingPortalAccessTx(tx, ctx, {
      customerId: customer.id,
      subscriptionId,
      buyerUserId: request.buyerUserId,
    });
    await tx.careBookingRequest.update({
      where: { id: view.id, tenantId: ctx.tenantId },
      data: { subscriptionId },
    });
    await tx.serviceRequest.update({
      where: { id: requestId, tenantId: ctx.tenantId },
      data: { status: 'CLOSED', statusChangedAt: new Date() },
    });
    const contract = await tx.customerSubscription.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: subscriptionId },
      select: { number: true, perVisitMinor: true, currency: true },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careBookingAccepted,
      entityType: 'ServiceRequest',
      entityId: requestId,
      metadata: {
        number: formatServiceRequestNumber(request.number),
        contract: formatSubscriptionNumber(contract.number),
        plants: careBookingPlantCount(view),
        frequency: view.frequency,
        ...(custom ? { dates: view.dates.length } : {}),
        portalAccess: portal,
      },
    });
    const first = await tx.careVisit.findFirst({
      where: { tenantId: ctx.tenantId, subscriptionId, status: 'SCHEDULED' },
      orderBy: [{ scheduledDate: 'asc' }, { startMinutes: 'asc' }],
      select: { scheduledDate: true, startMinutes: true, endMinutes: true },
    });
    const mails = mail
      ? [
          await buyerCareBookingMailTx(
            tx,
            ctx.tenantId,
            requestId,
            {
              kind: 'accepted',
              firstVisitLabel: first?.scheduledDate
                ? visitLabel(first.scheduledDate, first.startMinutes, first.endMinutes)
                : null,
              priceLabel: priceLabel(
                { perVisitMinor: contract.perVisitMinor ?? view.price.perVisitMinor },
                contract.currency,
              ),
            },
            mail,
          ),
        ].filter((message) => message !== null)
      : [];
    return { subscriptionId, mails };
  });
  if (!result) return notFound(ctx, 'ServiceRequest', requestId);
  logger.info(
    { tenantId: ctx.tenantId, requestId, subscriptionId: result.subscriptionId },
    'prenotazione di Floral Care accettata',
  );
  // M6-3: le domande di questo mese, dopo il commit (lock della fioreria prima del contratto).
  await grantAssistantMonthNow(ctx, result.subscriptionId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
  return { subscriptionId: result.subscriptionId };
}

/** `AAAA-MM-GG` → data (le date della prenotazione arrivano già controllate). */
function isoParts(iso: string): CalendarDate {
  return dateToParts(new Date(`${iso}T00:00:00Z`))!;
}

/** «martes 8 de diciembre, 9:00–11:00» (lingua del mercato). */
function visitLabel(date: Date, start: number | null, end: number | null): string {
  const day = new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(date);
  return start !== null && end !== null
    ? `${day}, ${formatTimeOfDay(start)}–${formatTimeOfDay(end)}`
    : day;
}

/**
 * «Proponi un'altra fascia»: fasce e primo giorno nuovi con il prezzo di adesso e un messaggio;
 * la prenotazione aspetta chi compra (la richiesta è «con proposta») e riceve un'email. Con le date
 * scelte a mano (M6-2b) si propongono altre date, ognuna con la sua fascia e con posto adesso.
 */
export async function proposeCareBooking(
  ctx: TenantContext,
  requestId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'requests:write');
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
    if (!request) return null;
    const booking = await tx.careBookingRequest.findFirst({
      where: { tenantId: ctx.tenantId, requestId },
    });
    if (!booking) throw new ConflictError('service_request_not_care');
    if (request.status !== 'NEW' || booking.subscriptionId !== null) {
      throw new ConflictError('care_booking_not_open');
    }
    // Le regole del calendario dipendono dalla frequenza della prenotazione (che non cambia).
    const parsed = careBookingProposalSchema(booking.frequency).safeParse(rawInput);
    if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
    const input = parsed.data;
    const custom = booking.frequency === 'CUSTOM';
    const row = await tx.serviceRequest.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: {
        customerId: true,
        addressLine1: true,
        postalCode: true,
        latitude: true,
        longitude: true,
        coordinatesAt: true,
      },
    });
    const evaluation = await evaluateCareBookingTx(tx, ctx.tenantId, {
      timezone: ctx.timezone,
      choice: {
        plants: booking,
        frequency: booking.frequency,
        slotIds: input.slotIds,
        customDates: custom ? input.customDates : [],
        startDate: input.startDate ?? null,
        termsAccepted: true,
      },
      destination: await bookingDestinationTx(tx, ctx.tenantId, {
        customerId: row.customerId,
        row,
      }),
      savedDistanceMeters: booking.distanceMeters,
    });
    if (!evaluation) throw new ConflictError('care_not_configured');
    if (evaluation.problem) {
      throw proposalFieldError(evaluation.problem) ?? bookingConflict(evaluation.problem);
    }
    const startDate = custom ? input.customDates[0]?.date : input.startDate;
    if (!startDate) throw new ValidationError({ startDate: 'required' });
    const now = new Date();
    const round = booking.proposalRound + 1;
    await tx.careBookingRequest.update({
      where: { id: booking.id, tenantId: ctx.tenantId },
      data: {
        // Con le date, la fascia di ogni data nella stessa posizione.
        slotIds: custom
          ? input.customDates.map((item) => item.slotId)
          : [...new Set(input.slotIds)],
        customDates: custom ? input.customDates.map((item) => partsToDate(item.date)) : [],
        startDate: partsToDate(startDate),
        ...bookingPriceData(evaluation.quote!),
        // M6-3: l'assistente scelto prende l'offerta di adesso (senza offerta la proposta lo toglie).
        ...bookingAssistantData(booking.assistant, evaluation.assistantOffer),
        // Senza la posizione resta la distanza misurata all'invio.
        distanceMeters:
          bookingPriceData(evaluation.quote!).distanceMeters ?? booking.distanceMeters,
        proposalRound: round,
        proposalMessage: input.message,
        proposedAt: now,
        proposalAnswer: null,
        proposalAnsweredAt: null,
        proposalDeclineReason: null,
      },
    });
    await tx.serviceRequest.update({
      where: { id: requestId, tenantId: ctx.tenantId },
      data: { status: 'QUOTED', statusChangedAt: now },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careBookingProposed,
      entityType: 'ServiceRequest',
      entityId: requestId,
      metadata: {
        number: formatServiceRequestNumber(request.number),
        round,
        slots: custom
          ? new Set(input.customDates.map((item) => item.slotId)).size
          : new Set(input.slotIds).size,
        ...(custom ? { dates: input.customDates.length } : {}),
        startDate: toIsoDate(startDate),
        withMessage: input.message !== null,
      },
    });
    const mails = mail
      ? [
          await buyerCareBookingMailTx(
            tx,
            ctx.tenantId,
            requestId,
            {
              kind: 'proposal',
              priceLabel: priceLabel(evaluation.quote!, booking.currency),
            },
            mail,
          ),
        ].filter((message) => message !== null)
      : [];
    return { mails };
  });
  if (!result) return notFound(ctx, 'ServiceRequest', requestId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}
