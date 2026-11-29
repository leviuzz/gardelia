import { z } from 'zod';
import { addDays, compareDates, dayOfWeek, type CalendarDate } from './calendar';
import type { Weekday } from './delivery';
import {
  CARE_CUSTOM_LIMITS,
  CARE_FREQUENCIES,
  CARE_LIMITS,
  careCustomDatesField,
  careCustomDatesMax,
  careCustomDatesProblem,
  careScheduleProblem,
  careVisitDates,
  estimateCareMonth,
  isRepeatingCareFrequency,
  optionalCareDateField,
  priceCareVisit,
  refineCareSchedule,
  type CareCustomDate,
  type CareCustomDateProblem,
  type CareFrequency,
  type CareRepeatingFrequency,
  type CareSlotLike,
  type CareTravelQuote,
  type PlantSize,
} from './floral-care';
import {
  checkboxField,
  multiValueField,
  optionalInteger,
  optionalText,
  requiredInteger,
  toTrimmedString,
} from './validation';

/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090): chi compra dichiara le piante (quante chicas,
 * medianas e grandes), sceglie frequenza, fasce e primo giorno, vede il prezzo subito (dalle
 * tariffe della fioreria, traslado compreso) e manda la prenotazione; la fioreria accetta (il
 * contratto parte da solo), propone un'altra fascia o rifiuta. Con «Fechas que tú eliges» (M6-2b)
 * chi compra sceglie le date una per una, ognuna con la sua fascia, al posto di fasce e primo
 * giorno. Regole pure: le usano il modulo, il server e i test.
 */

export const CARE_BOOKING_LIMITS = {
  /** Piante dichiarate per misura. */
  plantsPerSize: CARE_LIMITS.plantQuantity,
  /** Il messaggio della fioreria con la proposta di un'altra fascia. */
  proposalMessage: 500,
  /** Il motivo facoltativo di «No, gracias» alla proposta. */
  declineReason: 300,
  /** Il primo giorno: fino a 90 giorni da oggi, come il contratto. */
  startDaysMax: CARE_LIMITS.startDaysMax,
  /** M6-2b: le date scelte a mano di una prenotazione, fino a 12 mesi da oggi. */
  datesMax: CARE_CUSTOM_LIMITS.bookingDatesMax,
  datesMonthsAhead: CARE_CUSTOM_LIMITS.monthsAhead,
} as const;

/** Le misure nell'ordine in cui le chiede il modulo. */
export const CARE_BOOKING_SIZES = [
  'SMALL',
  'MEDIUM',
  'LARGE',
] as const satisfies readonly PlantSize[];

const plantCountField = optionalInteger({
  min: 0,
  max: CARE_BOOKING_LIMITS.plantsPerSize,
}).transform((value) => value ?? 0);

/**
 * La parte della prenotazione nel modulo della richiesta di Floral Care (gli altri campi, indirizzo,
 * telefono e messaggio, sono quelli di tutte le richieste). Almeno una pianta. Le regole del
 * calendario dipendono dalla frequenza: lo schema che usa questi campi aggiunge
 * `refineCareSchedule` (fasce e primo giorno, oppure le date).
 */
export const careBookingShape = {
  plantsSmall: plantCountField,
  plantsMedium: plantCountField,
  plantsLarge: plantCountField,
  frequency: z.preprocess(toTrimmedString, z.enum(CARE_FREQUENCIES, { error: 'required' })),
  /** Una fascia per le frequenze mensili, una per giorno (fino a 3) per quella settimanale. */
  slotIds: multiValueField(z.uuid({ error: 'invalid_option' }), CARE_LIMITS.weeklyDaysMax),
  /** M6-2b «Fechas que tú eliges»: le date con la loro fascia, al posto di fasce e primo giorno. */
  customDates: careCustomDatesField(CARE_BOOKING_LIMITS.datesMax),
  /** Il primo giorno (con le date scelte a mano vale la prima data). */
  startDate: optionalCareDateField,
  /** «Acepto los términos de la florería» (obbligatoria solo se la fioreria li ha scritti). */
  termsAccepted: checkboxField(),
  /** M6-3: l'Asistente de plantas con l'offerta della fioreria (solo se lo offre). */
  assistant: checkboxField(),
};

export interface CareBookingPlants {
  readonly plantsSmall: number;
  readonly plantsMedium: number;
  readonly plantsLarge: number;
}

/** Le piante dichiarate come righe per misura (solo quelle con almeno una pianta). */
export function careBookingPlantRows(
  plants: CareBookingPlants,
): { readonly size: PlantSize; readonly quantity: number }[] {
  const bySize: Record<PlantSize, number> = {
    SMALL: plants.plantsSmall,
    MEDIUM: plants.plantsMedium,
    LARGE: plants.plantsLarge,
  };
  return CARE_BOOKING_SIZES.filter((size) => bySize[size] > 0).map((size) => ({
    size,
    quantity: bySize[size],
  }));
}

export function careBookingPlantCount(plants: CareBookingPlants): number {
  return plants.plantsSmall + plants.plantsMedium + plants.plantsLarge;
}

/** Le tariffe della fioreria che servono al prezzo della prenotazione (unità minime). */
export interface CareBookingRates {
  readonly visitFeeMinor: number;
  readonly careFees: Readonly<Record<PlantSize, number>>;
}

/** «Desde $X por visita» in vetrina: la visita con una pianta chica, senza traslado. */
export function careBookingPriceFrom(rates: CareBookingRates): number {
  return rates.visitFeeMinor + rates.careFees.SMALL;
}

export interface CareBookingQuote {
  readonly plantCount: number;
  readonly visitFeeMinor: number;
  readonly careMinor: number;
  readonly travelSurchargeMinor: number;
  readonly perVisitMinor: number;
  /** Al mese da–a; null con le date scelte a mano (conta il totale delle date). */
  readonly monthMinMinor: number | null;
  readonly monthMaxMinor: number | null;
  /** Con le date scelte a mano: quante date e il totale; null per le altre frequenze. */
  readonly dates: { readonly count: number; readonly totalMinor: number } | null;
  /** null = distanza sconosciuta: il traslado lo conferma la fioreria. */
  readonly distanceKm: number | null;
}

export type CareBookingQuoteProblem = 'care_out_of_range' | 'amount_too_large';

/**
 * Il prezzo che chi compra vede prenotando: visita + cura per misura + traslado secondo la distanza
 * (sconosciuta = 0, «lo confirma la florería»); al mese da–a con la frequenza, o il totale delle
 * date scelte a mano. Gli extra a pagamento non ci sono: li aggiunge la fioreria dopo, con il suo
 * prezzo. Fuori raggio non si prenota.
 */
export function quoteCareBooking(input: {
  readonly rates: CareBookingRates;
  readonly plants: CareBookingPlants;
  readonly travel: CareTravelQuote;
  readonly frequency: CareFrequency;
  /** Giorni della settimana scelti (contano solo per la frequenza settimanale). */
  readonly weekdayCount: number;
  /** Le date scelte a mano (contano solo con «Fechas que tú eliges»). */
  readonly dateCount?: number;
}):
  | { readonly ok: true; readonly quote: CareBookingQuote }
  | { readonly ok: false; readonly error: CareBookingQuoteProblem } {
  if (input.travel.kind === 'out_of_range') return { ok: false, error: 'care_out_of_range' };
  const travelSurchargeMinor = input.travel.kind === 'in_range' ? input.travel.surchargeMinor : 0;
  const priced = priceCareVisit({
    visitFeeMinor: input.rates.visitFeeMinor,
    travelSurchargeMinor,
    careFees: input.rates.careFees,
    plants: careBookingPlantRows(input.plants),
    extras: [],
  });
  if (!priced.ok) return priced;
  const { perVisitMinor } = priced.price;
  // Date scelte a mano: nessuna stima al mese, il totale delle date.
  const month = isRepeatingCareFrequency(input.frequency)
    ? estimateCareMonth(
        perVisitMinor,
        input.frequency,
        input.frequency === 'WEEKLY' ? Math.max(1, input.weekdayCount) : 1,
      )
    : null;
  const dateCount = input.frequency === 'CUSTOM' ? Math.max(0, input.dateCount ?? 0) : null;
  return {
    ok: true,
    quote: {
      plantCount: priced.price.plantCount,
      visitFeeMinor: priced.price.visitFeeMinor,
      careMinor: priced.price.careMinor,
      travelSurchargeMinor,
      perVisitMinor,
      monthMinMinor: month?.minMinor ?? null,
      monthMaxMinor: month?.maxMinor ?? null,
      dates:
        dateCount === null ? null : { count: dateCount, totalMinor: dateCount * perVisitMinor },
      distanceKm: input.travel.kind === 'in_range' ? input.travel.distanceKm : null,
    },
  };
}

/** Lo stesso prezzo? Serve all'accettazione: con le tariffe cambiate si propone, non si accetta. */
export function sameCareBookingPrice(
  seen: Pick<CareBookingQuote, 'perVisitMinor'>,
  now: Pick<CareBookingQuote, 'perVisitMinor'>,
): boolean {
  return seen.perVisitMinor === now.perVisitMinor;
}

/**
 * Le visite del primo mese di una fascia (quelle che devono avere posto perché la fascia sia
 * «Disponible»): 1 per la mensile, 2 per la bimensile, 4 per la settimanale, dalla prima data in
 * poi (`startDate` incluso). Con le date scelte a mano conta il posto di ogni data
 * (`careBookingProblem`).
 */
export function careBookingFirstVisits(input: {
  readonly frequency: CareRepeatingFrequency;
  readonly weekday: Weekday;
  readonly startDate: CalendarDate;
}): CalendarDate[] {
  const count = input.frequency === 'MONTHLY_1' ? 1 : input.frequency === 'MONTHLY_2' ? 2 : 4;
  // 70 giorni bastano sempre: anche la 1ª e 3ª settimana di un mese iniziato da poco cadono lì.
  return careVisitDates({
    frequency: input.frequency,
    weekdays: [input.weekday],
    from: input.startDate,
    until: addDays(input.startDate, 70),
  }).slice(0, count);
}

/**
 * Una fascia è «Disponible» se in ognuna delle visite del primo mese c'è almeno un posto (`free`
 * dice i posti liberi di quella fascia quel giorno, blocchi compresi). Chi compra vede solo sì o no.
 */
export function careBookingSlotAvailable(input: {
  readonly frequency: CareRepeatingFrequency;
  readonly slot: CareSlotLike;
  readonly startDate: CalendarDate;
  readonly free: (date: CalendarDate) => number;
}): boolean {
  const dates = careBookingFirstVisits({
    frequency: input.frequency,
    weekday: input.slot.weekday as Weekday,
    startDate: input.startDate,
  });
  return dates.length > 0 && dates.every((date) => input.free(date) >= 1);
}

/** Il primo giorno possibile: da domani, o più tardi se il preavviso lo chiede (`earliest`). */
function careBookingEarliestFrom(input: {
  readonly today: CalendarDate;
  readonly earliest: CalendarDate;
}): CalendarDate {
  return compareDates(input.earliest, addDays(input.today, 1)) > 0
    ? input.earliest
    : addDays(input.today, 1);
}

/** Il primo giorno: da `earliest` (domani o più tardi, col preavviso) a 90 giorni da oggi. */
export function careBookingStartProblem(input: {
  readonly startDate: CalendarDate;
  readonly today: CalendarDate;
  /** Il primo giorno possibile: domani, o più tardi se il preavviso della fioreria lo chiede. */
  readonly earliest: CalendarDate;
}): 'care_booking_start_too_soon' | 'care_booking_start_too_far' | null {
  if (compareDates(input.startDate, careBookingEarliestFrom(input)) < 0) {
    return 'care_booking_start_too_soon';
  }
  if (compareDates(input.startDate, addDays(input.today, CARE_BOOKING_LIMITS.startDaysMax)) > 0) {
    return 'care_booking_start_too_far';
  }
  return null;
}

/** M6-2b: l'ultimo giorno per le date scelte dalla vetrina (12 mesi da oggi). */
export function careBookingDatesMax(today: CalendarDate): CalendarDate {
  return careCustomDatesMax(today, CARE_BOOKING_LIMITS.datesMonthsAhead);
}

/** Il primo giorno possibile secondo il preavviso (ore) a partire da adesso, nel fuso della fioreria. */
export function careBookingEarliestStart(today: CalendarDate, noticeHours: number): CalendarDate {
  // Il preavviso si conta in giorni interi dopo domani: 24 ore = domani, 48 = dopodomani.
  const extraDays = Math.max(0, Math.ceil(noticeHours / 24) - 1);
  return addDays(today, 1 + extraDays);
}

export type CareBookingProblem =
  | 'care_booking_no_plants'
  | 'care_frequency_not_offered'
  | 'care_booking_slot_unavailable'
  | 'care_booking_date_unavailable'
  | 'care_booking_terms_required'
  | 'care_booking_start_too_soon'
  | 'care_booking_start_too_far'
  | 'care_booking_assistant_unavailable'
  | CareCustomDateProblem
  | ReturnType<typeof careScheduleProblem>;

/** Una data scelta a mano con il posto di adesso nella sua fascia (dal libro dei posti). */
export interface CareBookingDateChoice extends CareCustomDate {
  readonly available: boolean;
}

/**
 * Perché la prenotazione non si può mandare (o accettare) così; null = va bene. Le fasce devono
 * essere attive e della fioreria (`slots` sono quelle trovate fra le scelte), adatte alla frequenza
 * e libere nel primo mese; con le date scelte a mano (`customDates`) ogni data va dal primo giorno
 * possibile a 12 mesi, nella sua fascia attiva del giorno giusto e con un posto libero; i termini
 * accettati se la fioreria li ha scritti.
 */
export function careBookingProblem(input: {
  readonly plants: CareBookingPlants;
  readonly frequency: CareFrequency;
  readonly offeredFrequencies: readonly CareFrequency[];
  readonly chosenSlotIds: readonly string[];
  readonly slots: readonly (CareSlotLike & { readonly available: boolean })[];
  readonly startDate: CalendarDate;
  /** Le date scelte a mano (solo con `CUSTOM`), con il posto di adesso. */
  readonly customDates?: readonly CareBookingDateChoice[];
  readonly today: CalendarDate;
  readonly earliest: CalendarDate;
  readonly hasTerms: boolean;
  readonly termsAccepted: boolean;
  /** M6-3: l'assistente scelto e se la fioreria lo offre adesso (con l'assistente attivo). */
  readonly assistant?: { readonly chosen: boolean; readonly offered: boolean };
}): Exclude<CareBookingProblem, null> | null {
  if (careBookingPlantCount(input.plants) === 0) return 'care_booking_no_plants';
  if (!input.offeredFrequencies.includes(input.frequency)) return 'care_frequency_not_offered';
  if (input.slots.length !== new Set(input.chosenSlotIds).size) {
    return 'care_booking_slot_unavailable';
  }
  if (input.frequency === 'CUSTOM') {
    const dates = input.customDates ?? [];
    const dateProblem = careCustomDatesProblem({
      dates,
      today: input.today,
      min: careBookingEarliestFrom(input),
      max: careBookingDatesMax(input.today),
      slots: new Map(input.slots.map((slot) => [slot.id, { weekday: slot.weekday, active: true }])),
    });
    if (dateProblem) return dateProblem.problem;
    if (dates.some((item) => !item.available)) return 'care_booking_date_unavailable';
  } else {
    const schedule = careScheduleProblem(input.frequency, input.slots);
    if (schedule) return schedule;
    if (input.slots.some((slot) => !slot.available)) return 'care_booking_slot_unavailable';
    const start = careBookingStartProblem(input);
    if (start) return start;
  }
  if (input.assistant?.chosen && !input.assistant.offered) {
    return 'care_booking_assistant_unavailable';
  }
  if (input.hasTerms && !input.termsAccepted) return 'care_booking_terms_required';
  return null;
}

/**
 * La fioreria propone un'altra fascia e primo giorno (o, con le date scelte a mano, altre date),
 * con un messaggio facoltativo. La frequenza resta quella della prenotazione.
 */
export function careBookingProposalSchema(frequency: CareFrequency) {
  return z
    .object({
      slotIds: careBookingShape.slotIds,
      customDates: careBookingShape.customDates,
      startDate: careBookingShape.startDate,
      message: optionalText(CARE_BOOKING_LIMITS.proposalMessage),
    })
    .superRefine((value, ctx) => refineCareSchedule({ ...value, frequency }, ctx));
}
export type CareBookingProposalInput = z.infer<ReturnType<typeof careBookingProposalSchema>>;

/** La risposta di chi compra alla proposta: sul giro che ha visto (uno nuovo la rende vecchia). */
export const careBookingAnswerSchema = z.object({
  round: requiredInteger({ min: 1, max: 1000 }),
  reason: optionalText(CARE_BOOKING_LIMITS.declineReason),
});
export type CareBookingAnswerInput = z.infer<typeof careBookingAnswerSchema>;

/** I giorni della settimana delle fasce scelte (per il prezzo al mese della settimanale). */
export function careBookingWeekdays(slots: readonly CareSlotLike[]): Weekday[] {
  return [...new Set(slots.map((slot) => slot.weekday as Weekday))];
}

/**
 * La prima visita dal primo giorno, con le fasce scelte (la più vicina); con le date scelte a mano
 * la prima delle date.
 */
export function careBookingFirstVisitDate(input: {
  readonly frequency: CareFrequency;
  readonly slots: readonly CareSlotLike[];
  readonly startDate: CalendarDate;
  /** Le date scelte a mano (solo con `CUSTOM`). */
  readonly customDates?: readonly CalendarDate[];
}): CalendarDate | null {
  if (input.frequency === 'CUSTOM') {
    const sorted = [...(input.customDates ?? [])].sort(compareDates);
    return sorted[0] ?? null;
  }
  const dates = careVisitDates({
    frequency: input.frequency,
    weekdays: careBookingWeekdays(input.slots),
    from: input.startDate,
    until: addDays(input.startDate, 70),
  });
  return dates[0] ?? null;
}

/** Il giorno della settimana di una data, come `Weekday` (per i test e il modulo). */
export function careBookingWeekdayOf(date: CalendarDate): Weekday {
  return dayOfWeek(date) as Weekday;
}
