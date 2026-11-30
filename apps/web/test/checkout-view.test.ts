import { describe, expect, it } from 'vitest';
import { MARKETPLACE_ORDER_LIMITS } from '@floral/domain';
import { checkoutView } from '@/lib/storefront-ui';

/** Il modulo d'ordine della vetrina (M1) e il ramo disegnato (M9-1). */
describe('cosa mostra il modulo d’ordine', () => {
  const base = {
    pendingCount: 0,
    items: [{ id: 'a' }],
    design: null,
    delivery: { firstDate: { year: 2026, month: 12, day: 2 } },
  };

  it('con i prodotti, il modulo', () => {
    expect(checkoutView(base)).toBe('form');
  });

  it('il solo ramo disegnato basta, anche senza prodotti nel negozio', () => {
    expect(checkoutView({ ...base, items: [], design: { bouquets: 1 } })).toBe('form');
    expect(checkoutView({ ...base, items: [] })).toBe('no_items');
  });

  it('prima il limite degli ordini in attesa, poi i giorni', () => {
    const pendingCount = MARKETPLACE_ORDER_LIMITS.pendingPerStore;
    expect(checkoutView({ ...base, pendingCount, items: [] })).toBe('pending_limit');
    expect(checkoutView({ ...base, delivery: { firstDate: null } })).toBe('no_dates');
    expect(
      checkoutView({ ...base, items: [], design: { bouquets: 1 }, delivery: { firstDate: null } }),
    ).toBe('no_dates');
  });
});
