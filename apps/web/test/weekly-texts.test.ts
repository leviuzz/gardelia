import { describe, expect, it } from 'vitest';
import { namespacedKey } from '@/lib/actions';
import es from '../messages/es-MX.json';
import en from '../messages/en-US.json';
import it_ from '../messages/it-IT.json';

/**
 * M7 «Fiori ogni settimana» (ADR-095): ogni codice d'errore nuovo trova il suo testo nelle tre
 * lingue (con la regola di `translateFieldErrors` e `actionError`).
 */
function has(messages: unknown, path: string): boolean {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(segment in node)) return false;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === 'string';
}

function resolves(messages: unknown, code: string): boolean {
  const validation = namespacedKey(code, 'validation');
  const conflict = namespacedKey(code, 'conflict');
  return (
    has(messages, `validation.${code}`) ||
    has(messages, `errors.conflict.${code}`) ||
    (validation !== null && has(messages, validation)) ||
    (conflict !== null && has(messages, conflict))
  );
}

/** I problemi del piano della settimana (`WeeklyPlanProblem`) e i conflitti dei preventivi. */
const CODES = [
  'weekly_start_past',
  'weekly_start_too_far',
  'weekly_day_closed',
  'weekly_window_not_that_day',
  'weekly_first_closed',
  'quote_is_weekly',
  'quote_weekly_plan_outdated',
  'quote_weekly_care_quote',
  'quote_not_weekly',
  'delivery_subscription_customer_archived',
  'delivery_subscription_closed',
  'subscription_delivery_not_scheduled',
  'subscription_delivery_ordered',
  'subscription_delivery_skipped',
  'subscription_delivery_not_skipped',
  'subscription_delivery_too_late',
  'subscription_delivery_closed_day',
  'subscription_skip_not_yours',
  'customer_has_subscription',
  'address_has_subscription',
  // M7-2: la pausa e il cambio.
  'pause_not_a_delivery',
  'pause_too_late',
  'pause_after_end',
  'pause_resume_before_start',
  'subscription_pause_exists',
  'subscription_pause_none',
  'subscription_delivery_paused',
  'subscription_change_nothing',
  'subscription_change_no_lines',
  'subscription_change_too_many_lines',
  'subscription_change_amount_too_large',
  'subscription_change_pending',
  'subscription_change_outdated',
  'subscription_change_not_pending',
  'subscription_change_not_declined',
];

describe('i testi di M7', () => {
  it.each(CODES)('%s ha il suo testo nelle tre lingue', (code) => {
    expect(resolves(es, code)).toBe(true);
    expect(resolves(it_, code)).toBe(true);
    expect(resolves(en, code)).toBe(true);
  });

  it('le frasi del registro del piano della settimana', () => {
    for (const messages of [es, it_, en]) {
      expect(has(messages, 'activity.quote.weekly_plan_saved')).toBe(true);
      expect(has(messages, 'activity.quote.weekly_plan_removed')).toBe(true);
    }
  });
});
