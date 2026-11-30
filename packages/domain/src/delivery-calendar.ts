/**
 * Il calendario delle consegne di una fioreria per chi compra (marketplace M4-1, ADR-093): quali
 * giorni si possono scegliere, e perché gli altri no, e le fasce di ciascun giorno. Le regole dei
 * giorni sono quelle di `marketplaceDateProblem` (anticipo, 60 giorni, giorni chiusi, chiusure per
 * data, ora limite di oggi); qui si aggiungono le fasce: valgono nei loro giorni della settimana e,
 * oggi, solo se non sono ancora iniziate. Il server manda il calendario al modulo d'ordine e
 * ricontrolla tutto all'invio con le stesse funzioni.
 */
import { addDays, sameDate, type CalendarDate } from './calendar';
import { windowsOn, type DeliveryWindowRule } from './delivery';
import { NO_CAPACITY, dayIsFull, windowIsFull, type CapacityState } from './delivery-capacity';
import {
  MARKETPLACE_ORDER_LIMITS,
  marketplaceDateProblem,
  type MarketplaceDayRules,
} from './marketplace-order';

/** Oggi e l'ora (minuti dalla mezzanotte) nel fuso della fioreria, letti insieme. */
export function zonedClock(
  now: Date,
  timeZone: string,
): { readonly today: CalendarDate; readonly minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    today: { year: get('year'), month: get('month'), day: get('day') },
    minutes: get('hour') * 60 + get('minute'),
  };
}

/** L'ora limite proposta per gli ordini di oggi (14:00), quando la fioreria accetta lo stesso giorno. */
export const DEFAULT_SAME_DAY_CUTOFF_MINUTES = 14 * 60;

export type MarketplaceWindowProblem =
  /** La fascia c'è, ma non in quel giorno della settimana. */
  | 'not_that_day'
  /** Oggi, la fascia è già iniziata. */
  | 'started';

/** Codice di validazione (testi in `checkout.validation.*`) di una fascia non valida. */
export const MARKETPLACE_WINDOW_ERRORS: Record<MarketplaceWindowProblem, string> = {
  not_that_day: 'checkout_window_not_that_day',
  started: 'checkout_window_started',
};

/** Una fascia della fioreria per un giorno: c'è quel giorno e, se è oggi, non è ancora iniziata. */
export function marketplaceWindowProblem(
  date: CalendarDate,
  window: DeliveryWindowRule,
  rules: Pick<MarketplaceDayRules, 'today' | 'nowMinutes'>,
): MarketplaceWindowProblem | null {
  if (windowsOn([window], date).length === 0) return 'not_that_day';
  if (
    sameDate(date, rules.today) &&
    rules.nowMinutes !== undefined &&
    window.startMinutes <= rules.nowMinutes
  ) {
    return 'started';
  }
  return null;
}

/** Perché un giorno del calendario non si può scegliere (o `open`). */
export type OrderDayStatus =
  | 'open'
  /** Prima dell'anticipo della fioreria. */
  | 'too_soon'
  /** Giorno chiuso della settimana o chiusura per data. */
  | 'closed'
  /** Oggi, dopo l'ora limite. */
  | 'past_cutoff'
  /** M4-2: il giorno ha già gli ordini al massimo. */
  | 'full';

export interface OrderCalendarDay<W extends DeliveryWindowRule> {
  readonly date: CalendarDate;
  readonly status: OrderDayStatus;
  /**
   * Le fasce di quel giorno che non sono ancora iniziate (vuoto se il giorno non si sceglie); una
   * fascia piena (M4-2) resta, con `full`, e non si sceglie.
   */
  readonly windows: readonly (W & { readonly full: boolean })[];
}

/**
 * Il calendario di chi compra: da oggi a 60 giorni, ogni giorno con lo stato e le sue fasce. Un
 * giorno `open` è sempre uno che `marketplaceDateProblem` accetta e che non è pieno, e le sue fasce
 * non piene sono quelle che `marketplaceWindowProblem` e la capienza accettano.
 */
export function orderCalendar<W extends DeliveryWindowRule>(
  rules: MarketplaceDayRules,
  windows: readonly W[],
  capacity: CapacityState = NO_CAPACITY,
): OrderCalendarDay<W>[] {
  const days: OrderCalendarDay<W>[] = [];
  for (let offset = 0; offset <= MARKETPLACE_ORDER_LIMITS.scheduleDaysMax; offset += 1) {
    const date = addDays(rules.today, offset);
    const problem = marketplaceDateProblem(date, rules);
    const status: OrderDayStatus =
      problem === null
        ? dayIsFull(capacity, date)
          ? 'full'
          : 'open'
        : problem === 'too_soon' || problem === 'past_cutoff'
          ? problem
          : 'closed';
    days.push({
      date,
      status,
      windows:
        status === 'open'
          ? windowsOn(windows, date)
              .filter((window) => marketplaceWindowProblem(date, window, rules) === null)
              .map((window) => ({ ...window, full: windowIsFull(capacity, date, window) }))
          : [],
    });
  }
  return days;
}
