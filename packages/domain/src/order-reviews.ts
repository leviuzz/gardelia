/**
 * Marketplace M8-2 (ADR-094): le opinioni di chi compra sugli ordini online — regole pure.
 *
 *  - Le scrive solo chi ha fatto l'ordine online (dal suo conto), dopo la consegna o il ritiro e
 *    fino a 30 giorni dopo; una per ordine. Non si cambia: si cancella (davvero) e, entro i 30 giorni,
 *    se ne scrive un'altra (PROPOSTO).
 *  - Stelle da 1 a 5, obbligatorie; il commento è facoltativo, fino a 500 caratteri.
 *  - Nella vetrina si vede il nome e l'iniziale del cognome («Lucía P.»); senza conto «Cliente».
 *  - Media e numero si mostrano dalla terza opinione visibile; l'elenco pubblico mostra quelle con
 *    un commento.
 *  - La fioreria risponde in pubblico (una risposta, si cambia o si toglie) e può segnalare
 *    l'opinione a Gardelia: resta visibile finché Gardelia non decide; nascosta non conta.
 *  - L'email «¿Cómo te fue?» parte una volta, il giorno dopo la consegna (fra 12 ore e 7 giorni).
 */
import { z } from 'zod';
import { isOrderHandedOver, type OrderStatus } from './order';
import { optionalText, requiredInteger, toTrimmedString } from './validation';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const ORDER_REVIEW_LIMITS = {
  /** Caratteri del commento di chi compra. */
  comment: 500,
  /** Caratteri della risposta della fioreria. */
  reply: 500,
  /** Caratteri della nota di una segnalazione («Otro motivo»). */
  reportNote: 300,
  /** Caratteri della nota di Gardelia quando decide su una segnalazione. */
  moderationNote: 300,
  /** Giorni dopo la consegna o il ritiro in cui si scrive l'opinione. */
  writeDays: 30,
  /** Dalla terza opinione visibile la vetrina mostra la media e il numero. */
  publicFrom: 3,
  /** Le ultime opinioni con un commento nella pagina della fioreria. */
  storefrontLatest: 6,
  /** Opinioni per pagina in `/f/<slug>/opiniones` e nell'elenco della fioreria. */
  page: 20,
  /** «Da rispondere»: con un commento e senza risposta, degli ultimi tanti giorni. */
  toAnswerDays: 30,
  /** L'email «¿Cómo te fue?» parte almeno tante ore dopo la consegna o il ritiro… */
  askAfterHours: 12,
  /** …e non più di tanti giorni dopo. */
  askUntilDays: 7,
  /** Caratteri del nome pubblico («Lucía P.»). */
  authorLabel: 40,
} as const;

/** Visibile nella vetrina, o nascosta da Gardelia dopo una segnalazione. */
export const ORDER_REVIEW_STATUSES = ['VISIBLE', 'HIDDEN'] as const;
export type OrderReviewStatus = (typeof ORDER_REVIEW_STATUSES)[number];

/** I motivi pronti di «Segnala a Gardelia» (testi in `orders.reviews.reasons.*`). */
export const ORDER_REVIEW_REPORT_REASONS = [
  'OFFENSIVE',
  'PERSONAL_DATA',
  'NOT_ABOUT_ORDER',
  'OTHER',
] as const;
export type OrderReviewReportReason = (typeof ORDER_REVIEW_REPORT_REASONS)[number];

/** La decisione di Gardelia su un'opinione segnalata. */
export const ORDER_REVIEW_DECISIONS = ['HIDE', 'KEEP'] as const;
export type OrderReviewDecision = (typeof ORDER_REVIEW_DECISIONS)[number];

/** I filtri dell'elenco della fioreria (Ordini → «Opinioni»). */
export const ORDER_REVIEW_FILTERS = ['all', 'to_answer', 'reported'] as const;
export type OrderReviewFilter = (typeof ORDER_REVIEW_FILTERS)[number];

/** Codici dei problemi (testi in `errors.conflict.*`). */
export type OrderReviewProblem =
  | 'review_not_delivered'
  | 'review_window_closed'
  | 'review_exists'
  /** M7-1: di un abbonamento si dà un'opinione sola, sulla sua prima consegna (o ritiro). */
  | 'review_subscription_later';

/**
 * Fino a quando si scrive l'opinione: 30 giorni dopo la consegna o il ritiro (`statusChangedAt`
 * dell'ordine, che nei passi finali non cambia più).
 */
export function orderReviewDeadline(handedOverAt: Date): Date {
  return new Date(handedOverAt.getTime() + ORDER_REVIEW_LIMITS.writeDays * DAY_MS);
}

/**
 * Si può scrivere un'opinione su questo ordine adesso? null se sì. `laterSubscriptionDelivery`: è
 * un ordine di un abbonamento con una consegna (o un ritiro) prima di lui; l'opinione si dà sulla
 * prima (PROPOSTO, M7-1).
 */
export function orderReviewProblem(input: {
  readonly status: OrderStatus;
  readonly handedOverAt: Date;
  readonly hasReview: boolean;
  readonly laterSubscriptionDelivery?: boolean;
  readonly now?: Date;
}): OrderReviewProblem | null {
  if (!isOrderHandedOver(input.status)) return 'review_not_delivered';
  if (input.hasReview) return 'review_exists';
  if (input.laterSubscriptionDelivery) return 'review_subscription_later';
  const now = input.now ?? new Date();
  if (now.getTime() > orderReviewDeadline(input.handedOverAt).getTime()) {
    return 'review_window_closed';
  }
  return null;
}

/** «Publicar opinión»: le stelle (obbligatorie) e il commento facoltativo. */
export const orderReviewSchema = z.object({
  rating: requiredInteger({ min: 1, max: 5 }),
  comment: optionalText(ORDER_REVIEW_LIMITS.comment),
});
export type OrderReviewInput = z.infer<typeof orderReviewSchema>;

/** «Rispondi»: la risposta pubblica della fioreria; vuota toglie quella che c'era. */
export const orderReviewReplySchema = z.object({
  reply: optionalText(ORDER_REVIEW_LIMITS.reply),
});
export type OrderReviewReplyInput = z.infer<typeof orderReviewReplySchema>;

/** «Segnala a Gardelia»: un motivo pronto; con «Altro motivo» la nota è obbligatoria. */
export const orderReviewReportSchema = z
  .object({
    reason: z.preprocess(
      toTrimmedString,
      z.enum(ORDER_REVIEW_REPORT_REASONS, { error: 'required' }),
    ),
    note: optionalText(ORDER_REVIEW_LIMITS.reportNote),
  })
  .superRefine((value, ctx) => {
    if (value.reason === 'OTHER' && value.note === null) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'required' });
    }
  });
export type OrderReviewReportInput = z.infer<typeof orderReviewReportSchema>;

/** La decisione di Gardelia (operazione di piattaforma): nascondi o tieni, con una nota facoltativa. */
export const orderReviewModerationSchema = z.object({
  decision: z.preprocess(toTrimmedString, z.enum(ORDER_REVIEW_DECISIONS, { error: 'required' })),
  note: optionalText(ORDER_REVIEW_LIMITS.moderationNote),
});
export type OrderReviewModerationInput = z.infer<typeof orderReviewModerationSchema>;

/** Il filtro dell'elenco dall'URL (`?filtro=`): sconosciuto o assente vale «Tutte». */
export function parseOrderReviewFilter(raw: unknown): OrderReviewFilter {
  return ORDER_REVIEW_FILTERS.find((filter) => filter === raw) ?? 'all';
}

/** «Da rispondere»: le opinioni con un commento, senza risposta, scritte da questo momento in poi. */
export function orderReviewsToAnswerSince(now: Date = new Date()): Date {
  return new Date(now.getTime() - ORDER_REVIEW_LIMITS.toAnswerDays * DAY_MS);
}

/**
 * Il nome pubblico di chi ha scritto: il primo nome e l'iniziale dell'ultimo («Lucía Pérez López» →
 * «Lucía L.»); con una parola sola, quella. null senza nome (conto eliminato: la pagina dice
 * «Cliente»). Mai il nome intero né l'email.
 */
export function reviewAuthorLabel(name: string | null | undefined): string | null {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first) return null;
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  const initial = last ? Array.from(last)[0]?.toLocaleUpperCase('es-MX') : undefined;
  const label = initial ? `${first} ${initial}.` : first;
  return Array.from(label).slice(0, ORDER_REVIEW_LIMITS.authorLabel).join('');
}

/** Media e numero delle opinioni visibili, solo dalla terza (prima la vetrina non dice niente). */
export interface OrderReviewSummary {
  readonly count: number;
  /** Media con un decimale (4,8). */
  readonly average: number;
}

export function orderReviewSummary(input: {
  readonly count: number;
  readonly ratingSum: number;
}): OrderReviewSummary | null {
  if (input.count < ORDER_REVIEW_LIMITS.publicFrom || input.count <= 0) return null;
  return { count: input.count, average: Math.round((input.ratingSum / input.count) * 10) / 10 };
}

/**
 * L'email «¿Cómo te fue?»: parte una volta, il giorno dopo la consegna o il ritiro (il lavoro di ogni
 * giorno gira al mattino): da 12 ore dopo fino a 7 giorni dopo.
 */
export function orderReviewAskDue(handedOverAt: Date, now: Date = new Date()): boolean {
  const elapsed = now.getTime() - handedOverAt.getTime();
  return (
    elapsed >= ORDER_REVIEW_LIMITS.askAfterHours * HOUR_MS &&
    elapsed <= ORDER_REVIEW_LIMITS.askUntilDays * DAY_MS
  );
}
