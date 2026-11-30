import { describe, expect, it } from 'vitest';
import { buyerReminderOffUrls } from '@floral/core';
import type { OnlinePromoCodeProblem } from '@floral/domain';
import { namespacedKey } from '@/lib/actions';
import { accountRoutes, reminderRoutes } from '@/lib/routes';
import messages from '../messages/es-MX.json';

/**
 * M8-1 «Clienti che tornano» (ADR-094): ogni codice d'errore nuovo trova il suo testo (con la regola
 * di `translateFieldErrors` e `actionError`), e gli indirizzi dei promemoria che costruisce il core
 * sono quelli delle pagine del web.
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

const PROMO_PROBLEMS: readonly OnlinePromoCodeProblem[] = [
  'checkout_promo_invalid',
  'checkout_promo_expired',
  'checkout_promo_used',
  'checkout_promo_in_order',
];

const CODES = [
  ...PROMO_PROBLEMS,
  'buyer_occasion_duplicate',
  'buyer_occasion_limit',
  'invalid_phone',
  'promo_in_order',
  'order_has_promo_code',
];

describe('i testi degli errori di M8-1', () => {
  it.each(CODES)('%s ha il suo testo', (code) => {
    expect(resolves(code)).toBe(true);
  });

  it('«Aplicar» trova i motivi nella lingua della pagina (checkout.validation.*)', () => {
    for (const problem of PROMO_PROBLEMS) {
      expect(has(`checkout.validation.${problem.replace(/^checkout_/, '')}`)).toBe(true);
    }
    expect(has('checkout.validation.closed')).toBe(true);
  });
});

describe('gli indirizzi del promemoria', () => {
  it('il «no» con un clic e la pagina sono quelli del web', () => {
    const token = 'abc_DEF-123';
    const urls = buyerReminderOffUrls('https://app.example.test/', token);
    expect(urls.page).toBe(`https://app.example.test${reminderRoutes.page(token)}`);
    expect(urls.oneClick).toBe(`https://app.example.test${reminderRoutes.oneClick(token)}`);
    // Il promemoria porta a «Mis fechas especiales».
    expect(accountRoutes.dates).toBe('/cuenta/fechas');
  });
});
