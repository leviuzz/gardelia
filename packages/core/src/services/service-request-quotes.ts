/**
 * Marketplace M5-2 «Dal preventivo all'ordine» (ADR-089), lato fioreria: dalla richiesta al
 * preventivo legato, la chiusura a mano e la scorciatoia verso il contratto di Floral Care.
 * Proprietario e gerente (`requests:write`); nel registro numeri e ID, mai i testi.
 *
 * L'invio del preventivo, l'accettazione dal link e «Convertir en pedido» restano nei loro servizi
 * (`quotes.ts`, `public-links.ts`, `orders.ts`), che fanno seguire la richiesta con i pezzi comuni
 * di `service-request-thread-internals.ts`.
 */
import { getDb, withTenantContext } from '@floral/db';
import type { TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CUSTOMER_LIMITS,
  canPrepareServiceQuote,
  canShopCloseServiceRequest,
  formatQuoteNumber,
  formatServiceRequestNumber,
  freshCoordinates,
  isUuid,
  parseServiceRequestAnswers,
  quoteDeliveryFee,
  storefrontServiceDisplayName,
  todayInTimeZone,
  weeklyPlanFromRequest,
  type CareFrequency,
  type StorefrontServiceKind,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError } from '../errors';
import { serviceRequestDetailsEs } from '../export/labels-es';
import { logger } from '../logger';
import {
  cancelOpenServiceQuoteTx,
  followQuoteStatusTx,
  lockServiceRequestTx,
  openServiceQuoteTx,
} from '../service-request-thread-internals';
import { requireEntitlement } from './billing';
import { loadDeliveryPricing } from './delivery-settings';
import { dateToParts, insertDraftQuote, partsToDate } from './quote-internals';

const LOCALE = 'es-MX';

/** «sábado 20 de diciembre de 2026» (una data del calendario, senza ora). */
function longDate(date: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/**
 * Le note del preventivo nato dalla richiesta, nella lingua del mercato: le legge chi compra (sono
 * i suoi dati), e la fioreria le cambia prima di inviarlo. Mai il budget né il messaggio.
 */
export function serviceQuoteNotesEs(request: {
  readonly number: number;
  readonly serviceName: string;
  readonly preferredDate: Date | null;
  readonly answers: unknown;
  readonly neighborhood: string | null;
  readonly city: string | null;
}): string {
  const zone = [request.neighborhood, request.city].filter(Boolean).join(', ');
  const details = serviceRequestDetailsEs(request.answers);
  return [
    `Solicitud ${formatServiceRequestNumber(request.number)} de tu tienda en línea («${request.serviceName}»).`,
    request.preferredDate ? `Fecha: ${longDate(request.preferredDate)}.` : null,
    details ? `${details}.` : null,
    zone ? `Zona: ${zone}.` : null,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/**
 * «Prepara preventivo»: un preventivo in bozza per il cliente della richiesta, legato a lei, con il
 * servizio come titolo e il riassunto della richiesta nelle note. Se c'è già un preventivo aperto
 * (bozza, inviato, accettato) si riapre quello: due clic non ne fanno due (lo ripete l'indice unico
 * parziale). Uno scaduto si salva come tale e se ne prepara uno nuovo.
 */
export async function quoteFromServiceRequest(
  ctx: TenantContext,
  requestId: string,
): Promise<{ quoteId: string; created: boolean }> {
  requirePermission(ctx, 'requests:write');
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
    if (!request) return null;
    // M6-1: una prenotazione di Floral Care si accetta o si ripropone, senza preventivo.
    const booking = await tx.careBookingRequest.findFirst({
      where: { tenantId: ctx.tenantId, requestId },
      select: { id: true },
    });
    if (booking) throw new ConflictError('care_booking_use_accept');
    const open = await openServiceQuoteTx(tx, ctx.tenantId, requestId, ctx.timezone);
    if (open && open.status !== 'EXPIRED') return { quoteId: open.id, created: false };
    if (!canPrepareServiceQuote(request.status)) throw new ConflictError('service_request_closed');
    if (open) {
      // Scaduto: si salva come tale (non è più aperto) e la richiesta torna fra le nuove.
      await tx.quote.update({
        where: { id: open.id, tenantId: ctx.tenantId },
        data: { status: 'EXPIRED', statusChangedAt: new Date() },
      });
      await followQuoteStatusTx(tx, ctx.tenantId, request, 'EXPIRED');
    }
    if (!request.customerId) throw new ConflictError('service_request_no_customer');
    const row = await tx.serviceRequest.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: {
        preferredDate: true,
        answers: true,
        neighborhood: true,
        city: true,
        latitude: true,
        longitude: true,
        coordinatesAt: true,
        service: { select: { kind: true, name: true } },
      },
    });
    const serviceName = storefrontServiceDisplayName({
      kind: row.service.kind as StorefrontServiceKind,
      name: row.service.name,
    });
    const quote = await insertDraftQuote(tx, ctx, request.customerId, {
      title: serviceName,
      notes: serviceQuoteNotesEs({ number: request.number, serviceName, ...row }),
      serviceRequest: { id: request.id, numberLabel: formatServiceRequestNumber(request.number) },
    });
    // Il cliente del CRM è stato archiviato: va ripristinato prima.
    if (!quote) throw new ConflictError('service_request_no_customer');
    // M7-1: «Flores cada semana» nasce con la scheda «Ogni settimana» già compilata dalla richiesta.
    if (row.service.kind === 'WEEKLY') {
      await prefillWeeklyPlanTx(tx, ctx, quote, row);
    }
    return { quoteId: quote.id, created: true };
  });
  if (!result) return notFound(ctx, 'ServiceRequest', requestId);
  if (result.created) {
    logger.info(
      { tenantId: ctx.tenantId, requestId, quoteId: result.quoteId },
      'preventivo dalla richiesta',
    );
  }
  return result;
}

/**
 * M7-1: il piano della settimana proposto dalla richiesta «Flores cada semana» (giorno, fascia, da
 * quando, per quanto, a domicilio) con il costo di consegna dalla distanza, come gli ordini online;
 * senza la posizione, o fuori zona, il costo abituale: decide la fioreria. Non si controlla qui
 * (la fascia può non esserci più): la scheda lo dice e l'invio lo ricontrolla.
 */
async function prefillWeeklyPlanTx(
  tx: TransactionClient,
  ctx: TenantContext,
  quote: { readonly id: string; readonly number: number },
  request: {
    readonly answers: unknown;
    readonly preferredDate: Date | null;
    readonly latitude: number | null;
    readonly longitude: number | null;
    readonly coordinatesAt: Date | null;
  },
): Promise<void> {
  const answers = parseServiceRequestAnswers(request.answers);
  const draft = answers
    ? weeklyPlanFromRequest({
        answers,
        preferredDate: dateToParts(request.preferredDate),
        today: todayInTimeZone(ctx.timezone),
      })
    : null;
  if (!draft) return;
  const pricing = await loadDeliveryPricing(tx, ctx.tenantId);
  const fee = quoteDeliveryFee({
    tiers: pricing.tiers,
    defaultFeeMinor: pricing.defaultFeeMinor,
    from: pricing.origin,
    to: freshCoordinates(request, new Date()),
    radiusKm: pricing.radiusKm,
  });
  const deliveryFeeMinor = fee.kind === 'out_of_zone' ? pricing.defaultFeeMinor : fee.feeMinor;
  await tx.quoteWeeklyPlan.create({
    data: {
      tenantId: ctx.tenantId,
      quoteId: quote.id,
      weekday: draft.weekday,
      windowStartMinutes: draft.window?.start ?? null,
      windowEndMinutes: draft.window?.end ?? null,
      startDate: partsToDate(draft.startDate),
      duration: draft.duration,
      fulfillmentMode: draft.mode,
      deliveryFeeMinor,
    },
  });
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.quoteWeeklyPlanSaved,
    entityType: 'Quote',
    entityId: quote.id,
    metadata: {
      number: formatQuoteNumber(quote.number),
      weekday: draft.weekday,
      duration: draft.duration,
      mode: draft.mode,
      deliveryFeeMinor,
      created: true,
      fromRequest: true,
    },
  });
}

/**
 * «Chiudi la richiesta»: una richiesta aperta gestita fuori (al telefono, con il contratto di Floral
 * Care). Il preventivo ancora in bozza o inviato si annulla; nessuna email a chi compra, che la vede
 * «Cerrada» nel conto (PROPOSTO).
 */
export async function closeServiceRequest(ctx: TenantContext, requestId: string): Promise<void> {
  requirePermission(ctx, 'requests:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
    if (!request) return false;
    if (!canShopCloseServiceRequest(request.status))
      throw new ConflictError('service_request_closed');
    const cancelledQuote = await cancelOpenServiceQuoteTx(tx, ctx.tenantId, requestId);
    await tx.serviceRequest.update({
      where: { id: request.id, tenantId: ctx.tenantId },
      data: { status: 'CLOSED', statusChangedAt: new Date() },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.serviceRequestClosed,
      entityType: 'ServiceRequest',
      entityId: request.id,
      metadata: {
        number: formatServiceRequestNumber(request.number),
        from: request.status,
        ...(cancelledQuote !== null ? { quoteCancelled: true } : {}),
      },
    });
    return true;
  });
  if (!found) return notFound(ctx, 'ServiceRequest', requestId);
}

export interface CareContractDraftFromRequest {
  readonly customerId: string;
  /** L'indirizzo della richiesta nella rubrica del cliente (trovato o aggiunto). */
  readonly customerAddressId: string | null;
  /** La frequenza chiesta, se c'è. */
  readonly frequency: CareFrequency | null;
}

/**
 * «Crea il contratto» da una richiesta di Floral Care (fino a M6): l'indirizzo della richiesta entra
 * nella rubrica del cliente (se non c'è già uno uguale) e il web apre «Nuovo contratto» con il
 * cliente e l'indirizzo scelti. La richiesta si chiude a mano dopo (PROPOSTO).
 */
export async function prepareCareContractFromRequest(
  ctx: TenantContext,
  requestId: string,
): Promise<CareContractDraftFromRequest> {
  requirePermission(ctx, 'requests:write');
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
    if (!request) return null;
    await requireEntitlement(ctx, 'floralCare', tx);
    // M6-1: una prenotazione dalla vetrina diventa contratto solo con «Accetta la prenotazione»
    // (piante, fasce e prezzo visti dal cliente), mai da «Nuovo contratto» (revisione di M6).
    const booking = await tx.careBookingRequest.findFirst({
      where: { tenantId: ctx.tenantId, requestId },
      select: { id: true },
    });
    if (booking) throw new ConflictError('care_booking_use_accept');
    const row = await tx.serviceRequest.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: { kind: true, answers: true },
    });
    if (row.kind !== 'CARE') throw new ConflictError('service_request_not_care');
    if (!canShopCloseServiceRequest(request.status))
      throw new ConflictError('service_request_closed');
    const customer = request.customerId
      ? await tx.customer.findFirst({
          where: { tenantId: ctx.tenantId, id: request.customerId, status: 'ACTIVE' },
          select: { id: true, displayName: true },
        })
      : null;
    if (!customer) throw new ConflictError('service_request_no_customer');
    const answers = parseServiceRequestAnswers(row.answers);
    const frequency = answers?.frequency ?? null;
    const customerAddressId = await requestAddressToBookTx(
      tx,
      ctx,
      request,
      customer,
      'Floral Care',
    );
    return { customerId: customer.id, customerAddressId, frequency };
  });
  if (!result) return notFound(ctx, 'ServiceRequest', requestId);
  return result;
}

/**
 * L'indirizzo di una richiesta nella rubrica del cliente (Floral Care, «Flores cada semana»): uno
 * uguale (stessa via e CAP) se c'è, se no uno nuovo con l'etichetta, chi lo riceve (il cliente) e
 * la posizione di Google se la richiesta ce l'ha. Null se la richiesta non ha l'indirizzo completo o
 * la rubrica è piena: la fioreria lo sceglie o lo aggiunge nel modulo. Nella transazione di chi
 * chiama, che ha già bloccato la richiesta.
 */
export async function requestAddressToBookTx(
  tx: TransactionClient,
  ctx: TenantContext,
  request: { readonly id: string; readonly number: number },
  customer: { readonly id: string; readonly displayName: string },
  label: string,
): Promise<string | null> {
  const row = await tx.serviceRequest.findFirstOrThrow({
    where: { tenantId: ctx.tenantId, id: request.id },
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
  if (!row.addressLine1 || !row.city || !row.region || !row.postalCode) return null;
  const same = await tx.customerAddress.findFirst({
    where: {
      tenantId: ctx.tenantId,
      customerId: customer.id,
      status: 'ACTIVE',
      addressLine1: row.addressLine1,
      postalCode: row.postalCode,
    },
    select: { id: true },
  });
  if (same) return same.id;
  const active = await tx.customerAddress.count({
    where: { tenantId: ctx.tenantId, customerId: customer.id, status: 'ACTIVE' },
  });
  // La rubrica è piena: il fiorista sceglie o aggiunge l'indirizzo nel modulo.
  if (active >= CUSTOMER_LIMITS.addressesPerCustomer) return null;
  const coordinates =
    row.latitude !== null && row.longitude !== null && row.coordinatesAt !== null
      ? { latitude: row.latitude, longitude: row.longitude, coordinatesAt: row.coordinatesAt }
      : {};
  const address = await tx.customerAddress.create({
    data: {
      tenantId: ctx.tenantId,
      customerId: customer.id,
      label,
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
      placeId: row.placeId,
      ...coordinates,
      isDefault: active === 0,
    },
    select: { id: true },
  });
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.customerAddressAdded,
    entityType: 'CustomerAddress',
    entityId: address.id,
    metadata: {
      customerId: customer.id,
      serviceRequest: formatServiceRequestNumber(request.number),
    },
  });
  return address.id;
}
