/**
 * Le regole dei giorni degli ordini online di una fioreria (marketplace M4-1, ADR-093), lette in un
 * posto solo, dentro la transazione di chi le usa: modulo d'ordine, invio, vetrina, anteprima,
 * ricerca, pagina dell'ordine, lavoro di ogni giorno. Le regole vere sono nel dominio
 * (`marketplaceDateProblem`, `marketplaceWindowProblem`, `orderCalendar`, `pendingOrderDeadline`);
 * qui si leggono i dati della fioreria che servono, con l'ora di adesso nel suo fuso.
 */
import type { TransactionClient } from '@floral/db';
import {
  MARKETPLACE_ORDER_LIMITS,
  ORDER_LOAD_STATUSES,
  addDays,
  addPlannedLoads,
  compareDates,
  formatTimeOfDay,
  isWeekday,
  orderCalendar,
  plannedSubscriptionDeliveries,
  toIsoDate,
  todayInTimeZone,
  zonedClock,
  type CalendarDate,
  type CapacityState,
  type DayLoad,
  type DeliveryClosedRules,
  type DeliveryClosureRule,
  type DeliveryWindowRule,
  type FulfillmentMode,
  type MarketplaceDayRules,
  type OrderDayStatus,
  type PlannedDelivery,
  type SubscriptionSkipReason,
  type Weekday,
} from '@floral/domain';
import { dateToParts, partsToDate } from './services/quote-internals';
import { loadPausesTx } from './subscription-pauses';

/**
 * I giorni per accettare un ordine online della fioreria (1–3, `OnlineStore.acceptDays`): 3 se la
 * fioreria non ha ancora salvato il negozio online. Le funzioni SQL della scadenza leggono la stessa
 * colonna con lo stesso valore di riserva.
 */
export async function shopAcceptDaysTx(tx: TransactionClient, tenantId: string): Promise<number> {
  const store = await tx.onlineStore.findUnique({
    where: { tenantId },
    select: { acceptDays: true },
  });
  return store?.acceptDays ?? MARKETPLACE_ORDER_LIMITS.acceptDays;
}

/** Le regole dei giorni di una fioreria, adesso. */
export interface ShopOrderDays {
  readonly timezone: string;
  /** Oggi e l'ora di adesso nel fuso della fioreria, anticipo, giorni chiusi, chiusure, ora limite. */
  readonly rules: MarketplaceDayRules & {
    readonly closures: readonly DeliveryClosureRule[];
    readonly sameDayCutoffMinutes: number | null;
  };
  /** Le fasce della fioreria con i loro giorni, in ordine di orario. */
  readonly windows: readonly DeliveryWindowRule[];
  readonly acceptDays: number;
  readonly offersDelivery: boolean;
  readonly offersPickup: boolean;
  /** M4-2: i limiti di ordini (di sempre e dei giorni preparati) e i conti dei prossimi 60 giorni. */
  readonly capacity: CapacityState;
}

/**
 * I conti degli ordini in programma (`ORDER_LOAD_STATUSES`) per giorno e orario, da `from` a `to`
 * compresi, più le consegne degli abbonamenti che non sono ancora un ordine (M7-1, PROPOSTO 7: un
 * posto ciascuna; nato l'ordine conta l'ordine, mai tutte e due). `excludeOrderId`: l'ordine che si
 * sta cambiando al banco non conta.
 */
export async function loadOrderLoadsTx(
  tx: TransactionClient,
  tenantId: string,
  from: CalendarDate,
  to: CalendarDate,
  options: { readonly excludeOrderId?: string } = {},
): Promise<DayLoad[]> {
  const orders = await loadOrdersOnlyLoadsTx(tx, tenantId, from, to, options);
  const planned = await loadPlannedDeliveriesTx(tx, tenantId, from, to);
  return planned.length > 0 ? addPlannedLoads(orders, planned) : orders;
}

/** I conti dei soli ordini (senza le consegne in programma degli abbonamenti). */
async function loadOrdersOnlyLoadsTx(
  tx: TransactionClient,
  tenantId: string,
  from: CalendarDate,
  to: CalendarDate,
  options: { readonly excludeOrderId?: string },
): Promise<DayLoad[]> {
  const grouped = await tx.order.groupBy({
    by: ['scheduledDate', 'windowStartMinutes', 'windowEndMinutes'],
    where: {
      tenantId,
      scheduledDate: { gte: partsToDate(from), lte: partsToDate(to) },
      status: { in: [...ORDER_LOAD_STATUSES] },
      ...(options.excludeOrderId ? { id: { not: options.excludeOrderId } } : {}),
    },
    _count: { _all: true },
  });
  const byDay = new Map<
    string,
    { date: CalendarDate; total: number; windows: DayLoad['windows'] }
  >();
  for (const row of grouped) {
    const date = row.scheduledDate ? dateToParts(row.scheduledDate) : null;
    if (!date) continue;
    const key = toIsoDate(date);
    const day = byDay.get(key) ?? { date, total: 0, windows: [] };
    const count = row._count._all;
    const windows =
      row.windowStartMinutes !== null && row.windowEndMinutes !== null
        ? [
            ...day.windows,
            { startMinutes: row.windowStartMinutes, endMinutes: row.windowEndMinutes, count },
          ]
        : day.windows;
    byDay.set(key, { date, total: day.total + count, windows });
  }
  return [...byDay.values()];
}

/** Una consegna in programma di un abbonamento (M7-1), non ancora un ordine. */
export interface ScheduledSubscriptionDelivery extends PlannedDelivery {
  readonly subscriptionId: string;
  readonly number: number;
  readonly customerName: string;
  readonly fulfillmentMode: FulfillmentMode;
}

/**
 * Le consegne in programma degli abbonamenti di consegne attivi fra `from` e `to` (da oggi in poi:
 * nel passato una consegna senza ordine non è «in programma»), senza quelle che hanno già il loro
 * ordine, quelle saltate e i giorni chiusi: le regole sono quelle del dominio
 * (`plannedSubscriptionDeliveries`), le stesse del lavoro che crea gli ordini.
 */
export async function loadPlannedDeliveriesTx(
  tx: TransactionClient,
  tenantId: string,
  from: CalendarDate,
  to: CalendarDate,
): Promise<ScheduledSubscriptionDelivery[]> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  const today = todayInTimeZone(tenant.timezone);
  const start = compareDates(from, today) < 0 ? today : from;
  if (compareDates(start, to) > 0) return [];
  const subscriptions = await tx.customerSubscription.findMany({
    where: {
      tenantId,
      kind: 'DELIVERY',
      status: 'ACTIVE',
      startDate: { lte: partsToDate(to) },
      OR: [{ endDate: null }, { endDate: { gte: partsToDate(start) } }],
    },
    orderBy: { number: 'asc' },
    select: {
      id: true,
      number: true,
      weekday: true,
      startDate: true,
      endDate: true,
      windowStartMinutes: true,
      windowEndMinutes: true,
      fulfillmentMode: true,
      customer: { select: { displayName: true } },
    },
  });
  if (subscriptions.length === 0) return [];
  const ids = subscriptions.map((subscription) => subscription.id);
  const skips = await tx.customerSubscriptionSkip.findMany({
    where: {
      tenantId,
      subscriptionId: { in: ids },
      date: { gte: partsToDate(start), lte: partsToDate(to) },
    },
    select: { subscriptionId: true, date: true, reason: true, undoneAt: true },
  });
  const orders = await tx.order.findMany({
    where: {
      tenantId,
      subscriptionId: { in: ids },
      subscriptionDate: { gte: partsToDate(start), lte: partsToDate(to) },
    },
    select: { subscriptionId: true, subscriptionDate: true },
  });
  const rules = await loadWeeklyRulesTx(tx, tenantId, start, to);
  const pauses = await loadPausesTx(tx, tenantId, ids, start, to);
  const closed: DeliveryClosedRules = {
    closedWeekdays: rules.closedWeekdays,
    closures: rules.closures,
  };
  return subscriptions.flatMap((subscription) => {
    if (subscription.weekday === null || subscription.fulfillmentMode === null) return [];
    const window =
      subscription.windowStartMinutes !== null && subscription.windowEndMinutes !== null
        ? {
            startMinutes: subscription.windowStartMinutes,
            endMinutes: subscription.windowEndMinutes,
          }
        : null;
    return plannedSubscriptionDeliveries({
      schedule: {
        weekday: subscription.weekday,
        startDate: dateToParts(subscription.startDate)!,
        endDate: dateToParts(subscription.endDate),
      },
      skips: skips
        .filter((skip) => skip.subscriptionId === subscription.id)
        .map((skip) => ({
          date: dateToParts(skip.date)!,
          reason: skip.reason as SubscriptionSkipReason,
          undone: skip.undoneAt !== null,
        })),
      orderedDates: orders
        .filter((order) => order.subscriptionId === subscription.id)
        .map((order) => dateToParts(order.subscriptionDate)!),
      closed,
      pauses: pauses.get(subscription.id) ?? [],
      from: start,
      to,
      window,
    }).map((planned) => ({
      ...planned,
      subscriptionId: subscription.id,
      number: subscription.number,
      customerName: subscription.customer.displayName,
      fulfillmentMode: subscription.fulfillmentMode!,
    }));
  });
}

/**
 * I limiti di ordini della fioreria (M4-2): quello del giorno, quelli delle fasce e i giorni
 * preparati da `from` a `to`.
 */
export async function loadCapacityRulesTx(
  tx: TransactionClient,
  tenantId: string,
  from: CalendarDate,
  to: CalendarDate,
): Promise<CapacityState['rules']> {
  const [tenant, windows, plans] = await Promise.all([
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { deliveryDailyCapacity: true },
    }),
    tx.deliveryWindow.findMany({
      where: { tenantId },
      select: { id: true, startMinutes: true, endMinutes: true, capacity: true },
    }),
    tx.deliveryDayPlan.findMany({
      where: { tenantId, date: { gte: partsToDate(from), lte: partsToDate(to) } },
      select: {
        date: true,
        dailyCapacity: true,
        windows: { select: { windowId: true, capacity: true } },
      },
    }),
  ]);
  return {
    daily: tenant.deliveryDailyCapacity,
    windows,
    plans: plans.map((plan) => ({
      date: dateToParts(plan.date)!,
      daily: plan.dailyCapacity,
      windows: plan.windows,
    })),
  };
}

/**
 * Le regole dei giorni della fioreria per gli ordini online, con le chiusure che toccano i prossimi
 * 60 giorni (gli unici che si possono scegliere). Senza la riga del negozio valgono i valori
 * iniziali (anticipo 1, tutti e due i modi, 3 giorni per accettare).
 */
export async function loadOrderDaysTx(
  tx: TransactionClient,
  tenantId: string,
  now: Date = new Date(),
): Promise<ShopOrderDays> {
  const [tenant, store, windows] = await Promise.all([
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true, deliveryClosedWeekdays: true },
    }),
    tx.onlineStore.findUnique({
      where: { tenantId },
      select: {
        minLeadDays: true,
        sameDayCutoffMinutes: true,
        acceptDays: true,
        offersDelivery: true,
        offersPickup: true,
      },
    }),
    tx.deliveryWindow.findMany({
      where: { tenantId },
      orderBy: [{ startMinutes: 'asc' }, { endMinutes: 'asc' }],
      select: { startMinutes: true, endMinutes: true, weekdays: true },
    }),
  ]);
  const clock = zonedClock(now, tenant.timezone);
  const last = addDays(clock.today, MARKETPLACE_ORDER_LIMITS.scheduleDaysMax);
  const closures = await tx.deliveryClosure.findMany({
    where: {
      tenantId,
      endDate: { gte: partsToDate(clock.today) },
      startDate: { lte: partsToDate(last) },
    },
    orderBy: [{ startDate: 'asc' }, { endDate: 'asc' }],
    select: { startDate: true, endDate: true },
  });
  // In fila: una transazione usa una sola connessione (ADR-053).
  const capacityRules = await loadCapacityRulesTx(tx, tenantId, clock.today, last);
  const loads = await loadOrderLoadsTx(tx, tenantId, clock.today, last);
  return {
    timezone: tenant.timezone,
    rules: {
      today: clock.today,
      nowMinutes: clock.minutes,
      minLeadDays: store?.minLeadDays ?? 1,
      closedWeekdays: tenant.deliveryClosedWeekdays,
      closures: closures.map((closure) => ({
        startDate: dateToParts(closure.startDate)!,
        endDate: dateToParts(closure.endDate)!,
      })),
      sameDayCutoffMinutes: store?.sameDayCutoffMinutes ?? null,
    },
    windows,
    acceptDays: store?.acceptDays ?? MARKETPLACE_ORDER_LIMITS.acceptDays,
    offersDelivery: store?.offersDelivery ?? true,
    offersPickup: store?.offersPickup ?? true,
    capacity: { rules: capacityRules, loads },
  };
}

/**
 * M7-1 «Fiori ogni settimana»: i giorni chiusi, le chiusure che toccano i giorni da `from` a `to` e
 * le fasce con i loro giorni. Le usano il piano della settimana (preventivo e modulo di chi compra)
 * e le consegne degli abbonamenti.
 */
export interface ShopWeeklyRules extends DeliveryClosedRules {
  readonly timezone: string;
  readonly windows: readonly DeliveryWindowRule[];
}

export async function loadWeeklyRulesTx(
  tx: TransactionClient,
  tenantId: string,
  from: CalendarDate,
  to: CalendarDate,
): Promise<ShopWeeklyRules> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true, deliveryClosedWeekdays: true },
  });
  const windows = await tx.deliveryWindow.findMany({
    where: { tenantId },
    orderBy: [{ startMinutes: 'asc' }, { endMinutes: 'asc' }],
    select: { startMinutes: true, endMinutes: true, weekdays: true },
  });
  const closures = await tx.deliveryClosure.findMany({
    where: { tenantId, endDate: { gte: partsToDate(from) }, startDate: { lte: partsToDate(to) } },
    orderBy: [{ startDate: 'asc' }, { endDate: 'asc' }],
    select: { startDate: true, endDate: true },
  });
  return {
    timezone: tenant.timezone,
    closedWeekdays: tenant.deliveryClosedWeekdays,
    closures: closures.map((closure) => ({
      startDate: dateToParts(closure.startDate)!,
      endDate: dateToParts(closure.endDate)!,
    })),
    windows,
  };
}

/** Una fascia come la mostra chi compra: l'orario e i giorni in cui vale. */
export interface WindowDto {
  /** "HH:MM" nel fuso della fioreria. */
  readonly start: string;
  readonly end: string;
  /** 0 = domenica … 6 = sabato. */
  readonly weekdays: readonly Weekday[];
}

export function windowDto(window: DeliveryWindowRule): WindowDto {
  return {
    start: formatTimeOfDay(window.startMinutes),
    end: formatTimeOfDay(window.endMinutes),
    weekdays: window.weekdays.filter(isWeekday),
  };
}

/** Un giorno del calendario del modulo d'ordine (M4-1). */
export interface OrderCalendarDayDto {
  /** "AAAA-MM-GG". */
  readonly date: string;
  readonly status: OrderDayStatus;
  /** Le fasce di quel giorno ("HH:MM"); `full` (M4-2): piena, non si sceglie. */
  readonly windows: readonly {
    readonly start: string;
    readonly end: string;
    readonly full: boolean;
  }[];
}

/** I 60 giorni del calendario di chi compra, con lo stato e le fasce di ciascuno. */
export function orderCalendarDto(days: ShopOrderDays): OrderCalendarDayDto[] {
  return orderCalendar(days.rules, days.windows, days.capacity).map((day) => ({
    date: toIsoDate(day.date),
    status: day.status,
    windows: day.windows.map((window) => ({
      start: formatTimeOfDay(window.startMinutes),
      end: formatTimeOfDay(window.endMinutes),
      full: window.full,
    })),
  }));
}

/** La prima chiusura che non è ancora finita, nei prossimi 60 giorni (solo le date), o null. */
export function nextClosureDto(
  days: ShopOrderDays,
): { readonly startDate: string; readonly endDate: string } | null {
  const [first] = days.rules.closures;
  return first
    ? { startDate: toIsoDate(first.startDate), endDate: toIsoDate(first.endDate) }
    : null;
}
