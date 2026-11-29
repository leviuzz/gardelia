import { z } from 'zod';
import type { CustomerSubscriptionStatus, PlantSize } from './floral-care';
import { optionalText } from './validation';

/**
 * Marketplace M6-2 «Correggi le piante» (ADR-090): alla prima visita (o quando serve) il fiorista
 * corregge le piante del contratto; se il prezzo di adesso è diverso da quello salvato, lo manda al
 * cliente, che in Mi Floral Care lo accetta (vale dal mese dopo) o dice di no. Regole pure.
 */

export const CARE_PRICE_CHANGE_STATUSES = [
  'PENDING',
  'ACCEPTED',
  'DECLINED',
  'WITHDRAWN',
  'APPLIED',
] as const;
export type CarePriceChangeStatus = (typeof CARE_PRICE_CHANGE_STATUSES)[number];

export const CARE_PRICE_CHANGE_LIMITS = {
  /** Il motivo facoltativo del «No, gracias». */
  declineReason: 300,
} as const;

/** Un prezzo mandato e non ancora deciso: in attesa del cliente, o accettato e da applicare. */
export const CARE_PRICE_CHANGE_OPEN_STATUSES = ['PENDING', 'ACCEPTED'] as const;

const minor = z.int().min(0);
const plantsBySize = z.object({ SMALL: minor, MEDIUM: minor, LARGE: minor }).strict();

/**
 * Le parti del prezzo, come le salva il contratto: con quelle del «dopo» il lavoro di ogni giorno
 * applica esattamente il prezzo accettato, anche se poi le tariffe della fioreria cambiano.
 */
export const carePricePartsSchema = z
  .object({
    visitFeeMinor: minor,
    careFees: plantsBySize,
    travelSurchargeMinor: minor,
    oneTimeMinor: minor,
    distanceMeters: minor.nullable(),
    outOfRange: z.boolean(),
  })
  .strict();
export type CarePriceParts = z.infer<typeof carePricePartsSchema>;

/** Il prezzo di un momento (prima o dopo): lo legge il cliente, con le parti per applicarlo. */
export const carePriceSnapshotSchema = z
  .object({
    perVisitMinor: minor,
    /** Al mese da–a (null quando non si stima, es. con le date scelte a mano). */
    monthMinMinor: minor.nullable(),
    monthMaxMinor: minor.nullable(),
    /**
     * Le piante per misura. Nel «prima» spesso mancano: il prezzo salvato non ricorda con quante
     * piante è nato (le sa solo un contratto nato da una prenotazione, alla prima versione).
     */
    plants: plantsBySize.nullable(),
    parts: carePricePartsSchema,
  })
  .strict();
export type CarePriceSnapshot = z.infer<typeof carePriceSnapshotSchema>;

/** Il JSON letto dal database (null se non è valido: non si mostra niente di strano). */
export function parseCarePriceSnapshot(value: unknown): CarePriceSnapshot | null {
  const parsed = carePriceSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Le piante attive per misura (le stagionali le paga la cotización del cambio, ADR-078). */
export function carePlantsBySize(
  plants: readonly {
    readonly size: PlantSize;
    readonly quantity: number;
    readonly seasonal?: boolean;
  }[],
): Record<PlantSize, number> {
  const bySize: Record<PlantSize, number> = { SMALL: 0, MEDIUM: 0, LARGE: 0 };
  for (const plant of plants) {
    if (plant.seasonal) continue;
    bySize[plant.size] += plant.quantity;
  }
  return bySize;
}

/** Le stesse piante per misura (null = non si sa: non sono le stesse). */
export function sameCarePlants(
  a: Readonly<Record<PlantSize, number>> | null,
  b: Readonly<Record<PlantSize, number>> | null,
): boolean {
  if (!a || !b) return false;
  return a.SMALL === b.SMALL && a.MEDIUM === b.MEDIUM && a.LARGE === b.LARGE;
}

export type CarePriceChangeProblem =
  'care_contract_not_editable' | 'care_price_unchanged' | 'care_price_change_pending';

/**
 * Si può mandare al cliente il prezzo nuovo? Solo per un contratto attivo (o in pausa), con il
 * prezzo di adesso diverso da quello salvato, e senza un'altra richiesta in attesa.
 */
export function carePriceChangeProblem(input: {
  readonly contractStatus: CustomerSubscriptionStatus;
  readonly savedPerVisitMinor: number | null;
  readonly nowPerVisitMinor: number;
  readonly pending: boolean;
}): CarePriceChangeProblem | null {
  if (input.contractStatus !== 'ACTIVE' && input.contractStatus !== 'PAUSED') {
    return 'care_contract_not_editable';
  }
  if (input.savedPerVisitMinor === input.nowPerVisitMinor) return 'care_price_unchanged';
  if (input.pending) return 'care_price_change_pending';
  return null;
}

/** Chi compra risponde «No, gracias» con un motivo facoltativo. */
export const carePriceChangeAnswerSchema = z.object({
  reason: optionalText(CARE_PRICE_CHANGE_LIMITS.declineReason),
});
export type CarePriceChangeAnswerInput = z.infer<typeof carePriceChangeAnswerSchema>;

/** Il prezzo accettato si applica dal mese dopo quello della risposta (`YYYY-MM`). */
export function carePriceChangeEffectiveMonth(answered: {
  readonly year: number;
  readonly month: number;
}): { readonly year: number; readonly month: number } {
  return answered.month === 12
    ? { year: answered.year + 1, month: 1 }
    : { year: answered.year, month: answered.month + 1 };
}

/**
 * Applicando un prezzo accettato: si emette prima l'addebito del mese in corso al prezzo vecchio
 * solo se il mese in corso viene prima di quello da cui vale il nuovo (accettato in questo mese).
 * Se il lavoro arriva già nel mese da cui vale (accettato l'ultimo giorno del mese prima), non si
 * emette niente prima: l'addebito di questo mese esce al prezzo nuovo.
 */
export function carePriceChangeCatchUpFirst(
  current: { readonly year: number; readonly month: number },
  effective: { readonly year: number; readonly month: number },
): boolean {
  return current.year * 12 + current.month < effective.year * 12 + effective.month;
}
