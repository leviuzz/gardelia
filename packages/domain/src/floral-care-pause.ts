/**
 * La pausa di un contratto di Floral Care (ADR-097, PROPOSTO). Un periodo, come la pausa delle
 * consegne (M7-2, `SubscriptionPauseRecord`, la stessa tabella): dal primo giorno senza visite
 * (compreso) al primo giorno in cui tornano (escluso); senza fine = finché la fioreria non la
 * riprende. Il contratto resta attivo e la sua fine non si sposta.
 *
 * Nei giorni di pausa nessuna visita: quelle aperte si annullano con il motivo `PAUSE` (non si
 * pagano; se l'addebito del mese le aveva già contate, il mese dopo c'è il credito), la generazione
 * li salta e nessuna visita ci si sposta. La mette e la toglie la fioreria, con «Sì, ho avvisato il
 * cliente» (come ogni cambio che tocca le visite).
 */
import { z } from 'zod';
import { addDays, compareDates, toIsoDate, type CalendarDate } from './calendar';
import {
  currentOrNextPause,
  pausedOn,
  type SubscriptionPauseRecord,
} from './delivery-subscriptions';
import { careDateField, careNoticeSchema } from './floral-care';
import { parseDateInput } from './quote';
import { toTrimmedString } from './validation';

export const CARE_PAUSE_LIMITS = {
  /** La pausa comincia da oggi a 12 mesi. */
  startDaysMax: 365,
  /** Con la fine: al massimo 12 mesi (senza fine dura finché la fioreria non la riprende). */
  lengthDaysMax: 365,
} as const;

/** «Fino al»: una data, o vuoto = null (finché la fioreria non la riprende). */
const optionalUntilDateField = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    if (value === '') return null;
    const parsed = parseDateInput(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'invalid_date' });
      return z.NEVER;
    }
    return parsed;
  }),
);

/**
 * «Metti in pausa»: «Dal» (compreso), «Fino al» (compreso; vuoto = «Finché non la riprendo») e
 * «Sì, ho avvisato il cliente».
 */
export const carePauseSchema = z.object({
  startDate: careDateField,
  untilDate: optionalUntilDateField,
  ...careNoticeSchema.shape,
});
export type CarePauseInput = z.infer<typeof carePauseSchema>;

/** Il primo giorno fuori dalla pausa (escluso) dal suo ultimo giorno (compreso). */
export function carePauseResumeOf(untilDate: CalendarDate | null): CalendarDate | null {
  return untilDate === null ? null : addDays(untilDate, 1);
}

/** L'ultimo giorno della pausa (compreso), per mostrarlo; null = senza fine. */
export function carePauseLastDay(pause: SubscriptionPauseRecord): CalendarDate | null {
  return pause.resumeDate === null ? null : addDays(pause.resumeDate, -1);
}

/** Il campo del modulo e il codice (testi in `validation.*`). */
export interface CarePauseProblem {
  readonly field: 'startDate' | 'untilDate';
  readonly code:
    | 'care_pause_past'
    | 'care_pause_too_far'
    | 'care_pause_after_end'
    | 'care_pause_after_visit'
    | 'care_pause_until_before_start'
    | 'care_pause_too_long';
}

/**
 * «Metti in pausa»: da oggi a 12 mesi, non dopo la fine del contratto, non prima di una visita già
 * fatta (o in corso, o non riuscita: quelle restano com'erano), la fine dopo l'inizio e al massimo
 * 12 mesi dopo. Una pausa alla volta lo controlla il servizio (`care_pause_exists`).
 */
export function carePauseProblem(
  input: { readonly startDate: CalendarDate; readonly untilDate: CalendarDate | null },
  context: {
    readonly today: CalendarDate;
    /** L'ultimo giorno del contratto, o null (senza fine). */
    readonly endDate: CalendarDate | null;
    /** Il giorno dell'ultima visita fatta, in corso o non riuscita, o null. */
    readonly lastWorkedDate: CalendarDate | null;
  },
): CarePauseProblem | null {
  const { startDate, untilDate } = input;
  if (compareDates(startDate, context.today) < 0) {
    return { field: 'startDate', code: 'care_pause_past' };
  }
  if (compareDates(startDate, addDays(context.today, CARE_PAUSE_LIMITS.startDaysMax)) > 0) {
    return { field: 'startDate', code: 'care_pause_too_far' };
  }
  if (context.endDate !== null && compareDates(startDate, context.endDate) > 0) {
    return { field: 'startDate', code: 'care_pause_after_end' };
  }
  if (context.lastWorkedDate !== null && compareDates(context.lastWorkedDate, startDate) >= 0) {
    return { field: 'startDate', code: 'care_pause_after_visit' };
  }
  if (untilDate !== null) {
    if (compareDates(untilDate, startDate) < 0) {
      return { field: 'untilDate', code: 'care_pause_until_before_start' };
    }
    if (compareDates(untilDate, addDays(startDate, CARE_PAUSE_LIMITS.lengthDaysMax - 1)) > 0) {
      return { field: 'untilDate', code: 'care_pause_too_long' };
    }
  }
  return null;
}

/**
 * «Riprendi» (o, prima che cominci, «Annulla la pausa»): il nuovo primo giorno fuori dalla pausa.
 * Le visite tornano da oggi; una pausa non ancora cominciata diventa vuota (finisce dove inizia).
 */
export function carePauseResumeDate(
  pause: SubscriptionPauseRecord,
  today: CalendarDate,
): CalendarDate {
  if (compareDates(pause.startDate, today) >= 0) return pause.startDate;
  if (pause.resumeDate !== null && compareDates(pause.resumeDate, today) < 0) {
    return pause.resumeDate;
  }
  return today;
}

/**
 * I giorni di pausa fra `from` e `until` (compresi), come «AAAA-MM-GG»: la generazione non ci crea
 * visite e chi cerca un posto li evita.
 */
export function pausedDaysBetween(
  pauses: readonly SubscriptionPauseRecord[],
  from: CalendarDate,
  until: CalendarDate,
): Set<string> {
  const days = new Set<string>();
  if (pauses.length === 0) return days;
  for (let day = from; compareDates(day, until) <= 0; day = addDays(day, 1)) {
    if (pausedOn(pauses, day)) days.add(toIsoDate(day));
  }
  return days;
}

/** La pausa da mostrare (in corso o in programma), con l'ultimo giorno compreso. */
export interface CarePauseView {
  readonly startDate: CalendarDate;
  /** L'ultimo giorno della pausa (compreso); null = finché la fioreria non la riprende. */
  readonly lastDay: CalendarDate | null;
  /** Già cominciata (oggi è un giorno di pausa). */
  readonly running: boolean;
}

export function carePauseView(
  pauses: readonly SubscriptionPauseRecord[],
  today: CalendarDate,
): CarePauseView | null {
  const pause = currentOrNextPause(pauses, today);
  if (!pause) return null;
  return {
    startDate: pause.startDate,
    lastDay: carePauseLastDay(pause),
    running: compareDates(pause.startDate, today) <= 0,
  };
}
