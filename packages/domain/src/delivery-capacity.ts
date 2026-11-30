/**
 * Quanti ordini regge una fioreria (marketplace M4-2, ADR-093): un limite per fascia e uno per
 * giorno, facoltativi, e i «giorni speciali» preparati (i giorni di punta, o un altro giorno) con i
 * loro limiti al posto di quelli di sempre. Contano tutti gli ordini in programma quel giorno (da
 * accettare, accettati, del banco, già consegnati), non le bozze né gli annullati; «A qualsiasi
 * ora» conta solo nel giorno. Online un limite raggiunto blocca; al banco è solo un avviso. Chi
 * compra non vede mai quanti posti restano.
 */
import { z } from 'zod';
import { addDays, compareDates, sameDate, type CalendarDate } from './calendar';
import { parseDateInput } from './quote';
import type { OrderStatus } from './order';
import { optionalInteger, toTrimmedString } from './validation';

export const DELIVERY_CAPACITY_LIMITS = {
  /** Ordini al massimo in una fascia, in un giorno. */
  window: 200,
  /** Ordini al massimo in un giorno. */
  day: 1000,
  /** Fin dove si prepara un giorno (giorni da oggi). */
  horizonDays: 365,
  /** Giorni preparati in programma per fioreria. */
  upcomingPlans: 30,
} as const;

/**
 * Gli ordini che occupano un posto quel giorno: in programma, da accettare o già usciti (non le
 * bozze né gli annullati). Gli stessi di Ordini → Giorno e Calendario.
 */
export const ORDER_LOAD_STATUSES = [
  'PENDING_ACCEPTANCE',
  'CONFIRMED',
  'IN_PREPARATION',
  'READY',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'PICKED_UP',
] as const satisfies readonly OrderStatus[];

/** «Ordini al massimo» di una fascia: vuoto = senza limite. */
export const windowCapacityField = optionalInteger({
  min: 1,
  max: DELIVERY_CAPACITY_LIMITS.window,
});

/** «Ordini al giorno al massimo»: vuoto = senza limite. */
export const dailyCapacityField = optionalInteger({ min: 1, max: DELIVERY_CAPACITY_LIMITS.day });

/** Una fascia della fioreria con il suo limite di sempre. */
export interface CapacityWindowRule {
  readonly id: string;
  readonly startMinutes: number;
  readonly endMinutes: number;
  /** Ordini al massimo in un giorno; null = senza limite. */
  readonly capacity: number | null;
}

/** Un giorno preparato: i suoi limiti sostituiscono quelli di sempre (una fascia assente = senza). */
export interface DayPlanRule {
  readonly date: CalendarDate;
  readonly daily: number | null;
  readonly windows: readonly { readonly windowId: string; readonly capacity: number }[];
}

export interface CapacityRules {
  /** Ordini al giorno al massimo, di sempre; null = senza limite. */
  readonly daily: number | null;
  readonly windows: readonly CapacityWindowRule[];
  readonly plans: readonly DayPlanRule[];
}

/** Gli ordini in programma di un giorno: in tutto e per orario (minuti copiati nell'ordine). */
export interface DayLoad {
  readonly date: CalendarDate;
  readonly total: number;
  readonly windows: readonly {
    readonly startMinutes: number;
    readonly endMinutes: number;
    readonly count: number;
  }[];
}

/** Limiti e conti: quello che serve per dire se un giorno o una fascia sono pieni. */
export interface CapacityState {
  readonly rules: CapacityRules;
  /** I giorni con ordini (gli altri non ne hanno). */
  readonly loads: readonly DayLoad[];
}

/** Nessun limite e nessun ordine: per chi non usa la capienza. */
export const NO_CAPACITY: CapacityState = {
  rules: { daily: null, windows: [], plans: [] },
  loads: [],
};

/** Un orario come chiave: le fasce sono uniche per orario nella fioreria. */
function sameWindow(
  a: { readonly startMinutes: number; readonly endMinutes: number },
  b: { readonly startMinutes: number; readonly endMinutes: number },
): boolean {
  return a.startMinutes === b.startMinutes && a.endMinutes === b.endMinutes;
}

/** Il giorno preparato di una data, o null. */
export function dayPlanOn(rules: CapacityRules, date: CalendarDate): DayPlanRule | null {
  return rules.plans.find((plan) => sameDate(plan.date, date)) ?? null;
}

/** I limiti di un giorno: quelli del giorno preparato, se c'è; altrimenti quelli di sempre. */
export function dayLimits(
  rules: CapacityRules,
  date: CalendarDate,
): {
  readonly planned: boolean;
  readonly daily: number | null;
  /** Il limite di una fascia (per orario) quel giorno; null = senza limite o fascia sconosciuta. */
  readonly window: (window: {
    readonly startMinutes: number;
    readonly endMinutes: number;
  }) => number | null;
} {
  const plan = dayPlanOn(rules, date);
  const ruleOf = (window: { readonly startMinutes: number; readonly endMinutes: number }) =>
    rules.windows.find((candidate) => sameWindow(candidate, window)) ?? null;
  if (!plan) {
    return {
      planned: false,
      daily: rules.daily,
      window: (window) => ruleOf(window)?.capacity ?? null,
    };
  }
  return {
    planned: true,
    daily: plan.daily,
    window: (window) => {
      const rule = ruleOf(window);
      if (!rule) return null;
      return plan.windows.find((entry) => entry.windowId === rule.id)?.capacity ?? null;
    },
  };
}

/** I conti di un giorno (zero se non ha ordini). */
export function dayLoad(loads: readonly DayLoad[], date: CalendarDate): DayLoad {
  return loads.find((load) => sameDate(load.date, date)) ?? { date, total: 0, windows: [] };
}

/** Gli ordini di un giorno in un orario. */
export function windowLoad(
  load: DayLoad,
  window: { readonly startMinutes: number; readonly endMinutes: number },
): number {
  return load.windows.find((entry) => sameWindow(entry, window))?.count ?? 0;
}

export type CapacityProblem =
  /** Il giorno ha già gli ordini al massimo. */
  | 'day_full'
  /** La fascia, quel giorno, ha già gli ordini al massimo. */
  | 'window_full';

/** Codici di validazione dell'invio (testi in `checkout.validation.*`). */
export const CAPACITY_ERRORS: Record<CapacityProblem, string> = {
  day_full: 'checkout_day_full',
  window_full: 'checkout_window_full',
};

/** Il giorno ha già gli ordini al massimo (vale per tutti gli orari, «A qualsiasi ora» compreso). */
export function dayIsFull(state: CapacityState, date: CalendarDate): boolean {
  const limit = dayLimits(state.rules, date).daily;
  return limit !== null && dayLoad(state.loads, date).total >= limit;
}

/** La fascia, quel giorno, ha già gli ordini al massimo. */
export function windowIsFull(
  state: CapacityState,
  date: CalendarDate,
  window: { readonly startMinutes: number; readonly endMinutes: number },
): boolean {
  const limit = dayLimits(state.rules, date).window(window);
  return limit !== null && windowLoad(dayLoad(state.loads, date), window) >= limit;
}

/**
 * Un ordine in più quel giorno (e in quella fascia, o null = «A qualsiasi ora») supererebbe un
 * limite? Lo usa l'invio online, sotto il lock della fioreria e del giorno.
 */
export function capacityProblem(
  state: CapacityState,
  date: CalendarDate,
  window: { readonly startMinutes: number; readonly endMinutes: number } | null,
): CapacityProblem | null {
  if (dayIsFull(state, date)) return 'day_full';
  if (window && windowIsFull(state, date, window)) return 'window_full';
  return null;
}

/** L'avviso del banco: quel giorno (o quella fascia) ha già gli ordini al massimo. */
export interface CapacityWarning {
  readonly kind: 'day' | 'window';
  readonly count: number;
  readonly capacity: number;
}

/**
 * Al banco non si blocca (la fioreria decide): si dice solo che il giorno o la fascia sono già
 * pieni. I conti arrivano senza l'ordine che si sta cambiando.
 */
export function capacityWarning(
  state: CapacityState,
  date: CalendarDate,
  window: { readonly startMinutes: number; readonly endMinutes: number } | null,
): CapacityWarning | null {
  const limits = dayLimits(state.rules, date);
  const load = dayLoad(state.loads, date);
  if (limits.daily !== null && load.total >= limits.daily) {
    return { kind: 'day', count: load.total, capacity: limits.daily };
  }
  if (window) {
    const limit = limits.window(window);
    const count = windowLoad(load, window);
    if (limit !== null && count >= limit) return { kind: 'window', count, capacity: limit };
  }
  return null;
}

// -----------------------------------------------------------------------------
// «Prepara il giorno»
// -----------------------------------------------------------------------------

const planDateField = z.preprocess(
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * «Prepara il giorno»: la data, gli ordini al giorno e quelli di ogni fascia. Dal modulo arrivano i
 * campi `capacity.<id della fascia>`; quelli vuoti sono «senza limite» e non si salvano.
 */
export const deliveryDayPlanSchema = z
  .object({
    date: planDateField,
    dailyCapacity: dailyCapacityField,
    windows: z
      .array(
        z.object({
          windowId: z.string().regex(UUID_PATTERN, { error: 'invalid_option' }),
          capacity: z.unknown(),
        }),
      )
      .max(16, { error: 'invalid_option' })
      .optional(),
  })
  .transform((value, ctx) => {
    // Una fascia due volte vale la prima; l'errore di una fascia va sul suo campo del modulo
    // (`capacity.<id>`), così il dialogo lo mostra accanto a lei.
    const windows: { windowId: string; capacity: number }[] = [];
    const seen = new Set<string>();
    for (const entry of value.windows ?? []) {
      if (seen.has(entry.windowId)) continue;
      seen.add(entry.windowId);
      const capacity = windowCapacityField.safeParse(entry.capacity);
      if (!capacity.success) {
        ctx.addIssue({
          code: 'custom',
          path: [`capacity.${entry.windowId}`],
          message: capacity.error.issues[0]?.message ?? 'invalid_number',
        });
      } else if (capacity.data !== null) {
        windows.push({ windowId: entry.windowId, capacity: capacity.data });
      }
    }
    return { date: value.date, dailyCapacity: value.dailyCapacity, windows };
  });
export type DeliveryDayPlanInput = z.infer<typeof deliveryDayPlanSchema>;

/** I campi del modulo («date», «dailyCapacity», «capacity.<id>») nella forma dello schema. */
export function deliveryDayPlanFromForm(entries: Iterable<[string, unknown]>): {
  date: unknown;
  dailyCapacity: unknown;
  windows: { windowId: string; capacity: unknown }[];
} {
  let date: unknown = '';
  let dailyCapacity: unknown = '';
  const windows: { windowId: string; capacity: unknown }[] = [];
  for (const [key, value] of entries) {
    if (key === 'date') date = value;
    else if (key === 'dailyCapacity') dailyCapacity = value;
    else if (key.startsWith('capacity.')) {
      windows.push({ windowId: key.slice('capacity.'.length), capacity: value });
    }
  }
  return { date, dailyCapacity, windows };
}

/** Un giorno si prepara da oggi in poi ed entro un anno. */
export function deliveryDayPlanProblem(
  date: CalendarDate,
  today: CalendarDate,
): 'delivery_day_plan_past' | 'delivery_day_plan_too_far' | null {
  if (compareDates(date, today) < 0) return 'delivery_day_plan_past';
  if (compareDates(date, addDays(today, DELIVERY_CAPACITY_LIMITS.horizonDays)) > 0) {
    return 'delivery_day_plan_too_far';
  }
  return null;
}
