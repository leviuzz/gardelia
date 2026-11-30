/**
 * «Fiori ogni settimana» come abbonamento (marketplace M7-1, ADR-095), lato fioreria: Ordini →
 * «Abbonamenti».
 *
 *  - **«Crea l'abbonamento»** dal preventivo accettato con il piano della settimana: le voci e i
 *    prezzi del preventivo valgono per ogni consegna (PROPOSTO), l'indirizzo dalla rubrica (quello
 *    della richiesta entra nella rubrica), la richiesta si chiude. Nasce attivo; se la prima
 *    consegna è entro 2 giorni il suo ordine nasce subito. Una volta sola per preventivo.
 *  - **Salti e fine:** «Salta questa consegna» finché il suo ordine non c'è, «Annulla il salto»
 *    fino al giorno della consegna (anche di un giorno chiuso: si consegna lo stesso), «Termina
 *    l'abbonamento» con un messaggio facoltativo. Gli ordini già nati restano (PROPOSTO).
 *  - **Permessi:** vedere `subscriptions:read` (tutta la squadra); creare anche `orders:write` e
 *    Floral Care nel piano (D-23/D-29); saltare, rimettere e terminare `subscriptions:write`. Un
 *    cambio di piano non ferma quelli attivi (PROPOSTO). Per un cliente del banco serve «Sì, ho
 *    avvisato il cliente»; chi ha il conto riceve l'email (dopo il commit).
 *  - **Lock:** richiesta → preventivo → abbonamento → ordine. Un ID di un'altra fioreria risponde
 *    404 con l'evento; un contratto di Floral Care non è un abbonamento di consegne (404).
 *  - Nel registro numeri, giorni e scelte: mai indirizzi, note o messaggi.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  DELIVERY_SUBSCRIPTION_LIMITS,
  compareDates,
  deliveryDayClosed,
  deliverySubscriptionCreateSchema,
  deliverySubscriptionEndSchema,
  effectiveQuoteStatus,
  firstWeeklyDelivery,
  formatOrderNumber,
  formatQuoteNumber,
  formatServiceRequestNumber,
  formatSubscriptionNumber,
  formatTimeOfDay,
  isUuid,
  nextWeeklyDeliveries,
  parseDeliverySubscriptionFilter,
  priceOrder,
  sameDate,
  pauseResumeDate,
  subscriptionDeliveries,
  subscriptionDeliveryDateSchema,
  subscriptionNoticeSchema,
  subscriptionPauseProblem,
  subscriptionPauseSchema,
  subscriptionShopSkipSchema,
  toFieldErrors,
  toIsoDate,
  todayInTimeZone,
  pausedOn,
  validSkipOn,
  weeklyOccurrences,
  weeklySubscriptionDates,
  type CalendarDate,
  type CustomerSubscriptionStatus,
  type DeliverySubscriptionFilter,
  type FulfillmentMode,
  type OrderPaymentStatus,
  type OrderStatus,
  type SubscriptionDeliveryState,
  type SubscriptionSkipReason,
} from '@floral/domain';
import type { ZodType } from 'zod';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import {
  buyerSubscriptionUrl,
  createSubscriptionOrdersTx,
  currentPauseTx,
  currentPausesTx,
  deliveryDateLabelEs,
  deliveryScheduleOf,
  deliverySubscriptionSelect,
  endedSubscriptionMailTx,
  isDeliverySubscriptionOpen,
  loadDeliveryStateTx,
  lockDeliverySubscriptionTx,
  pauseDto,
  pausedSubscriptionMailTx,
  perDeliveryLabel,
  readDeliverySubscriptionTx,
  restoredDeliveryMailTx,
  resumedSubscriptionMailTx,
  shopSubscriptionChangeTx,
  skippedDeliveryMailTx,
  subscriptionBuyerTx,
  toDeliverySubscriptionRow,
  upcomingDeliveriesTx,
  withdrawPendingSubscriptionChangeTx,
  type DeliverySubscriptionRow,
  type ShopSubscriptionChangeView,
  type SubscriptionPauseDto,
} from '../delivery-subscription-internals';
import { loadWeeklyRulesTx } from '../delivery-calendar';
import { deliverySubscriptionStartedEmail } from '../email-templates';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { weeklyPlanSentenceEs } from '../export/labels-es';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import {
  toQuoteWeeklyPlanDto,
  weeklyPlanRuleOf,
  weeklyPlanSelect,
  type QuoteWeeklyPlanDto,
} from '../quote-weekly-plan-internals';
import { memberScope } from '../scope';
import { loadPausesTx } from '../subscription-pauses';
import { lockRequestOfQuoteTx } from '../service-request-thread-internals';
import { requireEntitlement } from './billing';
import { declinedChangeWhere } from './delivery-subscription-changes';
import { dateToParts, lockQuote, nextTenantCounter, partsToDate } from './quote-internals';
import { requestAddressToBookTx } from './service-request-quotes';

const PAGE_SIZE = 20;
/** Gli ordini nati mostrati nella pagina dell'abbonamento (i più recenti). */
const ORDERS_SHOWN = 60;

function parse<T>(schema: ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return parsed.data;
}

function isoOrNull(date: Date | null): string | null {
  const parts = dateToParts(date);
  return parts ? toIsoDate(parts) : null;
}

function windowLabels(row: {
  readonly windowStartMinutes: number | null;
  readonly windowEndMinutes: number | null;
}): { readonly windowStart: string | null; readonly windowEnd: string | null } {
  return row.windowStartMinutes !== null && row.windowEndMinutes !== null
    ? {
        windowStart: formatTimeOfDay(row.windowStartMinutes),
        windowEnd: formatTimeOfDay(row.windowEndMinutes),
      }
    : { windowStart: null, windowEnd: null };
}

/** Attivo: si consegna e si cambia; finito o annullato: si legge. */
const isOpen = isDeliverySubscriptionOpen;

// -----------------------------------------------------------------------------
// «Trasforma in abbonamento»: l'anteprima del modulo
// -----------------------------------------------------------------------------

export interface DeliverySubscriptionDraftDto {
  readonly quote: { readonly id: string; readonly numberLabel: string };
  readonly plan: QuoteWeeklyPlanDto;
  /** "AAAA-MM-GG": la partenza vera (oggi, se il piano è già partito) e la fine (null senza). */
  readonly startDate: string;
  readonly endDate: string | null;
  /** Le prime consegne; `closed`: la fioreria è chiusa quel giorno (salterà, e lo diciamo). */
  readonly deliveries: readonly { readonly date: string; readonly closed: boolean }[];
  readonly customer: { readonly id: string; readonly displayName: string };
  /** Chi l'ha chiesto ha il conto: riceve le email e non serve «Sì, ho avvisato il cliente». */
  readonly online: boolean;
  /** La rubrica del cliente (per la consegna a domicilio). */
  readonly addresses: readonly {
    readonly id: string;
    readonly label: string | null;
    readonly addressLine1: string;
    readonly neighborhood: string | null;
    readonly city: string;
    readonly recipientName: string | null;
    readonly isDefault: boolean;
  }[];
  /** L'indirizzo della richiesta: entra nella rubrica se non c'è già. */
  readonly requestAddress: {
    readonly addressLine1: string;
    readonly neighborhood: string | null;
    readonly city: string;
  } | null;
  /** L'abbonamento già nato da questo preventivo (doppio clic, un'altra persona), o null. */
  readonly existing: { readonly id: string; readonly numberLabel: string } | null;
}

/** Il preventivo bloccato (o letto) e le sue condizioni per diventare un abbonamento. */
async function weeklyQuoteTx(tx: TransactionClient, ctx: TenantContext, quoteId: string) {
  const quote = await lockQuote(tx, ctx, quoteId);
  if (!quote) return null;
  const status = effectiveQuoteStatus(
    quote.status,
    dateToParts(quote.validUntil),
    todayInTimeZone(ctx.timezone),
  );
  if (status !== 'ACCEPTED') throw new ConflictError('quote_not_accepted');
  const plan = await tx.quoteWeeklyPlan.findUnique({
    where: { tenantId_quoteId: { tenantId: ctx.tenantId, quoteId: quote.id } },
    select: weeklyPlanSelect,
  });
  if (!plan) throw new ConflictError('quote_not_weekly');
  const customer = await tx.customer.findFirst({
    where: { tenantId: ctx.tenantId, id: quote.customerId },
    select: { id: true, displayName: true, status: true },
  });
  if (!customer || customer.status !== 'ACTIVE') {
    throw new ConflictError('delivery_subscription_customer_archived');
  }
  return { quote, plan, customer };
}

/** Le condizioni dell'abbonamento che nascerebbe dal preventivo, per il modulo. */
export async function previewDeliverySubscription(
  ctx: TenantContext,
  quoteId: string,
): Promise<DeliverySubscriptionDraftDto> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await lockRequestOfQuoteTx(tx, ctx.tenantId, quoteId);
    const found = await weeklyQuoteTx(tx, ctx, quoteId);
    if (!found) return null;
    const { quote, plan, customer } = found;
    const existing = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, quoteId: quote.id, kind: 'DELIVERY' },
      select: { id: true, number: true },
    });
    const rule = weeklyPlanRuleOf(plan);
    const dates = weeklySubscriptionDates(rule, today);
    const schedule = { weekday: rule.weekday, ...dates };
    const deliveries = nextWeeklyDeliveries(
      schedule,
      dates.startDate,
      DELIVERY_SUBSCRIPTION_LIMITS.upcoming,
    );
    const last = deliveries.at(-1) ?? dates.startDate;
    const rules = await loadWeeklyRulesTx(tx, ctx.tenantId, dates.startDate, last);
    const addresses = await tx.customerAddress.findMany({
      where: { tenantId: ctx.tenantId, customerId: customer.id, status: 'ACTIVE' },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        label: true,
        addressLine1: true,
        neighborhood: true,
        city: true,
        recipientName: true,
        isDefault: true,
      },
    });
    const requestRow = request
      ? await tx.serviceRequest.findFirst({
          where: { tenantId: ctx.tenantId, id: request.id },
          select: { addressLine1: true, neighborhood: true, city: true },
        })
      : null;
    return {
      quote: { id: quote.id, numberLabel: formatQuoteNumber(quote.number) },
      plan: toQuoteWeeklyPlanDto(plan, quote),
      startDate: toIsoDate(dates.startDate),
      endDate: dates.endDate ? toIsoDate(dates.endDate) : null,
      deliveries: deliveries.map((date) => ({
        date: toIsoDate(date),
        closed: deliveryDayClosed(rules, date),
      })),
      customer: { id: customer.id, displayName: customer.displayName },
      online: Boolean(request?.buyerUserId),
      addresses,
      requestAddress:
        requestRow?.addressLine1 && requestRow.city
          ? {
              addressLine1: requestRow.addressLine1,
              neighborhood: requestRow.neighborhood,
              city: requestRow.city,
            }
          : null,
      existing: existing
        ? { id: existing.id, numberLabel: formatSubscriptionNumber(existing.number) }
        : null,
    } satisfies DeliverySubscriptionDraftDto;
  });
  if (!result) return notFound(ctx, 'Quote', quoteId);
  return result;
}

// -----------------------------------------------------------------------------
// «Conferma l'abbonamento»
// -----------------------------------------------------------------------------

export interface CreatedDeliverySubscription {
  readonly id: string;
  readonly number: number;
  /** Gli ordini nati subito (la prima consegna entro 2 giorni). */
  readonly ordersCreated: number;
  /** L'abbonamento c'era già (doppio clic): niente di nuovo. */
  readonly existing: boolean;
}

/**
 * «Conferma l'abbonamento»: dal preventivo accettato con il piano della settimana nasce
 * l'abbonamento attivo, con le voci e i prezzi di ogni consegna; la richiesta si chiude; gli
 * ordini dei prossimi 2 giorni nascono subito. Con lo stesso preventivo due volte restituisce
 * quello già nato.
 */
export async function createDeliverySubscription(
  ctx: TenantContext,
  quoteId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<CreatedDeliverySubscription> {
  requirePermission(ctx, 'subscriptions:write');
  requirePermission(ctx, 'orders:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const input = parse(deliverySubscriptionCreateSchema, rawInput);
  const today = todayInTimeZone(ctx.timezone);

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    // L'ordine dei lock di M5-2: prima la richiesta, poi il preventivo.
    const request = await lockRequestOfQuoteTx(tx, ctx.tenantId, quoteId);
    const found = await weeklyQuoteTx(tx, ctx, quoteId);
    if (!found) return null;
    const { quote, plan, customer } = found;
    const existing = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, quoteId: quote.id },
      select: { id: true, number: true },
    });
    if (existing) {
      return {
        id: existing.id,
        number: existing.number,
        ordersCreated: 0,
        existing: true,
        mails: [] as EmailMessage[],
      };
    }
    if (
      request &&
      request.status !== 'ACCEPTED' &&
      request.status !== 'QUOTED' &&
      request.status !== 'NEW'
    ) {
      throw new ConflictError('service_request_closed');
    }
    const buyer = request?.buyerUserId
      ? await tx.user.findUnique({
          where: { id: request.buyerUserId },
          select: { id: true, name: true, email: true },
        })
      : null;
    // Un cliente del banco (o un conto cancellato) non riceve email: la fioreria l'ha avvisato.
    if (!buyer && !input.customerNotified) {
      throw new ValidationError({ customerNotified: 'required' });
    }

    const rule = weeklyPlanRuleOf(plan);
    let customerAddressId: string | null = null;
    if (plan.fulfillmentMode === 'DELIVERY') {
      if (input.customerAddressId) {
        const address = await tx.customerAddress.findFirst({
          where: {
            tenantId: ctx.tenantId,
            id: input.customerAddressId,
            customerId: customer.id,
            status: 'ACTIVE',
          },
          select: { id: true },
        });
        if (!address) throw new ValidationError({ customerAddressId: 'invalid_option' });
        customerAddressId = address.id;
      } else if (request) {
        customerAddressId = await requestAddressToBookTx(
          tx,
          ctx,
          request,
          customer,
          'Flores cada semana',
        );
      }
      if (!customerAddressId) throw new ValidationError({ customerAddressId: 'required' });
    }

    const totals = priceOrder({
      subtotalMinor: quote.subtotalMinor,
      discountMinor: quote.discountMinor,
      deliveryFeeMinor: plan.deliveryFeeMinor,
    });
    if (!totals.ok) throw new ValidationError({ deliveryFee: totals.error });
    const lines = await tx.quoteLine.findMany({
      where: { tenantId: ctx.tenantId, quoteId: quote.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (lines.length === 0) throw new ConflictError('quote_empty');

    const dates = weeklySubscriptionDates(rule, today);
    const number = await nextTenantCounter(tx, ctx.tenantId, 'subscription');
    const now = new Date();
    const created = await tx.customerSubscription.create({
      data: {
        tenantId: ctx.tenantId,
        number,
        customerId: customer.id,
        kind: 'DELIVERY',
        status: 'ACTIVE',
        customerAddressId,
        startDate: partsToDate(dates.startDate),
        endDate: dates.endDate ? partsToDate(dates.endDate) : null,
        currency: quote.currency,
        acquisitionSource: quote.acquisitionSource,
        quoteId: quote.id,
        serviceRequestId: request?.id ?? null,
        weekday: rule.weekday,
        windowStartMinutes: rule.window?.start ?? null,
        windowEndMinutes: rule.window?.end ?? null,
        fulfillmentMode: plan.fulfillmentMode,
        perDeliverySubtotalMinor: totals.subtotalMinor,
        perDeliveryDiscountMinor: totals.discountMinor,
        perDeliveryFeeMinor: totals.deliveryFeeMinor,
        perDeliveryTaxMinor: totals.taxMinor,
        perDeliveryTotalMinor: totals.totalMinor,
        confirmedById: ctx.userId,
        confirmedAt: now,
        createdById: ctx.userId,
      },
      select: deliverySubscriptionSelect,
    });
    await tx.customerSubscriptionLine.createMany({
      data: lines.map((line) => ({
        tenantId: ctx.tenantId,
        subscriptionId: created.id,
        kind: line.kind,
        catalogItemId: line.catalogItemId,
        bouquetConfigurationId: line.bouquetConfigurationId,
        description: line.description,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        unitCostMinor: line.unitCostMinor,
        lineTotalMinor: line.lineTotalMinor,
        snapshot: (line.snapshot ?? undefined) as Prisma.InputJsonValue | undefined,
        previewJobId: line.previewJobId,
        bouquetPhotoId: line.bouquetPhotoId,
        sortOrder: line.sortOrder,
      })),
    });
    // La richiesta è fatta: si chiude (si parla nei messaggi degli ordini, PROPOSTO).
    if (request) {
      await tx.serviceRequest.update({
        where: { id: request.id, tenantId: ctx.tenantId },
        data: { status: 'CLOSED', statusChangedAt: now },
      });
    }
    const row = toDeliverySubscriptionRow(created);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionCreated,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(number),
        quoteNumber: formatQuoteNumber(quote.number),
        weekday: rule.weekday,
        duration: rule.duration,
        mode: plan.fulfillmentMode,
        ...(request ? { serviceRequest: formatServiceRequestNumber(request.number) } : {}),
        ...(buyer ? {} : { customerNotified: true }),
      },
    });
    const orders = await createSubscriptionOrdersTx(tx, memberScope(ctx), row, today, mail);
    const mails: EmailMessage[] = [];
    if (mail && buyer) {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { displayName: true, contactEmail: true },
      });
      const planDto = toQuoteWeeklyPlanDto(plan, quote);
      const first = firstWeeklyDelivery(rule.weekday, dates.startDate);
      mails.push(
        deliverySubscriptionStartedEmail({
          to: buyer.email,
          name: buyer.name,
          facts: { shopName: tenant.displayName, numberLabel: formatSubscriptionNumber(number) },
          firstDeliveryLabel: deliveryDateLabelEs(first),
          planSentence: weeklyPlanSentenceEs({
            ...planDto,
            firstDelivery: toIsoDate(first),
          }),
          perDeliveryLabel: perDeliveryLabel(row),
          url: buyerSubscriptionUrl(row, mail),
          replyTo: tenant.contactEmail,
        }),
      );
    }
    mails.push(...orders.mails);
    return {
      id: row.id,
      number,
      ordersCreated: orders.orders.length,
      existing: false,
      mails,
    };
  });
  if (!result) return notFound(ctx, 'Quote', quoteId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
  if (!result.existing) {
    logger.info(
      { tenantId: ctx.tenantId, subscriptionId: result.id, orders: result.ordersCreated },
      'abbonamento di consegne creato',
    );
  }
  return {
    id: result.id,
    number: result.number,
    ordersCreated: result.ordersCreated,
    existing: result.existing,
  };
}

// -----------------------------------------------------------------------------
// Ordini → «Abbonamenti»
// -----------------------------------------------------------------------------

export interface DeliverySubscriptionListItemDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly status: CustomerSubscriptionStatus;
  /** Perché è finito: TERM | BUYER | SHOP | ACCOUNT_DELETED, o null. */
  readonly endReason: string | null;
  readonly customer: { readonly id: string; readonly displayName: string };
  readonly weekday: number;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly fulfillmentMode: FulfillmentMode;
  readonly perDeliveryTotalMinor: number;
  readonly currency: string;
  /** "AAAA-MM-GG". */
  readonly startDate: string;
  readonly endDate: string | null;
  /** La prossima consegna non saltata (solo per gli attivi), o null. */
  readonly nextDelivery: string | null;
  /** M7-2: la pausa in corso o in programma, o null. */
  readonly pause: SubscriptionPauseDto | null;
  /** M7-2: «Cambio in attesa» o «No al cambio» (un «no» ancora da gestire), o null. */
  readonly changeSign: 'PENDING' | 'DECLINED' | null;
}

export interface DeliverySubscriptionListResult {
  readonly items: readonly DeliverySubscriptionListItemDto[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly filter: DeliverySubscriptionFilter;
  /** M7-2: «No al cambio» (`change=declined`): gli attivi con un «no» da gestire. */
  readonly declinedOnly: boolean;
  readonly counts: { readonly active: number; readonly ended: number };
  readonly canWrite: boolean;
}

function filterWhere(
  ctx: TenantContext,
  filter: DeliverySubscriptionFilter,
  q: string,
  declinedOnly = false,
): Prisma.CustomerSubscriptionWhereInput {
  const number = /^(?:sus-?)?0*(\d{1,9})$/i.exec(q)?.[1];
  return {
    ...(declinedOnly
      ? declinedChangeWhere(ctx.tenantId)
      : {
          tenantId: ctx.tenantId,
          kind: 'DELIVERY',
          status: { in: filter === 'active' ? ['ACTIVE', 'PAUSED'] : ['ENDED', 'CANCELLED'] },
        }),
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

/** I segni del cambio delle righe di una pagina: in attesa, o un «no» ancora da gestire. */
async function changeSignsTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionIds: readonly string[],
): Promise<Map<string, 'PENDING' | 'DECLINED'>> {
  const signs = new Map<string, 'PENDING' | 'DECLINED'>();
  if (subscriptionIds.length === 0) return signs;
  const changes = await tx.customerSubscriptionChange.findMany({
    where: {
      tenantId,
      subscriptionId: { in: [...subscriptionIds] },
      OR: [{ status: 'PENDING' }, { status: 'DECLINED', handledAt: null }],
    },
    select: { subscriptionId: true, status: true },
  });
  for (const change of changes) {
    if (change.status === 'PENDING') signs.set(change.subscriptionId, 'PENDING');
    else if (!signs.has(change.subscriptionId)) signs.set(change.subscriptionId, 'DECLINED');
  }
  return signs;
}

/** «Attivi» e «Finiti», con la ricerca per cliente o numero (SUS-0012). */
export async function listDeliverySubscriptions(
  ctx: TenantContext,
  rawFilters: unknown,
): Promise<DeliverySubscriptionListResult> {
  requirePermission(ctx, 'subscriptions:read');
  const raw = (rawFilters ?? {}) as Record<string, unknown>;
  // «No al cambio» vale solo fra gli attivi (il link di «Da gestire»).
  const declinedOnly = raw.change === 'declined';
  const filter = declinedOnly ? 'active' : parseDeliverySubscriptionFilter(raw.filter);
  const q = typeof raw.q === 'string' ? raw.q.trim().slice(0, 100) : '';
  const requestedPage = Number(raw.page);
  const today = todayInTimeZone(ctx.timezone);
  return withTenantContext(getDb(), ctx, async (tx) => {
    const counts = {
      active: await tx.customerSubscription.count({ where: filterWhere(ctx, 'active', '') }),
      ended: await tx.customerSubscription.count({ where: filterWhere(ctx, 'ended', '') }),
    };
    const where = filterWhere(ctx, filter, q, declinedOnly);
    const total =
      q || declinedOnly ? await tx.customerSubscription.count({ where }) : counts[filter];
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(
      Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1,
      pageCount,
    );
    const rows = await tx.customerSubscription.findMany({
      where,
      orderBy:
        filter === 'active' ? [{ number: 'desc' }] : [{ endedAt: 'desc' }, { number: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: { ...deliverySubscriptionSelect, customer: { select: { displayName: true } } },
    });
    const converted = rows.map((selected) => toDeliverySubscriptionRow(selected));
    const next = await nextDeliveriesTx(tx, ctx.tenantId, converted, today);
    const openIds = converted.filter((row) => isOpen(row.status)).map((row) => row.id);
    const pauses = await currentPausesTx(tx, ctx.tenantId, openIds, today);
    const signs = await changeSignsTx(tx, ctx.tenantId, openIds);
    const items = rows.map((selected, index) => {
      const row = converted[index]!;
      const date = next.get(row.id);
      const pause = pauses.get(row.id);
      return {
        ...listItem(row, selected.customer.displayName),
        nextDelivery: date ? toIsoDate(date) : null,
        pause: pause ? pauseDto(pause, today) : null,
        changeSign: signs.get(row.id) ?? null,
      };
    });
    return {
      items,
      total,
      page,
      pageCount,
      filter,
      declinedOnly,
      counts,
      canWrite: hasPermission(ctx, 'subscriptions:write'),
    };
  });
}

/**
 * La «prossima consegna» di ogni abbonamento aperto, con le regole della sua pagina: la prima delle
 * prossime consegne (contate dalla prima, anche per un piano che parte fra mesi) che non è saltata,
 * non è in pausa, non cade in un giorno chiuso e non ha l'ordine annullato. Cinque query per tutta
 * la pagina.
 */
async function nextDeliveriesTx(
  tx: TransactionClient,
  tenantId: string,
  rows: readonly DeliverySubscriptionRow[],
  today: CalendarDate,
): Promise<Map<string, CalendarDate>> {
  const shown = rows
    .filter((row) => isOpen(row.status))
    .map((row) => ({
      row,
      dates: nextWeeklyDeliveries(
        deliveryScheduleOf(row),
        today,
        DELIVERY_SUBSCRIPTION_LIMITS.upcoming,
      ),
    }))
    .filter((entry) => entry.dates.length > 0);
  const result = new Map<string, CalendarDate>();
  if (shown.length === 0) return result;
  const horizon = shown
    .map((entry) => entry.dates.at(-1)!)
    .reduce((latest, date) => (compareDates(date, latest) > 0 ? date : latest));
  const ids = shown.map((entry) => entry.row.id);
  const range = { gte: partsToDate(today), lte: partsToDate(horizon) };
  const skips = await tx.customerSubscriptionSkip.findMany({
    where: { tenantId, subscriptionId: { in: ids }, date: range },
    select: { subscriptionId: true, date: true, reason: true, undoneAt: true },
  });
  const orders = await tx.order.findMany({
    where: { tenantId, subscriptionId: { in: ids }, subscriptionDate: range },
    select: { subscriptionId: true, subscriptionDate: true, status: true },
  });
  const rules = await loadWeeklyRulesTx(tx, tenantId, today, horizon);
  const pauses = await loadPausesTx(tx, tenantId, ids, today, horizon);
  for (const { row } of shown) {
    const own = orders.filter((order) => order.subscriptionId === row.id);
    const cancelled = own
      .filter((order) => order.status === 'CANCELLED')
      .map((order) => dateToParts(order.subscriptionDate)!);
    const views = subscriptionDeliveries({
      schedule: deliveryScheduleOf(row),
      today,
      skips: skips
        .filter((skip) => skip.subscriptionId === row.id)
        .map((skip) => ({
          date: dateToParts(skip.date)!,
          reason: skip.reason as SubscriptionSkipReason,
          undone: skip.undoneAt !== null,
        })),
      orderedDates: own.map((order) => dateToParts(order.subscriptionDate)!),
      closed: rules,
      pauses: pauses.get(row.id) ?? [],
    });
    const next = views.find(
      (view) =>
        view.state === 'SCHEDULED' ||
        (view.state === 'ORDERED' && !cancelled.some((date) => sameDate(date, view.date))),
    );
    if (next) result.set(row.id, next.date);
  }
  return result;
}

function listItem(
  row: DeliverySubscriptionRow,
  customerName: string,
): Omit<DeliverySubscriptionListItemDto, 'nextDelivery' | 'pause' | 'changeSign'> {
  return {
    id: row.id,
    numberLabel: formatSubscriptionNumber(row.number),
    status: row.status,
    endReason: row.endReason,
    customer: { id: row.customerId, displayName: customerName },
    weekday: row.weekday,
    ...windowLabels(row),
    fulfillmentMode: row.fulfillmentMode,
    perDeliveryTotalMinor: row.perDeliveryTotalMinor,
    currency: row.currency,
    startDate: toIsoDate(dateToParts(row.startDate)!),
    endDate: isoOrNull(row.endDate),
  };
}

// -----------------------------------------------------------------------------
// La pagina «Abbonamento SUS-0012»
// -----------------------------------------------------------------------------

export interface SubscriptionDeliveryDto {
  /** "AAAA-MM-GG". */
  readonly date: string;
  readonly state: SubscriptionDeliveryState;
  readonly skipReason: SubscriptionSkipReason | null;
  readonly shopCanSkip: boolean;
  readonly shopCanUndo: boolean;
  /** M7-2: «Metti in pausa» può partire da questa consegna (senza ordine, nessuna pausa aperta). */
  readonly canPauseFrom: boolean;
  /** L'ordine nato per questa consegna (stato ORDERED), o null. */
  readonly order: {
    readonly id: string;
    readonly numberLabel: string;
    readonly status: OrderStatus;
  } | null;
}

export interface DeliverySubscriptionDetailDto extends DeliverySubscriptionListItemDto {
  readonly lines: readonly {
    readonly id: string;
    readonly description: string;
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly lineTotalMinor: number;
  }[];
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly deliveryFeeMinor: number;
  readonly customer: {
    readonly id: string;
    readonly displayName: string;
    readonly phone: string | null;
    readonly email: string | null;
  };
  readonly address: {
    readonly label: string | null;
    readonly addressLine1: string;
    readonly addressLine2: string | null;
    readonly neighborhood: string | null;
    readonly city: string;
    readonly region: string;
    readonly postalCode: string;
    readonly recipientName: string | null;
    readonly recipientPhone: string | null;
    readonly deliveryNotes: string | null;
  } | null;
  readonly quote: { readonly id: string; readonly numberLabel: string } | null;
  readonly request: { readonly id: string; readonly numberLabel: string } | null;
  /** Chi l'ha chiesto ha il conto (riceve le email; salta e annulla dal suo conto). */
  readonly online: boolean;
  /** Le prossime consegne (solo per un abbonamento attivo). */
  readonly deliveries: readonly SubscriptionDeliveryDto[];
  /** Gli ordini nati, dal più recente. */
  readonly orders: readonly {
    readonly id: string;
    readonly numberLabel: string;
    readonly date: string;
    readonly status: OrderStatus;
    readonly paymentStatus: OrderPaymentStatus;
    readonly totalMinor: number;
  }[];
  readonly endedAt: Date | null;
  readonly endMessage: string | null;
  /** Saltare, rimettere e terminare: chi può scrivere, su un abbonamento attivo. */
  readonly canWrite: boolean;
  /** M7-2: «Riprendi» (o «Annulla la pausa» se è in programma). */
  readonly canResume: boolean;
  /**
   * M7-2: il cambio in attesa, se no il «no» da gestire, se no l'ultimo applicato (o null), con il
   * motivo del «no» (lo legge solo la fioreria).
   */
  readonly change: ShopSubscriptionChangeView | null;
  /** M7-2: «Cambia l'abbonamento» (nessun cambio in attesa). */
  readonly canPropose: boolean;
}

export async function getDeliverySubscription(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<DeliverySubscriptionDetailDto> {
  requirePermission(ctx, 'subscriptions:read');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const today = todayInTimeZone(ctx.timezone);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await readDeliverySubscriptionTx(tx, ctx.tenantId, subscriptionId);
    if (!row) return null;
    const customer = await tx.customer.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: row.customerId },
      select: { id: true, displayName: true, phone: true, email: true },
    });
    const lines = await tx.customerSubscriptionLine.findMany({
      where: { tenantId: ctx.tenantId, subscriptionId: row.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        description: true,
        quantity: true,
        unitPriceMinor: true,
        lineTotalMinor: true,
      },
    });
    const address = row.customerAddressId
      ? await tx.customerAddress.findFirst({
          where: { tenantId: ctx.tenantId, id: row.customerAddressId },
          select: {
            label: true,
            addressLine1: true,
            addressLine2: true,
            neighborhood: true,
            city: true,
            region: true,
            postalCode: true,
            recipientName: true,
            recipientPhone: true,
            deliveryNotes: true,
          },
        })
      : null;
    const quote = row.quoteId
      ? await tx.quote.findFirst({
          where: { tenantId: ctx.tenantId, id: row.quoteId },
          select: { id: true, number: true },
        })
      : null;
    const request = row.serviceRequestId
      ? await tx.serviceRequest.findFirst({
          where: { tenantId: ctx.tenantId, id: row.serviceRequestId },
          select: { id: true, number: true, buyerUserId: true },
        })
      : null;
    const orders = await tx.order.findMany({
      where: { tenantId: ctx.tenantId, subscriptionId: row.id },
      orderBy: { subscriptionDate: 'desc' },
      take: ORDERS_SHOWN,
      select: {
        id: true,
        number: true,
        subscriptionDate: true,
        status: true,
        paymentStatus: true,
        totalMinor: true,
      },
    });
    const pause = isOpen(row.status) ? await currentPauseTx(tx, ctx.tenantId, row.id, today) : null;
    const upcoming = isOpen(row.status)
      ? await upcomingDeliveriesTx(tx, ctx.tenantId, row, today)
      : [];
    const deliveries: SubscriptionDeliveryDto[] = upcoming.map((view) => ({
      date: toIsoDate(view.date),
      state: view.state,
      skipReason: view.skipReason,
      shopCanSkip: view.shopCanSkip,
      shopCanUndo: view.shopCanUndo,
      canPauseFrom: !pause && view.state !== 'ORDERED',
      order: view.order
        ? {
            id: view.order.id,
            numberLabel: formatOrderNumber(view.order.number),
            status: view.order.status,
          }
        : null,
    }));
    const change = await shopSubscriptionChangeTx(tx, ctx.tenantId, row.id, upcoming);
    return { row, customer, lines, address, quote, request, orders, deliveries, pause, change };
  });
  if (!found) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  const { row, customer, lines, address, quote, request, orders, deliveries, pause, change } =
    found;
  const canWrite = hasPermission(ctx, 'subscriptions:write') && isOpen(row.status);
  // La stessa regola dell'elenco (`nextDeliveriesTx`): né saltata, né chiusa, né annullata.
  const next = deliveries.find(
    (delivery) =>
      delivery.state === 'SCHEDULED' ||
      (delivery.state === 'ORDERED' && delivery.order?.status !== 'CANCELLED'),
  );
  return {
    ...listItem(row, customer.displayName),
    nextDelivery: next?.date ?? null,
    pause: pause ? pauseDto(pause, today) : null,
    changeSign:
      change?.status === 'PENDING'
        ? 'PENDING'
        : change?.status === 'DECLINED' && !change.handled
          ? 'DECLINED'
          : null,
    customer,
    lines,
    subtotalMinor: row.perDeliverySubtotalMinor,
    discountMinor: row.perDeliveryDiscountMinor,
    deliveryFeeMinor: row.perDeliveryFeeMinor,
    address,
    quote: quote ? { id: quote.id, numberLabel: formatQuoteNumber(quote.number) } : null,
    request: request
      ? { id: request.id, numberLabel: formatServiceRequestNumber(request.number) }
      : null,
    online: Boolean(request?.buyerUserId),
    deliveries: canWrite
      ? deliveries
      : deliveries.map((delivery) => ({
          ...delivery,
          shopCanSkip: false,
          shopCanUndo: false,
          canPauseFrom: false,
        })),
    orders: orders.map((order) => ({
      id: order.id,
      numberLabel: formatOrderNumber(order.number),
      date: isoOrNull(order.subscriptionDate) ?? '',
      status: order.status,
      paymentStatus: order.paymentStatus,
      totalMinor: order.totalMinor,
    })),
    endedAt: row.endedAt,
    endMessage: row.endMessage,
    canWrite,
    canResume: canWrite && pause !== null,
    change,
    canPropose: canWrite && change?.status !== 'PENDING',
  };
}

// -----------------------------------------------------------------------------
// Salti e fine
// -----------------------------------------------------------------------------

/** L'abbonamento attivo bloccato, o null (404 con l'evento per un ID di un'altra fioreria). */
async function lockOpenSubscriptionTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscriptionId: string,
): Promise<DeliverySubscriptionRow | null> {
  const row = await lockDeliverySubscriptionTx(tx, ctx.tenantId, subscriptionId);
  if (!row) return null;
  if (!isOpen(row.status)) throw new ConflictError('delivery_subscription_closed');
  return row;
}

/** Il giorno è una consegna dell'abbonamento, da oggi in poi. */
function assertScheduled(row: DeliverySubscriptionRow, date: CalendarDate, today: CalendarDate) {
  if (
    compareDates(date, today) < 0 ||
    weeklyOccurrences(deliveryScheduleOf(row), { from: date, to: date }).length === 0
  ) {
    throw new ConflictError('subscription_delivery_not_scheduled');
  }
}

/**
 * «Salta questa consegna»: finché il suo ordine non c'è (dopo si annulla l'ordine). Una nota per
 * la fioreria; chi ha il conto riceve «Sin entrega el …» (mai la nota).
 */
export async function skipSubscriptionDelivery(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const input = parse(subscriptionShopSkipSchema, rawInput);
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenSubscriptionTx(tx, ctx, subscriptionId);
    if (!row) return null;
    assertScheduled(row, input.date, today);
    const state = await loadDeliveryStateTx(tx, ctx.tenantId, row.id, input.date, input.date);
    if (state.orderedDates.length > 0) throw new ConflictError('subscription_delivery_ordered');
    if (validSkipOn(state.skips, input.date)) {
      throw new ConflictError('subscription_delivery_skipped');
    }
    // In pausa non nasce niente: si toglie la pausa, non si salta (né si avvisa chi compra).
    if (pausedOn(state.pauses, input.date)) throw new ConflictError('subscription_delivery_paused');
    const buyer = await subscriptionBuyerTx(tx, ctx.tenantId, row);
    if (!buyer && !input.customerNotified) {
      throw new ValidationError({ customerNotified: 'required' });
    }
    await tx.customerSubscriptionSkip.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: row.id,
        date: partsToDate(input.date),
        reason: 'SHOP',
        note: input.note,
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionSkipped,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(row.number),
        date: toIsoDate(input.date),
        by: 'SHOP',
        ...(buyer ? {} : { customerNotified: true }),
      },
    });
    const message = mail
      ? await skippedDeliveryMailTx(tx, ctx.tenantId, row, input.date, 'SHOP', mail)
      : null;
    return { message };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  if (mail && result.message) await sendOrderMails(mail.mailer, [result.message]);
}

/**
 * «Annulla il salto»: la consegna torna in programma fino al suo giorno (anche un giorno chiuso: si
 * consegna lo stesso). Se manca poco, il suo ordine nasce subito.
 */
export async function undoSubscriptionSkip(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const input = parse(subscriptionDeliveryDateSchema, rawInput);
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenSubscriptionTx(tx, ctx, subscriptionId);
    if (!row) return null;
    assertScheduled(row, input.date, today);
    const skip = await tx.customerSubscriptionSkip.findFirst({
      where: {
        tenantId: ctx.tenantId,
        subscriptionId: row.id,
        date: partsToDate(input.date),
        undoneAt: null,
      },
      select: { id: true, reason: true },
    });
    if (!skip) throw new ConflictError('subscription_delivery_not_skipped');
    await tx.customerSubscriptionSkip.update({
      where: { id: skip.id, tenantId: ctx.tenantId },
      data: { undoneAt: new Date(), undoneById: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionSkipUndone,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(row.number),
        date: toIsoDate(input.date),
        reason: skip.reason,
      },
    });
    const orders = await createSubscriptionOrdersTx(tx, memberScope(ctx), row, today, mail);
    const restored = mail
      ? await restoredDeliveryMailTx(tx, ctx.tenantId, row, input.date, mail)
      : null;
    return { mails: [...(restored ? [restored] : []), ...orders.mails] };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

/**
 * «Termina l'abbonamento»: non nascono più ordini; quelli già nati restano. Un messaggio
 * facoltativo per chi ha il conto (con il link per chiederlo di nuovo).
 */
export async function endDeliverySubscription(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const input = parse(deliverySubscriptionEndSchema, rawInput);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenSubscriptionTx(tx, ctx, subscriptionId);
    if (!row) return null;
    const buyer = await subscriptionBuyerTx(tx, ctx.tenantId, row);
    if (!buyer && !input.customerNotified) {
      throw new ValidationError({ customerNotified: 'required' });
    }
    await tx.customerSubscription.update({
      where: { id: row.id, tenantId: ctx.tenantId },
      data: {
        status: 'ENDED',
        endedAt: new Date(),
        endReason: 'SHOP',
        endMessage: input.message,
      },
    });
    // M7-2: un cambio che aspettava la risposta non vale più.
    const changeWithdrawn = await withdrawPendingSubscriptionChangeTx(tx, ctx.tenantId, row.id);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionEnded,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(row.number),
        reason: 'SHOP',
        withMessage: input.message !== null,
        ...(buyer ? {} : { customerNotified: true }),
        ...(changeWithdrawn ? { changeWithdrawn } : {}),
      },
    });
    const ended = mail
      ? await endedSubscriptionMailTx(tx, ctx.tenantId, row, 'SHOP', input.message, mail)
      : null;
    return { mails: ended ? [ended] : [] };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

// -----------------------------------------------------------------------------
// La pausa (M7-2)
// -----------------------------------------------------------------------------

/**
 * «Metti in pausa»: dalla consegna del… (una consegna del calendario senza il suo ordine, da oggi)
 * fino alla consegna del… o finché non la si riprende; una pausa alla volta. In pausa non nascono
 * ordini; l'abbonamento resta attivo e la sua fine non si sposta (PROPOSTO). Chi ha il conto riceve
 * l'email; per un cliente del banco «Sì, ho avvisato il cliente».
 */
export async function pauseDeliverySubscription(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const input = parse(subscriptionPauseSchema, rawInput);
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenSubscriptionTx(tx, ctx, subscriptionId);
    if (!row) return null;
    if (await currentPauseTx(tx, ctx.tenantId, row.id, today)) {
      throw new ConflictError('subscription_pause_exists');
    }
    const state = await loadDeliveryStateTx(
      tx,
      ctx.tenantId,
      row.id,
      input.startDate,
      input.startDate,
    );
    const problem = subscriptionPauseProblem(input, {
      schedule: deliveryScheduleOf(row),
      today,
      actor: 'SHOP',
      orderedDates: state.orderedDates,
    });
    if (problem) throw new ValidationError({ [problem.field]: problem.code });
    const buyer = await subscriptionBuyerTx(tx, ctx.tenantId, row);
    if (!buyer && !input.customerNotified) {
      throw new ValidationError({ customerNotified: 'required' });
    }
    await tx.customerSubscriptionPause.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: row.id,
        startDate: partsToDate(input.startDate),
        resumeDate: input.resumeDate ? partsToDate(input.resumeDate) : null,
        createdByKind: 'SHOP',
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionPaused,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(row.number),
        from: toIsoDate(input.startDate),
        until: input.resumeDate ? toIsoDate(input.resumeDate) : null,
        by: 'SHOP',
        ...(buyer ? {} : { customerNotified: true }),
      },
    });
    const message = mail
      ? await pausedSubscriptionMailTx(tx, ctx.tenantId, row, input, mail)
      : null;
    return { message };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  if (mail && result.message) await sendOrderMails(mail.mailer, [result.message]);
}

/**
 * «Riprendi» (o, prima che cominci, «Annulla la pausa»): le consegne tornano da oggi; se manca poco,
 * il loro ordine nasce subito (come «Annulla il salto»). Anche una pausa messa da chi compra (la
 * fioreria decide; chi ha il conto riceve l'email).
 */
export async function resumeDeliverySubscription(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const input = parse(subscriptionNoticeSchema, rawInput);
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenSubscriptionTx(tx, ctx, subscriptionId);
    if (!row) return null;
    const pause = await currentPauseTx(tx, ctx.tenantId, row.id, today);
    if (!pause) throw new ConflictError('subscription_pause_none');
    const buyer = await subscriptionBuyerTx(tx, ctx.tenantId, row);
    if (!buyer && !input.customerNotified) {
      throw new ValidationError({ customerNotified: 'required' });
    }
    const resumeDate = pauseResumeDate(pause, 'SHOP', today);
    await tx.customerSubscriptionPause.update({
      where: { id: pause.id, tenantId: ctx.tenantId },
      data: {
        resumeDate: partsToDate(resumeDate),
        endedAt: new Date(),
        endedByKind: 'SHOP',
        endedById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionResumed,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(row.number),
        from: toIsoDate(resumeDate),
        cancelled: sameDate(resumeDate, pause.startDate),
        pausedBy: pause.createdByKind,
        by: 'SHOP',
        ...(buyer ? {} : { customerNotified: true }),
      },
    });
    const orders = await createSubscriptionOrdersTx(tx, memberScope(ctx), row, today, mail);
    const resumed = mail
      ? await resumedSubscriptionMailTx(tx, ctx.tenantId, row, resumeDate, mail)
      : null;
    return { mails: [...(resumed ? [resumed] : []), ...orders.mails] };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}
