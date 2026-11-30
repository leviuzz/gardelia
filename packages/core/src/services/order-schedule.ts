/**
 * Agenda degli ordini (ADR-057, blocco B1): il giorno ("Hoy salen", raggruppato per fascia, con la
 * Producción del día sommata dalle distinte) e il mese (quanti ordini per giorno). Lo vede tutta la
 * squadra (`orders:read`); i passi rapidi seguono i permessi di chi guarda. Niente costi.
 */
import { getDb, withTenantContext, type Prisma } from '@floral/db';
import {
  ORDER_LOAD_STATUSES,
  aggregateProduction,
  dayIsFull,
  dayLimits,
  daysInMonth,
  formatOrderNumber,
  formatSubscriptionNumber,
  formatTimeOfDay,
  orderBalanceMinor,
  parseIsoDate,
  todayInTimeZone,
  type FulfillmentMode,
  type OrderPaymentStatus,
  type OrderStatus,
  type ProductionLineInput,
  type ProductionRecipeItem,
  type ProductionSummary,
  type SaleUnit,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import {
  loadCapacityRulesTx,
  loadOrderLoadsTx,
  loadPlannedDeliveriesTx,
  type ScheduledSubscriptionDelivery,
} from '../delivery-calendar';
import { allowedOrderSteps } from './orders';
import { dateToParts, formatDateParts, partsToDate, type DateParts } from './quote-internals';

/**
 * Stati che contano nell'agenda: niente borradores né annullati. Gli stessi che occupano un posto
 * nella capienza (M4-2), così «5/6» e il calendario di chi compra contano uguale.
 */
const SCHEDULED: readonly OrderStatus[] = ORDER_LOAD_STATUSES;

/** Da preparare: entra nella Producción del día (un ordine da accettare non ancora). */
const TO_PRODUCE: readonly OrderStatus[] = ['CONFIRMED', 'IN_PREPARATION', 'READY'];

export interface DayOrderDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly status: OrderStatus;
  readonly fulfillmentMode: FulfillmentMode;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly customerName: string;
  readonly recipientName: string | null;
  /** "Av. Madero 120, Centro": solo a domicilio. */
  readonly addressLine: string | null;
  readonly lines: readonly { readonly description: string; readonly quantity: number }[];
  readonly hasCard: boolean;
  /** Fatto da chi compra dalla tienda en línea (segno «Online», M3). */
  readonly placedOnline: boolean;
  readonly balanceMinor: number;
  readonly paymentStatus: OrderPaymentStatus;
  readonly currency: string;
  /** Passi che chi guarda può fare adesso (il servizio li riverifica). */
  readonly nextSteps: readonly OrderStatus[];
}

/**
 * M7-1: una consegna di un abbonamento in programma quel giorno, non ancora un ordine (nasce 2
 * giorni prima): occupa un posto come un ordine.
 */
export interface DaySubscriptionDeliveryDto {
  readonly subscriptionId: string;
  /** «SUS-0012». */
  readonly numberLabel: string;
  readonly customerName: string;
  readonly fulfillmentMode: FulfillmentMode;
}

export interface DayWindowGroup {
  /** null = in giornata. */
  readonly start: string | null;
  readonly end: string | null;
  readonly orders: readonly DayOrderDto[];
  /** M7-1: le consegne degli abbonamenti in programma in questa fascia (non ancora ordini). */
  readonly subscriptionDeliveries: readonly DaySubscriptionDeliveryDto[];
  /** M4-2: ordini al massimo in questa fascia quel giorno (null = senza limite o non è una fascia). */
  readonly capacity: number | null;
}

/** Una chiusura per data (M4-1) come la vede la squadra: le date e la nota. */
export interface ScheduleClosureDto {
  readonly startDate: string;
  readonly endDate: string;
  readonly note: string;
}

export interface OrdersDayDto {
  /** "AAAA-MM-GG" nel calendario della fioreria. */
  readonly date: string;
  readonly isToday: boolean;
  /** M4-1: la chiusura per data che comprende il giorno, o null (gli ordini già presi restano). */
  readonly closure: ScheduleClosureDto | null;
  /**
   * M4-2: gli ordini al massimo quel giorno (null = senza limite) e se valgono quelli di un giorno
   * preparato. Contano tutti gli ordini del giorno (`counts.total`).
   */
  readonly capacity: { readonly daily: number | null; readonly planned: boolean };
  readonly groups: readonly DayWindowGroup[];
  readonly counts: {
    readonly total: number;
    readonly deliveries: number;
    readonly pickups: number;
    /** Ancora da consegnare o ritirare. */
    readonly pending: number;
    /** M7-1: le consegne degli abbonamenti in programma (fuori da `total`, nei conti dei posti). */
    readonly subscriptionDeliveries: number;
  };
  /** Solo ordini confermati, in preparazione o pronti. */
  readonly production: ProductionSummary;
  readonly productionOrders: number;
}

interface LineSnapshotView {
  readonly item?: {
    readonly name: string;
    readonly variety: string | null;
    readonly saleUnit: SaleUnit;
  };
  readonly recipe?: readonly ProductionRecipeItem[];
}

function readSnapshot(value: Prisma.JsonValue | null): LineSnapshotView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as unknown as LineSnapshotView;
}

function parseDay(ctx: TenantContext, raw: unknown): DateParts {
  return parseIsoDate(raw) ?? todayInTimeZone(ctx.timezone);
}

export async function getOrdersDay(ctx: TenantContext, rawDate: unknown): Promise<OrdersDayDto> {
  requirePermission(ctx, 'orders:read');
  const day = parseDay(ctx, rawDate);
  const today = todayInTimeZone(ctx.timezone);
  const rows = await withTenantContext(getDb(), ctx, async (tx) => {
    // M4-1: la chiusura per data che comprende il giorno (gli ordini già presi restano).
    const closure = await tx.deliveryClosure.findFirst({
      where: {
        tenantId: ctx.tenantId,
        startDate: { lte: partsToDate(day) },
        endDate: { gte: partsToDate(day) },
      },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      select: { startDate: true, endDate: true, note: true },
    });
    const orders = await tx.order.findMany({
      where: {
        tenantId: ctx.tenantId,
        scheduledDate: partsToDate(day),
        status: { in: [...SCHEDULED] },
      },
      include: { customer: { select: { displayName: true } } },
      orderBy: [{ windowStartMinutes: { sort: 'asc', nulls: 'first' } }, { number: 'asc' }],
    });
    // In fila: una transazione usa una sola connessione (ADR-053).
    const lines = await tx.orderLine.findMany({
      where: { tenantId: ctx.tenantId, orderId: { in: orders.map((order) => order.id) } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        orderId: true,
        kind: true,
        catalogItemId: true,
        description: true,
        quantity: true,
        snapshot: true,
      },
    });
    // Tempo di armado (ADR-081): quello attuale del catalogo, è una stima per organizzare il giorno.
    const itemIds = [
      ...new Set(lines.map((line) => line.catalogItemId).filter((id): id is string => !!id)),
    ];
    const prepTimes = await tx.catalogItem.findMany({
      where: { tenantId: ctx.tenantId, id: { in: itemIds }, prepMinutes: { not: null } },
      select: { id: true, prepMinutes: true },
    });
    // M4-2: i limiti di quel giorno (di sempre o del giorno preparato).
    const capacityRules = await loadCapacityRulesTx(tx, ctx.tenantId, day, day);
    // M7-1: le consegne degli abbonamenti non ancora ordini (da oggi in poi).
    const scheduled = await loadPlannedDeliveriesTx(tx, ctx.tenantId, day, day);
    return { orders, lines, prepTimes, closure, capacityRules, scheduled };
  });
  const limits = dayLimits(rows.capacityRules, day);

  const linesByOrder = new Map<string, typeof rows.lines>();
  for (const line of rows.lines) {
    linesByOrder.set(line.orderId, [...(linesByOrder.get(line.orderId) ?? []), line]);
  }

  const groups: {
    start: string | null;
    end: string | null;
    startMinutes: number | null;
    orders: DayOrderDto[];
    subscriptionDeliveries: DaySubscriptionDeliveryDto[];
    capacity: number | null;
  }[] = [];
  const groupOf = (startMinutes: number | null, endMinutes: number | null) => {
    const start = startMinutes === null ? null : formatTimeOfDay(startMinutes);
    const end = endMinutes === null ? null : formatTimeOfDay(endMinutes);
    let group = groups.find((candidate) => candidate.start === start && candidate.end === end);
    if (!group) {
      group = {
        start,
        end,
        startMinutes,
        orders: [],
        subscriptionDeliveries: [],
        capacity:
          startMinutes !== null && endMinutes !== null
            ? limits.window({ startMinutes, endMinutes })
            : null,
      };
      groups.push(group);
    }
    return group;
  };
  for (const order of rows.orders) {
    const group = groupOf(order.windowStartMinutes, order.windowEndMinutes);
    const { start, end } = group;
    group.orders.push({
      id: order.id,
      numberLabel: formatOrderNumber(order.number),
      status: order.status,
      fulfillmentMode: order.fulfillmentMode,
      windowStart: start,
      windowEnd: end,
      customerName: order.customer.displayName,
      recipientName: order.recipientName,
      addressLine:
        order.fulfillmentMode === 'DELIVERY' && order.deliveryAddressLine1
          ? [order.deliveryAddressLine1, order.deliveryNeighborhood].filter(Boolean).join(', ')
          : null,
      lines: (linesByOrder.get(order.id) ?? []).map((line) => ({
        description: line.description,
        quantity: line.quantity,
      })),
      hasCard: Boolean(order.cardMessage),
      placedOnline: order.placedOnline,
      balanceMinor: orderBalanceMinor(order.paidMinor, order.totalMinor),
      paymentStatus: order.paymentStatus,
      currency: order.currency,
      nextSteps: allowedOrderSteps(ctx, order.status, order.fulfillmentMode),
    });
  }

  for (const delivery of rows.scheduled) {
    groupOf(
      delivery.window?.startMinutes ?? null,
      delivery.window?.endMinutes ?? null,
    ).subscriptionDeliveries.push(subscriptionDeliveryDto(delivery));
  }
  // In giornata per prima, poi per orario (le fasce con le sole consegne in programma comprese).
  groups.sort((a, b) =>
    a.startMinutes === b.startMinutes
      ? (a.end ?? '').localeCompare(b.end ?? '')
      : a.startMinutes === null
        ? -1
        : b.startMinutes === null
          ? 1
          : a.startMinutes - b.startMinutes,
  );

  const producing = new Set(
    rows.orders.filter((order) => TO_PRODUCE.includes(order.status)).map((order) => order.id),
  );
  const prepByItem = new Map(rows.prepTimes.map((item) => [item.id, item.prepMinutes]));
  const productionLines: ProductionLineInput[] = rows.lines
    .filter((line) => producing.has(line.orderId))
    .map((line) => {
      const snapshot = readSnapshot(line.snapshot);
      return {
        kind: line.kind,
        description: line.description,
        quantity: line.quantity,
        prepMinutes: line.catalogItemId ? (prepByItem.get(line.catalogItemId) ?? null) : null,
        recipe: snapshot?.recipe ?? null,
        item:
          line.kind === 'CATALOG_ITEM' && snapshot?.item
            ? {
                name: snapshot.item.name,
                variety: snapshot.item.variety,
                saleUnit: snapshot.item.saleUnit,
              }
            : null,
      };
    });

  const done = (status: OrderStatus) => status === 'DELIVERED' || status === 'PICKED_UP';
  return {
    date: formatDateParts(day) ?? '',
    isToday: formatDateParts(day) === formatDateParts(today),
    closure: rows.closure ? closureDto(rows.closure) : null,
    capacity: { daily: limits.daily, planned: limits.planned },
    groups: groups.map(({ startMinutes: _startMinutes, ...group }) => group),
    counts: {
      total: rows.orders.length,
      deliveries: rows.orders.filter((order) => order.fulfillmentMode === 'DELIVERY').length,
      pickups: rows.orders.filter((order) => order.fulfillmentMode === 'PICKUP').length,
      pending: rows.orders.filter((order) => !done(order.status)).length,
      subscriptionDeliveries: rows.scheduled.length,
    },
    production: aggregateProduction(productionLines),
    productionOrders: producing.size,
  };
}

function subscriptionDeliveryDto(
  delivery: ScheduledSubscriptionDelivery,
): DaySubscriptionDeliveryDto {
  return {
    subscriptionId: delivery.subscriptionId,
    numberLabel: formatSubscriptionNumber(delivery.number),
    customerName: delivery.customerName,
    fulfillmentMode: delivery.fulfillmentMode,
  };
}

export interface OrdersMonthDto {
  readonly year: number;
  readonly month: number;
  /** Solo i giorni con ordini (o con consegne degli abbonamenti in programma). */
  readonly days: readonly {
    readonly date: string;
    readonly deliveries: number;
    readonly pickups: number;
    /** M7-1: consegne degli abbonamenti in programma, non ancora ordini. */
    readonly subscriptionDeliveries: number;
  }[];
  /** M4-1: le chiusure per data che toccano il mese, in ordine. */
  readonly closures: readonly ScheduleClosureDto[];
  /** M4-2: i giorni del mese con gli ordini al massimo ("AAAA-MM-GG"). */
  readonly fullDays: readonly string[];
  /** M4-2: i giorni preparati del mese, con i loro limiti ("AAAA-MM-GG"). */
  readonly plannedDays: readonly string[];
}

function closureDto(closure: {
  readonly startDate: Date;
  readonly endDate: Date;
  readonly note: string;
}): ScheduleClosureDto {
  return {
    startDate: formatDateParts(dateToParts(closure.startDate)) ?? '',
    endDate: formatDateParts(dateToParts(closure.endDate)) ?? '',
    note: closure.note,
  };
}

/** `rawMonth` = "AAAA-MM"; senza (o non valido) il mese di oggi. */
export async function getOrdersMonth(
  ctx: TenantContext,
  rawMonth: unknown,
): Promise<OrdersMonthDto> {
  requirePermission(ctx, 'orders:read');
  const today = todayInTimeZone(ctx.timezone);
  const match = typeof rawMonth === 'string' ? /^(\d{4})-(\d{2})$/.exec(rawMonth) : null;
  const year = match ? Number(match[1]) : today.year;
  const month = match ? Number(match[2]) : today.month;
  const valid = year >= 1900 && year <= 2200 && month >= 1 && month <= 12;
  const target = valid ? { year, month } : { year: today.year, month: today.month };
  const first = partsToDate({ ...target, day: 1 });
  const last = partsToDate({ ...target, day: daysInMonth(target.year, target.month) });

  const [grouped, closures, capacityRules, loads, scheduled] = await withTenantContext(
    getDb(),
    ctx,
    async (tx) =>
      [
        await tx.order.groupBy({
          by: ['scheduledDate', 'fulfillmentMode'],
          where: {
            tenantId: ctx.tenantId,
            scheduledDate: { gte: first, lte: last },
            status: { in: [...SCHEDULED] },
          },
          _count: { _all: true },
        }),
        await tx.deliveryClosure.findMany({
          where: { tenantId: ctx.tenantId, endDate: { gte: first }, startDate: { lte: last } },
          orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
          select: { startDate: true, endDate: true, note: true },
        }),
        await loadCapacityRulesTx(tx, ctx.tenantId, dateToParts(first)!, dateToParts(last)!),
        await loadOrderLoadsTx(tx, ctx.tenantId, dateToParts(first)!, dateToParts(last)!),
        await loadPlannedDeliveriesTx(tx, ctx.tenantId, dateToParts(first)!, dateToParts(last)!),
      ] as const,
  );
  const days = new Map<
    string,
    { date: string; deliveries: number; pickups: number; subscriptionDeliveries: number }
  >();
  const dayEntry = (date: string) =>
    days.get(date) ?? { date, deliveries: 0, pickups: 0, subscriptionDeliveries: 0 };
  for (const row of grouped) {
    if (!row.scheduledDate) continue;
    const date = row.scheduledDate.toISOString().slice(0, 10);
    const entry = dayEntry(date);
    if (row.fulfillmentMode === 'DELIVERY') entry.deliveries += row._count._all;
    else entry.pickups += row._count._all;
    days.set(date, entry);
  }
  for (const delivery of scheduled) {
    const date = formatDateParts(delivery.date) ?? '';
    const entry = dayEntry(date);
    entry.subscriptionDeliveries += 1;
    days.set(date, entry);
  }
  return {
    year: target.year,
    month: target.month,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    closures: closures.map(closureDto),
    fullDays: loads
      .filter((load) => dayIsFull({ rules: capacityRules, loads }, load.date))
      .map((load) => formatDateParts(load.date) ?? '')
      .sort(),
    plannedDays: capacityRules.plans.map((plan) => formatDateParts(plan.date) ?? '').sort(),
  };
}

// -----------------------------------------------------------------------------
// Stampa del giorno (M3-3): comande e biglietti insieme
// -----------------------------------------------------------------------------

/** Una riga della comanda: cosa preparare, con la distinta del ramo se c'è. */
export interface DayPrintLineDto {
  readonly description: string;
  readonly quantity: number;
  /** Fiori e materiali di UN ramo (dalla distinta salvata nell'ordine); vuoto senza distinta. */
  readonly recipe: readonly {
    readonly name: string;
    readonly variety: string | null;
    readonly quantity: number;
    readonly color: string | null;
  }[];
}

/** Una comanda da stampare: tutto quello che serve per preparare e consegnare l'ordine. */
export interface DayPrintOrderDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly status: OrderStatus;
  readonly fulfillmentMode: FulfillmentMode;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly customerName: string;
  readonly customerPhone: string | null;
  readonly recipientName: string | null;
  readonly recipientPhone: string | null;
  /** Indirizzo in una riga, solo a domicilio. */
  readonly address: string | null;
  readonly deliveryNotes: string | null;
  /** Note interne della fioreria e commenti di chi compra (ordini online). */
  readonly notes: string | null;
  readonly buyerNotes: string | null;
  readonly lines: readonly DayPrintLineDto[];
  readonly card: {
    readonly message: string;
    /** null se anonima o senza firma. */
    readonly signature: string | null;
  } | null;
  readonly assigneeName: string | null;
  readonly placedOnline: boolean;
  /** Da incassare alla consegna o al ritiro (0 se pagato). */
  readonly balanceMinor: number;
  readonly currency: string;
}

export interface DayPrintoutDto {
  /** "AAAA-MM-GG" nel calendario della fioreria. */
  readonly date: string;
  /** Gli ordini da preparare quel giorno (Confermato, In preparazione, Pronto), per fascia. */
  readonly orders: readonly DayPrintOrderDto[];
}

/**
 * «Stampa le comande» e «Stampa i biglietti» di Ordini → Giorno (M3-3): gli ordini da preparare
 * quel giorno, come la Producción del día, con tutto quello che serve a chi li prepara e a chi li
 * porta. I biglietti sono gli stessi ordini con un messaggio. Lo vede tutta la squadra.
 */
export async function getDayPrintout(
  ctx: TenantContext,
  rawDate: unknown,
): Promise<DayPrintoutDto> {
  requirePermission(ctx, 'orders:read');
  const day = parseDay(ctx, rawDate);
  const rows = await withTenantContext(getDb(), ctx, async (tx) => {
    const orders = await tx.order.findMany({
      where: {
        tenantId: ctx.tenantId,
        scheduledDate: partsToDate(day),
        status: { in: [...TO_PRODUCE] },
      },
      include: {
        customer: { select: { displayName: true, phone: true } },
        assignedTo: { select: { user: { select: { name: true } } } },
      },
      orderBy: [{ windowStartMinutes: { sort: 'asc', nulls: 'first' } }, { number: 'asc' }],
    });
    const lines = await tx.orderLine.findMany({
      where: { tenantId: ctx.tenantId, orderId: { in: orders.map((order) => order.id) } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { orderId: true, description: true, quantity: true, snapshot: true },
    });
    return { orders, lines };
  });
  const linesByOrder = new Map<string, DayPrintLineDto[]>();
  for (const line of rows.lines) {
    const recipe = readSnapshot(line.snapshot)?.recipe ?? [];
    linesByOrder.set(line.orderId, [
      ...(linesByOrder.get(line.orderId) ?? []),
      {
        description: line.description,
        quantity: line.quantity,
        recipe: recipe.map((item) => ({
          name: item.name,
          variety: item.variety,
          quantity: item.quantity,
          color: item.color ?? null,
        })),
      },
    ]);
  }
  return {
    date: formatDateParts(day) ?? '',
    orders: rows.orders.map((order) => ({
      id: order.id,
      numberLabel: formatOrderNumber(order.number),
      status: order.status,
      fulfillmentMode: order.fulfillmentMode,
      windowStart:
        order.windowStartMinutes === null ? null : formatTimeOfDay(order.windowStartMinutes),
      windowEnd: order.windowEndMinutes === null ? null : formatTimeOfDay(order.windowEndMinutes),
      customerName: order.customer.displayName,
      customerPhone: order.customer.phone,
      recipientName: order.recipientName,
      recipientPhone: order.recipientPhone,
      address:
        order.fulfillmentMode === 'DELIVERY' && order.deliveryAddressLine1
          ? [
              order.deliveryAddressLine1,
              order.deliveryAddressLine2,
              order.deliveryNeighborhood,
              order.deliveryPostalCode,
              order.deliveryCity,
            ]
              .filter((part) => part && part.trim() !== '')
              .join(', ')
          : null,
      deliveryNotes: order.deliveryNotes,
      notes: order.notes,
      buyerNotes: order.buyerNotes,
      lines: linesByOrder.get(order.id) ?? [],
      card: order.cardMessage
        ? {
            message: order.cardMessage,
            signature: order.cardAnonymous ? null : order.cardSignature,
          }
        : null,
      assigneeName: order.assignedTo?.user.name ?? null,
      placedOnline: order.placedOnline,
      balanceMinor: orderBalanceMinor(order.paidMinor, order.totalMinor),
      currency: order.currency,
    })),
  };
}
