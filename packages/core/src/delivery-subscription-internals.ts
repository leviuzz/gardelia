/**
 * «Fiori ogni settimana» (marketplace M7-1, ADR-095): i pezzi comuni dell'abbonamento di consegne
 * (`CustomerSubscription` di tipo `DELIVERY`) per la fioreria, per chi compra e per il lavoro di
 * ogni giorno.
 *
 *  - **Il lock:** prima la richiesta (se c'è), poi il preventivo, poi l'abbonamento, poi l'ordine;
 *    `lockDeliverySubscriptionTx` blocca solo abbonamenti di consegne: un contratto di Floral Care
 *    con lo stesso ID non c'è (404), e viceversa (`lockSubscription` di Floral Care vuole `CARE`).
 *  - **Le consegne:** il calendario (giorno, partenza, fine), i salti, gli ordini già nati e i
 *    giorni chiusi, letti qui; le decisioni sono nel dominio (`delivery-subscriptions.ts`).
 *  - **`createSubscriptionOrdersTx`:** l'ordine di ogni consegna da oggi a 2 giorni, già confermato
 *    e con la merce messa da parte; un giorno chiuso (non rimesso a mano) diventa un salto `CLOSED`.
 *    Comune alla fioreria (creazione, «Annulla il salto») e al lavoro di ogni giorno: chi scrive è
 *    uno `WriteScope`. Un ordine per consegna, anche annullato (indice unico): mai doppio.
 *  - Le email partono dopo il commit: qui si preparano soltanto.
 */
import type { TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  DELIVERY_SUBSCRIPTION_LIMITS,
  QUOTE_LIMITS,
  SUBSCRIPTION_CHANGE_LIMITS,
  addDays,
  buyerCanChangeDelivery,
  buyerChangeDeadline,
  compareDates,
  currentOrNextPause,
  formatMoney,
  formatOrderNumber,
  formatSubscriptionNumber,
  formatTimeOfDay,
  nextWeeklyDeliveries,
  orderPaymentStatus,
  parseSubscriptionTerms,
  pauseResumeDate,
  sameDate,
  subscriptionChangeEffectiveDate,
  subscriptionDeliveries,
  subscriptionDeliveriesDue,
  subscriptionTermsDiff,
  toIsoDate,
  weeklyDeliveryCount,
  type AcquisitionSource,
  type CalendarDate,
  type CurrencyCode,
  type CustomerSubscriptionStatus,
  type DeliveryClosedRules,
  type DeliverySubscriptionEndReason,
  type FulfillmentMode,
  type OrderPaymentStatus,
  type OrderStatus,
  type SubscriptionChangeStatus,
  type SubscriptionDeliveryState,
  type SubscriptionDeliveryView,
  type SubscriptionPauseActor,
  type SubscriptionPauseRecord,
  type SubscriptionSkipReason,
  type SubscriptionSkipRecord,
  type SubscriptionTerms,
  type SubscriptionTermsDiff,
  type WeeklyScheduleRule,
} from '@floral/domain';
import { loadWeeklyRulesTx } from './delivery-calendar';
import {
  deliverySubscriptionChangeProposedEmail,
  deliverySubscriptionEndedEmail,
  deliverySubscriptionPausedEmail,
  deliverySubscriptionResumedEmail,
  subscriptionDeliveryRestoredEmail,
  subscriptionDeliverySkippedEmail,
  type DeliverySubscriptionEmailFacts,
} from './email-templates';
import { ConflictError } from './errors';
import { logger } from './logger';
import type { EmailMessage } from './mailer';
import { subscriptionOrderMailTx, type OrderMailDeps } from './order-mail';
import { recordScopeAudit, scopeTenantId, scopeUserId, type WriteScope } from './scope';
import { syncOrderReservationTx } from './services/order-reservation';
import { loadPausesTx } from './subscription-pauses';
import { dateToParts, nextTenantCounter, partsToDate } from './services/quote-internals';

const LOCALE = 'es-MX';

// -----------------------------------------------------------------------------
// L'abbonamento
// -----------------------------------------------------------------------------

/** Le colonne di un abbonamento di consegne che servono a chi lo usa. */
export const deliverySubscriptionSelect = {
  id: true,
  number: true,
  status: true,
  customerId: true,
  customerAddressId: true,
  quoteId: true,
  serviceRequestId: true,
  weekday: true,
  windowStartMinutes: true,
  windowEndMinutes: true,
  fulfillmentMode: true,
  startDate: true,
  endDate: true,
  endedAt: true,
  endReason: true,
  endMessage: true,
  currency: true,
  perDeliverySubtotalMinor: true,
  perDeliveryDiscountMinor: true,
  perDeliveryFeeMinor: true,
  perDeliveryTaxMinor: true,
  perDeliveryTotalMinor: true,
  acquisitionSource: true,
  priceVersion: true,
  createdAt: true,
} as const;

/** Un abbonamento di consegne (le colonne che il CHECK rende obbligatorie, già senza null). */
export interface DeliverySubscriptionRow {
  readonly id: string;
  readonly number: number;
  readonly status: CustomerSubscriptionStatus;
  readonly customerId: string;
  readonly customerAddressId: string | null;
  readonly quoteId: string | null;
  readonly serviceRequestId: string | null;
  readonly weekday: number;
  readonly windowStartMinutes: number | null;
  readonly windowEndMinutes: number | null;
  readonly fulfillmentMode: FulfillmentMode;
  readonly startDate: Date;
  readonly endDate: Date | null;
  readonly endedAt: Date | null;
  readonly endReason: string | null;
  readonly endMessage: string | null;
  readonly currency: string;
  readonly perDeliverySubtotalMinor: number;
  readonly perDeliveryDiscountMinor: number;
  readonly perDeliveryFeeMinor: number;
  readonly perDeliveryTaxMinor: number;
  readonly perDeliveryTotalMinor: number;
  readonly acquisitionSource: AcquisitionSource;
  /** M7-2: sale a ogni cambio applicato; un cambio partito da un'altra versione non vale più. */
  readonly priceVersion: number;
  readonly createdAt: Date;
}

type SelectedRow = {
  readonly [K in keyof DeliverySubscriptionRow]: K extends
    | 'weekday'
    | 'fulfillmentMode'
    | 'perDeliverySubtotalMinor'
    | 'perDeliveryDiscountMinor'
    | 'perDeliveryFeeMinor'
    | 'perDeliveryTaxMinor'
    | 'perDeliveryTotalMinor'
    ? DeliverySubscriptionRow[K] | null
    : DeliverySubscriptionRow[K];
};

/** La riga letta, con le colonne del tipo `DELIVERY` (il CHECK le vuole tutte) senza null. */
export function toDeliverySubscriptionRow(row: SelectedRow): DeliverySubscriptionRow {
  return {
    ...row,
    weekday: row.weekday ?? 0,
    fulfillmentMode: row.fulfillmentMode ?? 'PICKUP',
    perDeliverySubtotalMinor: row.perDeliverySubtotalMinor ?? 0,
    perDeliveryDiscountMinor: row.perDeliveryDiscountMinor ?? 0,
    perDeliveryFeeMinor: row.perDeliveryFeeMinor ?? 0,
    perDeliveryTaxMinor: row.perDeliveryTaxMinor ?? 0,
    perDeliveryTotalMinor: row.perDeliveryTotalMinor ?? 0,
  };
}

/**
 * L'abbonamento di consegne bloccato (FOR UPDATE) nella fioreria, o null: un ID di un'altra
 * fioreria, o un contratto di Floral Care, non c'è.
 */
export async function lockDeliverySubscriptionTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<DeliverySubscriptionRow | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "CustomerSubscription"
    WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${subscriptionId}::uuid AND "kind" = 'DELIVERY'
    FOR UPDATE`;
  if (rows.length === 0) return null;
  return readDeliverySubscriptionTx(tx, tenantId, subscriptionId);
}

/** L'abbonamento di consegne senza lock (letture), o null. */
export async function readDeliverySubscriptionTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<DeliverySubscriptionRow | null> {
  const row = await tx.customerSubscription.findFirst({
    where: { tenantId, id: subscriptionId, kind: 'DELIVERY' },
    select: deliverySubscriptionSelect,
  });
  return row ? toDeliverySubscriptionRow(row) : null;
}

/** Il calendario dell'abbonamento: il giorno, da quando, fino a quando (null senza fine). */
export function deliveryScheduleOf(row: DeliverySubscriptionRow): WeeklyScheduleRule {
  return {
    weekday: row.weekday,
    startDate: dateToParts(row.startDate)!,
    endDate: dateToParts(row.endDate),
  };
}

// -----------------------------------------------------------------------------
// Le consegne di un periodo
// -----------------------------------------------------------------------------

export interface SubscriptionOrderRow {
  readonly id: string;
  readonly number: number;
  readonly date: CalendarDate;
  readonly status: OrderStatus;
  readonly paymentStatus: OrderPaymentStatus;
  readonly totalMinor: number;
}

export interface DeliveryState {
  readonly skips: readonly SubscriptionSkipRecord[];
  /** I giorni che hanno già il loro ordine (anche annullato). */
  readonly orderedDates: readonly CalendarDate[];
  readonly orders: readonly SubscriptionOrderRow[];
  readonly closed: DeliveryClosedRules;
  /** M7-2: le pause che toccano il periodo. */
  readonly pauses: readonly SubscriptionPauseRecord[];
}

/** Una pausa con chi l'ha messa (per le pagine e per riprenderla). */
export interface SubscriptionPauseRow extends SubscriptionPauseRecord {
  readonly id: string;
  readonly createdByKind: SubscriptionPauseActor;
}

/**
 * La pausa in corso o quella in programma di ogni abbonamento (al massimo una: la regola dei
 * servizi). Le pause finite prima di oggi e quelle vuote non contano.
 */
export async function currentPausesTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionIds: readonly string[],
  today: CalendarDate,
): Promise<Map<string, SubscriptionPauseRow>> {
  const result = new Map<string, SubscriptionPauseRow>();
  if (subscriptionIds.length === 0) return result;
  const rows = await tx.customerSubscriptionPause.findMany({
    where: {
      tenantId,
      subscriptionId: { in: [...subscriptionIds] },
      OR: [{ resumeDate: null }, { resumeDate: { gt: partsToDate(today) } }],
    },
    orderBy: { startDate: 'asc' },
    select: {
      id: true,
      subscriptionId: true,
      startDate: true,
      resumeDate: true,
      createdByKind: true,
    },
  });
  for (const id of subscriptionIds) {
    const pause = currentOrNextPause(
      rows
        .filter((row) => row.subscriptionId === id)
        .map((row) => ({
          id: row.id,
          startDate: dateToParts(row.startDate)!,
          resumeDate: dateToParts(row.resumeDate),
          createdByKind: row.createdByKind as SubscriptionPauseActor,
        })),
      today,
    );
    if (pause) result.set(id, pause);
  }
  return result;
}

/** La pausa in corso o in programma di un abbonamento, o null. */
export async function currentPauseTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  today: CalendarDate,
): Promise<SubscriptionPauseRow | null> {
  return (await currentPausesTx(tx, tenantId, [subscriptionId], today)).get(subscriptionId) ?? null;
}

/** Una pausa come la leggono le pagine (fioreria e chi compra). */
export interface SubscriptionPauseDto {
  /** "AAAA-MM-GG": la prima consegna in pausa. */
  readonly startDate: string;
  /** "AAAA-MM-GG": il primo giorno fuori dalla pausa; null = finché non si riprende. */
  readonly resumeDate: string | null;
  /** L'ha messa chi compra (dal suo conto). */
  readonly byBuyer: boolean;
  /** È già cominciata (altrimenti è in programma). */
  readonly running: boolean;
}

export function pauseDto(pause: SubscriptionPauseRow, today: CalendarDate): SubscriptionPauseDto {
  return {
    startDate: toIsoDate(pause.startDate),
    resumeDate: pause.resumeDate ? toIsoDate(pause.resumeDate) : null,
    byBuyer: pause.createdByKind === 'BUYER',
    running: compareDates(pause.startDate, today) <= 0,
  };
}

/** Salti, ordini nati, giorni chiusi e pause dell'abbonamento da `from` a `to` (compresi). */
export async function loadDeliveryStateTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  from: CalendarDate,
  to: CalendarDate,
): Promise<DeliveryState> {
  const skips = await tx.customerSubscriptionSkip.findMany({
    where: {
      tenantId,
      subscriptionId,
      date: { gte: partsToDate(from), lte: partsToDate(to) },
    },
    select: { date: true, reason: true, undoneAt: true },
  });
  const orders = await tx.order.findMany({
    where: {
      tenantId,
      subscriptionId,
      subscriptionDate: { gte: partsToDate(from), lte: partsToDate(to) },
    },
    orderBy: { subscriptionDate: 'asc' },
    select: {
      id: true,
      number: true,
      subscriptionDate: true,
      status: true,
      paymentStatus: true,
      totalMinor: true,
    },
  });
  const rules = await loadWeeklyRulesTx(tx, tenantId, from, to);
  const pauses = await loadPausesTx(tx, tenantId, [subscriptionId], from, to);
  const orderRows = orders.map((order) => ({
    id: order.id,
    number: order.number,
    date: dateToParts(order.subscriptionDate)!,
    status: order.status,
    paymentStatus: order.paymentStatus,
    totalMinor: order.totalMinor,
  }));
  return {
    skips: skips.map((skip) => ({
      date: dateToParts(skip.date)!,
      reason: skip.reason as SubscriptionSkipReason,
      undone: skip.undoneAt !== null,
    })),
    orderedDates: orderRows.map((order) => order.date),
    orders: orderRows,
    closed: { closedWeekdays: rules.closedWeekdays, closures: rules.closures },
    pauses: pauses.get(subscriptionId) ?? [],
  };
}

/** Una delle prossime consegne, con il suo ordine se è già nato. */
export type UpcomingDelivery = SubscriptionDeliveryView & {
  readonly order: SubscriptionOrderRow | null;
};

/**
 * Le prossime consegne (le 8 mostrate, da oggi) con lo stato, quello che si può fare e l'ordine di
 * ognuna: le stesse per la fioreria e per chi compra (le regole sono nel dominio).
 */
export async function upcomingDeliveriesTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  today: CalendarDate,
): Promise<UpcomingDelivery[]> {
  // Fino all'ultima delle prossime consegne mostrate (anche se il piano parte fra mesi).
  const shown = nextWeeklyDeliveries(
    deliveryScheduleOf(row),
    today,
    DELIVERY_SUBSCRIPTION_LIMITS.upcoming,
  );
  const horizon = shown.at(-1) ?? today;
  const state = await loadDeliveryStateTx(tx, tenantId, row.id, today, horizon);
  return subscriptionDeliveries({
    schedule: deliveryScheduleOf(row),
    today,
    skips: state.skips,
    orderedDates: state.orderedDates,
    closed: state.closed,
    pauses: state.pauses,
  }).map((view) => ({
    ...view,
    order: state.orders.find((candidate) => sameDate(candidate.date, view.date)) ?? null,
  }));
}

// -----------------------------------------------------------------------------
// «Tu suscripción» nel conto di chi compra
// -----------------------------------------------------------------------------

export interface BuyerSubscriptionDeliveryDto {
  /** "AAAA-MM-GG". */
  readonly date: string;
  readonly state: SubscriptionDeliveryState;
  readonly skipReason: SubscriptionSkipReason | null;
  /** «Saltar esta entrega»: fino a 3 giorni prima. */
  readonly canSkip: boolean;
  /** «Quiero recibirla»: solo un salto suo, fino a 3 giorni prima. */
  readonly canUndo: boolean;
  /** L'ultimo giorno per saltarla o rimetterla ("AAAA-MM-GG"). */
  readonly changeUntil: string;
  /** M7-2: «Pausar mis entregas» può partire da qui (fino a 3 giorni prima, nessuna pausa aperta). */
  readonly canPauseFrom: boolean;
  /** L'ordine nato per questa consegna («Ver pedido»), o null. */
  readonly order: {
    readonly id: string;
    readonly numberLabel: string;
    readonly status: OrderStatus;
  } | null;
}

export interface BuyerDeliverySubscriptionDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly status: CustomerSubscriptionStatus;
  readonly endReason: DeliverySubscriptionEndReason | null;
  /** Il messaggio della fioreria, se l'ha terminato lei e l'ha scritto. */
  readonly endMessage: string | null;
  readonly endedAt: Date | null;
  /** 0 = domenica … 6 = sabato. */
  readonly weekday: number;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly fulfillmentMode: FulfillmentMode;
  /** "AAAA-MM-GG". */
  readonly startDate: string;
  readonly endDate: string | null;
  /** Le consegne del piano (null: senza fine). */
  readonly deliveryCount: number | null;
  readonly currency: string;
  /** Il prezzo di ogni consegna (dal preventivo accettato). */
  readonly perDelivery: {
    readonly subtotalMinor: number;
    readonly discountMinor: number;
    readonly deliveryFeeMinor: number;
    readonly totalMinor: number;
  };
  readonly lines: readonly {
    readonly description: string;
    readonly quantity: number;
    readonly lineTotalMinor: number;
  }[];
  /** Le prossime consegne (vuote se l'abbonamento è finito). */
  readonly upcoming: readonly BuyerSubscriptionDeliveryDto[];
  /** Gli ordini nati, dal più recente (gli ultimi 10). */
  readonly orders: readonly {
    readonly id: string;
    readonly numberLabel: string;
    /** "AAAA-MM-GG". */
    readonly date: string;
    readonly status: OrderStatus;
  }[];
  /** «Cancelar suscripción». */
  readonly canCancel: boolean;
  /** M7-2: la pausa in corso o in programma, o null. */
  readonly pause: SubscriptionPauseDto | null;
  /**
   * M7-2: «Reanudar» (o «Cancelar la pausa» in programma): solo una pausa sua, e solo se cambia
   * qualcosa (le consegne entro 3 giorni restano come sono).
   */
  readonly canResume: boolean;
  /** M7-2: il cambio proposto dalla fioreria (in attesa), o l'ultimo a cui ha risposto. */
  readonly change: (SubscriptionChangeView & { readonly canAnswer: boolean }) | null;
}

/** Gli ordini dell'abbonamento mostrati a chi compra. */
const BUYER_ORDERS_SHOWN = 10;

function isoOf(date: Date | null): string | null {
  const parts = dateToParts(date);
  return parts ? toIsoDate(parts) : null;
}

/** Attivo (o in pausa, M7-2): si consegna e si cambia; finito o annullato: si legge. */
export function isDeliverySubscriptionOpen(status: CustomerSubscriptionStatus): boolean {
  return status === 'ACTIVE' || status === 'PAUSED';
}

/**
 * L'abbonamento nato dalla richiesta, come lo vede chi l'ha chiesto (dentro `withBuyerRequest`), o
 * null. Mai la nota dei salti della fioreria, mai l'indirizzo (è nella richiesta).
 */
export async function readBuyerDeliverySubscriptionTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  buyerUserId: string,
  today: CalendarDate,
): Promise<BuyerDeliverySubscriptionDto | null> {
  const found = await tx.customerSubscription.findFirst({
    where: { tenantId, serviceRequestId: requestId, kind: 'DELIVERY' },
    select: deliverySubscriptionSelect,
  });
  if (!found) return null;
  const row = toDeliverySubscriptionRow(found);
  const open = isDeliverySubscriptionOpen(row.status);
  const pause = open ? await currentPauseTx(tx, tenantId, row.id, today) : null;
  const [lines, orders, upcoming] = [
    await tx.customerSubscriptionLine.findMany({
      where: { tenantId, subscriptionId: row.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { description: true, quantity: true, lineTotalMinor: true },
    }),
    await tx.order.findMany({
      where: { tenantId, subscriptionId: row.id, buyerUserId },
      orderBy: { subscriptionDate: 'desc' },
      take: BUYER_ORDERS_SHOWN,
      select: { id: true, number: true, subscriptionDate: true, status: true },
    }),
    open ? await upcomingDeliveriesTx(tx, tenantId, row, today) : [],
  ];
  const change = await buyerSubscriptionChangeTx(tx, tenantId, row.id, upcoming);
  const window =
    row.windowStartMinutes !== null && row.windowEndMinutes !== null
      ? {
          windowStart: formatTimeOfDay(row.windowStartMinutes),
          windowEnd: formatTimeOfDay(row.windowEndMinutes),
        }
      : { windowStart: null, windowEnd: null };
  return {
    id: row.id,
    numberLabel: formatSubscriptionNumber(row.number),
    status: row.status,
    endReason: row.endReason as DeliverySubscriptionEndReason | null,
    endMessage: row.endReason === 'SHOP' ? row.endMessage : null,
    endedAt: row.endedAt,
    weekday: row.weekday,
    ...window,
    fulfillmentMode: row.fulfillmentMode,
    startDate: isoOf(row.startDate)!,
    endDate: isoOf(row.endDate),
    deliveryCount: weeklyDeliveryCount(deliveryScheduleOf(row)),
    currency: row.currency.trim(),
    perDelivery: {
      subtotalMinor: row.perDeliverySubtotalMinor,
      discountMinor: row.perDeliveryDiscountMinor,
      deliveryFeeMinor: row.perDeliveryFeeMinor,
      totalMinor: row.perDeliveryTotalMinor,
    },
    lines,
    upcoming: upcoming.map((delivery) => ({
      date: toIsoDate(delivery.date),
      state: delivery.state,
      skipReason: delivery.skipReason,
      canSkip: row.status === 'ACTIVE' && delivery.buyerCanSkip,
      canUndo: row.status === 'ACTIVE' && delivery.buyerCanUndo,
      changeUntil: toIsoDate(buyerChangeDeadline(delivery.date)),
      canPauseFrom:
        row.status === 'ACTIVE' &&
        !pause &&
        delivery.state !== 'ORDERED' &&
        buyerCanChangeDelivery(delivery.date, today),
      order: delivery.order
        ? {
            id: delivery.order.id,
            numberLabel: formatOrderNumber(delivery.order.number),
            status: delivery.order.status,
          }
        : null,
    })),
    orders: orders.map((order) => ({
      id: order.id,
      numberLabel: formatOrderNumber(order.number),
      date: isoOf(order.subscriptionDate) ?? '',
      status: order.status,
    })),
    canCancel: open,
    pause: pause ? pauseDto(pause, today) : null,
    canResume: buyerCanResume(pause, today),
    change: change
      ? { ...change, canAnswer: row.status === 'ACTIVE' && change.status === 'PENDING' }
      : null,
  };
}

/** Chi compra riprende solo una pausa sua, e solo se cambia qualcosa (oltre i 3 giorni). */
export function buyerCanResume(pause: SubscriptionPauseRow | null, today: CalendarDate): boolean {
  if (!pause || pause.createdByKind !== 'BUYER') return false;
  const resume = pauseResumeDate(pause, 'BUYER', today);
  return pause.resumeDate === null || compareDates(resume, pause.resumeDate) < 0;
}

// -----------------------------------------------------------------------------
// Chi ha l'abbonamento dal suo conto (per le email)
// -----------------------------------------------------------------------------

export interface SubscriptionBuyer {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
}

/** Chi ha fatto la richiesta «Flores cada semana», se ha ancora il conto; null per il banco. */
export async function subscriptionBuyerTx(
  tx: TransactionClient,
  tenantId: string,
  row: Pick<DeliverySubscriptionRow, 'serviceRequestId'>,
): Promise<SubscriptionBuyer | null> {
  if (!row.serviceRequestId) return null;
  const request = await tx.serviceRequest.findFirst({
    where: { tenantId, id: row.serviceRequestId },
    select: { buyerUserId: true },
  });
  if (!request?.buyerUserId) return null;
  const user = await tx.user.findUnique({
    where: { id: request.buyerUserId },
    select: { name: true, email: true },
  });
  return user ? { userId: request.buyerUserId, name: user.name, email: user.email } : null;
}

/** «jueves 14 de enero» (una data del calendario, senza ora), nella lingua del mercato. */
export function deliveryDateLabelEs(date: CalendarDate): string {
  return new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(partsToDate(date));
}

/** Il prezzo di ogni consegna già scritto («$730.00»). */
export function perDeliveryLabel(row: DeliverySubscriptionRow): string {
  return formatMoney(row.perDeliveryTotalMinor, row.currency as CurrencyCode, LOCALE);
}

/** La pagina della richiesta nel conto di chi compra (dove vede l'abbonamento), o "Mi cuenta". */
export function buyerSubscriptionUrl(row: DeliverySubscriptionRow, deps: OrderMailDeps): string {
  return row.serviceRequestId && deps.links.buyerServiceRequest
    ? deps.links.buyerServiceRequest(row.serviceRequestId)
    : deps.links.account;
}

async function emailFactsTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
): Promise<DeliverySubscriptionEmailFacts & { readonly replyTo: string | null }> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { displayName: true, contactEmail: true },
  });
  return {
    shopName: tenant.displayName,
    numberLabel: formatSubscriptionNumber(row.number),
    replyTo: tenant.contactEmail,
  };
}

/** L'email «Sin entrega el …» (salto della fioreria o giorno chiuso), o null per il banco. */
export async function skippedDeliveryMailTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  date: CalendarDate,
  reason: 'SHOP' | 'CLOSED',
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const buyer = await subscriptionBuyerTx(tx, tenantId, row);
  if (!buyer) return null;
  const { replyTo, ...facts } = await emailFactsTx(tx, tenantId, row);
  return subscriptionDeliverySkippedEmail({
    to: buyer.email,
    name: buyer.name,
    facts,
    reason,
    dateLabel: deliveryDateLabelEs(date),
    url: buyerSubscriptionUrl(row, deps),
    replyTo,
  });
}

/** L'email «La entrega del … sigue en pie» (la fioreria ha annullato un salto), o null. */
export async function restoredDeliveryMailTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  date: CalendarDate,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const buyer = await subscriptionBuyerTx(tx, tenantId, row);
  if (!buyer) return null;
  const { replyTo, ...facts } = await emailFactsTx(tx, tenantId, row);
  return subscriptionDeliveryRestoredEmail({
    to: buyer.email,
    name: buyer.name,
    facts,
    dateLabel: deliveryDateLabelEs(date),
    url: buyerSubscriptionUrl(row, deps),
    replyTo,
  });
}

/**
 * M7-2: l'email a chi ha il conto quando la fioreria mette in pausa l'abbonamento («Tu suscripción
 * … queda en pausa»), o null per il banco.
 */
export async function pausedSubscriptionMailTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  pause: SubscriptionPauseRecord,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const buyer = await subscriptionBuyerTx(tx, tenantId, row);
  if (!buyer) return null;
  const { replyTo, ...facts } = await emailFactsTx(tx, tenantId, row);
  const back = pause.resumeDate
    ? nextWeeklyDeliveries(deliveryScheduleOf(row), pause.resumeDate, 1)[0]
    : undefined;
  return deliverySubscriptionPausedEmail({
    to: buyer.email,
    name: buyer.name,
    facts,
    fromLabel: deliveryDateLabelEs(pause.startDate),
    backLabel: back ? deliveryDateLabelEs(back) : null,
    url: buyerSubscriptionUrl(row, deps),
    replyTo,
  });
}

/**
 * M7-2: l'email a chi ha il conto quando la fioreria riprende l'abbonamento (o annulla la pausa in
 * programma): la prima consegna da quel giorno, o null per il banco (o senza più consegne).
 */
export async function resumedSubscriptionMailTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  resumeDate: CalendarDate,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const buyer = await subscriptionBuyerTx(tx, tenantId, row);
  if (!buyer) return null;
  const next = nextWeeklyDeliveries(deliveryScheduleOf(row), resumeDate, 1)[0];
  if (!next) return null;
  const { replyTo, ...facts } = await emailFactsTx(tx, tenantId, row);
  return deliverySubscriptionResumedEmail({
    to: buyer.email,
    name: buyer.name,
    facts,
    nextLabel: deliveryDateLabelEs(next),
    url: buyerSubscriptionUrl(row, deps),
    replyTo,
  });
}

/**
 * M7-2: l'email «{Florería} te propone un cambio en tu suscripción» a chi ha il conto, con il prezzo
 * di ogni consegna prima e dopo (mai il messaggio), o null per il banco.
 */
export async function changeProposedMailTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  after: SubscriptionTerms,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const buyer = await subscriptionBuyerTx(tx, tenantId, row);
  if (!buyer) return null;
  const { replyTo, ...facts } = await emailFactsTx(tx, tenantId, row);
  return deliverySubscriptionChangeProposedEmail({
    to: buyer.email,
    name: buyer.name,
    facts,
    beforeLabel: perDeliveryLabel(row),
    afterLabel: formatMoney(after.totalMinor, row.currency as CurrencyCode, LOCALE),
    url: buyerSubscriptionUrl(row, deps),
    replyTo,
  });
}

/**
 * L'email «Tu suscripción terminó» per chi ha il conto: terminata dalla fioreria (con il suo
 * messaggio) o per la sua durata (il lavoro di ogni giorno). Con «Pedirla otra vez» se il servizio è
 * ancora in vetrina. Null per un cliente del banco o un conto cancellato.
 */
export async function endedSubscriptionMailTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  reason: 'SHOP' | 'TERM',
  message: string | null,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const buyer = await subscriptionBuyerTx(tx, tenantId, row);
  if (!buyer) return null;
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { displayName: true, contactEmail: true, slug: true },
  });
  const request = row.serviceRequestId
    ? await tx.serviceRequest.findFirst({
        where: { tenantId, id: row.serviceRequestId },
        select: { serviceId: true },
      })
    : null;
  const service = request
    ? await tx.storefrontService.findFirst({
        where: { tenantId, id: request.serviceId, isPublished: true, status: 'ACTIVE' },
        select: { id: true },
      })
    : null;
  return deliverySubscriptionEndedEmail({
    to: buyer.email,
    name: buyer.name,
    facts: { shopName: tenant.displayName, numberLabel: formatSubscriptionNumber(row.number) },
    reason,
    message,
    againUrl:
      service && deps.links.storeService ? deps.links.storeService(tenant.slug, service.id) : null,
    url: buyerSubscriptionUrl(row, deps),
    replyTo: tenant.contactEmail,
  });
}

// -----------------------------------------------------------------------------
// Il cambio (M7-2)
// -----------------------------------------------------------------------------

/** L'indirizzo della rubrica in una riga («Casa · Av. Madero 120, Centro, Morelia»). */
export function subscriptionAddressLabel(address: {
  readonly label: string | null;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly neighborhood: string | null;
  readonly city: string;
}): string {
  const line = [address.addressLine1, address.addressLine2, address.neighborhood, address.city]
    .map((part) => part?.trim() ?? '')
    .filter((part) => part !== '')
    .join(', ');
  const name = address.label?.trim() ?? '';
  return (name ? `${name} · ${line}` : line).slice(0, SUBSCRIPTION_CHANGE_LIMITS.addressLabel);
}

/** Le colonne dell'indirizzo che servono alla sua riga. */
export const subscriptionAddressSelect = {
  id: true,
  label: true,
  addressLine1: true,
  addressLine2: true,
  neighborhood: true,
  city: true,
} as const;

/**
 * Le condizioni di adesso di ogni consegna: le voci (con il loro ID), i prezzi, la fascia, consegna
 * o ritiro e l'indirizzo. La descrizione si accorcia al limite delle voci solo in questa copia (la
 * voce resta com'è).
 */
export async function subscriptionTermsTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
): Promise<SubscriptionTerms> {
  const lines = await tx.customerSubscriptionLine.findMany({
    where: { tenantId, subscriptionId: row.id },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      kind: true,
      description: true,
      quantity: true,
      unitPriceMinor: true,
      lineTotalMinor: true,
    },
  });
  const address =
    row.fulfillmentMode === 'DELIVERY' && row.customerAddressId
      ? await tx.customerAddress.findFirst({
          where: { tenantId, id: row.customerAddressId },
          select: subscriptionAddressSelect,
        })
      : null;
  return {
    lines: lines.map((line) => ({
      ref: line.id,
      kind: line.kind,
      description: line.description.slice(0, QUOTE_LIMITS.description),
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
    })),
    subtotalMinor: row.perDeliverySubtotalMinor,
    discountMinor: row.perDeliveryDiscountMinor,
    deliveryFeeMinor: row.perDeliveryFeeMinor,
    taxMinor: row.perDeliveryTaxMinor,
    totalMinor: row.perDeliveryTotalMinor,
    window:
      row.windowStartMinutes !== null && row.windowEndMinutes !== null
        ? { start: row.windowStartMinutes, end: row.windowEndMinutes }
        : null,
    mode: row.fulfillmentMode,
    address: address ? { id: address.id, label: subscriptionAddressLabel(address) } : null,
  };
}

/**
 * Applica le condizioni nuove di un cambio (accettato da chi compra, o del banco): le voci (quantità
 * e prezzo nuovi, le tolte via, le nuove libere in fondo), i prezzi di ogni consegna, la fascia,
 * consegna o ritiro con l'indirizzo, la versione + 1. Il cambio diventa `APPLIED` con la prima
 * consegna senza ordine: gli ordini già nati restano come erano, quelli che nascono dopo prendono
 * le voci nuove. Chi chiama ha bloccato l'abbonamento e controllato stato e versione; una voce o un
 * indirizzo che non c'è più rendono il cambio vecchio.
 */
export async function applySubscriptionChangeTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  change: { readonly id: string; readonly after: SubscriptionTerms },
  today: CalendarDate,
  answeredByUserId: string | null,
): Promise<{ readonly effectiveFrom: CalendarDate | null }> {
  const { after } = change;
  const existing = await tx.customerSubscriptionLine.findMany({
    where: { tenantId, subscriptionId: row.id },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((line) => line.id));
  const kept = new Set(after.lines.flatMap((line) => (line.ref ? [line.ref] : [])));
  if ([...kept].some((ref) => !existingIds.has(ref))) {
    throw new ConflictError('subscription_change_outdated');
  }
  if (after.mode === 'DELIVERY') {
    const address = after.address
      ? await tx.customerAddress.findFirst({
          where: { tenantId, id: after.address.id, customerId: row.customerId, status: 'ACTIVE' },
          select: { id: true },
        })
      : null;
    if (!address) throw new ConflictError('subscription_change_outdated');
  }
  const removed = existing.filter((line) => !kept.has(line.id)).map((line) => line.id);
  if (removed.length > 0) {
    // Le voci tolte non servono più: gli ordini nati hanno le loro righe, e il cambio tiene il prima.
    await tx.customerSubscriptionLine.deleteMany({
      where: { tenantId, subscriptionId: row.id, id: { in: removed } },
    });
  }
  for (const [index, line] of after.lines.entries()) {
    if (line.ref) {
      await tx.customerSubscriptionLine.updateMany({
        where: { tenantId, subscriptionId: row.id, id: line.ref },
        data: {
          quantity: line.quantity,
          unitPriceMinor: line.unitPriceMinor,
          lineTotalMinor: line.lineTotalMinor,
          sortOrder: index,
        },
      });
    } else {
      await tx.customerSubscriptionLine.create({
        data: {
          tenantId,
          subscriptionId: row.id,
          kind: 'CUSTOM',
          description: line.description,
          quantity: line.quantity,
          unitPriceMinor: line.unitPriceMinor,
          lineTotalMinor: line.lineTotalMinor,
          sortOrder: index,
        },
      });
    }
  }
  await tx.customerSubscription.update({
    where: { id: row.id, tenantId },
    data: {
      perDeliverySubtotalMinor: after.subtotalMinor,
      perDeliveryDiscountMinor: after.discountMinor,
      perDeliveryFeeMinor: after.deliveryFeeMinor,
      perDeliveryTaxMinor: after.taxMinor,
      perDeliveryTotalMinor: after.totalMinor,
      windowStartMinutes: after.window?.start ?? null,
      windowEndMinutes: after.window?.end ?? null,
      fulfillmentMode: after.mode,
      customerAddressId: after.mode === 'DELIVERY' ? (after.address?.id ?? null) : null,
      priceVersion: { increment: 1 },
    },
  });
  const upcoming = await upcomingDeliveriesTx(tx, tenantId, row, today);
  const effectiveFrom = subscriptionChangeEffectiveDate(
    upcoming.map((delivery) => ({ date: delivery.date, ordered: delivery.state === 'ORDERED' })),
  );
  const now = new Date();
  await tx.customerSubscriptionChange.update({
    where: { id: change.id, tenantId },
    data: {
      status: 'APPLIED',
      appliedAt: now,
      effectiveFrom: effectiveFrom ? partsToDate(effectiveFrom) : null,
      ...(answeredByUserId ? { answeredAt: now, answeredByUserId } : {}),
    },
  });
  return { effectiveFrom };
}

/**
 * Il cambio in attesa si ritira da solo quando l'abbonamento finisce (dalla fioreria, da chi compra,
 * con il conto eliminato o per la sua durata): chi compra non può più accettarlo. Dice se c'era.
 */
export async function withdrawPendingSubscriptionChangeTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<boolean> {
  const withdrawn = await tx.customerSubscriptionChange.updateMany({
    where: { tenantId, subscriptionId, status: 'PENDING' },
    data: { status: 'WITHDRAWN' },
  });
  return withdrawn.count > 0;
}

/** Le colonne di un cambio che servono alle pagine. */
const subscriptionChangeSelect = {
  id: true,
  status: true,
  fromVersion: true,
  before: true,
  after: true,
  message: true,
  sentAt: true,
  answeredAt: true,
  answeredByUserId: true,
  declineReason: true,
  handledAt: true,
  appliedAt: true,
  effectiveFrom: true,
} as const;

/** Un cambio come lo leggono le pagine (fioreria e chi compra). */
export interface SubscriptionChangeView {
  readonly id: string;
  readonly status: SubscriptionChangeStatus;
  readonly sentAt: Date;
  readonly answeredAt: Date | null;
  readonly appliedAt: Date | null;
  /**
   * "AAAA-MM-GG". Applicato: la prima consegna con le condizioni nuove. In attesa: quella da cui
   * varrebbe con un sì di oggi (la prima delle prossime senza ordine). Null: nessuna.
   */
  readonly effectiveFrom: string | null;
  /** Il messaggio della fioreria per chi compra. */
  readonly message: string | null;
  readonly before: SubscriptionTerms;
  readonly after: SubscriptionTerms;
  readonly diff: SubscriptionTermsDiff;
}

type SubscriptionChangeRow = Awaited<ReturnType<typeof readSubscriptionChangesTx>>[number];

/** Gli ultimi cambi dell'abbonamento non ritirati, dal più recente. */
async function readSubscriptionChangesTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
) {
  return tx.customerSubscriptionChange.findMany({
    where: { tenantId, subscriptionId, status: { not: 'WITHDRAWN' } },
    orderBy: { sentAt: 'desc' },
    take: 5,
    select: subscriptionChangeSelect,
  });
}

function changeViewOf(
  change: SubscriptionChangeRow,
  upcoming: readonly UpcomingDelivery[],
): SubscriptionChangeView | null {
  const before = parseSubscriptionTerms(change.before);
  const after = parseSubscriptionTerms(change.after);
  if (!before || !after) return null;
  const status = change.status as SubscriptionChangeStatus;
  const pendingFrom =
    status === 'PENDING'
      ? subscriptionChangeEffectiveDate(
          upcoming.map((delivery) => ({
            date: delivery.date,
            ordered: delivery.state === 'ORDERED',
          })),
        )
      : null;
  const applied = dateToParts(change.effectiveFrom);
  return {
    id: change.id,
    status,
    sentAt: change.sentAt,
    answeredAt: change.answeredAt,
    appliedAt: change.appliedAt,
    effectiveFrom: applied ? toIsoDate(applied) : pendingFrom ? toIsoDate(pendingFrom) : null,
    message: change.message,
    before,
    after,
    diff: subscriptionTermsDiff(before, after),
  };
}

/** Il cambio che vede la fioreria, con il motivo del «no» e se l'ha già gestito. */
export interface ShopSubscriptionChangeView extends SubscriptionChangeView {
  readonly declineReason: string | null;
  /** Il «no» è gestito: tenuto com'era o mandato un altro cambio. */
  readonly handled: boolean;
  /** Accettato da chi compra (altrimenti, applicato al banco). */
  readonly answeredByBuyer: boolean;
}

/**
 * Il cambio da mostrare alla fioreria: quello in attesa; se no l'ultimo «no» ancora da gestire; se
 * no l'ultimo applicato (o null).
 */
export async function shopSubscriptionChangeTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  upcoming: readonly UpcomingDelivery[],
): Promise<ShopSubscriptionChangeView | null> {
  const changes = await readSubscriptionChangesTx(tx, tenantId, subscriptionId);
  const chosen =
    changes.find((change) => change.status === 'PENDING') ??
    changes.find((change) => change.status === 'DECLINED' && change.handledAt === null) ??
    changes.find((change) => change.status === 'APPLIED');
  const view = chosen ? changeViewOf(chosen, upcoming) : null;
  return view && chosen
    ? {
        ...view,
        declineReason: chosen.declineReason,
        handled: chosen.handledAt !== null,
        answeredByBuyer: chosen.answeredByUserId !== null,
      }
    : null;
}

/**
 * Il cambio da mostrare a chi compra: quello in attesa o l'ultimo a cui ha risposto lui (mai uno
 * ritirato, mai il motivo del «no» rimandato indietro), o null.
 */
export async function buyerSubscriptionChangeTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  upcoming: readonly UpcomingDelivery[],
): Promise<SubscriptionChangeView | null> {
  const changes = await readSubscriptionChangesTx(tx, tenantId, subscriptionId);
  const chosen = changes.find(
    (change) => change.status === 'PENDING' || change.answeredAt !== null,
  );
  return chosen ? changeViewOf(chosen, upcoming) : null;
}

// -----------------------------------------------------------------------------
// Gli ordini di ogni settimana
// -----------------------------------------------------------------------------

export interface SubscriptionOrdersResult {
  readonly orders: readonly {
    readonly id: string;
    readonly number: number;
    readonly date: CalendarDate;
  }[];
  readonly closedDates: readonly CalendarDate[];
  readonly mails: readonly EmailMessage[];
}

const NOTHING: SubscriptionOrdersResult = { orders: [], closedDates: [], mails: [] };

/**
 * Le consegne da oggi a 2 giorni senza ordine né salto: un giorno chiuso diventa un salto `CLOSED`
 * (con l'avviso a chi compra), le altre un ordine già confermato con la merce messa da parte. Solo
 * su un abbonamento attivo, già bloccato da chi chiama. La capienza non ferma niente (PROPOSTO):
 * le consegne in programma contano già nei conti dei giorni.
 */
export async function createSubscriptionOrdersTx(
  tx: TransactionClient,
  scope: WriteScope,
  row: DeliverySubscriptionRow,
  today: CalendarDate,
  mail: OrderMailDeps | null,
): Promise<SubscriptionOrdersResult> {
  if (row.status !== 'ACTIVE') return NOTHING;
  const tenantId = scopeTenantId(scope);
  const to = addDays(today, DELIVERY_SUBSCRIPTION_LIMITS.orderDaysBefore);
  const state = await loadDeliveryStateTx(tx, tenantId, row.id, today, to);
  const due = subscriptionDeliveriesDue({
    schedule: deliveryScheduleOf(row),
    today,
    skips: state.skips,
    orderedDates: state.orderedDates,
    closed: state.closed,
    pauses: state.pauses,
  });
  if (due.order.length === 0 && due.closed.length === 0) return NOTHING;
  const numberLabel = formatSubscriptionNumber(row.number);
  const mails: EmailMessage[] = [];

  for (const date of due.closed) {
    await tx.customerSubscriptionSkip.create({
      data: { tenantId, subscriptionId: row.id, date: partsToDate(date), reason: 'CLOSED' },
    });
    await recordScopeAudit(tx, scope, {
      action: AUDIT_ACTIONS.deliverySubscriptionClosedDay,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: { number: numberLabel, date: toIsoDate(date) },
    });
    const message = mail
      ? await skippedDeliveryMailTx(tx, tenantId, row, date, 'CLOSED', mail)
      : null;
    if (message) mails.push(message);
  }

  const orders: { id: string; number: number; date: CalendarDate }[] = [];
  if (due.order.length > 0) {
    const [lines, address, tenant, buyer] = [
      await tx.customerSubscriptionLine.findMany({
        where: { tenantId, subscriptionId: row.id },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      row.fulfillmentMode === 'DELIVERY' && row.customerAddressId
        ? await tx.customerAddress.findFirst({
            where: { tenantId, id: row.customerAddressId, customerId: row.customerId },
          })
        : null,
      await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { marketCountry: true },
      }),
      await subscriptionBuyerTx(tx, tenantId, row),
    ];
    // Senza voci (non succede: il preventivo inviato ne ha sempre) o senza l'indirizzo della
    // consegna non si crea niente: lo dice il log, e la fioreria lo vede nella pagina (in
    // programma, senza l'ordine).
    if (lines.length === 0 || (row.fulfillmentMode === 'DELIVERY' && !address)) {
      logger.warn({ tenantId, subscriptionId: row.id }, "ordine dell'abbonamento non creato");
      return { orders, closedDates: due.closed, mails };
    }
    const userId = scopeUserId(scope);
    for (const date of due.order) {
      const number = await nextTenantCounter(tx, tenantId, 'order');
      const order = await tx.order.create({
        data: {
          tenantId,
          number,
          customerId: row.customerId,
          status: 'CONFIRMED',
          currency: row.currency,
          fulfillmentMode: row.fulfillmentMode,
          scheduledDate: partsToDate(date),
          windowStartMinutes: row.windowStartMinutes,
          windowEndMinutes: row.windowEndMinutes,
          ...(address
            ? {
                customerAddressId: address.id,
                deliveryAddressLine1: address.addressLine1,
                deliveryAddressLine2: address.addressLine2,
                deliveryNeighborhood: address.neighborhood,
                deliveryCity: address.city,
                deliveryRegion: address.region,
                deliveryPostalCode: address.postalCode,
                deliveryCountryCode: tenant.marketCountry,
                deliveryPlaceId: address.placeId,
                deliveryLatitude: address.latitude,
                deliveryLongitude: address.longitude,
                deliveryCoordinatesAt: address.coordinatesAt,
                deliveryNotes: address.deliveryNotes,
                // Chi riceve e il suo telefono dalla rubrica, quando nasce ogni ordine (PROPOSTO).
                recipientName: address.recipientName,
                recipientPhone: address.recipientPhone,
              }
            : {}),
          subtotalMinor: row.perDeliverySubtotalMinor,
          discountMinor: row.perDeliveryDiscountMinor,
          deliveryFeeMinor: row.perDeliveryFeeMinor,
          taxMinor: row.perDeliveryTaxMinor,
          totalMinor: row.perDeliveryTotalMinor,
          paidMinor: 0,
          paymentStatus: orderPaymentStatus(0, row.perDeliveryTotalMinor),
          acquisitionSource: row.acquisitionSource,
          // Segue chi ha l'abbonamento nel suo conto, come un ordine online già accettato.
          ...(buyer ? { placedOnline: true, buyerUserId: buyer.userId } : {}),
          subscriptionId: row.id,
          subscriptionDate: partsToDate(date),
          createdById: userId,
        },
        select: { id: true },
      });
      await tx.orderLine.createMany({
        data: lines.map((line) => ({
          tenantId,
          orderId: order.id,
          kind: line.kind,
          catalogItemId: line.catalogItemId,
          bouquetConfigurationId: line.bouquetConfigurationId,
          description: line.description,
          quantity: line.quantity,
          unitPriceMinor: line.unitPriceMinor,
          unitCostMinor: line.unitCostMinor,
          lineTotalMinor: line.lineTotalMinor,
          snapshot: line.snapshot ?? undefined,
          previewJobId: line.previewJobId,
          bouquetPhotoId: line.bouquetPhotoId,
          sortOrder: line.sortOrder,
        })),
      });
      await tx.orderStatusEvent.create({
        data: {
          tenantId,
          orderId: order.id,
          fromStatus: null,
          toStatus: 'CONFIRMED',
          createdById: userId,
        },
      });
      // I materiali dell'ordine si mettono da parte (ADR-072), anche dal lavoro di ogni giorno.
      await syncOrderReservationTx(tx, scope, order.id);
      await recordScopeAudit(tx, scope, {
        action: AUDIT_ACTIONS.orderFromSubscription,
        entityType: 'Order',
        entityId: order.id,
        metadata: {
          number: formatOrderNumber(number),
          subscription: numberLabel,
          date: toIsoDate(date),
          mode: row.fulfillmentMode,
        },
      });
      orders.push({ id: order.id, number, date });
      const message = mail
        ? await subscriptionOrderMailTx(tx, tenantId, order.id, numberLabel, mail)
        : null;
      if (message) mails.push(message);
    }
  }
  return { orders, closedDates: due.closed, mails };
}
