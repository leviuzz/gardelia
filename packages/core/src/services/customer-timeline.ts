/**
 * Cronologia del cliente [CRM-01]: preventivi, ordini (nascita, conferma, consegna o ritiro,
 * annullamento), pagamenti e promozioni in una sola linea del tempo, dalla più recente; con Floral
 * Care visite e addebiti, e gli abbonamenti «Fiori ogni settimana» (M7-2).
 *
 *  - Solo lettura: ogni evento viene dalla tabella del suo modulo (preventivi, ordini, promozioni),
 *    senza toccarne il codice; i moduli che l'utente non può vedere non compaiono.
 *  - "Ver más" allarga la pagina (20, 40, … fino a 200): ogni fonte dà al massimo quel numero di
 *    eventi, si uniscono, si ordinano e si taglia.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  CUSTOMER_TIMELINE_ORDER_STATUSES,
  compareDates,
  formatCareChargeNumber,
  formatSubscriptionNumber,
  customerTimelineLimit,
  formatOrderNumber,
  formatQuoteNumber,
  isUuid,
  todayInTimeZone,
  type CarePaymentKind,
  type DeliverySubscriptionEndReason,
  type FulfillmentMode,
  type OccasionType,
  type OrderPaymentKind,
  type OrderStatus,
  type PaymentMethod,
  type QuoteStatus,
} from '@floral/domain';
import { notFound } from '../audit';
import { dateToParts } from './quote-internals';
import { hasPermission, requirePermission } from '../authorization';
import { getEntitlements } from './billing';
import type { TenantContext } from '../context';
import { NotFoundError } from '../errors';

interface TimelineBase {
  /** Chiave stabile dell'evento (tipo e id della riga d'origine). */
  readonly id: string;
  readonly at: Date;
}

export type CustomerTimelineEvent =
  | (TimelineBase & { readonly kind: 'customer_created' })
  | (TimelineBase & {
      readonly kind: 'quote_created';
      readonly quoteId: string;
      readonly number: string;
      readonly title: string | null;
      readonly totalMinor: number;
      readonly currency: string;
    })
  | (TimelineBase & {
      readonly kind: 'quote_status';
      readonly quoteId: string;
      readonly number: string;
      readonly status: QuoteStatus;
    })
  | (TimelineBase & {
      readonly kind: 'order_status';
      readonly orderId: string;
      readonly number: string;
      readonly status: OrderStatus;
      /** true: è la nascita dell'ordine (con lo stato in cui è nato). */
      readonly created: boolean;
      readonly fulfillmentMode: FulfillmentMode;
      readonly totalMinor: number;
      readonly currency: string;
      readonly note: string | null;
    })
  | (TimelineBase & {
      readonly kind: 'payment';
      readonly orderId: string;
      readonly number: string;
      readonly paymentKind: OrderPaymentKind;
      readonly method: PaymentMethod;
      readonly amountMinor: number;
      readonly currency: string;
    })
  | (TimelineBase & {
      readonly kind: 'promo_sent';
      readonly code: string;
      readonly occasionType: OccasionType;
      readonly occasionLabel: string | null;
    })
  | (TimelineBase & { readonly kind: 'promo_redeemed'; readonly code: string })
  | (TimelineBase & {
      /** Visita di Floral Care chiusa (ADR-078): hecha o no realizada. */
      readonly kind: 'care_visit';
      readonly visitId: string;
      readonly subscriptionId: string;
      readonly number: string;
      readonly status: 'DONE' | 'NOT_DONE';
    })
  | (TimelineBase & {
      /** Cargo del mese di un contratto (ADR-082): solo per chi gestisce i soldi. */
      readonly kind: 'care_charge';
      readonly chargeId: string;
      readonly subscriptionId: string;
      readonly number: string;
      /** Il mese ("2026-11-01"). */
      readonly period: string;
      readonly totalMinor: number;
      readonly currency: string;
    })
  | (TimelineBase & {
      /** Pagamento, storno o devolución di Floral Care (ADR-082): solo per chi gestisce i soldi. */
      readonly kind: 'care_payment';
      readonly paymentId: string;
      readonly paymentKind: CarePaymentKind;
      readonly method: PaymentMethod;
      readonly amountMinor: number;
      readonly currency: string;
    })
  | (TimelineBase & {
      /**
       * M7-2: un abbonamento «Fiori ogni settimana»: inizio, pausa e ripresa, cambi (mandato,
       * accettato, rifiutato, applicato al banco) e fine con il motivo. Non i salti (uno a
       * settimana: sono nella pagina dell'abbonamento).
       */
      readonly kind: 'delivery_subscription';
      readonly subscriptionId: string;
      readonly number: string;
      readonly event: DeliverySubscriptionTimelineEvent;
      /** Pausa o ripresa dal conto di chi compra. */
      readonly byBuyer: boolean;
      /** PAUSED: la prima consegna in pausa ("AAAA-MM-GG"). */
      readonly date: string | null;
      /** ENDED: perché è finito. */
      readonly endReason: DeliverySubscriptionEndReason | null;
    })
  | (TimelineBase & {
      /**
       * ADR-097 (V1 riga 4): un contratto di Floral Care confermato, messo in pausa, ripreso (o con
       * la pausa annullata prima di cominciare) e terminato.
       */
      readonly kind: 'care_contract';
      readonly subscriptionId: string;
      readonly number: string;
      readonly event: CareContractTimelineEvent;
      /** PAUSED: il primo giorno di pausa; RESUMED: il giorno in cui tornano le visite. */
      readonly date: string | null;
    });

/** Gli eventi di un contratto di Floral Care nella cronologia (ADR-097). */
export type CareContractTimelineEvent =
  'STARTED' | 'PAUSED' | 'RESUMED' | 'PAUSE_CANCELLED' | 'ENDED';

/** Gli eventi di un abbonamento di consegne nella cronologia (M7-2). */
export type DeliverySubscriptionTimelineEvent =
  | 'STARTED'
  | 'PAUSED'
  | 'RESUMED'
  | 'CHANGE_SENT'
  | 'CHANGE_ACCEPTED'
  | 'CHANGE_DECLINED'
  | 'CHANGE_APPLIED'
  | 'ENDED';

export interface CustomerTimelineResult {
  readonly events: readonly CustomerTimelineEvent[];
  /** Ci sono eventi più vecchi oltre quelli mostrati. */
  readonly hasMore: boolean;
  readonly limit: number;
}

/**
 * Cronologia di un cliente della fioreria del contesto (404 per un cliente di un'altra fioreria).
 * `rawLimit`: quanti eventi mostrare (`?historial=`), multipli di 20 fino a 200.
 */
export async function getCustomerTimeline(
  ctx: TenantContext,
  customerId: string,
  rawLimit?: unknown,
): Promise<CustomerTimelineResult> {
  requirePermission(ctx, 'customers:read');
  if (!isUuid(customerId)) throw new NotFoundError('Customer');
  const limit = customerTimelineLimit(rawLimit);
  const canQuotes = hasPermission(ctx, 'quotes:read');
  const canOrders = hasPermission(ctx, 'orders:read');
  const canCare = hasPermission(ctx, 'subscriptions:read');
  const canCareMoney = hasPermission(ctx, 'subscriptions:payments');
  const tenantId = ctx.tenantId;

  const events = await withTenantContext(getDb(), ctx, async (tx) => {
    const customer = await tx.customer.findFirst({
      where: { id: customerId, tenantId },
      select: { id: true, createdAt: true },
    });
    if (!customer) return null;
    const collected: CustomerTimelineEvent[] = [
      { kind: 'customer_created', id: `customer:${customer.id}`, at: customer.createdAt },
    ];

    if (canQuotes) {
      const created = await tx.quote.findMany({
        where: { tenantId, customerId },
        select: {
          id: true,
          number: true,
          title: true,
          totalMinor: true,
          currency: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const quote of created) {
        collected.push({
          kind: 'quote_created',
          id: `quote:${quote.id}`,
          at: quote.createdAt,
          quoteId: quote.id,
          number: formatQuoteNumber(quote.number),
          title: quote.title,
          totalMinor: quote.totalMinor,
          currency: quote.currency,
        });
      }
      // Lo stato attuale del preventivo, quando non è più una bozza (il preventivo non ha uno
      // storico degli stati: si mostra l'ultimo cambio).
      const changed = await tx.quote.findMany({
        where: { tenantId, customerId, status: { not: 'DRAFT' }, statusChangedAt: { not: null } },
        select: { id: true, number: true, status: true, statusChangedAt: true },
        orderBy: [{ statusChangedAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const quote of changed) {
        if (!quote.statusChangedAt) continue;
        collected.push({
          kind: 'quote_status',
          id: `quote-status:${quote.id}`,
          at: quote.statusChangedAt,
          quoteId: quote.id,
          number: formatQuoteNumber(quote.number),
          status: quote.status,
        });
      }
    }

    if (canOrders) {
      const steps = await tx.orderStatusEvent.findMany({
        where: {
          tenantId,
          order: { tenantId, customerId },
          OR: [{ fromStatus: null }, { toStatus: { in: [...CUSTOMER_TIMELINE_ORDER_STATUSES] } }],
        },
        select: {
          id: true,
          fromStatus: true,
          toStatus: true,
          note: true,
          createdAt: true,
          order: {
            select: {
              id: true,
              number: true,
              fulfillmentMode: true,
              totalMinor: true,
              currency: true,
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const step of steps) {
        collected.push({
          kind: 'order_status',
          id: `order-status:${step.id}`,
          at: step.createdAt,
          orderId: step.order.id,
          number: formatOrderNumber(step.order.number),
          status: step.toStatus,
          created: step.fromStatus === null,
          fulfillmentMode: step.order.fulfillmentMode,
          totalMinor: step.order.totalMinor,
          currency: step.order.currency,
          note: step.note,
        });
      }
      const payments = await tx.orderPayment.findMany({
        where: { tenantId, order: { tenantId, customerId } },
        select: {
          id: true,
          kind: true,
          method: true,
          amountMinor: true,
          createdAt: true,
          order: { select: { id: true, number: true, currency: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const payment of payments) {
        collected.push({
          kind: 'payment',
          id: `payment:${payment.id}`,
          at: payment.createdAt,
          orderId: payment.order.id,
          number: formatOrderNumber(payment.order.number),
          paymentKind: payment.kind,
          method: payment.method,
          amountMinor: payment.amountMinor,
          currency: payment.order.currency,
        });
      }
    }

    // Promozioni delle date speciali (ADR-047/048): visibili a chi vede il cliente, come nella scheda.
    const sent = await tx.occasionPromoEmail.findMany({
      where: { tenantId, customerId, status: 'SENT', sentAt: { not: null } },
      select: {
        id: true,
        code: true,
        sentAt: true,
        occasion: { select: { type: true, label: true } },
      },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    for (const promo of sent) {
      if (!promo.sentAt) continue;
      collected.push({
        kind: 'promo_sent',
        id: `promo:${promo.id}`,
        at: promo.sentAt,
        code: promo.code,
        occasionType: promo.occasion.type,
        occasionLabel: promo.occasion.label,
      });
    }
    const redeemed = await tx.occasionPromoEmail.findMany({
      where: { tenantId, customerId, redeemedAt: { not: null } },
      select: { id: true, code: true, redeemedAt: true },
      orderBy: [{ redeemedAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    for (const promo of redeemed) {
      if (!promo.redeemedAt) continue;
      collected.push({
        kind: 'promo_redeemed',
        id: `promo-redeemed:${promo.id}`,
        at: promo.redeemedAt,
        code: promo.code,
      });
    }

    // Floral Care nel piano: una lettura sola per le visite e per i contratti.
    const careInPlan = canCare && (await getEntitlements(ctx, tx)).floralCare;
    // Visite di Floral Care chiuse (ADR-078): per chi vede i contratti, se la fioreria ha il piano.
    if (careInPlan) {
      const visits = await tx.careVisit.findMany({
        where: {
          tenantId,
          status: { in: ['DONE', 'NOT_DONE'] },
          finishedAt: { not: null },
          subscription: { tenantId, customerId },
        },
        select: {
          id: true,
          status: true,
          finishedAt: true,
          subscriptionId: true,
          subscription: { select: { number: true } },
        },
        orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const visit of visits) {
        if (!visit.finishedAt) continue;
        collected.push({
          kind: 'care_visit',
          id: `care-visit:${visit.id}`,
          at: visit.finishedAt,
          visitId: visit.id,
          subscriptionId: visit.subscriptionId,
          number: formatSubscriptionNumber(visit.subscription.number),
          status: visit.status === 'DONE' ? 'DONE' : 'NOT_DONE',
        });
      }
    }

    // ADR-097: inizio, pause e fine dei contratti di Floral Care, come le visite.
    if (careInPlan) {
      collected.push(
        ...(await careContractEventsTx(tx, tenantId, customerId, limit, ctx.timezone)),
      );
    }

    // M7-2: gli abbonamenti «Fiori ogni settimana», per chi vede gli abbonamenti (anche senza il
    // piano: quelli attivi continuano).
    if (canCare) {
      collected.push(...(await deliverySubscriptionEventsTx(tx, tenantId, customerId, limit)));
    }

    // Cargos e movimenti di Floral Care (ADR-082): per chi gestisce i soldi, anche senza il piano
    // (i contratti firmati si cobran lo stesso). Solo i movimenti registrati.
    if (canCareMoney) {
      const charges = await tx.careCharge.findMany({
        where: { tenantId, customerId },
        select: {
          id: true,
          number: true,
          period: true,
          totalMinor: true,
          currency: true,
          createdAt: true,
          subscriptionId: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const charge of charges) {
        collected.push({
          kind: 'care_charge',
          id: `care-charge:${charge.id}`,
          at: charge.createdAt,
          chargeId: charge.id,
          subscriptionId: charge.subscriptionId,
          number: formatCareChargeNumber(charge.number),
          period: charge.period.toISOString().slice(0, 10),
          totalMinor: charge.totalMinor,
          currency: charge.currency,
        });
      }
      const movements = await tx.carePayment.findMany({
        where: { tenantId, customerId, status: 'RECORDED' },
        select: {
          id: true,
          kind: true,
          method: true,
          amountMinor: true,
          currency: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      for (const movement of movements) {
        collected.push({
          kind: 'care_payment',
          id: `care-payment:${movement.id}`,
          at: movement.createdAt,
          paymentId: movement.id,
          paymentKind: movement.kind,
          method: movement.method,
          amountMinor: movement.amountMinor,
          currency: movement.currency,
        });
      }
    }
    return collected;
  });
  if (!events) return notFound(ctx, 'Customer', customerId);

  // Dal più recente; a parità d'istante, l'ordine d'inserimento resta (sort stabile).
  const sorted = [...events].sort((a, b) => b.at.getTime() - a.at.getTime());
  return { events: sorted.slice(0, limit), hasMore: sorted.length > limit, limit };
}

/**
 * Gli eventi dei contratti di Floral Care del cliente (ADR-097): la conferma e la fine dal
 * contratto (non le bozze), la pausa e la ripresa dalle pause. Ogni fonte dà al massimo `limit`
 * eventi.
 */
async function careContractEventsTx(
  tx: TransactionClient,
  tenantId: string,
  customerId: string,
  limit: number,
  timeZone: string,
): Promise<CustomerTimelineEvent[]> {
  const events: CustomerTimelineEvent[] = [];
  const base = (
    id: string,
    at: Date,
    subscription: { readonly id: string; readonly number: number },
    event: CareContractTimelineEvent,
    date: Date | null = null,
  ): CustomerTimelineEvent => ({
    kind: 'care_contract',
    id,
    at,
    subscriptionId: subscription.id,
    number: formatSubscriptionNumber(subscription.number),
    event,
    date: date ? date.toISOString().slice(0, 10) : null,
  });
  const ofCustomer = { tenantId, customerId, kind: 'CARE' as const };

  const started = await tx.customerSubscription.findMany({
    where: { ...ofCustomer, confirmedAt: { not: null } },
    select: { id: true, number: true, confirmedAt: true },
    orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const row of started) {
    if (!row.confirmedAt) continue;
    events.push(base(`care-contract:${row.id}`, row.confirmedAt, row, 'STARTED'));
  }
  const ended = await tx.customerSubscription.findMany({
    where: { ...ofCustomer, status: 'ENDED', endedAt: { not: null } },
    select: { id: true, number: true, endedAt: true },
    orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const row of ended) {
    if (!row.endedAt) continue;
    events.push(base(`care-contract-end:${row.id}`, row.endedAt, row, 'ENDED'));
  }

  const subscription = { select: { id: true, number: true } } as const;
  const pauses = await tx.customerSubscriptionPause.findMany({
    where: { tenantId, subscription: ofCustomer },
    select: { id: true, startDate: true, createdAt: true, subscription },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const pause of pauses) {
    events.push(
      base(
        `care-pause:${pause.id}`,
        pause.createdAt,
        pause.subscription,
        'PAUSED',
        pause.startDate,
      ),
    );
  }
  const resumed = await tx.customerSubscriptionPause.findMany({
    where: { tenantId, endedAt: { not: null }, subscription: ofCustomer },
    select: { id: true, startDate: true, resumeDate: true, endedAt: true, subscription },
    orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const pause of resumed) {
    if (!pause.endedAt) continue;
    // Tolta prima del suo primo giorno (nel giorno della fioreria) = annullata, come dice il
    // servizio a chi la toglie (`resumeCareContract`); se no ripresa, con il giorno in cui tornano
    // le visite.
    const cancelled =
      compareDates(todayInTimeZone(timeZone, pause.endedAt), dateToParts(pause.startDate)!) < 0;
    events.push(
      base(
        `care-resume:${pause.id}`,
        pause.endedAt,
        pause.subscription,
        cancelled ? 'PAUSE_CANCELLED' : 'RESUMED',
        cancelled ? null : pause.resumeDate,
      ),
    );
  }
  return events;
}

/**
 * Gli eventi degli abbonamenti di consegne del cliente (M7-2), ognuno dalla sua tabella: inizio e
 * fine dall'abbonamento, pausa e ripresa dalle pause, i cambi dai cambi (un cambio applicato al
 * banco è «applicato», non «mandato»). Ogni fonte dà al massimo `limit` eventi.
 */
async function deliverySubscriptionEventsTx(
  tx: TransactionClient,
  tenantId: string,
  customerId: string,
  limit: number,
): Promise<CustomerTimelineEvent[]> {
  const events: CustomerTimelineEvent[] = [];
  const base = (
    id: string,
    at: Date,
    subscription: { readonly id: string; readonly number: number },
    event: DeliverySubscriptionTimelineEvent,
    extra: { byBuyer?: boolean; date?: string | null; endReason?: string | null } = {},
  ): CustomerTimelineEvent => ({
    kind: 'delivery_subscription',
    id,
    at,
    subscriptionId: subscription.id,
    number: formatSubscriptionNumber(subscription.number),
    event,
    byBuyer: extra.byBuyer ?? false,
    date: extra.date ?? null,
    endReason: (extra.endReason ?? null) as DeliverySubscriptionEndReason | null,
  });
  const ofCustomer = { tenantId, customerId, kind: 'DELIVERY' as const };

  const started = await tx.customerSubscription.findMany({
    where: ofCustomer,
    select: { id: true, number: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const row of started) {
    events.push(base(`delivery-sub:${row.id}`, row.createdAt, row, 'STARTED'));
  }
  const ended = await tx.customerSubscription.findMany({
    where: { ...ofCustomer, endedAt: { not: null } },
    select: { id: true, number: true, endedAt: true, endReason: true },
    orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const row of ended) {
    if (!row.endedAt) continue;
    events.push(
      base(`delivery-sub-end:${row.id}`, row.endedAt, row, 'ENDED', { endReason: row.endReason }),
    );
  }

  const pauses = await tx.customerSubscriptionPause.findMany({
    where: { tenantId, subscription: ofCustomer },
    select: {
      id: true,
      startDate: true,
      createdAt: true,
      createdByKind: true,
      subscription: { select: { id: true, number: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const pause of pauses) {
    events.push(
      base(`delivery-pause:${pause.id}`, pause.createdAt, pause.subscription, 'PAUSED', {
        byBuyer: pause.createdByKind === 'BUYER',
        date: pause.startDate.toISOString().slice(0, 10),
      }),
    );
  }
  const resumed = await tx.customerSubscriptionPause.findMany({
    where: { tenantId, endedAt: { not: null }, subscription: ofCustomer },
    select: {
      id: true,
      endedAt: true,
      endedByKind: true,
      subscription: { select: { id: true, number: true } },
    },
    orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const pause of resumed) {
    if (!pause.endedAt) continue;
    events.push(
      base(`delivery-resume:${pause.id}`, pause.endedAt, pause.subscription, 'RESUMED', {
        byBuyer: pause.endedByKind === 'BUYER',
      }),
    );
  }

  const changeSelect = {
    id: true,
    status: true,
    sentAt: true,
    answeredAt: true,
    appliedAt: true,
    subscription: { select: { id: true, number: true } },
  } as const;
  // Mandati a chi ha il conto (non quelli applicati subito al banco).
  const sent = await tx.customerSubscriptionChange.findMany({
    where: {
      tenantId,
      subscription: ofCustomer,
      NOT: { status: 'APPLIED', answeredAt: null },
    },
    select: changeSelect,
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const change of sent) {
    events.push(
      base(`delivery-change:${change.id}`, change.sentAt, change.subscription, 'CHANGE_SENT'),
    );
  }
  const answered = await tx.customerSubscriptionChange.findMany({
    where: {
      tenantId,
      subscription: ofCustomer,
      status: { in: ['APPLIED', 'DECLINED'] },
      answeredAt: { not: null },
    },
    select: changeSelect,
    orderBy: [{ answeredAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const change of answered) {
    if (!change.answeredAt) continue;
    events.push(
      base(
        `delivery-change-answer:${change.id}`,
        change.answeredAt,
        change.subscription,
        change.status === 'APPLIED' ? 'CHANGE_ACCEPTED' : 'CHANGE_DECLINED',
      ),
    );
  }
  const applied = await tx.customerSubscriptionChange.findMany({
    where: { tenantId, subscription: ofCustomer, status: 'APPLIED', answeredAt: null },
    select: changeSelect,
    orderBy: [{ appliedAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  for (const change of applied) {
    if (!change.appliedAt) continue;
    events.push(
      base(
        `delivery-change-applied:${change.id}`,
        change.appliedAt,
        change.subscription,
        'CHANGE_APPLIED',
      ),
    );
  }
  return events;
}
