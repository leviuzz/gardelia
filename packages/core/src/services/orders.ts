/**
 * Ordini [ORD-01] (ADR-054, docs/ORDERS_MARKETPLACE_PLAN.md §3).
 *
 *  - un ordine nasce da un preventivo ACCETTATO (blocco A1a) copiandone righe e snapshot: prezzi,
 *    distinta e immagine del ramo restano quelli concordati col cliente;
 *  - numero progressivo per tenant (PED-0001) nella stessa transazione della creazione;
 *  - indirizzo di consegna COPIATO nell'ordine (dalla rubrica del cliente o nuovo);
 *  - pagamenti registrati a mano (D-26), con storno al posto della cancellazione; il database
 *    verifica totali e stato del pagamento (CHECK);
 *  - ogni cambio di stato va nella cronologia (`OrderStatusEvent`) e nel registro di audit.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  EMPTY_PLACE,
  ORDER_LIMITS,
  ORDER_PAGE_SIZE,
  ORDER_STATUSES,
  acceptsOrderPayments,
  acceptsOrderPhoto,
  areOrderLinesEditable,
  canCancelOrder,
  canStepOrder,
  catalogQuoteLineSchema,
  counterConfirmationRecipient,
  customQuoteLineSchema,
  deliveryAddressSchema,
  diffFields,
  effectiveQuoteStatus,
  formatOrderNumber,
  formatSubscriptionNumber,
  formatQuoteNumber,
  formatServiceRequestNumber,
  formatTimeOfDay,
  freshCoordinates,
  isOrderAcceptance,
  isOrderEditable,
  isOrderHandedOver,
  isUuid,
  nextStoredPlace,
  orderBalanceMinor,
  orderCancelSchema,
  onlineOrderAcceptSchema,
  onlineOrderNeedsFreeDeliveryConfirmation,
  onlineOrderRejectSchema,
  onlineRejectReasonText,
  orderStepNotice,
  pendingOrderDeadline,
  checkboxField,
  orderConfirmationNoticeSchema,
  orderDiscountSchema,
  orderFulfillmentSchema,
  orderListFiltersSchema,
  orderPaymentSchema,
  orderPaymentStatus,
  orderRefundSchema,
  refundProblem,
  reversalProblem,
  orderStepsFrom,
  priceOrder,
  promoCodeDiscountMinor,
  quoteLineQuantitySchema,
  roundedDistanceKm,
  todayInTimeZone,
  toFieldErrors,
  worstAvailability,
  type AcquisitionSource,
  type Availability,
  type FulfillmentMode,
  type OrderFulfillmentInput,
  type OrderPaymentKind,
  type OrderPaymentStatus,
  type OrderChangeStatus,
  type OrderStatus,
  type OrderChangesFilter,
  type OrderMoneyFilter,
  type OrderWhenFilter,
  type PaymentMethod,
  type SaleUnit,
  type StoredPlace,
  type DiscountKind,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { orderPromoDto, type OrderPromoDto } from '../online-promo-codes';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { shopAcceptDaysTx } from '../delivery-calendar';
import { expirePendingOrderIfDueTx } from '../order-expiry';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import { readStoredImage } from '../media/stored-files';
import {
  buyerOrderMail,
  counterOrderConfirmationMail,
  paymentRecordedMailTx,
  sendOrderMails,
  type OrderMailDeps,
} from '../order-mail';
import { claimOnceNoticeTx } from '../order-message-internals';
import { markOrderFirstResponseTx } from '../order-response-internals';
import { lockRequestOfQuoteTx } from '../service-request-thread-internals';
import { memberScope } from '../scope';
import { requireEntitlement } from './billing';
import { consumeStockTx } from './inventory';
import { consumeReservationTx, releaseReservationTx } from './inventory-reservations';
import { orderStockRequest } from './order-inventory';
import {
  assertAcceptableWithoutChangesTx,
  capturePendingOrderTx,
  orderChangeDtoTx,
  settlePendingOrderEditTx,
  type OrderChangeDto,
} from './order-changes';
import {
  DECLINED_CHANGES_WHERE,
  WAITING_FOR_BUYER_WHERE,
  alreadySubmittedPaymentTx,
  assertCanHandlePendingOnlineTx,
  assertOrderEditableTx,
  awaitingShopWhere,
  insertOrderPaymentTx,
  paymentDayOf,
  staffCanAcceptTx,
} from './order-payment-internals';
import { activeOrderReservationId, syncOrderReservationTx } from './order-reservation';
import { loadShopPlace } from './care-internals';
import { ensureOrderPublicLinkTx, extendOrderPublicLinkTx } from './public-links';
import { lineImageSource } from '../public-links';
import {
  catalogLineDraft,
  configurationLineDraft,
  customLineDraft,
  lineRowData,
  recipeForDisplay,
  serviceForDisplay,
  type LineDraft,
  type LineServiceInfo,
} from './line-internals';
import {
  addDays,
  dateToParts,
  formatDateParts,
  lockQuote,
  nextTenantCounter,
  partsToDate,
  type DateParts,
} from './quote-internals';

// -----------------------------------------------------------------------------
// DTO
// -----------------------------------------------------------------------------

export interface OrderSummaryDto {
  readonly id: string;
  readonly number: number;
  readonly numberLabel: string;
  readonly status: OrderStatus;
  readonly fulfillmentMode: FulfillmentMode;
  /** "AAAA-MM-GG" nel calendario del tenant; null solo per i borradores. */
  readonly scheduledDate: string | null;
  /** "HH:MM" nel fuso del tenant; null = in giornata. */
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly customerId: string;
  readonly customerName: string;
  readonly recipientName: string | null;
  readonly totalMinor: number;
  readonly paidMinor: number;
  readonly paymentStatus: OrderPaymentStatus;
  readonly currency: string;
  readonly createdAt: Date;
  /** Fatto da chi compra dalla tienda en línea (segno «Online», M3). */
  readonly placedOnline: boolean;
  /** Messaggi di chi compra ancora da leggere (M3); 0 per gli ordini del banco. */
  readonly unreadMessages: number;
  /** Ordine online da accettare: fino a quando, poi si annulla da solo (M3). */
  readonly onlineDeadline: Date | null;
  /**
   * Cambi da confermare di un ordine online da accettare (M3-2): `ASKED` aspetta chi compra,
   * `DECLINED` è tornato dopo un «No, gracias»; null per gli altri ordini.
   */
  readonly changeStatus: OrderChangeStatus | null;
  /** M7-1: nato da un abbonamento di consegne (segno «Abbonamento»). */
  readonly fromSubscription: boolean;
}

export interface OrderRecipeLineSnapshot {
  readonly name: string;
  readonly variety: string | null;
  readonly quantity: number;
  readonly saleUnit: SaleUnit;
  readonly color?: string | null;
  /** Il fiore concordato all'inizio, se poi è stato sostituito (ADR-081). */
  readonly replaces?: { readonly name: string; readonly variety: string | null };
}

export interface OrderLineDto {
  readonly id: string;
  readonly kind: 'CATALOG_ITEM' | 'CUSTOM' | 'BUILDER';
  readonly catalogItemId: string | null;
  /** Dallo snapshot: per le righe BUILDER la disponibilità più critica fra i componenti. */
  readonly availability: Availability | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly lineTotalMinor: number;
  readonly saleUnit: SaleUnit | null;
  readonly recipe: readonly OrderRecipeLineSnapshot[] | null;
  /** Servizi (ADR-081): durata e raggio come concordati nella riga. */
  readonly service: LineServiceInfo | null;
  readonly bouquetConfigurationId: string | null;
  /**
   * Immagine del ramo dalla riga del preventivo: `photo` = foto vera caricata dalla fioreria
   * (ADR-052, ha la precedenza), `ai` = anteprima generata (ADR-035), `sketch` = il boceto che ha
   * visto chi compra disegnando il ramo nella vetrina (M9-1).
   */
  readonly image: {
    readonly source: 'photo' | 'ai' | 'sketch';
    readonly verified: boolean;
    readonly simulated: boolean;
  } | null;
  /** Il ramo l'ha disegnato chi compra (M9-1): il disegno non è fra quelli del Designer. */
  readonly designedByBuyer: boolean;
}

export interface OrderPaymentDto {
  readonly id: string;
  readonly kind: OrderPaymentKind;
  readonly method: PaymentMethod;
  readonly amountMinor: number;
  /** "AAAA-MM-GG". */
  readonly paidOn: string;
  readonly reference: string | null;
  readonly createdAt: Date;
  /** Un pagamento già stornato (o uno storno) non si storna più. */
  readonly reversed: boolean;
}

export interface OrderEventDto {
  readonly id: string;
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly note: string | null;
  readonly createdAt: Date;
}

export interface OrderDeliveryAddressDto {
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly neighborhood: string | null;
  readonly city: string;
  readonly region: string;
  readonly postalCode: string;
  readonly countryCode: string;
  /** Google Places (ADR-059): presente se l'indirizzo è stato scelto fra i suggerimenti. */
  readonly placeId: string | null;
}

/**
 * Servizi della riga oltre il loro raggio (ADR-081): distanza in linea retta fra la fioreria e
 * l'indirizzo del pedido. Null se non si può misurare (ritiro, posizioni mancanti o scadute) o se
 * tutti i servizi arrivano fin lì.
 */
export interface OrderServiceZoneDto {
  readonly distanceKm: number;
  readonly lines: readonly { readonly description: string; readonly radiusKm: number }[];
}

export interface OrderDetailDto extends OrderSummaryDto {
  readonly quote: { readonly id: string; readonly numberLabel: string } | null;
  /** M8-2: la bozza nata da «Ripeti l'ordine» ricorda l'ordine di prima. */
  readonly repeatedFrom: { readonly id: string; readonly numberLabel: string } | null;
  /** M7-1: l'ordine di una consegna di un abbonamento («Dall'abbonamento SUS-0012»). */
  readonly subscription: {
    readonly id: string;
    readonly numberLabel: string;
    /** Il giorno della consegna dell'abbonamento ("AAAA-MM-GG"). */
    readonly date: string;
  } | null;
  readonly serviceZone: OrderServiceZoneDto | null;
  readonly customer: {
    readonly id: string;
    readonly displayName: string;
    readonly phone: string | null;
    readonly email: string | null;
  };
  readonly customerAddressId: string | null;
  readonly deliveryAddress: OrderDeliveryAddressDto | null;
  readonly deliveryNotes: string | null;
  readonly recipientPhone: string | null;
  readonly cardMessage: string | null;
  readonly cardSignature: string | null;
  readonly cardAnonymous: boolean;
  readonly notes: string | null;
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  /** M8-1: il codice della promo usato nel negozio online (lo sconto lo decide il codice). */
  readonly promo: OrderPromoDto | null;
  readonly deliveryFeeMinor: number;
  readonly balanceMinor: number;
  readonly acquisitionSource: AcquisitionSource;
  /** Fatto da chi compra dalla tienda en línea (ADR-067). */
  readonly placedOnline: boolean;
  /** Commenti di chi compra per la fioreria. */
  readonly buyerNotes: string | null;
  readonly cancelReason: string | null;
  readonly statusChangedAt: Date;
  /**
   * «Avvisa il cliente dei cambi» (M3): ordine online accettato e non ancora chiuso, con chi l'ha
   * fatto che ha ancora il conto, e chi guarda lo può cambiare.
   */
  readonly canNotifyCustomer: boolean;
  readonly lines: readonly OrderLineDto[];
  readonly payments: readonly OrderPaymentDto[];
  readonly events: readonly OrderEventDto[];
  /** Passi che chi guarda può fare adesso (il servizio li riverifica). */
  readonly nextSteps: readonly OrderStatus[];
  /** Consegna e tarjeta modificabili da chi guarda. */
  readonly editable: boolean;
  /** Righe e sconto modificabili da chi guarda (fino a "en preparación"). */
  readonly linesEditable: boolean;
  /** Repartidor (solo a domicilio). */
  readonly assignee: { readonly membershipId: string; readonly name: string } | null;
  /** Prova di consegna (ADR-058): chi ha ricevuto e foto del ramo finito. */
  readonly handover: {
    readonly receivedBy: string | null;
    readonly photo: { readonly id: string; readonly createdAt: Date } | null;
    /** Chi guarda può caricare la foto (da "pronto" in poi). */
    readonly canAddPhoto: boolean;
    /** Chi guarda può indicare chi ha ricevuto (dopo consegna o ritiro). */
    readonly canSetReceiver: boolean;
  };
  readonly canCancel: boolean;
  /**
   * Ordine online "Por aceptar" che chi guarda può accettare (o rifiutare: `canCancel`). Con dei
   * cambi da far confermare no (M3-2): `canAskChange`.
   */
  readonly canAccept: boolean;
  /** I cambi di un ordine online da accettare (M3-2); null senza cambi. */
  readonly change: OrderChangeDto | null;
  /** «Chiedi conferma al cliente»: ci sono cambi e non si aspetta già la risposta. */
  readonly canAskChange: boolean;
  /** «Proponi un'altra data»: ordine online da accettare di un conto che c'è ancora. */
  readonly canProposeDate: boolean;
  /** Borrador che chi guarda può scartare. */
  readonly canDiscard: boolean;
  readonly canRecordPayments: boolean;
  /** M3-3: quanto è stato rimborsato (somma dei rimborsi, positiva). */
  readonly refundedMinor: number;
  /** M3-3: «Registra rimborso» su un ordine annullato con qualcosa di pagato. */
  readonly canRefund: boolean;
}

type OrderWithCustomer = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const orderInclude = {
  customer: { select: { id: true, displayName: true, phone: true, email: true } },
  // M3-2: lo stato dei cambi e le date che spostano la scadenza.
  changeRequest: { select: { status: true, askedAt: true, answeredAt: true } },
} satisfies Prisma.OrderInclude;

function dateString(date: Date): string {
  return formatDateParts(dateToParts(date)) ?? '';
}

/** Il fuso e i giorni per accettare della fioreria (M4-1): servono alla scadenza mostrata. */
interface ShopClock {
  readonly timeZone: string;
  readonly acceptDays: number;
}

function toSummary(
  order: OrderWithCustomer,
  clock: ShopClock,
  unreadMessages = 0,
): OrderSummaryDto {
  const pending = order.placedOnline && order.status === 'PENDING_ACCEPTANCE';
  return {
    id: order.id,
    number: order.number,
    numberLabel: formatOrderNumber(order.number),
    status: order.status,
    fulfillmentMode: order.fulfillmentMode,
    scheduledDate: order.scheduledDate ? dateString(order.scheduledDate) : null,
    windowStart:
      order.windowStartMinutes === null ? null : formatTimeOfDay(order.windowStartMinutes),
    windowEnd: order.windowEndMinutes === null ? null : formatTimeOfDay(order.windowEndMinutes),
    customerId: order.customer.id,
    customerName: order.customer.displayName,
    recipientName: order.recipientName,
    totalMinor: order.totalMinor,
    paidMinor: order.paidMinor,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    createdAt: order.createdAt,
    placedOnline: order.placedOnline,
    unreadMessages,
    onlineDeadline: pending
      ? pendingOrderDeadline(
          {
            createdAt: order.createdAt,
            scheduledDate: order.scheduledDate ? dateToParts(order.scheduledDate) : null,
            changeAskedAt: order.changeRequest?.askedAt ?? null,
            changeAnsweredAt: order.changeRequest?.answeredAt ?? null,
          },
          clock.timeZone,
          // M4: i giorni copiati sull'ordine all'invio, se no quelli della fioreria.
          order.acceptDays ?? clock.acceptDays,
        )
      : null,
    changeStatus:
      pending && order.changeRequest ? (order.changeRequest.status as OrderChangeStatus) : null,
    fromSubscription: order.subscriptionId !== null,
  };
}

/** Quanti messaggi di chi compra restano da leggere, per ordine (solo quelli con almeno uno). */
async function unreadByOrderTx(
  tx: TransactionClient,
  tenantId: string,
  orderIds: readonly string[],
): Promise<Map<string, number>> {
  if (orderIds.length === 0) return new Map();
  const rows = await tx.orderMessage.groupBy({
    by: ['orderId'],
    where: { tenantId, orderId: { in: [...orderIds] }, authorKind: 'BUYER', readByShopAt: null },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.orderId, row._count._all]));
}

interface LineSnapshot {
  readonly item?: { readonly saleUnit: SaleUnit; readonly availability?: Availability };
  readonly recipe?: readonly OrderRecipeLineSnapshot[];
  readonly components?: readonly { readonly availability: Availability }[];
  /** Righe del Diseñador: `STOREFRONT` se il ramo l'ha disegnato chi compra (M9-1). */
  readonly builder?: { readonly origin?: string };
}

function readSnapshot(value: Prisma.JsonValue | null): LineSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as unknown as LineSnapshot;
}

// -----------------------------------------------------------------------------
// Lettura
// -----------------------------------------------------------------------------

export interface OrderListResult {
  readonly items: readonly OrderSummaryDto[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly when: OrderWhenFilter;
  readonly canWrite: boolean;
  /**
   * Ordini online da accettare che aspettano la fioreria («Por aceptar», con qualsiasi filtro, per
   * l'avviso in cima): la stessa regola del numero del menu, senza quelli in attesa del cliente.
   */
  readonly pendingCount: number;
  /** Ordini con messaggi di chi compra da leggere (filtro «Con messaggi da leggere», M3). */
  readonly unreadOrdersCount: number;
  readonly messagesFilter: boolean;
  /** Ordini online tornati dopo un «No, gracias» ai cambi (filtro «No ai cambi», M3-2). */
  readonly declinedChangesCount: number;
  /** Ordini online che aspettano la conferma di chi compra (filtro «In attesa del cliente», M3-2). */
  readonly askedChangesCount: number;
  readonly changesFilter: OrderChangesFilter | null;
  /**
   * M3-3, solo per chi gestisce i soldi (0 per gli altri): prove di pagamento da controllare e
   * contanti da confermare (gli stessi numeri di «Da gestire»), e il filtro attivo.
   */
  readonly pendingProofsCount: number;
  readonly pendingCashCount: number;
  readonly moneyFilter: OrderMoneyFilter | null;
  /** M7-1: filtro «Abbonamento» acceso (solo gli ordini nati da un abbonamento). */
  readonly subscriptionFilter: boolean;
}

/** M3-3: ordini con una prova di pagamento o dei contanti da decidere. */
function moneyWhere(filter: OrderMoneyFilter | null): Prisma.OrderWhereInput {
  switch (filter) {
    case 'proofs':
      return { paymentProofs: { some: { status: 'PENDING' } } };
    case 'cash':
      return { cashCollections: { some: { status: 'PENDING' } } };
    case null:
      return {};
  }
}

/** I filtri dei cambi (M3-2): tornati dopo un «No, gracias» o in attesa del cliente. */
function changesWhere(filter: OrderChangesFilter | null): Prisma.OrderWhereInput {
  switch (filter) {
    case 'declined':
      return DECLINED_CHANGES_WHERE;
    case 'asked':
      return WAITING_FOR_BUYER_WHERE;
    case null:
      return {};
  }
}

function whenWhere(when: OrderWhenFilter, today: DateParts): Prisma.OrderWhereInput {
  const day = (offset: number) => partsToDate(addDays(today, offset));
  switch (when) {
    case 'today':
      return { scheduledDate: day(0) };
    case 'tomorrow':
      return { scheduledDate: day(1) };
    case 'week':
      return { scheduledDate: { gte: day(0), lte: day(6) } };
    case 'upcoming':
      return { scheduledDate: { gte: day(0) } };
    case 'past':
      return { scheduledDate: { lt: day(0) } };
    case 'all':
      // Borradores (anche scartati) senza data: non sono ancora ordini.
      return { scheduledDate: { not: null } };
    case 'drafts':
      return { status: 'DRAFT' };
    case 'pending':
      // Quelli che aspettano la fioreria: come il numero del menu e «Da gestire» (M3-2).
      return awaitingShopWhere();
  }
}

export async function listOrders(
  ctx: TenantContext,
  rawFilters: unknown,
): Promise<OrderListResult> {
  requirePermission(ctx, 'orders:read');
  const filters = orderListFiltersSchema.parse(rawFilters ?? {});
  const numberMatch = /^(?:ped-?)?0*(\d{1,9})$/i.exec(filters.q);
  const today = todayInTimeZone(ctx.timezone);
  const where: Prisma.OrderWhereInput = {
    tenantId: ctx.tenantId,
    AND: [
      whenWhere(filters.when, today),
      filters.status ? { status: filters.status } : {},
      filters.unpaid
        ? { paymentStatus: { in: ['UNPAID', 'PARTIAL'] }, status: { not: 'CANCELLED' } }
        : {},
      filters.messages ? { messages: { some: { authorKind: 'BUYER', readByShopAt: null } } } : {},
      changesWhere(filters.changes),
      moneyWhere(filters.money),
      filters.subscription ? { subscriptionId: { not: null } } : {},
      filters.q
        ? {
            OR: [
              { customer: { displayName: { contains: filters.q, mode: 'insensitive' } } },
              { recipientName: { contains: filters.q, mode: 'insensitive' } },
              ...(numberMatch ? [{ number: Number(numberMatch[1]) }] : []),
            ],
          }
        : {},
    ],
  };
  // Borradores: i più recenti prima. Dal passato si guarda all'indietro; altrimenti i più vicini
  // prima, per fascia.
  const backwards = filters.when === 'past' || filters.when === 'all';
  const orderBy: Prisma.OrderOrderByWithRelationInput[] =
    filters.when === 'drafts'
      ? [{ number: 'desc' }]
      : backwards
        ? [{ scheduledDate: 'desc' }, { number: 'desc' }]
        : [
            { scheduledDate: 'asc' },
            { windowStartMinutes: { sort: 'asc', nulls: 'last' } },
            { number: 'asc' },
          ];
  return withTenantContext(getDb(), ctx, async (tx) => {
    const [total, pendingCount, unreadOrdersCount, declinedChangesCount, askedChangesCount] =
      await Promise.all([
        tx.order.count({ where }),
        tx.order.count({ where: { tenantId: ctx.tenantId, ...awaitingShopWhere() } }),
        tx.order.count({
          where: {
            tenantId: ctx.tenantId,
            messages: { some: { authorKind: 'BUYER', readByShopAt: null } },
          },
        }),
        tx.order.count({ where: { tenantId: ctx.tenantId, ...DECLINED_CHANGES_WHERE } }),
        tx.order.count({ where: { tenantId: ctx.tenantId, ...WAITING_FOR_BUYER_WHERE } }),
      ]);
    // Le prove e i contanti in attesa, contati come «Da gestire» (non gli ordini che li hanno).
    const [pendingProofsCount, pendingCashCount] = hasPermission(ctx, 'orders:payments')
      ? await Promise.all([
          tx.orderPaymentProof.count({ where: { tenantId: ctx.tenantId, status: 'PENDING' } }),
          tx.orderCashCollection.count({ where: { tenantId: ctx.tenantId, status: 'PENDING' } }),
        ])
      : [0, 0];
    const pageCount = Math.max(1, Math.ceil(total / ORDER_PAGE_SIZE));
    const page = Math.min(filters.page, pageCount);
    const orders = await tx.order.findMany({
      where,
      include: orderInclude,
      orderBy,
      skip: (page - 1) * ORDER_PAGE_SIZE,
      take: ORDER_PAGE_SIZE,
    });
    const unread = await unreadByOrderTx(
      tx,
      ctx.tenantId,
      orders.filter((order) => order.placedOnline).map((order) => order.id),
    );
    const clock = { timeZone: ctx.timezone, acceptDays: await shopAcceptDaysTx(tx, ctx.tenantId) };
    return {
      items: orders.map((order) => toSummary(order, clock, unread.get(order.id) ?? 0)),
      total,
      page,
      pageCount,
      when: filters.when,
      canWrite: hasPermission(ctx, 'orders:write'),
      pendingCount,
      unreadOrdersCount,
      messagesFilter: filters.messages,
      declinedChangesCount,
      askedChangesCount,
      changesFilter: filters.changes,
      pendingProofsCount,
      pendingCashCount,
      moneyFilter: filters.money,
      subscriptionFilter: filters.subscription,
    };
  });
}

/**
 * Ultimi ordini di un cliente per la sua scheda (borradores compresi, scartati esclusi), i più
 * recenti prima.
 */
export async function listCustomerOrders(
  ctx: TenantContext,
  customerId: string,
): Promise<readonly OrderSummaryDto[]> {
  requirePermission(ctx, 'orders:read');
  if (!isUuid(customerId)) return [];
  return withTenantContext(getDb(), ctx, async (tx) => {
    const orders = await tx.order.findMany({
      where: {
        tenantId: ctx.tenantId,
        customerId,
        OR: [{ status: 'DRAFT' }, { scheduledDate: { not: null } }],
      },
      include: orderInclude,
      orderBy: { number: 'desc' },
      take: 50,
    });
    const clock = { timeZone: ctx.timezone, acceptDays: await shopAcceptDaysTx(tx, ctx.tenantId) };
    return orders.map((order) => toSummary(order, clock));
  });
}

/**
 * Passi del banco che il ruolo di chi guarda può fare (`orders:fulfill`). Accettare un ordine online
 * non è un passo: ha il suo pulsante e la sua email (`acceptOnlineOrder`).
 */
export function allowedOrderSteps(
  ctx: TenantContext,
  status: OrderStatus,
  mode: FulfillmentMode,
): OrderStatus[] {
  if (!hasPermission(ctx, 'orders:fulfill')) return [];
  return orderStepsFrom(status, mode).filter((to) => !isOrderAcceptance(status, to));
}

/** Stati di un ordine online accettato e non ancora consegnato: lì un cambio va detto a chi compra. */
const NOTIFIABLE_STATUSES: readonly OrderStatus[] = [
  'CONFIRMED',
  'IN_PREPARATION',
  'READY',
  'OUT_FOR_DELIVERY',
];

/** «Avvisa il cliente dei cambi» vale per un ordine online accettato, non chiuso, di un conto attivo. */
function customerCanBeNotified(order: {
  readonly placedOnline: boolean;
  readonly buyerUserId: string | null;
  readonly status: OrderStatus;
}): boolean {
  return (
    order.placedOnline && order.buyerUserId !== null && NOTIFIABLE_STATUSES.includes(order.status)
  );
}

export async function getOrder(ctx: TenantContext, orderId: string): Promise<OrderDetailDto> {
  requirePermission(ctx, 'orders:read');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await tx.order.findFirst({
      where: { id: orderId, tenantId: ctx.tenantId },
      include: {
        ...orderInclude,
        quote: { select: { id: true, number: true } },
        repeatedFrom: { select: { id: true, number: true } },
        subscription: { select: { id: true, number: true, kind: true } },
        assignedTo: { select: { id: true, user: { select: { name: true } } } },
        photos: {
          where: { status: 'ACTIVE' },
          select: { id: true, createdAt: true },
          take: 1,
        },
      },
    });
    if (!order) return null;
    // In fila: una transazione usa una sola connessione (ADR-053).
    const lines = await tx.orderLine.findMany({
      where: { tenantId: ctx.tenantId, orderId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: {
        previewJob: { select: { status: true, provider: true, output: true, outputKey: true } },
        bouquetPhoto: { select: { id: true } },
      },
    });
    const payments = await tx.orderPayment.findMany({
      where: { tenantId: ctx.tenantId, orderId },
      orderBy: [{ createdAt: 'asc' }],
      include: { reversal: { select: { id: true } } },
    });
    const events = await tx.orderStatusEvent.findMany({
      where: { tenantId: ctx.tenantId, orderId },
      orderBy: [{ createdAt: 'asc' }],
    });
    // Servizi con un raggio (ADR-081): la posizione della fioreria solo se serve.
    const withRadius = lines.filter(
      (line) => serviceForDisplay(readSnapshot(line.snapshot)?.item)?.radiusKm,
    );
    const shop =
      withRadius.length > 0 && order.fulfillmentMode === 'DELIVERY'
        ? await loadShopPlace(tx, ctx.tenantId)
        : null;
    // I messaggi di chi compra da leggere (M3): il segno in cima alla pagina dell'ordine.
    const unread = order.placedOnline
      ? ((await unreadByOrderTx(tx, ctx.tenantId, [order.id])).get(order.id) ?? 0)
      : 0;
    // I cambi da far confermare di un ordine online da accettare (M3-2).
    const pendingOnline = order.placedOnline && order.status === 'PENDING_ACCEPTANCE';
    const change = pendingOnline ? await orderChangeDtoTx(tx, ctx.tenantId, order) : null;
    // M3-3: lo staff gestisce un ordine online da accettare se la fioreria lo permette.
    const staffHandles =
      pendingOnline &&
      !hasPermission(ctx, 'orders:write') &&
      hasPermission(ctx, 'orders:accept') &&
      (await staffCanAcceptTx(tx, ctx.tenantId));
    // M4-1: i giorni per accettare della fioreria, per la scadenza mostrata.
    const acceptDays = pendingOnline ? await shopAcceptDaysTx(tx, ctx.tenantId) : 0;
    return {
      order,
      lines,
      payments,
      events,
      shopOrigin: shop?.origin ?? null,
      unread,
      change,
      staffHandles,
      acceptDays,
    };
  });
  if (!result) return notFound(ctx, 'Order', orderId);
  const { order, lines, payments, events, shopOrigin, unread, change, staffHandles, acceptDays } =
    result;
  const site = shopOrigin
    ? freshCoordinates(
        {
          latitude: order.deliveryLatitude,
          longitude: order.deliveryLongitude,
          coordinatesAt: order.deliveryCoordinatesAt,
        },
        new Date(),
      )
    : null;
  const distanceKm = shopOrigin && site ? roundedDistanceKm(shopOrigin, site) : null;
  const beyond =
    distanceKm === null
      ? []
      : lines.flatMap((line) => {
          const radiusKm = serviceForDisplay(readSnapshot(line.snapshot)?.item)?.radiusKm ?? null;
          return radiusKm !== null && distanceKm > radiusKm
            ? [{ description: line.description, radiusKm }]
            : [];
        });
  const serviceZone =
    distanceKm !== null && beyond.length > 0 ? { distanceKm, lines: beyond } : null;
  const canWrite = hasPermission(ctx, 'orders:write');
  // M3-3: chi può accettare, rifiutare, chiedere conferma e cambiare l'ordine (proprietario e
  // gerente sempre; lo staff solo su un ordine online da accettare, con l'impostazione).
  const canEdit = canWrite || staffHandles;
  // M3-2: con dei cambi «Accetta l'ordine» lascia il posto a «Chiedi conferma» (e mentre si aspetta
  // la risposta non c'è niente da accettare), se chi compra può ancora rispondere.
  const buyerCanAnswer = order.placedOnline && order.buyerUserId !== null;
  const needsConfirmation =
    buyerCanAnswer && change !== null && (change.status === 'ASKED' || change.hasChanges);
  const delivery: OrderDeliveryAddressDto | null =
    order.fulfillmentMode === 'DELIVERY' &&
    order.deliveryAddressLine1 &&
    order.deliveryCity &&
    order.deliveryRegion &&
    order.deliveryPostalCode &&
    order.deliveryCountryCode
      ? {
          addressLine1: order.deliveryAddressLine1,
          addressLine2: order.deliveryAddressLine2,
          neighborhood: order.deliveryNeighborhood,
          city: order.deliveryCity,
          region: order.deliveryRegion,
          postalCode: order.deliveryPostalCode,
          countryCode: order.deliveryCountryCode,
          placeId: order.deliveryPlaceId,
        }
      : null;
  return {
    ...toSummary(order, { timeZone: ctx.timezone, acceptDays }, unread),
    quote: order.quote
      ? { id: order.quote.id, numberLabel: formatQuoteNumber(order.quote.number) }
      : null,
    repeatedFrom: order.repeatedFrom
      ? { id: order.repeatedFrom.id, numberLabel: formatOrderNumber(order.repeatedFrom.number) }
      : null,
    subscription:
      order.subscription && order.subscription.kind === 'DELIVERY' && order.subscriptionDate
        ? {
            id: order.subscription.id,
            numberLabel: formatSubscriptionNumber(order.subscription.number),
            date: dateString(order.subscriptionDate),
          }
        : null,
    serviceZone,
    customer: order.customer,
    customerAddressId: order.customerAddressId,
    deliveryAddress: delivery,
    deliveryNotes: order.deliveryNotes,
    recipientPhone: order.recipientPhone,
    cardMessage: order.cardMessage,
    cardSignature: order.cardSignature,
    cardAnonymous: order.cardAnonymous,
    notes: order.notes,
    subtotalMinor: order.subtotalMinor,
    discountMinor: order.discountMinor,
    promo: orderPromoDto(order),
    deliveryFeeMinor: order.deliveryFeeMinor,
    balanceMinor:
      order.status === 'CANCELLED' ? 0 : orderBalanceMinor(order.paidMinor, order.totalMinor),
    acquisitionSource: order.acquisitionSource,
    placedOnline: order.placedOnline,
    buyerNotes: order.buyerNotes,
    cancelReason: order.cancelReason,
    statusChangedAt: order.statusChangedAt,
    canNotifyCustomer: canWrite && customerCanBeNotified(order),
    lines: lines.map((line) => {
      const snapshot = readSnapshot(line.snapshot);
      return {
        id: line.id,
        kind: line.kind,
        catalogItemId: line.catalogItemId,
        availability:
          snapshot?.item?.availability ??
          worstAvailability((snapshot?.components ?? []).map((part) => part.availability)),
        description: line.description,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        lineTotalMinor: line.lineTotalMinor,
        saleUnit: snapshot?.item?.saleUnit ?? null,
        recipe: recipeForDisplay(snapshot?.recipe),
        service: serviceForDisplay(snapshot?.item),
        bouquetConfigurationId: line.bouquetConfigurationId,
        // La foto vera del ramo (ADR-052) ha la precedenza sull'anteprima AI; poi il boceto
        // salvato del ramo disegnato da chi compra (M9-1).
        image: line.bouquetPhoto
          ? { source: 'photo' as const, verified: false, simulated: false }
          : line.previewJob?.status === 'SUCCEEDED' && line.previewJob.outputKey
            ? {
                source: 'ai' as const,
                verified:
                  (line.previewJob.output as { verified?: unknown } | null)?.verified === true,
                simulated: line.previewJob.provider === 'simulated',
              }
            : line.sketchKey
              ? { source: 'sketch' as const, verified: false, simulated: false }
              : null,
        designedByBuyer:
          line.bouquetConfigurationId !== null && snapshot?.builder?.origin === 'STOREFRONT',
      };
    }),
    payments: payments.map((payment) => ({
      id: payment.id,
      kind: payment.kind,
      method: payment.method,
      amountMinor: payment.amountMinor,
      paidOn: dateString(payment.paidOn),
      reference: payment.reference,
      createdAt: payment.createdAt,
      // Uno storno, un rimborso o un pagamento già stornato non si stornano (M3-3).
      reversed:
        payment.kind === 'REVERSAL' || payment.kind === 'REFUND' || payment.reversal !== null,
    })),
    events: events.map((event) => ({
      id: event.id,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      note: event.note,
      createdAt: event.createdAt,
    })),
    nextSteps: allowedOrderSteps(ctx, order.status, order.fulfillmentMode),
    editable: canEdit && isOrderEditable(order.status),
    linesEditable: canEdit && areOrderLinesEditable(order.status),
    assignee: order.assignedTo
      ? { membershipId: order.assignedTo.id, name: order.assignedTo.user.name }
      : null,
    handover: {
      receivedBy: order.handoverName,
      photo: order.photos[0] ?? null,
      canAddPhoto: hasPermission(ctx, 'orders:fulfill') && acceptsOrderPhoto(order.status),
      canSetReceiver: hasPermission(ctx, 'orders:fulfill') && isOrderHandedOver(order.status),
    },
    canCancel: canEdit && canCancelOrder(order.status),
    canAccept: canEdit && order.status === 'PENDING_ACCEPTANCE' && !needsConfirmation,
    change,
    canAskChange:
      canEdit &&
      order.status === 'PENDING_ACCEPTANCE' &&
      buyerCanAnswer &&
      change !== null &&
      change.hasChanges &&
      change.status !== 'ASKED',
    canProposeDate: canEdit && order.status === 'PENDING_ACCEPTANCE' && buyerCanAnswer,
    canDiscard: canWrite && order.status === 'DRAFT',
    canRecordPayments: hasPermission(ctx, 'orders:payments') && acceptsOrderPayments(order.status),
    refundedMinor: payments
      .filter((payment) => payment.kind === 'REFUND')
      .reduce((total, payment) => total - payment.amountMinor, 0),
    canRefund:
      hasPermission(ctx, 'orders:payments') && order.status === 'CANCELLED' && order.paidMinor > 0,
  };
}

/** L'ordine nato da un preventivo, se c'è (per il collegamento dalla pagina del preventivo). */
export async function getQuoteOrder(
  ctx: TenantContext,
  quoteId: string,
): Promise<{ id: string; numberLabel: string } | null> {
  requirePermission(ctx, 'orders:read');
  if (!isUuid(quoteId)) return null;
  const order = await withTenantContext(getDb(), ctx, (tx) =>
    tx.order.findFirst({
      where: { tenantId: ctx.tenantId, quoteId },
      select: { id: true, number: true },
    }),
  );
  return order ? { id: order.id, numberLabel: formatOrderNumber(order.number) } : null;
}

// -----------------------------------------------------------------------------
// Dati di consegna (creazione e modifica)
// -----------------------------------------------------------------------------

interface ResolvedFulfillment {
  readonly data: {
    fulfillmentMode: FulfillmentMode;
    scheduledDate: Date;
    windowStartMinutes: number | null;
    windowEndMinutes: number | null;
    customerAddressId: string | null;
    deliveryAddressLine1: string | null;
    deliveryAddressLine2: string | null;
    deliveryNeighborhood: string | null;
    deliveryCity: string | null;
    deliveryRegion: string | null;
    deliveryPostalCode: string | null;
    deliveryCountryCode: string | null;
    deliveryPlaceId: string | null;
    deliveryLatitude: number | null;
    deliveryLongitude: number | null;
    deliveryCoordinatesAt: Date | null;
    deliveryNotes: string | null;
    recipientName: string | null;
    recipientPhone: string | null;
    cardMessage: string | null;
    cardSignature: string | null;
    cardAnonymous: boolean;
    notes: string | null;
  };
  readonly deliveryFeeMinor: number;
}

function parseFulfillment(ctx: TenantContext, rawInput: unknown): OrderFulfillmentInput {
  const parsed = orderFulfillmentSchema(ctx.country, ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return parsed.data;
}

/**
 * Trasforma i dati del form in colonne dell'ordine, dentro la transazione: l'indirizzo scelto
 * dalla rubrica deve essere del cliente dell'ordine; un indirizzo nuovo segue le regole della
 * rubrica. `keepDate` consente di lasciare una data già passata a un ordine esistente.
 */
async function resolveFulfillment(
  tx: TransactionClient,
  ctx: TenantContext,
  customerId: string,
  input: OrderFulfillmentInput,
  rawInput: unknown,
  keepDate: Date | null,
  /** Luogo di Google Places già sull'ordine (modifica), per non allungare la cache. */
  existingPlace: StoredPlace | null = null,
): Promise<ResolvedFulfillment> {
  const today = todayInTimeZone(ctx.timezone);
  const scheduled = partsToDate(input.scheduledDate);
  const unchanged = keepDate !== null && keepDate.getTime() === scheduled.getTime();
  if (
    !unchanged &&
    (scheduled < partsToDate(today) ||
      scheduled > partsToDate(addDays(today, ORDER_LIMITS.scheduleDaysMax)))
  ) {
    throw new ValidationError({ scheduledDate: 'out_of_range' });
  }

  let address: Omit<OrderDeliveryAddressDto, 'countryCode' | 'placeId'> | null = null;
  let customerAddressId: string | null = null;
  // Google Places (ADR-059): place ID e coordinate (cache di 30 giorni) dell'indirizzo di consegna.
  let place: StoredPlace = EMPTY_PLACE;
  let recipientName = input.recipientName;
  let recipientPhone = input.recipientPhone;
  let deliveryNotes = input.deliveryNotes;
  if (input.fulfillmentMode === 'DELIVERY') {
    if (input.customerAddressId) {
      const saved = await tx.customerAddress.findFirst({
        where: {
          id: input.customerAddressId,
          tenantId: ctx.tenantId,
          customerId,
          status: 'ACTIVE',
        },
      });
      if (!saved) throw new ValidationError({ customerAddressId: 'invalid_option' });
      customerAddressId = saved.id;
      address = saved;
      place = {
        placeId: saved.placeId,
        latitude: saved.latitude,
        longitude: saved.longitude,
        coordinatesAt: saved.coordinatesAt,
      };
      // Dalla rubrica si prendono destinatario e referencias, se il form non li indica.
      recipientName ??= saved.recipientName;
      recipientPhone ??= saved.recipientPhone;
      deliveryNotes ??= saved.deliveryNotes;
    } else {
      const parsed = deliveryAddressSchema(ctx.country).safeParse(rawInput);
      if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
      address = parsed.data;
      place = nextStoredPlace(
        rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {},
        existingPlace,
        new Date(),
      );
    }
  }

  return {
    deliveryFeeMinor: input.fulfillmentMode === 'DELIVERY' ? input.deliveryFee : 0,
    data: {
      fulfillmentMode: input.fulfillmentMode,
      scheduledDate: scheduled,
      windowStartMinutes: input.windowStart,
      windowEndMinutes: input.windowEnd,
      customerAddressId,
      deliveryAddressLine1: address?.addressLine1 ?? null,
      deliveryAddressLine2: address?.addressLine2 ?? null,
      deliveryNeighborhood: address?.neighborhood ?? null,
      deliveryCity: address?.city ?? null,
      deliveryRegion: address?.region ?? null,
      deliveryPostalCode: address?.postalCode ?? null,
      deliveryCountryCode: address ? ctx.country : null,
      deliveryPlaceId: place.placeId,
      deliveryLatitude: place.latitude,
      deliveryLongitude: place.longitude,
      deliveryCoordinatesAt: place.coordinatesAt,
      deliveryNotes: input.fulfillmentMode === 'DELIVERY' ? deliveryNotes : null,
      recipientName,
      recipientPhone,
      cardMessage: input.cardMessage,
      cardSignature: input.cardAnonymous ? null : input.cardSignature,
      cardAnonymous: input.cardAnonymous,
      notes: input.notes,
    },
  };
}

async function lockOrder(tx: TransactionClient, ctx: TenantContext, orderId: string) {
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId}::uuid AND "tenantId" = ${ctx.tenantId}::uuid FOR UPDATE`;
  return tx.order.findFirst({ where: { id: orderId, tenantId: ctx.tenantId } });
}

/** "Enviar la confirmación" spuntata nel form di conferma (ADR-072); assente = no. */
function confirmationRequested(rawInput: unknown): boolean {
  return orderConfirmationNoticeSchema.safeParse(rawInput).data?.notifyCustomer === true;
}

/**
 * A chi va la conferma per email di un ordine del banco (ADR-072), o null: la casella, la fioreria
 * LIVE (ADR-016) e l'email del cliente. Si legge prima dell'audit, che ricorda se è partita.
 */
async function confirmationRecipientTx(
  tx: TransactionClient,
  ctx: TenantContext,
  order: { readonly customerId: string; readonly placedOnline: boolean },
  requested: boolean,
): Promise<{ readonly email: string; readonly name: string } | null> {
  if (!requested || ctx.mode !== 'LIVE') return null;
  const customer = await tx.customer.findFirst({
    where: { id: order.customerId, tenantId: ctx.tenantId },
    select: { email: true, displayName: true },
  });
  const email = counterConfirmationRecipient({
    requested,
    tenantMode: ctx.mode,
    placedOnline: order.placedOnline,
    customerEmail: customer?.email ?? null,
  });
  return email && customer ? { email, name: customer.displayName } : null;
}

/** L'email di conferma con il link per seguire l'ordine (quello attivo o uno nuovo). */
async function confirmationMailTx(
  tx: TransactionClient,
  ctx: TenantContext,
  order: { readonly id: string; readonly number: number },
  recipient: { readonly email: string; readonly name: string },
  mail: OrderMailDeps,
): Promise<EmailMessage> {
  const linkId = await ensureOrderPublicLinkTx(tx, ctx, order);
  return counterOrderConfirmationMail(
    tx,
    ctx.tenantId,
    order.id,
    { to: recipient.email, name: recipient.name, linkId },
    mail,
  );
}

// -----------------------------------------------------------------------------
// Scrittura
// -----------------------------------------------------------------------------

/**
 * "Convertir en pedido": un preventivo ACCETTATO diventa un ordine confermato. Con "Enviar la
 * confirmación" il cliente riceve l'email con il link per seguirlo (`mail`, facoltativo nei test).
 */
export async function createOrderFromQuote(
  ctx: TenantContext,
  quoteId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<{ id: string; number: number; customerNotified: boolean }> {
  requirePermission(ctx, 'orders:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const input = parseFulfillment(ctx, rawInput);
  const requested = confirmationRequested(rawInput);

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    // M5-2: il preventivo di una richiesta blocca prima la richiesta (l'ordine dei lock).
    const request = await lockRequestOfQuoteTx(tx, ctx.tenantId, quoteId);
    const quote = await lockQuote(tx, ctx, quoteId);
    if (!quote) return null;
    const status = effectiveQuoteStatus(
      quote.status,
      dateToParts(quote.validUntil),
      todayInTimeZone(ctx.timezone),
    );
    if (status !== 'ACCEPTED') throw new ConflictError('quote_not_accepted');
    // M7-1: un preventivo che si ripete ogni settimana diventa un abbonamento, non un ordine.
    const weekly = await tx.quoteWeeklyPlan.findUnique({
      where: { tenantId_quoteId: { tenantId: ctx.tenantId, quoteId } },
      select: { quoteId: true },
    });
    if (weekly) throw new ConflictError('quote_is_weekly');
    // L'ordine di una richiesta segue chi l'ha fatta nel suo conto, come un ordine online già
    // accettato (pagina, messaggi, prova di pagamento, avvisi). Senza conto, un ordine del banco.
    const buyerUserId = request?.buyerUserId ?? null;
    const existing = await tx.order.findFirst({
      where: { tenantId: ctx.tenantId, quoteId },
      select: { id: true },
    });
    if (existing) throw new ConflictError('quote_already_ordered');

    const fulfillment = await resolveFulfillment(tx, ctx, quote.customerId, input, rawInput, null);
    const totals = priceOrder({
      subtotalMinor: quote.subtotalMinor,
      discountMinor: quote.discountMinor,
      deliveryFeeMinor: fulfillment.deliveryFeeMinor,
    });
    if (!totals.ok) throw new ValidationError({ deliveryFee: totals.error });

    const lines = await tx.quoteLine.findMany({
      where: { tenantId: ctx.tenantId, quoteId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (lines.length === 0) throw new ConflictError('quote_empty');

    const number = await nextTenantCounter(tx, ctx.tenantId, 'order');
    const order = await tx.order.create({
      data: {
        tenantId: ctx.tenantId,
        number,
        customerId: quote.customerId,
        quoteId: quote.id,
        status: 'CONFIRMED',
        currency: quote.currency,
        ...fulfillment.data,
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        deliveryFeeMinor: totals.deliveryFeeMinor,
        taxMinor: totals.taxMinor,
        totalMinor: totals.totalMinor,
        paidMinor: 0,
        paymentStatus: orderPaymentStatus(0, totals.totalMinor),
        // L'origine del preventivo (e quindi del cliente) passa all'ordine: base delle fee (D-24).
        acquisitionSource: quote.acquisitionSource,
        ...(buyerUserId ? { placedOnline: true, buyerUserId } : {}),
        createdById: ctx.userId,
      },
    });
    await tx.orderLine.createMany({
      data: lines.map((line) => ({
        tenantId: ctx.tenantId,
        orderId: order.id,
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
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: null,
        toStatus: 'CONFIRMED',
        createdById: ctx.userId,
      },
    });
    // I materiali dell'ordine si mettono da parte (ADR-072).
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    // La richiesta è fatta: si chiude (la conversazione continua sull'ordine).
    if (
      request &&
      (request.status === 'ACCEPTED' || request.status === 'QUOTED' || request.status === 'NEW')
    ) {
      await tx.serviceRequest.update({
        where: { id: request.id, tenantId: ctx.tenantId },
        data: { status: 'CLOSED', statusChangedAt: new Date() },
      });
    }
    const recipient = mail
      ? await confirmationRecipientTx(
          tx,
          ctx,
          { customerId: quote.customerId, placedOnline: buyerUserId !== null },
          requested,
        )
      : null;
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderCreated,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(number),
        quoteNumber: formatQuoteNumber(quote.number),
        mode: input.fulfillmentMode,
        ...(request ? { serviceRequest: formatServiceRequestNumber(request.number) } : {}),
        ...(recipient || buyerUserId ? { customerNotified: true } : {}),
      },
    });
    // Chi ha fatto la richiesta riceve «pedido aceptado» con come pagare, come un ordine online.
    const message = buyerUserId
      ? mail
        ? await buyerOrderMail(tx, ctx.tenantId, order.id, 'accepted', mail)
        : null
      : recipient && mail
        ? await confirmationMailTx(tx, ctx, order, recipient, mail)
        : null;
    return { id: order.id, number, message };
  });
  if (!result) return notFound(ctx, 'Quote', quoteId);
  if (mail && result.message) await sendOrderMails(mail.mailer, [result.message]);
  return { id: result.id, number: result.number, customerNotified: result.message !== null };
}

/** Campi della consegna che vede chi compra: se ne cambia uno, «Avvisa il cliente» ha senso. */
const BUYER_VISIBLE_FULFILLMENT_FIELDS = [
  'fulfillmentMode',
  'scheduledDate',
  'windowStartMinutes',
  'windowEndMinutes',
  'deliveryAddressLine1',
  'deliveryAddressLine2',
  'deliveryNeighborhood',
  'deliveryCity',
  'deliveryRegion',
  'deliveryPostalCode',
  'deliveryNotes',
  'recipientName',
  'recipientPhone',
  'cardMessage',
  'cardSignature',
  'cardAnonymous',
  'deliveryFeeMinor',
  'totalMinor',
] as const;

/**
 * Cambia consegna, destinatario, tarjeta e costo di consegna finché l'ordine non è uscito. Su un
 * ordine online già accettato, con «Avvisa il cliente per email» (`notifyCustomer`) e un cambio che
 * chi compra vede, parte una sola email «Tu pedido cambió» con il riepilogo nuovo (M3).
 */
export async function updateOrderFulfillment(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  // Chi cambia l'ordine lo decide l'ordine stesso (M3-3): `orders:write`, o lo staff su un ordine
  // online da accettare se la fioreria lo permette (`assertOrderEditableTx`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const input = parseFulfillment(ctx, rawInput);
  const notifyCustomer =
    checkboxField().safeParse((rawInput as Record<string, unknown> | null)?.notifyCustomer).data ===
    true;

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    await assertOrderEditableTx(tx, ctx, order);
    if (!isOrderEditable(order.status)) throw new ConflictError('order_not_editable');
    // Un ordine online da accettare: prima del primo cambio si salva com'era (M3-2).
    await capturePendingOrderTx(tx, ctx, order);
    const fulfillment = await resolveFulfillment(
      tx,
      ctx,
      order.customerId,
      input,
      rawInput,
      order.scheduledDate,
      {
        placeId: order.deliveryPlaceId,
        latitude: order.deliveryLatitude,
        longitude: order.deliveryLongitude,
        coordinatesAt: order.deliveryCoordinatesAt,
      },
    );

    const totals = priceOrder({
      subtotalMinor: order.subtotalMinor,
      discountMinor: order.discountMinor,
      deliveryFeeMinor: fulfillment.deliveryFeeMinor,
    });
    if (!totals.ok) throw new ValidationError({ deliveryFee: totals.error });
    assertTotalCoversPaid(order.paidMinor, totals.totalMinor);
    const changes = {
      ...fulfillment.data,
      // Un ritiro non ha repartidor (CHECK nel database).
      ...(input.fulfillmentMode === 'PICKUP' ? { assignedMembershipId: null } : {}),
      deliveryFeeMinor: totals.deliveryFeeMinor,
      totalMinor: totals.totalMinor,
      paymentStatus: orderPaymentStatus(order.paidMinor, totals.totalMinor),
    };
    await tx.order.update({ where: { id: order.id }, data: changes });
    // Nuovo giorno: l'apartado dei materiali lo segue (ADR-072), e il link per seguire l'ordine
    // vale fino a 30 giorni dopo la nuova consegna (M0).
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    await extendOrderPublicLinkTx(tx, ctx, order.id, changes.scheduledDate ?? null);
    // Una richiesta di conferma già fatta si ritira se l'ordine non è più quello chiesto (M3-2).
    await settlePendingOrderEditTx(tx, ctx, order.id);
    const visibleChange =
      Object.keys(
        diffFields(order, changes, [...BUYER_VISIBLE_FULFILLMENT_FIELDS] as (keyof typeof order &
          keyof typeof changes)[]),
      ).length > 0;
    const notify = notifyCustomer && visibleChange && customerCanBeNotified(order);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderUpdated,
      entityType: 'Order',
      entityId: order.id,
      // Solo campi non personali: niente indirizzo, destinatario o testo della tarjeta.
      metadata: {
        number: formatOrderNumber(order.number),
        changes: diffFields(order, changes, [
          'fulfillmentMode',
          'scheduledDate',
          'windowStartMinutes',
          'windowEndMinutes',
          'deliveryFeeMinor',
          'totalMinor',
        ]),
        ...(notify ? { customerNotified: true } : {}),
      } as unknown as Prisma.InputJsonValue,
    });
    return {
      message:
        notify && mail ? await buyerOrderMail(tx, ctx.tenantId, order.id, 'changed', mail) : null,
    };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  if (mail && found.message) await sendOrderMails(mail.mailer, [found.message]);
}

/**
 * «Avvisa il cliente dei cambi» (M3): dopo aver cambiato prodotti o sconto di un ordine online
 * accettato (una riga alla volta), un'email sola a chi l'ha fatto con il riepilogo di adesso.
 */
export async function notifyOrderCustomer(
  ctx: TenantContext,
  orderId: string,
  mail: OrderMailDeps | null,
): Promise<void> {
  requirePermission(ctx, 'orders:write');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    if (!customerCanBeNotified(order)) throw new ConflictError('order_not_notifiable');
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderCustomerNotified,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number) },
    });
    return {
      message: mail ? await buyerOrderMail(tx, ctx.tenantId, order.id, 'changed', mail) : null,
    };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  if (mail && found.message) await sendOrderMails(mail.mailer, [found.message]);
}

/**
 * Un passo del banco. Quando l'ordine diventa "Listo" per la prima volta, i suoi materiali escono
 * dall'inventario (ADR-071) nella stessa transazione: se la merce non basta serve
 * `confirmShortage` (`order_inventory_shortage`), come per gli usi dell'inventario (ADR-060).
 */
export async function changeOrderStatus(
  ctx: TenantContext,
  orderId: string,
  rawStatus: unknown,
  options: { readonly confirmShortage?: boolean; readonly mail?: OrderMailDeps | null } = {},
): Promise<OrderStatus> {
  requirePermission(ctx, 'orders:read');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const target = ORDER_STATUSES.find((status) => status === rawStatus);
  if (!target || target === 'CANCELLED' || target === 'PENDING_ACCEPTANCE' || target === 'DRAFT') {
    throw new ValidationError({ status: 'invalid_option' });
  }

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    // L'ordine online si accetta con "Aceptar pedido", che avvisa chi compra.
    if (isOrderAcceptance(order.status, target)) throw new ConflictError('order_needs_acceptance');
    requirePermission(ctx, 'orders:fulfill');
    if (!canStepOrder(order.status, target, order.fulfillmentMode)) {
      throw new ConflictError('invalid_status_transition');
    }
    // Il ramo è fatto: i materiali escono dall'inventario, una volta sola per ordine.
    let inventoryEntryId: string | null = null;
    if (target === 'READY' && order.inventoryEntryId === null) {
      inventoryEntryId = await consumeOrderMaterials(
        tx,
        ctx,
        order,
        options.confirmShortage === true,
      );
    }
    await tx.order.update({
      where: { id: order.id },
      data: {
        status: target,
        statusChangedAt: new Date(),
        ...(inventoryEntryId ? { inventoryEntryId } : {}),
      },
    });
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: order.status,
        toStatus: target,
        createdById: ctx.userId,
      },
    });
    // L'apartado segue lo stato (ADR-072): un ordine confermato prima di questa versione lo prende
    // qui, uno tornato indietro da "Listo" senza scarico lo riprende.
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderStatusChanged,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number), from: order.status, to: target },
    });
    // M3: a chi ha fatto l'ordine online un'email per il passo, solo la prima volta che ci arriva.
    // M7-1: per l'ordine di un abbonamento solo «Entregado» (o «Listo» per il ritiro).
    const step =
      order.placedOnline && order.buyerUserId
        ? orderStepNotice(target, order.fulfillmentMode, {
            subscription: order.subscriptionId !== null,
          })
        : null;
    const mail = options.mail ?? null;
    const message =
      step &&
      mail &&
      (await claimOnceNoticeTx(tx, { tenantId: ctx.tenantId, orderId: order.id, kind: step }))
        ? await buyerOrderMail(tx, ctx.tenantId, order.id, STEP_MAIL_KINDS[step], mail)
        : null;
    return { status: target, message };
  });
  if (!result) return notFound(ctx, 'Order', orderId);
  if (options.mail && result.message) await sendOrderMails(options.mail.mailer, [result.message]);
  return result.status;
}

/** L'email di ogni passo che avvisa chi compra (`orderStepNotice`). */
const STEP_MAIL_KINDS = {
  STEP_IN_PREPARATION: 'step_preparing',
  STEP_READY_PICKUP: 'step_ready_pickup',
  STEP_OUT_FOR_DELIVERY: 'step_on_the_way',
  STEP_DELIVERED: 'step_delivered',
} as const;

/**
 * Scarica i materiali dell'ordine (prodotti, ricette dei ramos, componenti dei disegni) con un registro
 * di uso che porta il numero dell'ordine. Con l'apartado dell'ordine (ADR-072) si usa quello: la sua
 * merce è dell'ordine e l'apartado si chiude; le quantità sono comunque quelle attuali dell'ordine.
 * Restituisce il registro, o null se niente si controlla.
 */
async function consumeOrderMaterials(
  tx: TransactionClient,
  ctx: TenantContext,
  order: { readonly id: string; readonly number: number },
  confirmShortage: boolean,
): Promise<string | null> {
  const lines = await orderStockRequest(tx, ctx.tenantId, order.id);
  const reservationId = await activeOrderReservationId(tx, ctx, order.id);
  if (lines.length === 0) {
    if (reservationId) await releaseReservationTx(tx, memberScope(ctx), reservationId);
    return null;
  }
  try {
    const result = reservationId
      ? await consumeReservationTx(tx, ctx, reservationId, { lines, confirmShortage })
      : await consumeStockTx(tx, ctx, {
          lines,
          note: formatOrderNumber(order.number),
          confirmShortage,
        });
    return result.entryId;
  } catch (error) {
    if (error instanceof ConflictError && error.reason === 'inventory_insufficient_stock') {
      throw new ConflictError('order_inventory_shortage');
    }
    // Quantità fuori dai limiti dell'inventario (un ordine enorme): l'ordine va avanti lo stesso e
    // il materiale si registra a mano. Non deve mai bloccare il lavoro del banco. L'errore nasce
    // prima di scrivere: l'apartado, se c'era, si libera.
    if (error instanceof ValidationError) {
      logger.warn({ orderId: order.id }, "materiali dell'ordine non scaricati: fuori dai limiti");
      if (reservationId) await releaseReservationTx(tx, memberScope(ctx), reservationId);
      return null;
    }
    throw error;
  }
}

/**
 * "Cancelar pedido" (o "Rechazar" per un ordine online ancora da accettare). Se l'ordine è stato
 * fatto online, chi compra riceve un'email con il motivo (`mail`, facoltativo nei test).
 */
export async function cancelOrder(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  // Annullare è di `orders:write`; lo staff rifiuta solo un ordine online da accettare, se la
  // fioreria lo permette (M3-3, `assertOrderEditableTx` sull'ordine bloccato).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  // «Rifiuta» di un ordine online (M3): un motivo pronto e un dettaglio; altrimenti il motivo scritto.
  const withCode = rawInput !== null && typeof rawInput === 'object' && 'reasonCode' in rawInput;
  let reason: string;
  let reasonCode: string | null = null;
  if (withCode) {
    const parsed = onlineOrderRejectSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
    reason = onlineRejectReasonText(parsed.data.reasonCode, parsed.data.detail);
    reasonCode = parsed.data.reasonCode;
  } else {
    const parsed = orderCancelSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
    reason = parsed.data.reason;
  }

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    await assertOrderEditableTx(tx, ctx, order);
    if (!canCancelOrder(order.status)) throw new ConflictError('invalid_status_transition');
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'CANCELLED', statusChangedAt: new Date(), cancelReason: reason },
    });
    // La merce messa da parte per l'ordine torna disponibile (ADR-072).
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'CANCELLED',
        note: reason,
        createdById: ctx.userId,
      },
    });
    // M8-2: «Rifiuta» un ordine online da accettare è la risposta della fioreria.
    if (order.status === 'PENDING_ACCEPTANCE') {
      await markOrderFirstResponseTx(tx, ctx.tenantId, order.id);
    }
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderCancelled,
      entityType: 'Order',
      entityId: order.id,
      // Il tipo del motivo pronto (per i report di M8), mai il testo.
      metadata: {
        number: formatOrderNumber(order.number),
        from: order.status,
        ...(reasonCode ? { reasonCode } : {}),
      },
    });
    const kind = order.status === 'PENDING_ACCEPTANCE' ? 'rejected' : 'cancelled';
    return { message: mail ? await buyerOrderMail(tx, ctx.tenantId, order.id, kind, mail) : null };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  if (mail && found.message) await sendOrderMails(mail.mailer, [found.message]);
}

/**
 * "Aceptar pedido": un ordine della tienda en línea diventa confermato e chi compra riceve
 * un'email con il totale e come pagare. Il giorno non deve essere già passato (prima si cambia).
 */
export async function acceptOnlineOrder(
  ctx: TenantContext,
  orderId: string,
  mail: OrderMailDeps | null = null,
  rawInput: unknown = {},
): Promise<void> {
  // Proprietario e gerente; lo staff se la fioreria lo permette (M3-3).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const freeDeliveryConfirmed =
    onlineOrderAcceptSchema.safeParse(rawInput ?? {}).data?.freeDeliveryConfirmed === true;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    await assertCanHandlePendingOnlineTx(tx, ctx);
    if (order.status !== 'PENDING_ACCEPTANCE') throw new ConflictError('order_not_pending');
    // M4-1: oltre la scadenza (i giorni per accettare della fioreria) l'ordine si annulla adesso,
    // come farebbe il lavoro di ogni giorno, con le stesse email; poi la risposta è `order_expired`.
    const expiry = await expirePendingOrderIfDueTx(
      tx,
      { tenantId: ctx.tenantId, orderId: order.id, trigger: 'accept' },
      mail,
    );
    if (expiry.expired) return { expired: true, message: null, expiredMails: expiry.mails };
    const today = partsToDate(todayInTimeZone(ctx.timezone));
    if (!order.scheduledDate || order.scheduledDate < today) {
      throw new ConflictError('order_date_passed');
    }
    // Con dei cambi da far confermare (o mentre si aspetta la risposta) si chiede a chi compra
    // (M3-2): la regola vale anche fuori dall'interfaccia.
    await assertAcceptableWithoutChangesTx(tx, ctx.tenantId, order);
    // A domicilio con la consegna a 0: si accetta solo confermando che è gratis (M0).
    const freeDelivery = onlineOrderNeedsFreeDeliveryConfirmation(order);
    if (freeDelivery && !freeDeliveryConfirmed) {
      throw new ConflictError('order_free_delivery_unconfirmed');
    }
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'CONFIRMED', statusChangedAt: new Date() },
    });
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: order.status,
        toStatus: 'CONFIRMED',
        createdById: ctx.userId,
      },
    });
    // M8-2: la risposta della fioreria (se non aveva già chiesto conferma).
    await markOrderFirstResponseTx(tx, ctx.tenantId, order.id);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderAccepted,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number), freeDelivery },
    });
    return {
      expired: false,
      message: mail ? await buyerOrderMail(tx, ctx.tenantId, order.id, 'accepted', mail) : null,
      expiredMails: [] as EmailMessage[],
    };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  // Annullato perché scaduto: lo si dice sempre, anche senza email da mandare.
  if (found.expired) {
    if (mail && found.expiredMails.length > 0)
      await sendOrderMails(mail.mailer, found.expiredMails);
    throw new ConflictError('order_expired');
  }
  if (mail && found.message) await sendOrderMails(mail.mailer, [found.message]);
}

/**
 * Il totale non scende sotto quanto il cliente ha già pagato: la differenza da restituire non
 * resterebbe scritta da nessuna parte. Prima si storna il pagamento, poi si cambia l'ordine.
 */
function assertTotalCoversPaid(paidMinor: number, totalMinor: number): void {
  if (totalMinor < paidMinor) throw new ConflictError('order_total_below_paid');
}

/** Acconto o saldo ricevuto dalla fioreria (contanti, trasferimento, terminale, link…). */
export async function recordOrderPayment(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'orders:payments');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = orderPaymentSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const paidOn = paymentDayOf(ctx, input.paidOn);

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    // Lo stesso invio arrivato due volte: il primo ha già registrato il pagamento.
    if (await alreadySubmittedPaymentTx(tx, ctx.tenantId, input.submitKey)) return { mail: null };
    if (order.status === 'DRAFT') throw new ConflictError('order_not_confirmed');
    if (!acceptsOrderPayments(order.status)) throw new ConflictError('order_closed');
    if (input.amount > orderBalanceMinor(order.paidMinor, order.totalMinor)) {
      throw new ValidationError({ amount: 'payment_exceeds_balance' });
    }
    await insertOrderPaymentTx(tx, ctx, order, {
      kind: input.kind,
      method: input.method,
      amountMinor: input.amount,
      paidOn,
      reference: input.reference,
      submitKey: input.submitKey,
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderPaymentRecorded,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(order.number),
        kind: input.kind,
        method: input.method,
        amountMinor: input.amount,
      },
    });
    // M3-3: chi ha fatto l'ordine online riceve «Registramos tu pago» (dopo il commit).
    return {
      mail: mail
        ? await paymentRecordedMailTx(
            tx,
            ctx.tenantId,
            order.id,
            { amountMinor: input.amount, refund: false },
            mail,
          )
        : null,
    };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  if (mail && found.mail) await sendOrderMails(mail.mailer, [found.mail]);
}

/**
 * Storna un pagamento registrato per errore: resta nello storico, con il suo storno. Vale per un
 * acconto o un saldo, una volta, e mai se porterebbe il pagato sotto zero (un pagamento già
 * rimborsato); un rimborso non si storna (M3-3, `reversalProblem`).
 */
export async function reverseOrderPayment(
  ctx: TenantContext,
  orderId: string,
  paymentId: string,
): Promise<void> {
  requirePermission(ctx, 'orders:payments');
  if (!isUuid(orderId) || !isUuid(paymentId)) throw new NotFoundError('OrderPayment');

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return false;
    const payment = await tx.orderPayment.findFirst({
      where: { id: paymentId, tenantId: ctx.tenantId, orderId: order.id },
      include: { reversal: { select: { id: true } } },
    });
    if (!payment) return false;
    const problem = reversalProblem({
      kind: payment.kind,
      alreadyReversed: payment.reversal !== null,
      paidMinor: order.paidMinor,
      amountMinor: payment.amountMinor,
    });
    if (problem) throw new ConflictError(problem);
    await insertOrderPaymentTx(tx, ctx, order, {
      kind: 'REVERSAL',
      method: payment.method,
      amountMinor: -payment.amountMinor,
      paidOn: partsToDate(todayInTimeZone(ctx.timezone)),
      reference: null,
      reversedPaymentId: payment.id,
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderPaymentReversed,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number), amountMinor: payment.amountMinor },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'OrderPayment', paymentId);
}

/**
 * «Registra rimborso» su un ordine annullato (M3-3): fino a quanto è stato pagato, anche in più
 * volte. Negativo nello storico, non si storna; chi ha fatto l'ordine online riceve l'email.
 */
export async function refundOrderPayment(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  requirePermission(ctx, 'orders:payments');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = orderRefundSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const paidOn = paymentDayOf(ctx, input.paidOn);

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    // Lo stesso invio arrivato due volte: il primo ha già registrato il rimborso.
    if (await alreadySubmittedPaymentTx(tx, ctx.tenantId, input.submitKey)) return { mail: null };
    const problem = refundProblem({
      status: order.status,
      paidMinor: order.paidMinor,
      amountMinor: input.amount,
    });
    if (problem === 'refund_exceeds_paid') throw new ValidationError({ amount: problem });
    if (problem) throw new ConflictError(problem);
    await insertOrderPaymentTx(tx, ctx, order, {
      kind: 'REFUND',
      method: input.method,
      amountMinor: -input.amount,
      paidOn,
      reference: input.reference,
      submitKey: input.submitKey,
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderPaymentRefunded,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(order.number),
        method: input.method,
        amountMinor: input.amount,
      },
    });
    return {
      mail: mail
        ? await paymentRecordedMailTx(
            tx,
            ctx.tenantId,
            order.id,
            { amountMinor: input.amount, refund: true },
            mail,
          )
        : null,
    };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  if (mail && found.mail) await sendOrderMails(mail.mailer, [found.mail]);
}

/**
 * Immagine del ramo di una riga dell'ordine (la stessa della riga del preventivo, ADR-035): serve
 * a chi prepara il ramo. La vede chi vede l'ordine.
 */
export async function getOrderLineImage(
  ctx: TenantContext,
  orderId: string,
  lineId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  requirePermission(ctx, 'orders:read');
  if (!isUuid(orderId) || !isUuid(lineId)) throw new NotFoundError('Order');
  const line = await withTenantContext(getDb(), ctx, (tx) =>
    tx.orderLine.findFirst({
      where: { id: lineId, orderId, tenantId: ctx.tenantId },
      select: {
        previewJob: { select: { status: true, outputKey: true, outputContentType: true } },
        bouquetPhoto: { select: { storageKey: true, contentType: true } },
        sketchKey: true,
      },
    }),
  );
  if (!line) return notFound(ctx, 'Order', orderId);
  // La foto vera resta all'ordine anche se nel disegno viene sostituita o archiviata; poi
  // l'anteprima, poi il boceto salvato del ramo disegnato da chi compra (M9-1).
  const source = lineImageSource(line);
  if (!source) throw new NotFoundError('Order');
  return readStoredImage(source.key, source.contentType, 'Order');
}

// -----------------------------------------------------------------------------
// Ordine diretto: borrador, righe e conferma (blocco A1b)
// -----------------------------------------------------------------------------

/**
 * Totali dalle righe, con lo sconto richiesto (ridotto al subtotale se le righe calano) e il costo
 * di consegna già fissato; lo stato del pagamento segue il nuovo totale.
 */
/** Quello che serve per ricalcolare i totali di un ordine (con il codice della promo, M8-1). */
interface TotalsOrder {
  readonly id: string;
  readonly discountMinor: number;
  readonly deliveryFeeMinor: number;
  readonly paidMinor: number;
  readonly promoDiscountKind: DiscountKind | null;
  readonly promoDiscountValue: number | null;
}

async function recalculateOrderTotals(
  tx: TransactionClient,
  ctx: TenantContext,
  order: TotalsOrder,
  discountMinor?: number,
): Promise<void> {
  const lines = await tx.orderLine.findMany({
    where: { tenantId: ctx.tenantId, orderId: order.id },
    select: { lineTotalMinor: true },
  });
  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, 0);
  // M8-1: con il codice di una promo lo sconto lo decide il codice sui prodotti di adesso (una
  // percentuale segue l'ordine quando cambiano i prodotti); senza, quello scritto dalla fioreria.
  const requested =
    order.promoDiscountKind && order.promoDiscountValue
      ? promoCodeDiscountMinor(
          { kind: order.promoDiscountKind, value: order.promoDiscountValue },
          subtotalMinor,
        )
      : (discountMinor ?? order.discountMinor);
  const totals = priceOrder({
    subtotalMinor,
    discountMinor: Math.min(requested, subtotalMinor),
    deliveryFeeMinor: order.deliveryFeeMinor,
  });
  if (!totals.ok) throw new ValidationError({ discount: totals.error });
  assertTotalCoversPaid(order.paidMinor, totals.totalMinor);
  await tx.order.update({
    where: { id: order.id },
    data: {
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.discountMinor,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      paymentStatus: orderPaymentStatus(order.paidMinor, totals.totalMinor),
    },
  });
}

/**
 * Blocca un ordine le cui righe si possono ancora cambiare. Per un ordine online da accettare salva
 * prima com'era (M3-2); chi scrive chiama poi `settlePendingOrderEditTx`.
 */
async function lockOrderForLines(tx: TransactionClient, ctx: TenantContext, orderId: string) {
  const order = await lockOrder(tx, ctx, orderId);
  if (!order) return null;
  await assertOrderEditableTx(tx, ctx, order);
  if (!areOrderLinesEditable(order.status)) throw new ConflictError('order_lines_locked');
  await capturePendingOrderTx(tx, ctx, order);
  return order;
}

/**
 * "Nuevo pedido": borrador per un cliente ATTIVO, eventualmente già con il ramo di un disegno del
 * Diseñador. Righe, consegna e tarjeta si completano nella scheda, poi si conferma.
 */
export async function createDraftOrder(
  ctx: TenantContext,
  input: { readonly customerId: unknown; readonly configurationId?: unknown },
): Promise<{ id: string; number: number }> {
  requirePermission(ctx, 'orders:write');
  const customerId = typeof input.customerId === 'string' ? input.customerId.trim() : '';
  if (!isUuid(customerId)) throw new ValidationError({ customerId: 'required' });
  const configurationId =
    typeof input.configurationId === 'string' ? input.configurationId.trim() : '';
  if (configurationId !== '') {
    requirePermission(ctx, 'builder:use');
    if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  }

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    let draft: LineDraft | null = null;
    if (configurationId !== '') {
      await requireEntitlement(ctx, 'bouquetBuilder', tx);
      draft = await configurationLineDraft(tx, ctx, configurationId);
      if (!draft) return { missing: 'BouquetConfiguration' as const };
    }
    const customer = await tx.customer.findFirst({
      where: { id: customerId, tenantId: ctx.tenantId, status: 'ACTIVE' },
      select: { id: true, acquisitionSource: true },
    });
    if (!customer) return { missing: 'Customer' as const };

    const number = await nextTenantCounter(tx, ctx.tenantId, 'order');
    const subtotalMinor = draft ? draft.unitPriceMinor : 0;
    const order = await tx.order.create({
      data: {
        tenantId: ctx.tenantId,
        number,
        customerId: customer.id,
        status: 'DRAFT',
        currency: ctx.currency,
        // Il modo e la data si scelgono alla conferma; finché è borrador non c'è consegna.
        fulfillmentMode: 'PICKUP',
        scheduledDate: null,
        subtotalMinor,
        totalMinor: subtotalMinor,
        paymentStatus: orderPaymentStatus(0, subtotalMinor),
        acquisitionSource: customer.acquisitionSource,
        createdById: ctx.userId,
      },
    });
    if (draft) {
      await tx.orderLine.create({
        data: { tenantId: ctx.tenantId, orderId: order.id, ...lineRowData(draft, 1, 0) },
      });
    }
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: null,
        toStatus: 'DRAFT',
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderCreated,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(number),
        customerId: customer.id,
        ...(draft ? { configurationId: draft.bouquetConfigurationId } : {}),
      },
    });
    return { order: { id: order.id, number } };
  });
  if ('missing' in result) {
    return result.missing === 'Customer'
      ? notFound(ctx, 'Customer', customerId)
      : notFound(ctx, 'BouquetConfiguration', configurationId);
  }
  return result.order;
}

async function insertOrderLine(
  tx: TransactionClient,
  ctx: TenantContext,
  order: TotalsOrder & { readonly number: number },
  draft: LineDraft,
  quantity: number,
): Promise<void> {
  const existing =
    draft.kind === 'CATALOG_ITEM'
      ? await tx.orderLine.findFirst({
          where: {
            tenantId: ctx.tenantId,
            orderId: order.id,
            kind: 'CATALOG_ITEM',
            catalogItemId: draft.catalogItemId,
          },
        })
      : null;
  if (existing) {
    // Stesso articolo: si somma la quantità mantenendo lo snapshot originale del prezzo.
    const total = existing.quantity + quantity;
    if (total > ORDER_LIMITS.quantityMax) throw new ValidationError({ quantity: 'out_of_range' });
    await tx.orderLine.update({
      where: { id: existing.id },
      data: { quantity: total, lineTotalMinor: total * existing.unitPriceMinor },
    });
  } else {
    const count = await tx.orderLine.count({
      where: { tenantId: ctx.tenantId, orderId: order.id },
    });
    if (count >= ORDER_LIMITS.lines) throw new ConflictError('order_line_limit');
    await tx.orderLine.create({
      data: { tenantId: ctx.tenantId, orderId: order.id, ...lineRowData(draft, quantity, count) },
    });
  }
  await recalculateOrderTotals(tx, ctx, order);
  await syncOrderReservationTx(tx, memberScope(ctx), order.id);
  await settlePendingOrderEditTx(tx, ctx, order.id);
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.orderLineAdded,
    entityType: 'Order',
    entityId: order.id,
    metadata: { number: formatOrderNumber(order.number), itemName: draft.itemName, quantity },
  });
}

/** Articolo del catalogo: prezzo, costo e distinta SEMPRE dal catalogo del tenant. */
export async function addCatalogItemToOrder(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
): Promise<void> {
  // `orders:write`, o lo staff su un ordine online da accettare (M3-3, `lockOrderForLines`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = catalogQuoteLineSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrderForLines(tx, ctx, orderId);
    if (!order) return false;
    await insertOrderLine(
      tx,
      ctx,
      order,
      await catalogLineDraft(tx, ctx, input.catalogItemId),
      input.quantity,
    );
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}

/** Riga libera con il prezzo del fiorista. */
export async function addCustomLineToOrder(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
): Promise<void> {
  // `orders:write`, o lo staff su un ordine online da accettare (M3-3, `lockOrderForLines`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = customQuoteLineSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrderForLines(tx, ctx, orderId);
    if (!order) return false;
    await insertOrderLine(tx, ctx, order, customLineDraft(input), input.quantity);
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}

export async function updateOrderLineQuantity(
  ctx: TenantContext,
  orderId: string,
  lineId: string,
  rawQuantity: unknown,
): Promise<void> {
  // `orders:write`, o lo staff su un ordine online da accettare (M3-3, `lockOrderForLines`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId) || !isUuid(lineId)) throw new NotFoundError('Order');
  const parsed = quoteLineQuantitySchema.safeParse(rawQuantity);
  if (!parsed.success) {
    throw new ValidationError({ quantity: parsed.error.issues[0]?.message ?? 'invalid' });
  }
  const quantity = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrderForLines(tx, ctx, orderId);
    if (!order) return false;
    const line = await tx.orderLine.findFirst({
      where: { id: lineId, tenantId: ctx.tenantId, orderId },
    });
    if (!line) return false;
    if (line.quantity === quantity) return true;
    await tx.orderLine.update({
      where: { id: line.id },
      data: { quantity, lineTotalMinor: quantity * line.unitPriceMinor },
    });
    await recalculateOrderTotals(tx, ctx, order);
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    await settlePendingOrderEditTx(tx, ctx, order.id);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderLineUpdated,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number), from: line.quantity, to: quantity },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}

/** Toglie una riga; un ordine confermato non resta mai vuoto. */
export async function removeOrderLine(
  ctx: TenantContext,
  orderId: string,
  lineId: string,
): Promise<void> {
  // `orders:write`, o lo staff su un ordine online da accettare (M3-3, `lockOrderForLines`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId) || !isUuid(lineId)) throw new NotFoundError('Order');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrderForLines(tx, ctx, orderId);
    if (!order) return false;
    const line = await tx.orderLine.findFirst({
      where: { id: lineId, tenantId: ctx.tenantId, orderId },
    });
    if (!line) return false;
    if (order.status !== 'DRAFT') {
      const count = await tx.orderLine.count({ where: { tenantId: ctx.tenantId, orderId } });
      if (count <= 1) throw new ConflictError('order_empty');
    }
    await tx.orderLine.delete({ where: { id: line.id } });
    await recalculateOrderTotals(tx, ctx, order);
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    await settlePendingOrderEditTx(tx, ctx, order.id);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderLineRemoved,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number), itemName: line.description },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}

export async function updateOrderDiscount(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
): Promise<void> {
  // `orders:write`, o lo staff su un ordine online da accettare (M3-3, `lockOrderForLines`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = orderDiscountSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { discount } = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrderForLines(tx, ctx, orderId);
    if (!order) return false;
    // M8-1: con il codice di una promo lo sconto lo decide il codice («Togli il codice» per primo).
    if (order.promoCode) throw new ConflictError('order_has_promo_code');
    if (discount > order.subtotalMinor) {
      throw new ValidationError({ discount: 'discount_exceeds_subtotal' });
    }
    if (discount === order.discountMinor) return true;
    await recalculateOrderTotals(tx, ctx, order, discount);
    await settlePendingOrderEditTx(tx, ctx, order.id);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderDiscountChanged,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(order.number),
        changes: { discountMinor: { from: order.discountMinor, to: discount } },
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}

/**
 * «Togli il codice» (M8-1): l'ordine perde il codice della promo e il suo sconto; il codice torna
 * libero (lo stato si deduce dagli ordini). Su un ordine online da accettare è un cambio come gli
 * altri (M3-2): chi compra lo conferma. Senza codice non cambia niente.
 */
export async function removeOrderPromoCode(ctx: TenantContext, orderId: string): Promise<void> {
  // Come lo sconto: `orders:write`, o lo staff su un ordine online da accettare (`lockOrderForLines`).
  requirePermission(ctx, 'orders:accept');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrderForLines(tx, ctx, orderId);
    if (!order) return false;
    if (!order.promoCode) return true;
    await tx.order.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: order.id } },
      data: {
        promoEmailId: null,
        promoCode: null,
        promoDiscountKind: null,
        promoDiscountValue: null,
      },
    });
    await recalculateOrderTotals(
      tx,
      ctx,
      { ...order, promoDiscountKind: null, promoDiscountValue: null },
      0,
    );
    await settlePendingOrderEditTx(tx, ctx, order.id);
    // Il numero dell'ordine e lo sconto di prima; mai il codice.
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderPromoCodeRemoved,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(order.number),
        changes: { discountMinor: { from: order.discountMinor, to: 0 } },
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}

/**
 * Il borrador diventa un ordine confermato con i dati di consegna e la tarjeta. Con "Enviar la
 * confirmación" il cliente riceve l'email con il link per seguirlo (`mail`, facoltativo nei test).
 */
export async function confirmDraftOrder(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<{ customerNotified: boolean }> {
  requirePermission(ctx, 'orders:write');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const input = parseFulfillment(ctx, rawInput);
  const requested = confirmationRequested(rawInput);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return null;
    if (order.status !== 'DRAFT') throw new ConflictError('invalid_status_transition');
    const lines = await tx.orderLine.count({ where: { tenantId: ctx.tenantId, orderId } });
    if (lines === 0) throw new ConflictError('order_empty');
    const fulfillment = await resolveFulfillment(tx, ctx, order.customerId, input, rawInput, null);
    const totals = priceOrder({
      subtotalMinor: order.subtotalMinor,
      discountMinor: order.discountMinor,
      deliveryFeeMinor: fulfillment.deliveryFeeMinor,
    });
    if (!totals.ok) throw new ValidationError({ deliveryFee: totals.error });
    await tx.order.update({
      where: { id: order.id },
      data: {
        ...fulfillment.data,
        status: 'CONFIRMED',
        statusChangedAt: new Date(),
        deliveryFeeMinor: totals.deliveryFeeMinor,
        totalMinor: totals.totalMinor,
        paymentStatus: orderPaymentStatus(order.paidMinor, totals.totalMinor),
      },
    });
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: 'DRAFT',
        toStatus: 'CONFIRMED',
        createdById: ctx.userId,
      },
    });
    await syncOrderReservationTx(tx, memberScope(ctx), order.id);
    const recipient = mail ? await confirmationRecipientTx(tx, ctx, order, requested) : null;
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderConfirmed,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(order.number),
        mode: input.fulfillmentMode,
        ...(recipient ? { customerNotified: true } : {}),
      },
    });
    const message =
      recipient && mail ? await confirmationMailTx(tx, ctx, order, recipient, mail) : null;
    return { message };
  });
  if (!found) return notFound(ctx, 'Order', orderId);
  if (mail && found.message) await sendOrderMails(mail.mailer, [found.message]);
  return { customerNotified: found.message !== null };
}

/**
 * Scarta un borrador che non serve più: non diventa mai un ordine (resta nella cronologia e
 * nell'audit, nessuna cancellazione fisica) e sparisce dagli elenchi. Non chiede un motivo.
 */
export async function discardDraftOrder(ctx: TenantContext, orderId: string): Promise<void> {
  requirePermission(ctx, 'orders:write');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const order = await lockOrder(tx, ctx, orderId);
    if (!order) return false;
    if (order.status !== 'DRAFT') throw new ConflictError('invalid_status_transition');
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'CANCELLED', statusChangedAt: new Date() },
    });
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: 'DRAFT',
        toStatus: 'CANCELLED',
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderDiscarded,
      entityType: 'Order',
      entityId: order.id,
      metadata: { number: formatOrderNumber(order.number) },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Order', orderId);
}
