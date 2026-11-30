/**
 * Report → «Abbonamenti» (marketplace M7-2, ADR-095): gli abbonamenti «Fiori ogni settimana» nello
 * stesso mese o anno dei Report (`reports:read`, solo chi gestisce).
 *
 *  - **Adesso:** gli attivi, di cui in pausa oggi; quelli a tempo che finiscono nei prossimi 30
 *    giorni.
 *  - **Nel periodo:** i nuovi, i finiti per motivo, i cambi (mandati a chi ha il conto, accettati,
 *    rifiutati, applicati al banco).
 *  - **Le consegne del periodo** (giorno della consegna): consegnate o ritirate, annullate, saltate
 *    per motivo, in pausa; le vendite consegnate degli abbonamenti.
 *  - **I prossimi 30 giorni** («ricavi ricorrenti stimati», BI-01): le consegne in programma al
 *    prezzo di oggi di ogni abbonamento (PROPOSTO 10), più gli ordini già nati e non ancora chiusi.
 *
 * Le regole delle consegne sono quelle del dominio (in programma, in pausa): le stesse di Ordini →
 * Giorno e del lavoro di ogni giorno. Qui solo le letture, nel contesto della fioreria.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  DELIVERY_SUBSCRIPTION_END_REASONS,
  SUBSCRIPTION_SKIP_REASONS,
  addDays,
  compareDates,
  pausedDeliveriesBetween,
  reportPeriod,
  todayInTimeZone,
  zonedStartOfDay,
  type CalendarDate,
  type DeliverySubscriptionEndReason,
  type ReportPeriod,
  type SubscriptionSkipReason,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { loadPlannedDeliveriesTx } from '../delivery-calendar';
import { loadPausesTx } from '../subscription-pauses';
import { dateToParts, partsToDate } from './quote-internals';

/** I giorni della stima «prossimi 30 giorni», oggi compreso. */
export const SUBSCRIPTION_FORECAST_DAYS = 30;

export interface SubscriptionReportDto {
  readonly period: ReportPeriod;
  readonly currency: string;
  /** Oggi, non nel periodo. */
  readonly now: {
    readonly active: number;
    /** Degli attivi, quelli con una pausa in corso oggi. */
    readonly paused: number;
    /** A tempo, con l'ultima consegna nei prossimi 30 giorni. */
    readonly endingSoon: number;
  };
  /** Nati nel periodo. */
  readonly started: number;
  /** Finiti nel periodo, per motivo. */
  readonly ended: Readonly<Record<DeliverySubscriptionEndReason, number>>;
  readonly changes: {
    /** Mandati a chi ha il conto nel periodo. */
    readonly sent: number;
    readonly accepted: number;
    readonly declined: number;
    /** Applicati subito a un cliente del banco. */
    readonly applied: number;
  };
  /** Le consegne del periodo, per esito. */
  readonly deliveries: {
    readonly delivered: number;
    readonly cancelled: number;
    readonly skipped: Readonly<Record<SubscriptionSkipReason, number>>;
    readonly paused: number;
  };
  /** Le vendite consegnate o ritirate degli abbonamenti nel periodo. */
  readonly salesMinor: number;
  /** I prossimi 30 giorni (da oggi). */
  readonly forecast: {
    /** Le consegne in programma (senza ordine) più gli ordini già nati e non ancora chiusi. */
    readonly deliveries: number;
    /** Il loro valore: il prezzo di oggi dell'abbonamento, o il totale dell'ordine già nato. */
    readonly valueMinor: number;
  };
}

const zeroReasons = <K extends string>(keys: readonly K[]): Record<K, number> =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;

/** L'istante UTC della mezzanotte di un giorno della fioreria. */
function startOf(day: CalendarDate, timeZone: string): Date {
  return zonedStartOfDay(day.year, day.month, day.day, timeZone);
}

export async function getSubscriptionReport(
  ctx: TenantContext,
  input: { readonly mes?: unknown; readonly ano?: unknown } = {},
): Promise<SubscriptionReportDto> {
  requirePermission(ctx, 'reports:read');
  const today = todayInTimeZone(ctx.timezone);
  const period = reportPeriod(input, today);
  const tenantId = ctx.tenantId;
  const from = partsToDate(period.from);
  // `period.to` è il primo giorno dopo il periodo.
  const to = partsToDate(period.to);
  const lastDay = addDays(period.to, -1);
  const momentFrom = startOf(period.from, ctx.timezone);
  const momentTo = startOf(period.to, ctx.timezone);
  const horizon = addDays(today, SUBSCRIPTION_FORECAST_DAYS - 1);
  const delivery = { tenantId, kind: 'DELIVERY' as const };

  return withTenantContext(getDb(), ctx, async (tx) => {
    // Adesso.
    const active = await tx.customerSubscription.count({
      where: { ...delivery, status: { in: ['ACTIVE', 'PAUSED'] } },
    });
    const pausedNow = await tx.customerSubscriptionPause.findMany({
      where: {
        tenantId,
        startDate: { lte: partsToDate(today) },
        OR: [{ resumeDate: null }, { resumeDate: { gt: partsToDate(today) } }],
        subscription: { ...delivery, status: { in: ['ACTIVE', 'PAUSED'] } },
      },
      distinct: ['subscriptionId'],
      select: { subscriptionId: true },
    });
    const endingSoon = await tx.customerSubscription.count({
      where: {
        ...delivery,
        status: { in: ['ACTIVE', 'PAUSED'] },
        endDate: { gte: partsToDate(today), lte: partsToDate(horizon) },
      },
    });

    // Nel periodo.
    const started = await tx.customerSubscription.count({
      where: { ...delivery, createdAt: { gte: momentFrom, lt: momentTo } },
    });
    const endedRows = await tx.customerSubscription.groupBy({
      by: ['endReason'],
      where: { ...delivery, endedAt: { gte: momentFrom, lt: momentTo } },
      _count: { _all: true },
    });
    const ended = zeroReasons(DELIVERY_SUBSCRIPTION_END_REASONS);
    for (const row of endedRows) {
      const reason = row.endReason as DeliverySubscriptionEndReason | null;
      if (reason && reason in ended) ended[reason] += row._count._all;
    }
    const inPeriod = { gte: momentFrom, lt: momentTo };
    const sent = await tx.customerSubscriptionChange.count({
      where: { tenantId, sentAt: inPeriod, NOT: { status: 'APPLIED', answeredAt: null } },
    });
    const accepted = await tx.customerSubscriptionChange.count({
      where: { tenantId, status: 'APPLIED', answeredAt: inPeriod },
    });
    const declined = await tx.customerSubscriptionChange.count({
      where: { tenantId, status: 'DECLINED', answeredAt: inPeriod },
    });
    const applied = await tx.customerSubscriptionChange.count({
      where: { tenantId, status: 'APPLIED', answeredAt: null, appliedAt: inPeriod },
    });

    // Le consegne del periodo.
    const orderOutcomes = await tx.order.groupBy({
      by: ['status'],
      where: {
        tenantId,
        subscriptionId: { not: null },
        subscriptionDate: { gte: from, lt: to },
        status: { in: ['DELIVERED', 'PICKED_UP', 'CANCELLED'] },
      },
      _count: { _all: true },
      _sum: { totalMinor: true },
    });
    let delivered = 0;
    let cancelled = 0;
    let salesMinor = 0;
    for (const row of orderOutcomes) {
      if (row.status === 'CANCELLED') {
        cancelled += row._count._all;
      } else {
        delivered += row._count._all;
        salesMinor += row._sum.totalMinor ?? 0;
      }
    }
    const skipRows = await tx.customerSubscriptionSkip.groupBy({
      by: ['reason'],
      where: { tenantId, undoneAt: null, date: { gte: from, lt: to } },
      _count: { _all: true },
    });
    const skipped = zeroReasons(SUBSCRIPTION_SKIP_REASONS);
    for (const row of skipRows) {
      const reason = row.reason as SubscriptionSkipReason;
      if (reason in skipped) skipped[reason] += row._count._all;
    }
    const paused = await pausedInPeriodTx(tx, tenantId, period.from, lastDay, ctx.timezone);

    // I prossimi 30 giorni.
    const planned = await loadPlannedDeliveriesTx(tx, tenantId, today, horizon);
    const prices = new Map(
      (
        await tx.customerSubscription.findMany({
          where: { ...delivery, id: { in: [...new Set(planned.map((p) => p.subscriptionId))] } },
          select: { id: true, perDeliveryTotalMinor: true },
        })
      ).map((row) => [row.id, row.perDeliveryTotalMinor ?? 0]),
    );
    const openOrders = await tx.order.aggregate({
      where: {
        tenantId,
        subscriptionId: { not: null },
        subscriptionDate: { gte: partsToDate(today), lte: partsToDate(horizon) },
        status: { notIn: ['DELIVERED', 'PICKED_UP', 'CANCELLED'] },
      },
      _count: { _all: true },
      _sum: { totalMinor: true },
    });
    const plannedValue = planned.reduce(
      (sum, delivery) => sum + (prices.get(delivery.subscriptionId) ?? 0),
      0,
    );

    return {
      period,
      currency: ctx.currency,
      now: { active, paused: pausedNow.length, endingSoon },
      started,
      ended,
      changes: { sent, accepted, declined, applied },
      deliveries: { delivered, cancelled, skipped, paused },
      salesMinor,
      forecast: {
        deliveries: planned.length + openOrders._count._all,
        valueMinor: plannedValue + (openOrders._sum.totalMinor ?? 0),
      },
    };
  });
}

/**
 * Le consegne del periodo cadute in una pausa (senza ordine né salto, come il dominio
 * `pausedDeliveriesBetween`), di tutti gli abbonamenti che hanno una pausa nel periodo. Un
 * abbonamento finito conta solo fino al giorno della fine: la sua pausa senza ritorno resta aperta,
 * ma dopo non c'è più niente da consegnare.
 */
async function pausedInPeriodTx(
  tx: TransactionClient,
  tenantId: string,
  first: CalendarDate,
  last: CalendarDate,
  timeZone: string,
): Promise<number> {
  if (compareDates(first, last) > 0) return 0;
  const touched = await tx.customerSubscriptionPause.findMany({
    where: {
      tenantId,
      startDate: { lte: partsToDate(last) },
      OR: [{ resumeDate: null }, { resumeDate: { gt: partsToDate(first) } }],
      subscription: { tenantId, kind: 'DELIVERY' },
    },
    distinct: ['subscriptionId'],
    select: { subscriptionId: true },
  });
  if (touched.length === 0) return 0;
  const ids = touched.map((row) => row.subscriptionId);
  const subscriptions = await tx.customerSubscription.findMany({
    where: { tenantId, id: { in: ids } },
    select: { id: true, weekday: true, startDate: true, endDate: true, endedAt: true },
  });
  const range = { gte: partsToDate(first), lte: partsToDate(last) };
  const skips = await tx.customerSubscriptionSkip.findMany({
    where: { tenantId, subscriptionId: { in: ids }, date: range },
    select: { subscriptionId: true, date: true, reason: true, undoneAt: true },
  });
  const orders = await tx.order.findMany({
    where: { tenantId, subscriptionId: { in: ids }, subscriptionDate: range },
    select: { subscriptionId: true, subscriptionDate: true },
  });
  const pauses = await loadPausesTx(tx, tenantId, ids, first, last);
  let count = 0;
  for (const subscription of subscriptions) {
    if (subscription.weekday === null) continue;
    const planEnd = dateToParts(subscription.endDate);
    const endedOn = subscription.endedAt ? todayInTimeZone(timeZone, subscription.endedAt) : null;
    const endDate =
      endedOn && (planEnd === null || compareDates(endedOn, planEnd) < 0) ? endedOn : planEnd;
    count += pausedDeliveriesBetween({
      schedule: {
        weekday: subscription.weekday,
        startDate: dateToParts(subscription.startDate)!,
        endDate,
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
      pauses: pauses.get(subscription.id) ?? [],
      from: first,
      to: last,
    }).length;
  }
  return count;
}
