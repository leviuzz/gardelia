import { describe, expect, it } from 'vitest';
import {
  CATALOG_EXTRA_LIMITS,
  canBeExtra,
  canHaveExtras,
  catalogExtraFormSchema,
  catalogExtraProblem,
  isCatalogExtraMove,
  moveCatalogExtra,
  suggestedExtras,
} from '../src/index';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const item = (n: number, type: string, overrides: Record<string, unknown> = {}) => ({
  id: uuid(n),
  type,
  status: 'ACTIVE',
  sizeOfItemId: null as string | null,
  ...overrides,
});

/** I complementi di un prodotto (marketplace M2-2, ADR-091). */
describe('complementi', () => {
  it('ramos, piante e fiori li hanno; accessori e floreros lo sono', () => {
    expect(['BOUQUET', 'PLANT', 'CUT_FLOWER'].every(canHaveExtras)).toBe(true);
    expect(['ACCESSORY', 'CONTAINER', 'FOLIAGE'].some(canHaveExtras)).toBe(false);
    expect(['ACCESSORY', 'CONTAINER'].every(canBeExtra)).toBe(true);
    expect(['BOUQUET', 'PACKAGING', 'FOLIAGE'].some(canBeExtra)).toBe(false);
  });

  it('le regole: tamaño, tipo, sé stesso, doppione e i 6', () => {
    const bouquet = item(1, 'BOUQUET');
    const vase = item(2, 'CONTAINER');
    expect(catalogExtraProblem(bouquet, vase, [])).toBeNull();
    // Un tamaño prende i complementi del principale; un tamaño non è un complemento.
    expect(catalogExtraProblem(item(3, 'BOUQUET', { sizeOfItemId: uuid(1) }), vase, [])).toBe(
      'catalog_extra_on_size',
    );
    expect(catalogExtraProblem(bouquet, item(4, 'ACCESSORY', { sizeOfItemId: uuid(9) }), [])).toBe(
      'catalog_extra_not_extra',
    );
    expect(catalogExtraProblem(item(5, 'FOLIAGE'), vase, [])).toBe('catalog_extra_not_allowed');
    expect(catalogExtraProblem(item(6, 'BOUQUET', { status: 'ARCHIVED' }), vase, [])).toBe(
      'catalog_extra_not_allowed',
    );
    expect(catalogExtraProblem(item(7, 'PLANT'), item(7, 'PLANT'), [])).toBe('catalog_extra_self');
    expect(catalogExtraProblem(bouquet, item(8, 'BOUQUET'), [])).toBe('catalog_extra_not_extra');
    expect(catalogExtraProblem(bouquet, item(9, 'ACCESSORY', { status: 'ARCHIVED' }), [])).toBe(
      'catalog_extra_not_extra',
    );
    expect(catalogExtraProblem(bouquet, vase, [uuid(2)])).toBe('catalog_extra_already');
    const full = Array.from({ length: CATALOG_EXTRA_LIMITS.perItem }, (_, i) => uuid(100 + i));
    expect(catalogExtraProblem(bouquet, vase, full)).toBe('catalog_extra_full');
  });

  it('il modulo vuole un prodotto; le frecce spostano senza uscire dai bordi', () => {
    expect(catalogExtraFormSchema.parse({ extraItemId: ` ${uuid(2)} ` })).toEqual({
      extraItemId: uuid(2),
    });
    const missing = catalogExtraFormSchema.safeParse({ extraItemId: '' });
    expect(missing.error?.issues[0]?.message).toBe('required');
    expect(isCatalogExtraMove('earlier')).toBe(true);
    expect(isCatalogExtraMove('first')).toBe(false);
    const order = [uuid(1), uuid(2), uuid(3)];
    expect(moveCatalogExtra(order, uuid(2), 'earlier')).toEqual([uuid(2), uuid(1), uuid(3)]);
    expect(moveCatalogExtra(order, uuid(3), 'later')).toEqual(order);
    expect(moveCatalogExtra(order, uuid(9), 'later')).toBeNull();
  });

  it('«Agrega a tu pedido»: nell’ordine del carrello, senza doppioni né prodotti già scelti', () => {
    const extras = new Map([
      [uuid(1), [uuid(10), uuid(11), uuid(12)]],
      [uuid(2), [uuid(11), uuid(13), uuid(1)]],
    ]);
    const orderable = new Set([uuid(10), uuid(11), uuid(13), uuid(1)]);
    expect(
      suggestedExtras({ cartItemIds: [uuid(1), uuid(2)], extrasByOwner: extras, orderable }),
    ).toEqual([uuid(10), uuid(11), uuid(13)]);
    // Al massimo 6.
    const many = new Map([[uuid(1), Array.from({ length: 9 }, (_, i) => uuid(20 + i))]]);
    const all = new Set(Array.from({ length: 9 }, (_, i) => uuid(20 + i)));
    expect(
      suggestedExtras({ cartItemIds: [uuid(1)], extrasByOwner: many, orderable: all }),
    ).toHaveLength(CATALOG_EXTRA_LIMITS.suggested);
    expect(suggestedExtras({ cartItemIds: [], extrasByOwner: many, orderable: all })).toEqual([]);
  });
});
