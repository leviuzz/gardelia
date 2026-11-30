/**
 * Impostazioni di consegna della fioreria (ADR-055, blocco A2 di docs/ORDERS_MARKETPLACE_PLAN.md):
 * fasce orarie proposte negli ordini, giorni di chiusura e costo di consegna predefinito; costo per
 * distanza a fasce di km (ADR-069), con le coordinate di Google Places (ADR-059). Dal marketplace
 * M4-1 (ADR-093) ogni fascia ha i suoi giorni della settimana, e la fioreria chiude anche per date
 * (ferie, festivi).
 */
import { z } from 'zod';
import { addDays, compareDates, dayOfWeek, daysBetween, type CalendarDate } from './calendar';
import { dailyCapacityField, windowCapacityField } from './delivery-capacity';
import type { CurrencyCode } from './money';
import { parseTimeInput } from './order';
import { distanceKm, type Coordinates } from './places';
import { parseDateInput } from './quote';
import {
  moneyField,
  multiValueField,
  optionalMoneyField,
  requiredText,
  toTrimmedString,
} from './validation';

export const DELIVERY_LIMITS = {
  /** Fasce orarie per fioreria: abbastanza per una giornata a blocchi di un'ora e mezza. */
  windows: 8,
  /** Fasce di costo per distanza per fioreria. */
  feeTiers: 8,
  /** Fin dove può arrivare l'ultima fascia (km). */
  maxDistanceKm: 100,
} as const;

/** 0 = domenica … 6 = sabato, come `Date.getUTCDay()`. */
export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Ordine di visualizzazione in Messico e in Italia: la settimana comincia di lunedì. */
export const WEEKDAYS_FROM_MONDAY: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

export function isWeekday(value: number): value is Weekday {
  return Number.isInteger(value) && value >= 0 && value <= 6;
}

/** Giorno della settimana di una data di calendario "AAAA-MM-GG" (null se non valida). */
export function weekdayOf(date: string): Weekday | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const value = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(value.getTime())) return null;
  const day = value.getUTCDay();
  return isWeekday(day) ? day : null;
}

/** La fioreria è chiusa quel giorno (avviso nei form: chi registra l'ordine decide). */
export function isClosedOn(date: string, closedWeekdays: readonly number[]): boolean {
  const day = weekdayOf(date);
  return day !== null && closedWeekdays.includes(day);
}

const requiredTime = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    const minutes = parseTimeInput(value);
    if (minutes === null) {
      ctx.addIssue({ code: 'custom', message: value === '' ? 'required' : 'invalid_time_window' });
      return z.NEVER;
    }
    return minutes;
  }),
);

const weekdayField = z.preprocess(
  (value) => (typeof value === 'string' && /^\d$/.test(value) ? Number(value) : value),
  z
    .number({ error: 'invalid_option' })
    .int({ error: 'invalid_option' })
    .refine(isWeekday, { error: 'invalid_option' }),
);

/**
 * I giorni di una fascia (M4-1): checkbox ripetuti, in ordine e senza doppioni. Senza il campo vale
 * «tutti» (chi chiama il servizio senza giorni, come le fasce di prima); una scelta vuota invece è
 * un errore: togliere tutti i giorni per spegnere una fascia non deve accenderla ogni giorno (il
 * modulo manda sempre il campo, anche vuoto).
 */
const windowWeekdaysField = z.preprocess(
  (value) => (value === undefined || value === null ? WEEKDAYS.map(String) : value),
  multiValueField(weekdayField, WEEKDAYS.length)
    .refine((days) => days.length > 0, { error: 'delivery_window_no_days' })
    .transform((days): Weekday[] => [...new Set(days)].sort((a, b) => a - b) as Weekday[]),
);

/**
 * Fascia "Desde/Hasta" in "HH:MM" → minuti dalla mezzanotte, in ordine, con i suoi giorni e (M4-2)
 * gli ordini al massimo in un giorno (vuoto = senza limite).
 */
export const deliveryWindowSchema = z
  .object({
    start: requiredTime,
    end: requiredTime,
    weekdays: windowWeekdaysField,
    capacity: windowCapacityField,
  })
  .superRefine((value, ctx) => {
    if (value.start >= value.end) {
      ctx.addIssue({ code: 'custom', path: ['end'], message: 'invalid_time_window' });
    }
  });
export type DeliveryWindowInput = z.infer<typeof deliveryWindowSchema>;

/** «Cambia» di una fascia: i giorni (M4-1) e gli ordini al massimo (M4-2). */
export const deliveryWindowEditSchema = z.object({
  weekdays: windowWeekdaysField,
  capacity: windowCapacityField,
});
export type DeliveryWindowEditInput = z.infer<typeof deliveryWindowEditSchema>;

/** Una fascia come la leggono le regole del calendario. */
export interface DeliveryWindowRule {
  readonly startMinutes: number;
  readonly endMinutes: number;
  /** 0 = domenica … 6 = sabato. */
  readonly weekdays: readonly number[];
}

/** Le fasce che valgono in un giorno (il suo giorno della settimana), nell'ordine dell'orario. */
export function windowsOn<T extends DeliveryWindowRule>(
  windows: readonly T[],
  date: CalendarDate,
): T[] {
  return windowsOnWeekday(windows, dayOfWeek(date));
}

/**
 * Le fasce di un giorno della settimana (0 = domenica … 6 = sabato), nell'ordine dell'orario: il
 * modulo «Flores cada semana» e il piano della settimana di un preventivo (M7-1).
 */
export function windowsOnWeekday<T extends DeliveryWindowRule>(
  windows: readonly T[],
  weekday: number,
): T[] {
  return windows
    .filter((window) => window.weekdays.includes(weekday))
    .sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes);
}

export function deliverySettingsSchema(currency: CurrencyCode) {
  return z.object({
    /** Checkbox ripetuti: i giorni in cui la fioreria non consegna né apre per i ritiri. */
    closedWeekdays: multiValueField(weekdayField, WEEKDAYS.length).transform((days) =>
      [...new Set(days)].sort((a, b) => a - b),
    ),
    /** Vuoto = nessun costo proposto. */
    defaultFee: optionalMoneyField(currency).transform((value) => value ?? 0),
    /** M4-2: ordini al giorno al massimo, «A qualsiasi ora» compresi; vuoto = senza limite. */
    dailyCapacity: dailyCapacityField,
  });
}
export type DeliverySettingsInput = z.infer<ReturnType<typeof deliverySettingsSchema>>;

// -----------------------------------------------------------------------------
// Costo di consegna per distanza (ADR-069)
// -----------------------------------------------------------------------------

/** "Hasta 3.5 km": da 0.1 a 100 km, al massimo un decimale (punto o virgola) → metri. */
const distanceKmField = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    if (value === '') {
      ctx.addIssue({ code: 'custom', message: 'required' });
      return z.NEVER;
    }
    if (!/^\d{1,3}(?:[.,]\d)?$/.test(value)) {
      ctx.addIssue({ code: 'custom', message: 'invalid_number' });
      return z.NEVER;
    }
    const meters = Math.round(Number(value.replace(',', '.')) * 1000);
    if (meters < 100 || meters > DELIVERY_LIMITS.maxDistanceKm * 1000) {
      ctx.addIssue({ code: 'custom', message: 'out_of_range' });
      return z.NEVER;
    }
    return meters;
  }),
);

/** Una fascia: "hasta X km cuesta Y". */
export function deliveryFeeTierSchema(currency: CurrencyCode) {
  return z.object({ upToKm: distanceKmField, fee: moneyField(currency) });
}
export type DeliveryFeeTierInput = z.infer<ReturnType<typeof deliveryFeeTierSchema>>;

export interface DeliveryFeeTier {
  /** Fin dove arriva la fascia, in metri (inclusa). */
  readonly maxMeters: number;
  readonly feeMinor: number;
}

/** Come si è deciso il costo di consegna di un indirizzo. */
export type DeliveryFeeQuote =
  /** Dalla fascia che comprende la distanza. */
  | {
      readonly kind: 'distance';
      readonly feeMinor: number;
      readonly distanceKm: number;
    }
  /** Oltre l'ultima fascia: la fioreria non consegna così lontano. */
  | {
      readonly kind: 'out_of_zone';
      readonly distanceKm: number;
      readonly maxKm: number;
    }
  /** Costo abituale: nessuna fascia, o distanza sconosciuta (coordinate mancanti o scadute). */
  | { readonly kind: 'default'; readonly feeMinor: number };

/** Distanza in linea retta in km, con un decimale (quella che si mostra e si confronta). */
export function roundedDistanceKm(from: Coordinates, to: Coordinates): number {
  return Math.round(distanceKm(from, to) * 10) / 10;
}

export function sortFeeTiers(tiers: readonly DeliveryFeeTier[]): DeliveryFeeTier[] {
  return [...tiers].sort((a, b) => a.maxMeters - b.maxMeters);
}

/**
 * La zona di consegna della fioreria (M4-2), una sola per ricerca, vetrina e ordine: fin dove
 * arriva l'ultima fascia di costo, se ce n'è una; altrimenti il raggio della sede, se è più di 0;
 * altrimenti nessuna zona (null).
 */
export function deliveryZoneKm(input: {
  readonly tiers: readonly { readonly maxMeters: number }[];
  readonly radiusKm: number | null;
}): number | null {
  const farthest = input.tiers.reduce((max, tier) => Math.max(max, tier.maxMeters), 0);
  if (farthest > 0) return farthest / 1000;
  return input.radiusKm !== null && input.radiusKm > 0 ? input.radiusKm : null;
}

/**
 * Costo di consegna di un indirizzo: la prima fascia che arriva fin lì (distanza in linea retta
 * fra la tienda e l'indirizzo); senza fasce o senza le due posizioni, il costo abituale. Senza
 * fasce ma con il raggio della sede (M4-2, `radiusKm`), oltre il raggio la fioreria non consegna.
 */
export function quoteDeliveryFee(input: {
  readonly tiers: readonly DeliveryFeeTier[];
  readonly defaultFeeMinor: number;
  readonly from: Coordinates | null;
  readonly to: Coordinates | null;
  /** Il raggio della sede (km): vale solo senza fasce; null o 0 = nessun limite. */
  readonly radiusKm?: number | null;
}): DeliveryFeeQuote {
  const tiers = sortFeeTiers(input.tiers);
  const last = tiers.at(-1);
  if (!input.from || !input.to) return { kind: 'default', feeMinor: input.defaultFeeMinor };
  if (!last) {
    const radius = deliveryZoneKm({ tiers: [], radiusKm: input.radiusKm ?? null });
    if (radius !== null) {
      const km = roundedDistanceKm(input.from, input.to);
      if (km > radius) return { kind: 'out_of_zone', distanceKm: km, maxKm: radius };
    }
    return { kind: 'default', feeMinor: input.defaultFeeMinor };
  }
  const km = roundedDistanceKm(input.from, input.to);
  const meters = Math.round(km * 1000);
  const tier = tiers.find((candidate) => meters <= candidate.maxMeters);
  if (!tier) return { kind: 'out_of_zone', distanceKm: km, maxKm: last.maxMeters / 1000 };
  return { kind: 'distance', feeMinor: tier.feeMinor, distanceKm: km };
}

// -----------------------------------------------------------------------------
// Chiusure per data (M4-1, ADR-093): ferie, festivi
// -----------------------------------------------------------------------------

export const DELIVERY_CLOSURE_LIMITS = {
  /** La nota per la fioreria («Vacanze di Natale»): chi compra non la vede. */
  note: 80,
  /** Giorni di una chiusura, il primo e l'ultimo compresi. */
  maxDays: 92,
  /** Fin dove si può chiudere (giorni da oggi). */
  horizonDays: 365,
  /** Chiusure future per fioreria. */
  upcoming: 30,
} as const;

/** Una chiusura come la leggono le regole del calendario (il primo e l'ultimo giorno compresi). */
export interface DeliveryClosureRule {
  readonly startDate: CalendarDate;
  readonly endDate: CalendarDate;
}

/** La chiusura che comprende quel giorno, o null. */
export function closureOn<T extends DeliveryClosureRule>(
  closures: readonly T[],
  date: CalendarDate,
): T | null {
  return (
    closures.find(
      (closure) =>
        compareDates(closure.startDate, date) <= 0 && compareDates(date, closure.endDate) <= 0,
    ) ?? null
  );
}

const closureDateField = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    if (value === '') {
      ctx.addIssue({ code: 'custom', message: 'required' });
      return z.NEVER;
    }
    const parsed = parseDateInput(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'invalid_date' });
      return z.NEVER;
    }
    return parsed;
  }),
);

/** «Aggiungi chiusura»: dal–al (un giorno solo: le due date uguali) e una nota per sé. */
export const deliveryClosureSchema = z
  .object({
    startDate: closureDateField,
    endDate: closureDateField,
    note: requiredText(DELIVERY_CLOSURE_LIMITS.note),
  })
  .superRefine((value, ctx) => {
    if (compareDates(value.endDate, value.startDate) < 0) {
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'delivery_closure_range' });
      return;
    }
    if (daysBetween(value.startDate, value.endDate) + 1 > DELIVERY_CLOSURE_LIMITS.maxDays) {
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'delivery_closure_too_long' });
    }
  });
export type DeliveryClosureInput = z.infer<typeof deliveryClosureSchema>;

/** Una chiusura comincia da oggi in poi ed entro un anno (codici dei campi del modulo). */
export function deliveryClosureProblem(
  closure: DeliveryClosureRule,
  today: CalendarDate,
): { readonly field: 'startDate' | 'endDate'; readonly code: string } | null {
  if (compareDates(closure.startDate, today) < 0) {
    return { field: 'startDate', code: 'delivery_closure_past' };
  }
  if (compareDates(closure.endDate, addDays(today, DELIVERY_CLOSURE_LIMITS.horizonDays)) > 0) {
    return { field: 'endDate', code: 'delivery_closure_too_far' };
  }
  return null;
}
