/**
 * Report → «Negozio online» (M8-2, ADR-094): regole pure di canali, esiti degli ordini online e
 * tempo di risposta.
 *
 *  - **Canali delle vendite:** al banco (`placedOnline` falso, anche dai preventivi fatti in
 *    negozio), dal negozio online (`placedOnline` senza preventivo), dalle richieste dei servizi
 *    (`placedOnline` con il preventivo della richiesta, M5-2) e dagli abbonamenti (M7-1).
 *  - **«Da Gardelia»** è l'origine del cliente (`MARKETPLACE_B2C`), come per la commissione (D-24):
 *    l'attribuzione resta quella di oggi (domanda aperta al founder, O-10).
 *  - **Esiti** degli ordini online arrivati: ancora da accettare, accettati, annullati dopo
 *    l'accettazione, rifiutati, scaduti (nessuno ha risposto, o chi compra non ha confermato i
 *    cambi), annullati da chi compra prima dell'accettazione.
 *  - **Tempo di risposta:** dall'arrivo dell'ordine alla prima risposta della fioreria (accetta,
 *    rifiuta, chiedi conferma, proponi una data: `Order.firstResponseAt`).
 */
import {
  MARKETPLACE_EXPIRED_REASON,
  MARKETPLACE_UNCONFIRMED_REASON,
  MARKETPLACE_WITHDRAWN_REASON,
} from './marketplace-order';
import type { OrderStatus } from './order';

const MINUTE_MS = 60 * 1000;

export const SALES_CHANNELS = ['COUNTER', 'ONLINE', 'REQUEST', 'SUBSCRIPTION'] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];

/**
 * Il canale di un ordine per i Report. Gli ordini nati da un abbonamento (M7-1, «Fiori ogni
 * settimana») sono un canale loro, del banco o del negozio online, e fuori dagli ordini online
 * arrivati (non si accettano: nascono già confermati).
 */
export function salesChannel(order: {
  readonly placedOnline: boolean;
  readonly quoteId: string | null;
  readonly subscriptionId?: string | null;
}): SalesChannel {
  if (order.subscriptionId) return 'SUBSCRIPTION';
  if (!order.placedOnline) return 'COUNTER';
  return order.quoteId === null ? 'ONLINE' : 'REQUEST';
}

export const ONLINE_ORDER_OUTCOMES = [
  'PENDING',
  'ACCEPTED',
  'CANCELLED_AFTER',
  'DECLINED',
  'EXPIRED',
  'WITHDRAWN',
] as const;
export type OnlineOrderOutcome = (typeof ONLINE_ORDER_OUTCOMES)[number];

/**
 * Com'è andato un ordine dal negozio online. `wasAccepted`: l'ordine è uscito da «Da accettare»
 * verso un passo che non è l'annullamento (accettato dalla fioreria o confermato da chi compra).
 */
export function onlineOrderOutcome(input: {
  readonly status: OrderStatus;
  readonly cancelReason: string | null;
  readonly wasAccepted: boolean;
}): OnlineOrderOutcome {
  if (input.status === 'PENDING_ACCEPTANCE') return 'PENDING';
  if (input.status !== 'CANCELLED') return 'ACCEPTED';
  if (input.wasAccepted) return 'CANCELLED_AFTER';
  if (
    input.cancelReason === MARKETPLACE_EXPIRED_REASON ||
    input.cancelReason === MARKETPLACE_UNCONFIRMED_REASON
  ) {
    return 'EXPIRED';
  }
  if (input.cancelReason === MARKETPLACE_WITHDRAWN_REASON) return 'WITHDRAWN';
  return 'DECLINED';
}

/** Ore entro cui una risposta conta come «entro un giorno». */
export const RESPONSE_FAST_HOURS = 24;

/** Minuti dall'arrivo alla prima risposta (mai negativi); null senza risposta. */
export function responseMinutes(createdAt: Date, firstResponseAt: Date | null): number | null {
  if (!firstResponseAt) return null;
  return Math.max(0, Math.round((firstResponseAt.getTime() - createdAt.getTime()) / MINUTE_MS));
}

export interface ResponseTimeSummary {
  /** Ordini con una risposta. */
  readonly answered: number;
  /** La mediana in minuti (null senza risposte). */
  readonly medianMinutes: number | null;
  /** Quanti con la risposta entro 24 ore. */
  readonly withinDay: number;
}

/** Mediana e risposte entro un giorno: la media la sposterebbe un solo ordine dimenticato. */
export function responseTimeSummary(minutes: readonly number[]): ResponseTimeSummary {
  const sorted = [...minutes].sort((a, b) => a - b);
  const count = sorted.length;
  let median: number | null = null;
  if (count > 0) {
    const middle = Math.floor(count / 2);
    median =
      count % 2 === 1
        ? (sorted[middle] ?? null)
        : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
  }
  return {
    answered: count,
    medianMinutes: median,
    withinDay: sorted.filter((value) => value <= RESPONSE_FAST_HOURS * 60).length,
  };
}

/** Quante opinioni per stelle (5…1), per la riga delle opinioni del report. */
export function ratingDistribution(
  ratings: readonly number[],
): Readonly<Record<1 | 2 | 3 | 4 | 5, number>> {
  const counts: Record<1 | 2 | 3 | 4 | 5, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const rating of ratings) {
    if (rating === 1 || rating === 2 || rating === 3 || rating === 4 || rating === 5) {
      counts[rating] += 1;
    }
  }
  return counts;
}
