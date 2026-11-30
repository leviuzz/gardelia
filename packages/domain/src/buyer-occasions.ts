/**
 * Le date speciali di chi compra (M8-1, ADR-094): «Mis fechas especiales» in «Mi cuenta».
 *
 *  - Sono dati della persona (RLS per utente), non della fioreria: le vede e le cambia solo lei, e
 *    «Eliminar» le cancella davvero (un dato personale, come l'eliminazione del conto, ADR-068).
 *  - Gardelia le ricorda per email qualche giorno prima (7 se non cambiato), una volta per data e
 *    per anno: la riga del promemoria si crea prima dell'invio, come per la promo della fioreria
 *    (ADR-047). Il 29 febbraio, negli anni non bisestili, cade il 28.
 *  - Nascono anche dal modulo d'ordine («Recordármela cada año»), con il giorno della consegna che
 *    chi compra può cambiare; la stessa data due volte non si copia.
 */
import { z } from 'zod';
import type { CalendarDate } from './calendar';
import { CUSTOMER_LIMITS, OCCASION_TYPES, occasionRules, type OccasionType } from './customer';
import { duePromoOccurrences, PROMO_LIMITS, type DuePromo } from './promotions';
import {
  checkboxField,
  optionalInteger,
  optionalText,
  requiredInteger,
  toTrimmedString,
} from './validation';

export const BUYER_OCCASION_LIMITS = {
  /** Date per persona: come le ricorrenze di un cliente della fioreria. */
  perBuyer: CUSTOMER_LIMITS.occasionsPerCustomer,
  remindDaysDefault: 7,
  /** Il preavviso più lungo: quanto guarda avanti il lavoro di ogni giorno. */
  remindDaysMax: PROMO_LIMITS.lookaheadDays,
  /** Invii dello stesso promemoria: il primo più due ripetizioni nei giorni seguenti, se fallisce. */
  maxAttempts: PROMO_LIMITS.maxAttempts,
} as const;

const remindDaysField = z.preprocess(
  (value) =>
    value === undefined || value === '' ? String(BUYER_OCCASION_LIMITS.remindDaysDefault) : value,
  requiredInteger({ min: 0, max: BUYER_OCCASION_LIMITS.remindDaysMax }),
);

/** Una data speciale dal modulo di «Mis fechas especiales» (testi), con le regole del CRM. */
export const buyerOccasionSchema = z
  .object({
    type: z.preprocess(toTrimmedString, z.enum(OCCASION_TYPES, { error: 'invalid_option' })),
    label: optionalText(CUSTOMER_LIMITS.occasionLabel),
    /** «¿De quién?»: vuoto = di chi compra. */
    personName: optionalText(CUSTOMER_LIMITS.recipientName),
    month: requiredInteger({ min: 1, max: 12 }),
    day: requiredInteger({ min: 1, max: 31 }),
    year: optionalInteger({ min: 1900, max: 2100 }),
    /** «Recordármela»: il promemoria di Gardelia per email. */
    remind: checkboxField(),
    remindDaysBefore: remindDaysField,
  })
  .superRefine(occasionRules);
export type BuyerOccasionInput = z.infer<typeof buyerOccasionSchema>;

/** Quello che serve per riconoscere una data: tipo, nome, di chi e giorno. */
export interface OccasionIdentity {
  readonly type: OccasionType;
  readonly label: string | null;
  readonly personName: string | null;
  readonly month: number;
  readonly day: number;
}

/** "  Mamá " e "mama" sono la stessa persona: minuscole, senza accenti né spazi in più. */
function sameText(a: string | null, b: string | null): boolean {
  const normalize = (value: string | null) =>
    (value ?? '')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  return normalize(a) === normalize(b);
}

/**
 * La stessa data, per non copiarla due volte (dal modulo d'ordine in «Mis fechas especiales» o nelle
 * ricorrenze della fioreria): stesso tipo, stesso giorno, stessa persona e, per le date
 * personalizzate, lo stesso nome.
 */
export function isSameOccasion(a: OccasionIdentity, b: OccasionIdentity): boolean {
  return (
    a.type === b.type &&
    a.month === b.month &&
    a.day === b.day &&
    sameText(a.personName, b.personName) &&
    (a.type !== 'CUSTOM' || sameText(a.label, b.label))
  );
}

/** Una data di chi compra, letta dal database, per il lavoro dei promemoria. */
export interface BuyerReminderOccasion {
  readonly month: number;
  readonly day: number;
  readonly remindDaysBefore: number;
  readonly remind: boolean;
}

/**
 * Le date per cui oggi parte il promemoria: quelle con «Recordármela» la cui prossima ricorrenza
 * cade entro il preavviso, oggi compreso (la stessa regola della promo della fioreria).
 */
export function dueBuyerReminders<T extends BuyerReminderOccasion>(
  occasions: readonly T[],
  today: CalendarDate,
): DuePromo<T>[] {
  return duePromoOccurrences(
    occasions.filter((occasion) => occasion.remind),
    today,
  );
}
