/**
 * «Fiori ogni settimana» come abbonamento (marketplace M7-1, ADR-095): regole pure.
 *
 *  - **Il piano della settimana** sta nel preventivo (`QuoteWeeklyPlan`): il giorno, la fascia (o
 *    «a qualsiasi ora»), da quando, per quanto (1, 3 o 6 mesi, o senza fine), consegna o ritiro e il
 *    costo di consegna di ogni volta. Chi compra accetta voci e piano insieme: il preventivo vale per
 *    una consegna e si ripete uguale ogni settimana (PROPOSTO).
 *  - **L'abbonamento** (`CustomerSubscription` di tipo `DELIVERY`) nasce dal preventivo accettato.
 *    L'ordine di ogni consegna nasce da solo 2 giorni prima, già confermato; chi compra salta (o
 *    rimette) una consegna fino a 3 giorni prima; la fioreria salta una consegna finché il suo ordine
 *    non c'è. Un giorno chiuso fa saltare la settimana: la consegna non si sposta (PROPOSTO).
 *  - **I salti** restano come storia: annullarne uno («Quiero recibirla», «Annulla il salto») lo
 *    segna annullato. Un salto annullato per un giorno chiuso dice che la fioreria vuole consegnare
 *    lo stesso: il lavoro di ogni giorno non lo salta di nuovo.
 *  - **Le date** sono quelle del calendario della fioreria; «ogni N settimane» è scritto per N = 1
 *    (domanda aperta al founder: ogni 15 giorni sarebbe un passo piccolo).
 *  - **La capienza** (M4-2) conta anche le consegne in programma che non sono ancora ordini.
 */
import { z } from 'zod';
import {
  addDays,
  addMonths,
  compareDates,
  dayOfWeek,
  daysBetween,
  sameDate,
  toIsoDate,
  type CalendarDate,
} from './calendar';
import {
  closureOn,
  isWeekday,
  windowsOnWeekday,
  type DeliveryClosureRule,
  type DeliveryWindowRule,
} from './delivery';
import type { DayLoad } from './delivery-capacity';
import type { CurrencyCode } from './money';
import {
  FULFILLMENT_MODES,
  optionalUuidField,
  orderDateField,
  type FulfillmentMode,
} from './order';
import {
  WEEKLY_DURATIONS,
  optionalWindowRangeField,
  type ServiceRequestAnswers,
  type WeeklyDuration,
} from './storefront-services';
import { parseDateInput } from './quote';
import { checkboxField, optionalMoneyField, optionalText, toTrimmedString } from './validation';

export const DELIVERY_SUBSCRIPTION_LIMITS = {
  /** L'ordine di una consegna nasce tanti giorni prima (il lavoro di ogni giorno, al mattino). */
  orderDaysBefore: 2,
  /** Chi compra salta (o rimette) una consegna fino a tanti giorni prima, il giorno compreso. */
  buyerChangeDaysBefore: 3,
  /** Da quando parte il piano: al più tardi tanti mesi dopo oggi. */
  startMonthsAhead: 12,
  /** Le prossime consegne mostrate, a chi compra e alla fioreria. */
  upcoming: 8,
  /** Ogni quante settimane: oggi solo ogni settimana. */
  everyWeeks: 1,
  /** Caratteri della nota di un salto della fioreria (la legge solo la fioreria). */
  skipNote: 200,
  /** Caratteri del messaggio facoltativo di «Termina l'abbonamento» (lo legge chi compra). */
  endMessage: 500,
} as const;

/** Perché un abbonamento è finito: la sua durata, chi compra, la fioreria, il conto eliminato. */
export const DELIVERY_SUBSCRIPTION_END_REASONS = [
  'TERM',
  'BUYER',
  'SHOP',
  'ACCOUNT_DELETED',
] as const;
export type DeliverySubscriptionEndReason = (typeof DELIVERY_SUBSCRIPTION_END_REASONS)[number];

/** Chi ha saltato una consegna: chi compra, la fioreria, o il giorno chiuso (il lavoro di ogni giorno). */
export const SUBSCRIPTION_SKIP_REASONS = ['BUYER', 'SHOP', 'CLOSED'] as const;
export type SubscriptionSkipReason = (typeof SUBSCRIPTION_SKIP_REASONS)[number];

/** Un salto come lo leggono le regole: valido, o annullato e tenuto per la storia. */
export interface SubscriptionSkipRecord {
  readonly date: CalendarDate;
  readonly reason: SubscriptionSkipReason;
  readonly undone: boolean;
}

// -----------------------------------------------------------------------------
// Le date di ogni settimana
// -----------------------------------------------------------------------------

/** Il calendario di un abbonamento (o del piano di un preventivo). */
export interface WeeklyScheduleRule {
  /** 0 = domenica … 6 = sabato. */
  readonly weekday: number;
  /** Da quando: la prima consegna è il primo `weekday` da questo giorno (compreso). */
  readonly startDate: CalendarDate;
  /** L'ultimo giorno, compreso; null = senza fine. */
  readonly endDate: CalendarDate | null;
  /** Ogni quante settimane (1 = ogni settimana). */
  readonly everyWeeks?: number;
}

const DURATION_MONTHS: Readonly<Record<Exclude<WeeklyDuration, 'OPEN'>, number>> = {
  ONE_MONTH: 1,
  THREE_MONTHS: 3,
  SIX_MONTHS: 6,
};

/**
 * L'ultimo giorno del piano: tanti mesi dal giorno di partenza, il giorno prima («desde el 7 de
 * enero, por 3 meses» finisce il 6 de abril); null senza fine.
 */
export function weeklyPlanEndDate(
  startDate: CalendarDate,
  duration: WeeklyDuration,
): CalendarDate | null {
  if (duration === 'OPEN') return null;
  return addDays(addMonths(startDate, DURATION_MONTHS[duration]), -1);
}

/** Il primo `weekday` da quel giorno, compreso. */
export function firstWeeklyDelivery(weekday: number, from: CalendarDate): CalendarDate {
  return addDays(from, (((weekday - dayOfWeek(from)) % 7) + 7) % 7);
}

function stepDays(schedule: WeeklyScheduleRule): number {
  const every = Math.trunc(schedule.everyWeeks ?? DELIVERY_SUBSCRIPTION_LIMITS.everyWeeks);
  return 7 * Math.max(1, every);
}

/**
 * Le consegne del calendario fra `from` e `to` (compresi), in ordine: dal primo `weekday` della
 * partenza, una ogni `everyWeeks` settimane, fino all'ultimo giorno se c'è.
 */
export function weeklyOccurrences(
  schedule: WeeklyScheduleRule,
  range: { readonly from: CalendarDate; readonly to: CalendarDate },
): CalendarDate[] {
  if (!isWeekday(schedule.weekday) || compareDates(range.from, range.to) > 0) return [];
  const step = stepDays(schedule);
  let date = firstWeeklyDelivery(schedule.weekday, schedule.startDate);
  if (compareDates(date, range.from) < 0) {
    // Avanti fino a `from` senza contare le settimane una per una.
    date = addDays(date, Math.ceil(daysBetween(date, range.from) / step) * step);
  }
  const dates: CalendarDate[] = [];
  while (
    compareDates(date, range.to) <= 0 &&
    (schedule.endDate === null || compareDates(date, schedule.endDate) <= 0)
  ) {
    dates.push(date);
    date = addDays(date, step);
  }
  return dates;
}

/**
 * Le prossime `count` consegne da quel giorno (compreso). Se il piano parte più avanti, si contano
 * dalla prima consegna: «le prossime 8» sono sempre 8 (meno solo se il piano finisce prima).
 */
export function nextWeeklyDeliveries(
  schedule: WeeklyScheduleRule,
  from: CalendarDate,
  count: number,
): CalendarDate[] {
  if (count <= 0) return [];
  const first = firstWeeklyDelivery(schedule.weekday, schedule.startDate);
  const start = compareDates(first, from) > 0 ? first : from;
  const to = addDays(start, count * stepDays(schedule));
  return weeklyOccurrences(schedule, { from, to }).slice(0, count);
}

/** Quante consegne in tutto (null senza fine): «por 3 meses (13 entregas)». */
export function weeklyDeliveryCount(schedule: WeeklyScheduleRule): number | null {
  if (schedule.endDate === null) return null;
  return weeklyOccurrences(schedule, { from: schedule.startDate, to: schedule.endDate }).length;
}

/** Il riassunto di un piano per chi lo legge: la prima consegna, l'ultimo giorno, quante. */
export interface WeeklyPlanSummary {
  readonly firstDelivery: CalendarDate;
  readonly endDate: CalendarDate | null;
  readonly deliveries: number | null;
}

export function weeklyPlanSummary(plan: {
  readonly weekday: number;
  readonly startDate: CalendarDate;
  readonly duration: WeeklyDuration;
}): WeeklyPlanSummary {
  const endDate = weeklyPlanEndDate(plan.startDate, plan.duration);
  const schedule = { weekday: plan.weekday, startDate: plan.startDate, endDate };
  return {
    firstDelivery: firstWeeklyDelivery(plan.weekday, plan.startDate),
    endDate,
    deliveries: weeklyDeliveryCount(schedule),
  };
}

/**
 * Le date dell'abbonamento che nasce da un piano accettato: parte dal giorno del piano o, se è già
 * passato (il preventivo accettato o l'abbonamento creato tardi), da oggi. La durata conta dalla
 * partenza vera, così le consegne promesse («por 3 meses») restano quelle (PROPOSTO).
 */
export function weeklySubscriptionDates(
  plan: { readonly startDate: CalendarDate; readonly duration: WeeklyDuration },
  today: CalendarDate,
): { readonly startDate: CalendarDate; readonly endDate: CalendarDate | null } {
  const startDate = compareDates(plan.startDate, today) < 0 ? today : plan.startDate;
  return { startDate, endDate: weeklyPlanEndDate(startDate, plan.duration) };
}

/** L'abbonamento è finito per la sua durata: l'ultimo giorno è passato. */
export function weeklyScheduleOver(endDate: CalendarDate | null, today: CalendarDate): boolean {
  return endDate !== null && compareDates(today, endDate) > 0;
}

// -----------------------------------------------------------------------------
// Giorni chiusi
// -----------------------------------------------------------------------------

/** Quando la fioreria non consegna: i giorni chiusi della settimana e le chiusure per data. */
export interface DeliveryClosedRules {
  readonly closedWeekdays: readonly number[];
  readonly closures: readonly DeliveryClosureRule[];
}

export function deliveryDayClosed(rules: DeliveryClosedRules, date: CalendarDate): boolean {
  return rules.closedWeekdays.includes(dayOfWeek(date)) || closureOn(rules.closures, date) !== null;
}

// -----------------------------------------------------------------------------
// Il piano della settimana nel preventivo
// -----------------------------------------------------------------------------

/** Il giorno della settimana: 0 = domenica … 6 = sabato. */
const weekdayField = z.preprocess(
  (value) => (typeof value === 'string' && /^\d$/.test(value.trim()) ? Number(value) : value),
  z.number({ error: 'required' }).int({ error: 'invalid_option' }).refine(isWeekday, {
    error: 'invalid_option',
  }),
);

/**
 * La scheda «Ogni settimana» del preventivo: giorno, fascia (vuota = a qualsiasi ora), da quando,
 * per quanto, consegna o ritiro e il costo di consegna di ogni volta (0 con il ritiro).
 */
export function weeklyPlanSchema(currency: CurrencyCode) {
  return z
    .object({
      weekday: weekdayField,
      window: optionalWindowRangeField,
      startDate: orderDateField,
      duration: z.preprocess(toTrimmedString, z.enum(WEEKLY_DURATIONS, { error: 'required' })),
      mode: z.preprocess(toTrimmedString, z.enum(FULFILLMENT_MODES, { error: 'required' })),
      deliveryFee: optionalMoneyField(currency),
    })
    .transform((value) => ({
      weekday: value.weekday,
      window: value.window,
      startDate: value.startDate,
      duration: value.duration,
      mode: value.mode,
      deliveryFeeMinor: value.mode === 'PICKUP' ? 0 : (value.deliveryFee ?? 0),
    }));
}
export type WeeklyPlanInput = z.infer<ReturnType<typeof weeklyPlanSchema>>;

/** Un piano come lo controllano le regole (dal modulo o dal database). */
export interface WeeklyPlanRule {
  readonly weekday: number;
  readonly window: { readonly start: number; readonly end: number } | null;
  readonly startDate: CalendarDate;
}

/** Il campo del modulo e il codice di validazione (testi in `validation.*`). */
export interface WeeklyPlanProblem {
  readonly field: 'weekday' | 'window' | 'startDate';
  readonly code:
    | 'weekly_start_past'
    | 'weekly_start_too_far'
    | 'weekly_day_closed'
    | 'weekly_window_not_that_day'
    | 'weekly_first_closed';
}

/**
 * Un piano si può proporre? Da oggi a 12 mesi; mai in un giorno della settimana chiuso; la fascia è
 * una della fioreria in quel giorno; la prima consegna non cade in una chiusura. Le stesse regole
 * per il modulo di chi compra (con la partenza da domani, `serviceRequestDateProblem`) e per il
 * preventivo della fioreria.
 */
export function weeklyPlanProblem(
  plan: WeeklyPlanRule,
  context: DeliveryClosedRules & {
    readonly today: CalendarDate;
    readonly windows: readonly DeliveryWindowRule[];
  },
): WeeklyPlanProblem | null {
  if (compareDates(plan.startDate, context.today) < 0) {
    return { field: 'startDate', code: 'weekly_start_past' };
  }
  if (
    compareDates(
      plan.startDate,
      addMonths(context.today, DELIVERY_SUBSCRIPTION_LIMITS.startMonthsAhead),
    ) > 0
  ) {
    return { field: 'startDate', code: 'weekly_start_too_far' };
  }
  if (context.closedWeekdays.includes(plan.weekday)) {
    return { field: 'weekday', code: 'weekly_day_closed' };
  }
  const window = plan.window;
  if (
    window &&
    !windowsOnWeekday(context.windows, plan.weekday).some(
      (candidate) => candidate.startMinutes === window.start && candidate.endMinutes === window.end,
    )
  ) {
    return { field: 'window', code: 'weekly_window_not_that_day' };
  }
  if (closureOn(context.closures, firstWeeklyDelivery(plan.weekday, plan.startDate))) {
    return { field: 'startDate', code: 'weekly_first_closed' };
  }
  return null;
}

/** Il piano proposto da una richiesta «Flores cada semana» (la fioreria lo cambia nel preventivo). */
export interface WeeklyPlanDraft {
  readonly weekday: number;
  readonly window: { readonly start: number; readonly end: number } | null;
  readonly startDate: CalendarDate;
  readonly duration: WeeklyDuration;
  readonly mode: FulfillmentMode;
}

/**
 * Dalle risposte della richiesta: giorno, fascia, da quando (il giorno chiesto, o domani se è già
 * passato) e per quanto; a domicilio (la richiesta ha l'indirizzo). Null se mancano giorno o durata.
 */
export function weeklyPlanFromRequest(input: {
  readonly answers: ServiceRequestAnswers;
  readonly preferredDate: CalendarDate | null;
  readonly today: CalendarDate;
}): WeeklyPlanDraft | null {
  const { answers } = input;
  if (answers.weekday === undefined || answers.duration === undefined) return null;
  const tomorrow = addDays(input.today, 1);
  const startDate =
    input.preferredDate && compareDates(input.preferredDate, tomorrow) >= 0
      ? input.preferredDate
      : tomorrow;
  const window =
    answers.windowStartMinutes !== undefined && answers.windowEndMinutes !== undefined
      ? { start: answers.windowStartMinutes, end: answers.windowEndMinutes }
      : null;
  return {
    weekday: answers.weekday,
    window,
    startDate,
    duration: answers.duration,
    mode: 'DELIVERY',
  };
}

// -----------------------------------------------------------------------------
// Ordini, salti e consegne in programma
// -----------------------------------------------------------------------------

/** Il giorno in cui nasce l'ordine di una consegna (2 giorni prima). */
export function subscriptionOrderDay(date: CalendarDate): CalendarDate {
  return addDays(date, -DELIVERY_SUBSCRIPTION_LIMITS.orderDaysBefore);
}

/** L'ordine della consegna deve esserci: dal suo giorno d'ordine fino al giorno della consegna. */
export function isSubscriptionOrderDue(date: CalendarDate, today: CalendarDate): boolean {
  return compareDates(today, subscriptionOrderDay(date)) >= 0 && compareDates(date, today) >= 0;
}

/** L'ultimo giorno in cui chi compra salta o rimette una consegna (3 giorni prima). */
export function buyerChangeDeadline(date: CalendarDate): CalendarDate {
  return addDays(date, -DELIVERY_SUBSCRIPTION_LIMITS.buyerChangeDaysBefore);
}

export function buyerCanChangeDelivery(date: CalendarDate, today: CalendarDate): boolean {
  return compareDates(today, buyerChangeDeadline(date)) <= 0;
}

/** Il salto valido di quel giorno (al massimo uno: indice unico parziale nel database). */
export function validSkipOn(
  skips: readonly SubscriptionSkipRecord[],
  date: CalendarDate,
): SubscriptionSkipRecord | null {
  return skips.find((skip) => !skip.undone && sameDate(skip.date, date)) ?? null;
}

/** La fioreria ha rimesso a mano una consegna saltata per la chiusura: si consegna lo stesso. */
export function closureOverridden(
  skips: readonly SubscriptionSkipRecord[],
  date: CalendarDate,
): boolean {
  return skips.some((skip) => skip.undone && skip.reason === 'CLOSED' && sameDate(skip.date, date));
}

// -----------------------------------------------------------------------------
// La pausa (M7-2)
// -----------------------------------------------------------------------------

/** Chi mette (o toglie) la pausa: la fioreria o chi ha chiesto l'abbonamento. */
export const SUBSCRIPTION_PAUSE_ACTORS = ['SHOP', 'BUYER'] as const;
export type SubscriptionPauseActor = (typeof SUBSCRIPTION_PAUSE_ACTORS)[number];

/**
 * Una pausa: dalla prima consegna in pausa (compresa) al primo giorno fuori dalla pausa (escluso);
 * `resumeDate` null = finché qualcuno non la riprende. Vuota (`resumeDate` = `startDate`): annullata
 * prima di cominciare. L'abbonamento resta attivo e la sua fine non si sposta (PROPOSTO).
 */
export interface SubscriptionPauseRecord {
  readonly startDate: CalendarDate;
  readonly resumeDate: CalendarDate | null;
}

/** Quella consegna cade in una pausa? */
export function pausedOn(pauses: readonly SubscriptionPauseRecord[], date: CalendarDate): boolean {
  return pauses.some(
    (pause) =>
      compareDates(pause.startDate, date) <= 0 &&
      (pause.resumeDate === null || compareDates(date, pause.resumeDate) < 0),
  );
}

/**
 * La pausa in corso o quella in programma (al massimo una: lo controlla il servizio), o null. Una
 * pausa finita (ripresa prima di oggi, compreso) o vuota non conta.
 */
export function currentOrNextPause<T extends SubscriptionPauseRecord>(
  pauses: readonly T[],
  today: CalendarDate,
): T | null {
  const open = pauses.filter(
    (pause) =>
      pause.resumeDate === null ||
      (compareDates(pause.resumeDate, today) > 0 &&
        compareDates(pause.resumeDate, pause.startDate) > 0),
  );
  return [...open].sort((a, b) => compareDates(a.startDate, b.startDate))[0] ?? null;
}

/** Da quale giorno chi la chiede può fermare (o far tornare) una consegna. */
export function pauseEarliestDate(
  actor: SubscriptionPauseActor,
  today: CalendarDate,
): CalendarDate {
  // Chi compra con il preavviso dei salti (3 giorni prima); la fioreria da oggi (finché l'ordine
  // della consegna non c'è: lo controlla `subscriptionPauseProblem`).
  return actor === 'BUYER'
    ? addDays(today, DELIVERY_SUBSCRIPTION_LIMITS.buyerChangeDaysBefore)
    : today;
}

/** Il campo del modulo e il codice (testi in `validation.*`). */
export interface SubscriptionPauseProblem {
  readonly field: 'startDate' | 'resumeDate';
  readonly code:
    'pause_not_a_delivery' | 'pause_too_late' | 'pause_after_end' | 'pause_resume_before_start';
}

/**
 * «Metti in pausa» / «Pausar mis entregas»: la pausa parte dal giorno di una consegna del calendario,
 * che chi la chiede può ancora cambiare (chi compra fino a 3 giorni prima; la fioreria finché
 * l'ordine non c'è) e prima della fine; torna (se c'è il giorno) dopo la partenza.
 */
export function subscriptionPauseProblem(
  input: { readonly startDate: CalendarDate; readonly resumeDate: CalendarDate | null },
  context: {
    readonly schedule: WeeklyScheduleRule;
    readonly today: CalendarDate;
    readonly actor: SubscriptionPauseActor;
    /** I giorni che hanno già il loro ordine. */
    readonly orderedDates: readonly CalendarDate[];
  },
): SubscriptionPauseProblem | null {
  const { startDate, resumeDate } = input;
  if (weeklyOccurrences(context.schedule, { from: startDate, to: startDate }).length === 0) {
    return context.schedule.endDate !== null &&
      compareDates(startDate, context.schedule.endDate) > 0
      ? { field: 'startDate', code: 'pause_after_end' }
      : { field: 'startDate', code: 'pause_not_a_delivery' };
  }
  if (
    compareDates(startDate, pauseEarliestDate(context.actor, context.today)) < 0 ||
    hasDate(context.orderedDates, startDate)
  ) {
    return { field: 'startDate', code: 'pause_too_late' };
  }
  if (resumeDate !== null && compareDates(resumeDate, startDate) <= 0) {
    return { field: 'resumeDate', code: 'pause_resume_before_start' };
  }
  return null;
}

/**
 * «Riprendi» / «Reanudar» (o, prima che cominci, «Annulla la pausa»): il nuovo primo giorno fuori
 * dalla pausa. La fioreria fa tornare le consegne da oggi; chi compra da quelle che può ancora
 * cambiare (le più vicine restano in pausa). Prima della partenza la pausa diventa vuota.
 */
export function pauseResumeDate(
  pause: SubscriptionPauseRecord,
  actor: SubscriptionPauseActor,
  today: CalendarDate,
): CalendarDate {
  const from = pauseEarliestDate(actor, today);
  if (compareDates(pause.startDate, from) >= 0) return pause.startDate;
  if (pause.resumeDate !== null && compareDates(pause.resumeDate, from) < 0)
    return pause.resumeDate;
  return from;
}

const optionalDateField = z.preprocess(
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
 * «Metti in pausa» (fioreria) e «Pausar mis entregas» (chi compra): dalla consegna del…, fino alla
 * consegna del… (vuoto = finché non si riprende); per un cliente del banco «Sì, ho avvisato il
 * cliente».
 */
export const subscriptionPauseSchema = z.object({
  startDate: orderDateField,
  resumeDate: optionalDateField,
  customerNotified: checkboxField(),
});
export type SubscriptionPauseInput = z.infer<typeof subscriptionPauseSchema>;

/** «Riprendi» della fioreria: per un cliente del banco «Sì, ho avvisato il cliente». */
export const subscriptionNoticeSchema = z.object({ customerNotified: checkboxField() });
export type SubscriptionNoticeInput = z.infer<typeof subscriptionNoticeSchema>;

function hasDate(dates: readonly CalendarDate[], date: CalendarDate): boolean {
  return dates.some((candidate) => sameDate(candidate, date));
}

/** Quello che serve per decidere che cosa succede a ogni consegna. */
export interface SubscriptionDeliveryContext {
  readonly schedule: WeeklyScheduleRule;
  readonly today: CalendarDate;
  readonly skips: readonly SubscriptionSkipRecord[];
  /** I giorni che hanno già il loro ordine (anche annullato: un ordine per settimana, mai doppio). */
  readonly orderedDates: readonly CalendarDate[];
  readonly closed: DeliveryClosedRules;
  /** M7-2: le pause (in pausa non nasce niente: né ordini né salti per la chiusura). */
  readonly pauses: readonly SubscriptionPauseRecord[];
}

/**
 * Il lavoro di ogni giorno (e la creazione dell'abbonamento, e «Annulla il salto»): le consegne da
 * oggi a 2 giorni senza ordine né salto. Un giorno chiuso (e non rimesso a mano) diventa un salto
 * `CLOSED`; le altre diventano ordini.
 */
export function subscriptionDeliveriesDue(context: SubscriptionDeliveryContext): {
  readonly order: CalendarDate[];
  readonly closed: CalendarDate[];
} {
  const order: CalendarDate[] = [];
  const closed: CalendarDate[] = [];
  const dates = weeklyOccurrences(context.schedule, {
    from: context.today,
    to: addDays(context.today, DELIVERY_SUBSCRIPTION_LIMITS.orderDaysBefore),
  });
  for (const date of dates) {
    if (
      hasDate(context.orderedDates, date) ||
      validSkipOn(context.skips, date) ||
      pausedOn(context.pauses, date)
    ) {
      continue;
    }
    if (deliveryDayClosed(context.closed, date) && !closureOverridden(context.skips, date)) {
      closed.push(date);
    } else {
      order.push(date);
    }
  }
  return { order, closed };
}

/** Che cosa succede a una consegna in programma. */
export type SubscriptionDeliveryState =
  /** In programma, ancora senza ordine. */
  | 'SCHEDULED'
  /** L'ordine c'è (anche se poi è stato annullato). */
  | 'ORDERED'
  /** Saltata (da chi compra, dalla fioreria o per la chiusura). */
  | 'SKIPPED'
  /** M7-2: in pausa (non nasce l'ordine; si riprende con «Riprendi» o il giorno detto). */
  | 'PAUSED'
  /** La fioreria è chiusa quel giorno: salterà (il lavoro di ogni giorno lo scrive). */
  | 'CLOSED';

export interface SubscriptionDeliveryView {
  readonly date: CalendarDate;
  readonly state: SubscriptionDeliveryState;
  readonly skipReason: SubscriptionSkipReason | null;
  /** «Saltar esta entrega» (fino a 3 giorni prima). */
  readonly buyerCanSkip: boolean;
  /** «Quiero recibirla»: solo un salto suo, fino a 3 giorni prima. */
  readonly buyerCanUndo: boolean;
  /** «Salta questa consegna»: finché il suo ordine non c'è. */
  readonly shopCanSkip: boolean;
  /** «Annulla il salto»: un salto di chiunque, fino al giorno della consegna. */
  readonly shopCanUndo: boolean;
}

/**
 * Le prossime consegne (da oggi, compreso), con lo stato e quello che si può fare. Le date dopo la
 * fine non ci sono: un abbonamento terminato prima ha l'ultimo giorno al giorno della fine.
 */
export function subscriptionDeliveries(
  context: SubscriptionDeliveryContext & { readonly count?: number },
): SubscriptionDeliveryView[] {
  const count = context.count ?? DELIVERY_SUBSCRIPTION_LIMITS.upcoming;
  return nextWeeklyDeliveries(context.schedule, context.today, count).map((date) => {
    const none = {
      buyerCanSkip: false,
      buyerCanUndo: false,
      shopCanSkip: false,
      shopCanUndo: false,
    };
    if (hasDate(context.orderedDates, date)) {
      return { date, state: 'ORDERED', skipReason: null, ...none };
    }
    const buyerInTime = buyerCanChangeDelivery(date, context.today);
    const skip = validSkipOn(context.skips, date);
    if (skip) {
      return {
        date,
        state: 'SKIPPED',
        skipReason: skip.reason,
        ...none,
        buyerCanUndo: skip.reason === 'BUYER' && buyerInTime,
        shopCanUndo: true,
      };
    }
    if (pausedOn(context.pauses, date)) {
      return { date, state: 'PAUSED', skipReason: null, ...none };
    }
    if (deliveryDayClosed(context.closed, date) && !closureOverridden(context.skips, date)) {
      return { date, state: 'CLOSED', skipReason: null, ...none };
    }
    return {
      date,
      state: 'SCHEDULED',
      skipReason: null,
      ...none,
      buyerCanSkip: buyerInTime,
      shopCanSkip: true,
    };
  });
}

/** Una consegna in programma che non è ancora un ordine: occupa un posto (M4-2). */
export interface PlannedDelivery {
  readonly date: CalendarDate;
  /** La fascia dell'abbonamento; null = a qualsiasi ora (conta solo nel giorno). */
  readonly window: { readonly startMinutes: number; readonly endMinutes: number } | null;
}

/**
 * Le consegne in programma fra `from` e `to` che non hanno ancora il loro ordine (l'ordine conta
 * già da solo), senza le saltate, quelle in pausa e i giorni chiusi: quelle che occupano un posto
 * nella capienza e
 * che Ordini → Giorno mostra «In programma».
 */
export function plannedSubscriptionDeliveries(
  context: Omit<SubscriptionDeliveryContext, 'today'> & {
    readonly from: CalendarDate;
    readonly to: CalendarDate;
    readonly window: { readonly startMinutes: number; readonly endMinutes: number } | null;
  },
): PlannedDelivery[] {
  return weeklyOccurrences(context.schedule, { from: context.from, to: context.to })
    .filter(
      (date) =>
        !hasDate(context.orderedDates, date) &&
        !validSkipOn(context.skips, date) &&
        !pausedOn(context.pauses, date) &&
        (!deliveryDayClosed(context.closed, date) || closureOverridden(context.skips, date)),
    )
    .map((date) => ({ date, window: context.window }));
}

/**
 * Le consegne di un abbonamento che cadono in una chiusura e salteranno (l'avviso «N consegne di
 * abbonamenti in quei giorni» di Impostazioni → Consegne): fra `from` e `to`, senza quelle già
 * saltate, quelle in pausa, quelle con l'ordine (la fioreria decide che cosa farne) e quelle
 * rimesse a mano.
 */
export function deliveriesInClosure(
  context: Pick<SubscriptionDeliveryContext, 'schedule' | 'skips' | 'orderedDates' | 'pauses'> & {
    readonly from: CalendarDate;
    readonly to: CalendarDate;
  },
): CalendarDate[] {
  return weeklyOccurrences(context.schedule, { from: context.from, to: context.to }).filter(
    (date) =>
      !hasDate(context.orderedDates, date) &&
      !validSkipOn(context.skips, date) &&
      !pausedOn(context.pauses, date) &&
      !closureOverridden(context.skips, date),
  );
}

/**
 * Report «Abbonamenti» (M7-2): le consegne del calendario fra `from` e `to` (compresi) cadute in una
 * pausa, senza quelle con l'ordine o saltate (contano per conto loro).
 */
export function pausedDeliveriesBetween(
  context: Pick<SubscriptionDeliveryContext, 'schedule' | 'skips' | 'orderedDates' | 'pauses'> & {
    readonly from: CalendarDate;
    readonly to: CalendarDate;
  },
): CalendarDate[] {
  return weeklyOccurrences(context.schedule, { from: context.from, to: context.to }).filter(
    (date) =>
      pausedOn(context.pauses, date) &&
      !hasDate(context.orderedDates, date) &&
      !validSkipOn(context.skips, date),
  );
}

/** I conti dei giorni con in più le consegne in programma (un posto ciascuna). */
export function addPlannedLoads(
  loads: readonly DayLoad[],
  planned: readonly PlannedDelivery[],
): DayLoad[] {
  const byDay = new Map<
    string,
    { date: CalendarDate; total: number; windows: Map<string, number> }
  >();
  const windowKey = (start: number, end: number) => `${start}-${end}`;
  for (const load of loads) {
    byDay.set(toIsoDate(load.date), {
      date: load.date,
      total: load.total,
      windows: new Map(
        load.windows.map((entry) => [windowKey(entry.startMinutes, entry.endMinutes), entry.count]),
      ),
    });
  }
  for (const delivery of planned) {
    const key = toIsoDate(delivery.date);
    const day = byDay.get(key) ?? { date: delivery.date, total: 0, windows: new Map() };
    day.total += 1;
    if (delivery.window) {
      const slot = windowKey(delivery.window.startMinutes, delivery.window.endMinutes);
      day.windows.set(slot, (day.windows.get(slot) ?? 0) + 1);
    }
    byDay.set(key, day);
  }
  return [...byDay.values()]
    .sort((a, b) => compareDates(a.date, b.date))
    .map((day) => ({
      date: day.date,
      total: day.total,
      windows: [...day.windows.entries()].map(([slot, count]) => {
        const [start, end] = slot.split('-').map(Number);
        return { startMinutes: start ?? 0, endMinutes: end ?? 0, count };
      }),
    }));
}

// -----------------------------------------------------------------------------
// Moduli della fioreria e di chi compra
// -----------------------------------------------------------------------------

/**
 * «Conferma l'abbonamento»: l'indirizzo della rubrica (per la consegna; chi riceve e il suo telefono
 * vengono da lì quando nasce ogni ordine) e, per chi non ha il conto, «Sì, ho avvisato il cliente».
 */
export const deliverySubscriptionCreateSchema = z.object({
  customerAddressId: optionalUuidField,
  customerNotified: checkboxField(),
});
export type DeliverySubscriptionCreateInput = z.infer<typeof deliverySubscriptionCreateSchema>;

/** Una consegna dell'abbonamento: il suo giorno ("AAAA-MM-GG"). */
export const subscriptionDeliveryDateSchema = z.object({ date: orderDateField });
export type SubscriptionDeliveryDateInput = z.infer<typeof subscriptionDeliveryDateSchema>;

/**
 * «Salta questa consegna» della fioreria: il giorno, una nota per sé e, per chi non ha il conto,
 * «Sì, ho avvisato il cliente».
 */
export const subscriptionShopSkipSchema = z.object({
  date: orderDateField,
  note: optionalText(DELIVERY_SUBSCRIPTION_LIMITS.skipNote),
  customerNotified: checkboxField(),
});
export type SubscriptionShopSkipInput = z.infer<typeof subscriptionShopSkipSchema>;

/** «Termina l'abbonamento»: un messaggio facoltativo per chi compra (o l'avviso a voce). */
export const deliverySubscriptionEndSchema = z.object({
  message: optionalText(DELIVERY_SUBSCRIPTION_LIMITS.endMessage),
  customerNotified: checkboxField(),
});
export type DeliverySubscriptionEndInput = z.infer<typeof deliverySubscriptionEndSchema>;

/** I filtri di Ordini → «Abbonamenti». */
export const DELIVERY_SUBSCRIPTION_FILTERS = ['active', 'ended'] as const;
export type DeliverySubscriptionFilter = (typeof DELIVERY_SUBSCRIPTION_FILTERS)[number];

export function parseDeliverySubscriptionFilter(raw: unknown): DeliverySubscriptionFilter {
  return (DELIVERY_SUBSCRIPTION_FILTERS as readonly unknown[]).includes(raw)
    ? (raw as DeliverySubscriptionFilter)
    : 'active';
}
