/**
 * Il piano della settimana di un preventivo («Fiori ogni settimana», marketplace M7-1, ADR-095),
 * come lo leggono la fioreria, chi compra nel suo conto e il cliente dal link del preventivo:
 * giorno, fascia, da quando, per quanto, consegna o ritiro, il costo di ogni consegna e il prezzo di
 * ognuna. Il controllo del piano (`weeklyPlanProblem` del dominio) con le regole di oggi della
 * fioreria sta qui, per il salvataggio e per l'invio.
 */
import type { TransactionClient } from '@floral/db';
import {
  WEEKLY_DURATIONS,
  addDays,
  formatTimeOfDay,
  toIsoDate,
  weeklyPlanProblem,
  weeklyPlanSummary,
  type CalendarDate,
  type FulfillmentMode,
  type WeeklyDuration,
  type WeeklyPlanProblem,
} from '@floral/domain';
import { loadWeeklyRulesTx } from './delivery-calendar';
import { dateToParts } from './services/quote-internals';

/** Il piano come lo vede chi lo legge (il preventivo, il conto di chi compra, il link). */
export interface QuoteWeeklyPlanDto {
  /** 0 = domenica … 6 = sabato. */
  readonly weekday: number;
  /** "HH:MM", o null: a qualsiasi ora. */
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  /** "AAAA-MM-GG": da quando. */
  readonly startDate: string;
  readonly duration: WeeklyDuration;
  readonly fulfillmentMode: FulfillmentMode;
  readonly deliveryFeeMinor: number;
  /** "AAAA-MM-GG": la prima consegna. */
  readonly firstDelivery: string;
  /** "AAAA-MM-GG": l'ultimo giorno; null senza fine. */
  readonly endDate: string | null;
  /** Quante consegne in tutto; null senza fine. */
  readonly deliveries: number | null;
  /** Il prezzo di ogni consegna: voci e sconto del preventivo, più la consegna. */
  readonly perDeliveryTotalMinor: number;
}

/** Le colonne del piano che servono a chi lo legge. */
export const weeklyPlanSelect = {
  weekday: true,
  windowStartMinutes: true,
  windowEndMinutes: true,
  startDate: true,
  duration: true,
  fulfillmentMode: true,
  deliveryFeeMinor: true,
} as const;

export interface WeeklyPlanRow {
  readonly weekday: number;
  readonly windowStartMinutes: number | null;
  readonly windowEndMinutes: number | null;
  readonly startDate: Date;
  readonly duration: string;
  readonly fulfillmentMode: FulfillmentMode;
  readonly deliveryFeeMinor: number;
}

/** La durata salvata (un testo con il CHECK nel SQL); una sconosciuta vale «senza fine». */
export function weeklyDurationOf(value: string): WeeklyDuration {
  return (WEEKLY_DURATIONS as readonly string[]).includes(value)
    ? (value as WeeklyDuration)
    : 'OPEN';
}

/** Il piano come lo controllano le regole del dominio. */
export function weeklyPlanRuleOf(row: WeeklyPlanRow): {
  readonly weekday: number;
  readonly window: { readonly start: number; readonly end: number } | null;
  readonly startDate: CalendarDate;
  readonly duration: WeeklyDuration;
} {
  return {
    weekday: row.weekday,
    window:
      row.windowStartMinutes !== null && row.windowEndMinutes !== null
        ? { start: row.windowStartMinutes, end: row.windowEndMinutes }
        : null,
    startDate: dateToParts(row.startDate)!,
    duration: weeklyDurationOf(row.duration),
  };
}

/** Il prezzo di ogni consegna: le voci meno lo sconto, più la consegna (nessuna imposta a parte). */
export function perDeliveryTotalMinor(
  quote: { readonly subtotalMinor: number; readonly discountMinor: number },
  deliveryFeeMinor: number,
): number {
  return quote.subtotalMinor - quote.discountMinor + deliveryFeeMinor;
}

export function toQuoteWeeklyPlanDto(
  row: WeeklyPlanRow,
  quote: { readonly subtotalMinor: number; readonly discountMinor: number },
): QuoteWeeklyPlanDto {
  const rule = weeklyPlanRuleOf(row);
  const summary = weeklyPlanSummary(rule);
  return {
    weekday: rule.weekday,
    windowStart: rule.window ? formatTimeOfDay(rule.window.start) : null,
    windowEnd: rule.window ? formatTimeOfDay(rule.window.end) : null,
    startDate: toIsoDate(rule.startDate),
    duration: rule.duration,
    fulfillmentMode: row.fulfillmentMode,
    deliveryFeeMinor: row.deliveryFeeMinor,
    firstDelivery: toIsoDate(summary.firstDelivery),
    endDate: summary.endDate ? toIsoDate(summary.endDate) : null,
    deliveries: summary.deliveries,
    perDeliveryTotalMinor: perDeliveryTotalMinor(quote, row.deliveryFeeMinor),
  };
}

/** Il piano del preventivo, o null: un preventivo senza piano vale per un ordine solo. */
export async function readQuoteWeeklyPlanTx(
  tx: TransactionClient,
  tenantId: string,
  quote: { readonly id: string; readonly subtotalMinor: number; readonly discountMinor: number },
): Promise<QuoteWeeklyPlanDto | null> {
  const row = await tx.quoteWeeklyPlan.findUnique({
    where: { tenantId_quoteId: { tenantId, quoteId: quote.id } },
    select: weeklyPlanSelect,
  });
  return row ? toQuoteWeeklyPlanDto(row, quote) : null;
}

/**
 * Il piano si può proporre con le regole di oggi della fioreria? Da oggi a 12 mesi, mai in un giorno
 * della settimana chiuso, la fascia di quel giorno, la prima consegna non in una chiusura.
 */
export async function weeklyPlanProblemTx(
  tx: TransactionClient,
  tenantId: string,
  plan: {
    readonly weekday: number;
    readonly window: { readonly start: number; readonly end: number } | null;
    readonly startDate: CalendarDate;
  },
  today: CalendarDate,
): Promise<WeeklyPlanProblem | null> {
  // La prima consegna cade entro 6 giorni dalla partenza: bastano le chiusure fino a lì.
  const rules = await loadWeeklyRulesTx(tx, tenantId, today, addDays(plan.startDate, 7));
  return weeklyPlanProblem(plan, { ...rules, today });
}
