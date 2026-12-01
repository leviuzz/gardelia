/**
 * Report → «Preventivi» (BI-01 P1, ADR-103): dal preventivo all'ordine, sui preventivi fatti nel
 * periodo. Regole pure: com'è andato ogni preventivo, da dove arriva, i conti del percorso
 * (fatti → inviati → accettati → ordini) e quanto ci mette il cliente a dire sì. In più com'è
 * andata ogni richiesta della vetrina (M5).
 *
 *  - **Inviato:** ha la data del primo invio (`Quote.sentAt`, ricostruita per i preventivi di
 *    prima) oppure il suo esito dice che è arrivato al cliente (in attesa, accettato, rifiutato,
 *    scaduto): un preventivo tornato in bozza o annullato dopo l'invio resta «inviato».
 *  - **Accettato:** il cliente ha detto sì (dal conto, dal link o segnato dalla fioreria); se ne è
 *    nato un ordine, un abbonamento o una visita di Floral Care (non annullata), l'esito è
 *    «diventato ordine».
 *  - **In bozza:** mai inviato, o tornato in bozza dopo l'invio (nel percorso resta «inviato»).
 *  - **Valori:** sempre il totale del preventivo (per «Fiori ogni settimana» è il prezzo di una
 *    consegna).
 */
import type { CalendarDate } from './calendar';
import { effectiveQuoteStatus, type QuoteStatus } from './quote';
import type { ServiceRequestStatus } from './storefront-services';

const HOUR_MS = 60 * 60 * 1000;

/** Com'è andato un preventivo, oggi. */
export const QUOTE_OUTCOMES = [
  /** In bozza: mai inviato, o tornato in bozza dopo l'invio. */
  'DRAFT',
  /** Inviato e ancora valido: il cliente non ha risposto. */
  'WAITING',
  /** Il cliente ha accettato e l'ordine (o l'abbonamento, o la visita) non c'è ancora. */
  'ACCEPTED',
  /** Accettato e diventato un ordine, un abbonamento o una visita di Floral Care. */
  'ORDERED',
  /** Il cliente ha detto no. */
  'REJECTED',
  /** Passata la validità senza risposta. */
  'EXPIRED',
  /** Annullato dalla fioreria (o con la richiesta). */
  'CANCELLED',
] as const;
export type QuoteOutcome = (typeof QUOTE_OUTCOMES)[number];

/** Da dove arriva un preventivo. */
export const QUOTE_ORIGINS = [
  /** Fatto dalla fioreria per un cliente (al banco, al telefono…). */
  'COUNTER',
  /** Dalla richiesta di un servizio della vetrina (M5). */
  'REQUEST',
  /** Da un contratto di Floral Care (cambio di stagione, reposición, extra). */
  'CARE',
] as const;
export type QuoteOrigin = (typeof QUOTE_ORIGINS)[number];

/** Il cliente decide «presto» entro questi giorni dall'invio. */
export const QUOTE_FAST_DECISION_DAYS = 3;

export interface ReportQuote {
  readonly status: QuoteStatus;
  readonly validUntil: CalendarDate | null;
  readonly sentAt: Date | null;
  /** Per un preventivo accettato, il momento del sì (l'accettazione è l'ultimo cambio). */
  readonly statusChangedAt: Date | null;
  readonly totalMinor: number;
  readonly fromRequest: boolean;
  readonly fromCare: boolean;
  /** Ne è nato un ordine, un abbonamento o una visita di Floral Care non annullata. */
  readonly ordered: boolean;
}

export function quoteOutcome(
  quote: Pick<ReportQuote, 'status' | 'validUntil' | 'ordered'>,
  today: CalendarDate,
): QuoteOutcome {
  const status = effectiveQuoteStatus(quote.status, quote.validUntil, today);
  switch (status) {
    case 'ACCEPTED':
      return quote.ordered ? 'ORDERED' : 'ACCEPTED';
    case 'SENT':
      return 'WAITING';
    case 'DRAFT':
    case 'REJECTED':
    case 'EXPIRED':
    case 'CANCELLED':
      return status;
  }
}

export function quoteOrigin(quote: Pick<ReportQuote, 'fromRequest' | 'fromCare'>): QuoteOrigin {
  if (quote.fromRequest) return 'REQUEST';
  return quote.fromCare ? 'CARE' : 'COUNTER';
}

/** Arrivato al cliente: la data dell'invio, o un esito che c'è solo dopo l'invio. */
export function wasQuoteSent(quote: Pick<ReportQuote, 'sentAt'>, outcome: QuoteOutcome): boolean {
  return (
    quote.sentAt !== null ||
    outcome === 'WAITING' ||
    outcome === 'ACCEPTED' ||
    outcome === 'ORDERED' ||
    outcome === 'REJECTED' ||
    outcome === 'EXPIRED'
  );
}

export interface FunnelStep {
  readonly count: number;
  readonly valueMinor: number;
}

export interface QuoteFunnelSteps {
  readonly created: FunnelStep;
  readonly sent: FunnelStep;
  /** Accettati, con o senza l'ordine. */
  readonly accepted: FunnelStep;
  readonly ordered: FunnelStep;
  /** Accettati su inviati, in percento intero; null senza inviati. */
  readonly acceptRate: number | null;
}

export interface QuoteFunnel extends QuoteFunnelSteps {
  readonly outcomes: Readonly<Record<QuoteOutcome, FunnelStep>>;
  readonly byOrigin: Readonly<Record<QuoteOrigin, QuoteFunnelSteps>>;
}

const emptyStep = (): { count: number; valueMinor: number } => ({ count: 0, valueMinor: 0 });

function emptySteps() {
  return { created: emptyStep(), sent: emptyStep(), accepted: emptyStep(), ordered: emptyStep() };
}

function withRate(steps: ReturnType<typeof emptySteps>): QuoteFunnelSteps {
  return {
    ...steps,
    acceptRate:
      steps.sent.count > 0 ? Math.round((steps.accepted.count / steps.sent.count) * 100) : null,
  };
}

/** I conti del percorso dal preventivo all'ordine, in tutto e per origine. */
export function quoteFunnel(quotes: readonly ReportQuote[], today: CalendarDate): QuoteFunnel {
  const total = emptySteps();
  const byOrigin = {
    COUNTER: emptySteps(),
    REQUEST: emptySteps(),
    CARE: emptySteps(),
  } satisfies Record<QuoteOrigin, ReturnType<typeof emptySteps>>;
  const outcomes = Object.fromEntries(
    QUOTE_OUTCOMES.map((outcome) => [outcome, emptyStep()]),
  ) as Record<QuoteOutcome, { count: number; valueMinor: number }>;
  const add = (step: { count: number; valueMinor: number }, value: number) => {
    step.count += 1;
    step.valueMinor += value;
  };
  for (const quote of quotes) {
    const outcome = quoteOutcome(quote, today);
    const value = quote.totalMinor;
    const origin = byOrigin[quoteOrigin(quote)];
    add(outcomes[outcome], value);
    for (const steps of [total, origin]) {
      add(steps.created, value);
      if (wasQuoteSent(quote, outcome)) add(steps.sent, value);
      if (outcome === 'ACCEPTED' || outcome === 'ORDERED') add(steps.accepted, value);
      if (outcome === 'ORDERED') add(steps.ordered, value);
    }
  }
  return {
    ...withRate(total),
    outcomes,
    byOrigin: {
      COUNTER: withRate(byOrigin.COUNTER),
      REQUEST: withRate(byOrigin.REQUEST),
      CARE: withRate(byOrigin.CARE),
    },
  };
}

export interface QuoteDecisionSummary {
  /** Preventivi accettati con la data dell'invio. */
  readonly decided: number;
  /** Ore fra l'invio e il sì, la mediana; null senza preventivi. */
  readonly medianHours: number | null;
  /** Quanti hanno detto sì entro `QUOTE_FAST_DECISION_DAYS` giorni. */
  readonly withinFastDays: number;
}

/** Quanto ci mette il cliente a dire sì: dall'invio all'accettazione. */
export function quoteDecisionSummary(
  quotes: readonly ReportQuote[],
  today: CalendarDate,
): QuoteDecisionSummary {
  const hours: number[] = [];
  for (const quote of quotes) {
    const outcome = quoteOutcome(quote, today);
    if (outcome !== 'ACCEPTED' && outcome !== 'ORDERED') continue;
    if (!quote.sentAt || !quote.statusChangedAt) continue;
    const elapsed = quote.statusChangedAt.getTime() - quote.sentAt.getTime();
    // Un sì registrato prima dell'invio ricostruito (dati di prima) non dice niente: si salta.
    if (elapsed < 0) continue;
    hours.push(elapsed / HOUR_MS);
  }
  hours.sort((a, b) => a - b);
  const count = hours.length;
  let median: number | null = null;
  if (count > 0) {
    const middle = Math.floor(count / 2);
    median =
      count % 2 === 1
        ? (hours[middle] ?? 0)
        : ((hours[middle - 1] ?? 0) + (hours[middle] ?? 0)) / 2;
  }
  return {
    decided: count,
    medianHours: median === null ? null : Math.round(median),
    withinFastDays: hours.filter((value) => value <= QUOTE_FAST_DECISION_DAYS * 24).length,
  };
}

/** Com'è andata una richiesta di un servizio della vetrina (M5), oggi. */
export const SERVICE_REQUEST_OUTCOMES = [
  /** La fioreria non ha ancora risposto. */
  'NEW',
  /** Con il preventivo, in attesa del cliente. */
  'QUOTED',
  /** Il cliente ha accettato: l'ordine è da creare. */
  'ACCEPTED',
  /** Chiusa con l'ordine, l'abbonamento o il contratto di Floral Care (la prenotazione accettata). */
  'ORDERED',
  /** Chiusa a mano dalla fioreria, senza niente di collegato (gestita fuori). */
  'CLOSED',
  /** La fioreria non può. */
  'DECLINED',
  /** Annullata da chi l'ha fatta. */
  'CANCELLED',
] as const;
export type ServiceRequestOutcome = (typeof SERVICE_REQUEST_OUTCOMES)[number];

export function serviceRequestOutcome(request: {
  readonly status: ServiceRequestStatus;
  /**
   * Dal suo preventivo è nato un ordine, un abbonamento o una visita, oppure la sua prenotazione
   * di Floral Care è diventata un contratto.
   */
  readonly ordered: boolean;
}): ServiceRequestOutcome {
  if (request.status === 'CLOSED') return request.ordered ? 'ORDERED' : 'CLOSED';
  return request.status;
}

/** Quante richieste per esito, tutti gli esiti presenti (anche a zero). */
export function serviceRequestOutcomes(
  requests: readonly { readonly status: ServiceRequestStatus; readonly ordered: boolean }[],
): {
  readonly arrived: number;
  readonly outcomes: Readonly<Record<ServiceRequestOutcome, number>>;
} {
  const outcomes = Object.fromEntries(
    SERVICE_REQUEST_OUTCOMES.map((outcome) => [outcome, 0]),
  ) as Record<ServiceRequestOutcome, number>;
  for (const request of requests) outcomes[serviceRequestOutcome(request)] += 1;
  return { arrived: requests.length, outcomes };
}
