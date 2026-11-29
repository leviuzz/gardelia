import { describe, expect, it } from 'vitest';
import {
  ARRANGE_LIMITS,
  arrangeField,
  arrangeLineDescription,
  arrangePaperColors,
  arrangeProblem,
  formatArrangeSegment,
  isArrangePaper,
  parseArrangeSegment,
  readArrangementSnapshot,
  resolveArrangeColor,
  storeArrangeFormSchema,
  storeArrangeInputSchema,
} from '../src/index';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** «Ármalo en ramo» (marketplace M2-2, ADR-091). */
describe('confezione dei fiori a stelo', () => {
  it('solo per i fiori sciolti: almeno 3 tallos, i manojos sempre', () => {
    expect(ARRANGE_LIMITS.minStems).toBe(3);
    const stem = { type: 'CUT_FLOWER', saleUnit: 'STEM' };
    expect(arrangeProblem(stem, 2)).toBe('arrange_min_stems');
    expect(arrangeProblem(stem, 3)).toBeNull();
    expect(arrangeProblem({ type: 'CUT_FLOWER', saleUnit: 'BUNCH' }, 1)).toBeNull();
    expect(arrangeProblem({ type: 'BOUQUET', saleUnit: 'PIECE' }, 5)).toBe('arrange_not_flowers');
    expect(arrangeProblem({ type: 'PLANT', saleUnit: 'PIECE' }, 1)).toBe('arrange_not_flowers');
  });

  it('la carta è un articolo di tipo carta attivo; si sceglie il colore solo se ne ha due', () => {
    expect(isArrangePaper({ type: 'PACKAGING', status: 'ACTIVE' })).toBe(true);
    expect(isArrangePaper({ type: 'PACKAGING', status: 'ARCHIVED' })).toBe(false);
    expect(isArrangePaper({ type: 'ACCESSORY', status: 'ACTIVE' })).toBe(false);
    expect(arrangePaperColors(['pink', 'white', 'nope', 'pink'])).toEqual(['pink', 'white']);
    expect(arrangePaperColors(['pink'])).toEqual([]);
    expect(resolveArrangeColor('pink', ['pink', 'white'])).toBe('pink');
    expect(resolveArrangeColor('gold', ['pink', 'white'])).toBeNull();
    expect(resolveArrangeColor('pink', [])).toBeNull();
    expect(resolveArrangeColor(null, ['pink', 'white'])).toBeNull();
  });

  it('il modulo delle Impostazioni: il prezzo serve solo con la confezione accesa', () => {
    const schema = storeArrangeFormSchema('MXN');
    expect(schema.parse({ enabled: 'on', fee: '80', paperItemId: uuid(1) })).toEqual({
      enabled: true,
      feeMinor: 8000,
      paperItemId: uuid(1),
    });
    expect(schema.parse({ enabled: 'on', fee: '0', paperItemId: '' })).toEqual({
      enabled: true,
      feeMinor: 0,
      paperItemId: null,
    });
    expect(schema.parse({ fee: '', paperItemId: '' })).toEqual({
      enabled: false,
      feeMinor: null,
      paperItemId: null,
    });
    const missing = schema.safeParse({ enabled: 'on', fee: '' });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]).toMatchObject({ path: ['fee'], message: 'required' });
    expect(schema.safeParse({ enabled: 'on', fee: '-5' }).success).toBe(false);
    expect(schema.safeParse({ fee: '10', paperItemId: 'not-an-id' }).success).toBe(false);
    // Il servizio rivalida.
    expect(
      storeArrangeInputSchema.safeParse({ enabled: true, feeMinor: null, paperItemId: null })
        .success,
    ).toBe(false);
    expect(
      storeArrangeInputSchema.safeParse({ enabled: true, feeMinor: 8000, paperItemId: null })
        .success,
    ).toBe(true);
  });

  it('il pezzo del carrello e il campo del modulo: mai un errore', () => {
    expect(formatArrangeSegment({ color: 'pink' })).toBe('apink');
    expect(formatArrangeSegment({ color: null })).toBe('a');
    expect(parseArrangeSegment('pink')).toEqual({ color: 'pink' });
    expect(parseArrangeSegment('')).toEqual({ color: null });
    expect(parseArrangeSegment('viola')).toEqual({ color: null });
    expect(arrangeField.parse(undefined)).toBeNull();
    expect(arrangeField.parse('')).toBeNull();
    expect(arrangeField.parse('1')).toEqual({ color: null });
    expect(arrangeField.parse('white')).toEqual({ color: 'white' });
    expect(arrangeField.parse(['pink', 'white'])).toEqual({ color: 'pink' });
  });

  it('la riga nella lingua del mercato, con il colore della carta in minuscolo', () => {
    expect(
      arrangeLineDescription({ flowerName: 'Rosa roja · Freedom', paperColor: 'pink' }, 'es-MX'),
    ).toBe('Armado en ramo · Rosa roja · Freedom · papel rosa');
    expect(arrangeLineDescription({ flowerName: 'Tulipán', paperColor: null }, 'es-MX')).toBe(
      'Armado en ramo · Tulipán',
    );
    expect(arrangeLineDescription({ flowerName: 'Tulipano', paperColor: 'white' }, 'it-IT')).toBe(
      'Confezione a mazzo · Tulipano · carta bianco',
    );
    expect(arrangeLineDescription({ flowerName: 'Tulip', paperColor: 'white' }, 'en-US')).toBe(
      'Bouquet arrangement · Tulip · white paper',
    );
  });

  it('la fotografia della riga: legge solo una confezione ben fatta', () => {
    const snapshot = {
      arrangement: { forItemId: uuid(1), paperItemId: uuid(2), paperColor: 'pink' },
    };
    expect(readArrangementSnapshot(snapshot)).toEqual({
      forItemId: uuid(1),
      paperItemId: uuid(2),
      paperColor: 'pink',
    });
    expect(
      readArrangementSnapshot({
        arrangement: { forItemId: uuid(1), paperItemId: null, paperColor: 'viola' },
      }),
    ).toEqual({ forItemId: uuid(1), paperItemId: null, paperColor: null });
    expect(readArrangementSnapshot({ item: { name: 'x' } })).toBeNull();
    expect(readArrangementSnapshot(null)).toBeNull();
    expect(readArrangementSnapshot({ arrangement: { forItemId: 'x' } })).toBeNull();
  });
});
