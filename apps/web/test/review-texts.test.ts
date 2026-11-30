import { describe, expect, it } from 'vitest';
import {
  ONLINE_ORDER_OUTCOMES,
  ORDER_REVIEW_FILTERS,
  ORDER_REVIEW_REPORT_REASONS,
  SALES_CHANNELS,
  type OrderReviewProblem,
} from '@floral/domain';
import { namespacedKey } from '@/lib/actions';
import es from '../messages/es-MX.json';
import en from '../messages/en-US.json';
import it_ from '../messages/it-IT.json';

/**
 * M8-2 «Opinioni, ordina di nuovo e report online» (ADR-094): ogni codice d'errore nuovo trova il
 * suo testo (con la regola di `translateFieldErrors` e `actionError`), e ogni valore del dominio
 * che la pagina mostra (motivi, filtri, canali, esiti) ha il suo testo nelle tre lingue.
 */
function has(messages: unknown, path: string): boolean {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(segment in node)) return false;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === 'string';
}

function resolves(code: string): boolean {
  const validation = namespacedKey(code, 'validation');
  const conflict = namespacedKey(code, 'conflict');
  return (
    has(es, `validation.${code}`) ||
    has(es, `errors.conflict.${code}`) ||
    (validation !== null && has(es, validation)) ||
    (conflict !== null && has(es, conflict))
  );
}

const REVIEW_PROBLEMS: readonly OrderReviewProblem[] = [
  'review_not_delivered',
  'review_window_closed',
  'review_exists',
  'review_subscription_later',
];

const CODES = [
  ...REVIEW_PROBLEMS,
  'review_hidden',
  'review_hidden_reply',
  'review_already_reported',
  'repeat_customer_archived',
  'repeat_nothing',
  'order_not_confirmed',
];

describe('i testi di M8-2', () => {
  it.each(CODES)('%s ha il suo testo', (code) => {
    expect(resolves(code)).toBe(true);
  });

  it.each([
    ['es-MX', es],
    ['it-IT', it_],
    ['en-US', en],
  ] as const)('%s: motivi, filtri, canali ed esiti hanno il loro testo', (_locale, messages) => {
    for (const reason of ORDER_REVIEW_REPORT_REASONS) {
      expect(has(messages, `orders.review.reasons.${reason}`)).toBe(true);
    }
    for (const filter of ORDER_REVIEW_FILTERS) {
      expect(has(messages, `orders.reviews.filters.${filter}`)).toBe(true);
      expect(has(messages, `orders.reviews.empty.${filter}`)).toBe(true);
    }
    for (const channel of SALES_CHANNELS) {
      expect(has(messages, `reports.online.channels.${channel}`)).toBe(true);
    }
    for (const outcome of ONLINE_ORDER_OUTCOMES) {
      expect(has(messages, `reports.online.outcomes.${outcome}`)).toBe(true);
    }
  });
});
