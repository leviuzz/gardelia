import { describe, expect, it } from 'vitest';
import {
  CAPACITY_ERRORS,
  MARKETPLACE_DATE_ERRORS,
  MARKETPLACE_WINDOW_ERRORS,
} from '@floral/domain';
import { namespacedKey } from '@/lib/actions';
import messages from '../messages/es-MX.json';

/**
 * Ogni codice d'errore di consegne, calendario e modulo d'ordine (M4, ADR-093) trova il suo testo:
 * nei testi generali (`validation.*`, `errors.conflict.*`) o nel namespace del suo modulo, con la
 * stessa regola di `translateFieldErrors` e `actionError`. Senza testo chi compra vedrebbe solo
 * «dato non valido» (era successo con il giorno e la fascia pieni).
 */
function has(path: string): boolean {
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
    has(`validation.${code}`) ||
    has(`errors.conflict.${code}`) ||
    (validation !== null && has(validation)) ||
    (conflict !== null && has(conflict))
  );
}

const CODES = [
  ...Object.values(MARKETPLACE_DATE_ERRORS),
  ...Object.values(MARKETPLACE_WINDOW_ERRORS),
  ...Object.values(CAPACITY_ERRORS),
  'checkout_mode_unavailable',
  'checkout_out_of_zone',
  'checkout_out_of_zone_delivery_only',
  'delivery_window_no_days',
  'delivery_closure_limit',
  'delivery_closure_past',
  'delivery_closure_range',
  'delivery_closure_too_far',
  'delivery_closure_too_long',
  'delivery_day_plan_limit',
  'delivery_day_plan_past',
  'delivery_day_plan_too_far',
  'store_pickup_needs_address',
];

describe('i testi degli errori di consegne e modulo d’ordine', () => {
  it.each(CODES)('%s ha il suo testo', (code) => {
    expect(resolves(code)).toBe(true);
  });

  it('il giorno e la fascia pieni hanno il testo giusto', () => {
    expect(namespacedKey(CAPACITY_ERRORS.day_full, 'validation')).toBe(
      'checkout.validation.day_full',
    );
    expect(has('checkout.validation.day_full')).toBe(true);
    expect(has('checkout.validation.window_full')).toBe(true);
  });
});
