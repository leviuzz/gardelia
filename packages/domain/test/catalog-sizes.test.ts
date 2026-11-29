import { describe, expect, it } from 'vitest';
import {
  CATALOG_LIMITS,
  CATALOG_SIZE_LIMITS,
  SIZE_ITEM_TYPES,
  catalogItemDisplayName,
  effectiveSizeLabel,
  catalogLineDescription,
  catalogSizeFormSchema,
  catalogSizeInputSchema,
  catalogSizeLabelFormSchema,
  defaultSizeOption,
  isSizeItemType,
  orderSizeOptions,
  pickSizeOption,
  sameSizeLabel,
  sizeGroupFull,
  sizeGroupSummary,
  sizeItemName,
  sizeLabelTaken,
  toFieldErrors,
  type SizeOptionRow,
} from '../src/index';

/** I tamaños di un prodotto (marketplace M2-1, ADR-091). */

const id = (n: number) => `0192f5c1-6b2f-7000-8000-${String(n).padStart(12, '0')}`;

function option(n: number, priceMinor: number, overrides: Partial<SizeOptionRow> = {}) {
  return {
    id: id(n),
    sizeLabel: `T${n}`,
    priceMinor,
    availability: 'AVAILABLE',
    ...overrides,
  };
}

describe('tamaños: nomi e regole del gruppo', () => {
  it('solo ramos, piante e accessori (i fiori a stelo hanno la quantità)', () => {
    expect(SIZE_ITEM_TYPES).toEqual(['BOUQUET', 'PLANT', 'ACCESSORY']);
    expect(isSizeItemType('PLANT')).toBe(true);
    expect(isSizeItemType('CUT_FLOWER')).toBe(false);
    expect(isSizeItemType('SERVICE')).toBe(false);
  });

  it('il tamaño si chiama «Principale · Tamaño»; il principale aggiunge il suo nome', () => {
    expect(sizeItemName(' Ramo Clásico ', ' Mediano ')).toBe('Ramo Clásico · Mediano');
    expect(
      catalogItemDisplayName({
        name: 'Ramo Clásico · Mediano',
        sizeLabel: 'Mediano',
        sizeOfItemId: id(1),
        activeSizes: 0,
      }),
    ).toBe('Ramo Clásico · Mediano');
    expect(
      catalogItemDisplayName({
        name: 'Ramo Clásico',
        sizeLabel: 'Chico',
        sizeOfItemId: null,
        activeSizes: 1,
      }),
    ).toBe('Ramo Clásico · Chico');
    expect(
      catalogItemDisplayName({
        name: 'Ramo Clásico',
        sizeLabel: null,
        sizeOfItemId: null,
        activeSizes: 0,
      }),
    ).toBe('Ramo Clásico');
  });

  it('con i soli tamaños archiviati il principale torna un prodotto solo (revisione M2)', () => {
    const main = { name: 'Ramo Clásico', sizeLabel: 'Chico', sizeOfItemId: null };
    expect(effectiveSizeLabel({ ...main, activeSizes: 0 })).toBeNull();
    expect(catalogItemDisplayName({ ...main, activeSizes: 0 })).toBe('Ramo Clásico');
    expect(effectiveSizeLabel({ ...main, activeSizes: 2 })).toBe('Chico');
    // Un tamaño tiene sempre il suo.
    expect(effectiveSizeLabel({ sizeLabel: 'Mediano', sizeOfItemId: id(1), activeSizes: 0 })).toBe(
      'Mediano',
    );
  });

  it('il nome con il tamaño non supera i 120 caratteri del catalogo (revisione M2)', () => {
    const long = 'R'.repeat(CATALOG_LIMITS.name);
    const name = sizeItemName(long, 'Extra grande con base');
    expect(name.length).toBe(CATALOG_LIMITS.name);
    expect(name.endsWith('… · Extra grande con base')).toBe(true);
    const label = 'L'.repeat(CATALOG_SIZE_LIMITS.label);
    expect(sizeItemName(long, label).length).toBeLessThanOrEqual(CATALOG_LIMITS.name);
    // Un nome corto resta com'è.
    expect(sizeItemName('Ramo', 'Grande')).toBe('Ramo · Grande');
  });

  it('un nome per gruppo, senza badare alle maiuscole; al massimo 5 nel gruppo', () => {
    expect(sameSizeLabel('Mediano', ' mediano ')).toBe(true);
    expect(sameSizeLabel('Mediano', 'Grande')).toBe(false);
    expect(sizeLabelTaken(['Chico', null, 'GRANDE'], 'grande')).toBe(true);
    expect(sizeLabelTaken(['Chico', null], 'Grande')).toBe(false);
    expect(sizeGroupFull(CATALOG_SIZE_LIMITS.group - 1)).toBe(false);
    expect(sizeGroupFull(CATALOG_SIZE_LIMITS.group)).toBe(true);
  });
});

describe('«Aggiungi un tamaño»', () => {
  const schema = catalogSizeFormSchema('MXN');

  it('copia: nome e prezzo; il nome del principale se manca', () => {
    expect(
      schema.parse({ mode: 'copy', label: ' Mediano ', mainLabel: 'Chico', price: '890' }),
    ).toEqual({ mode: 'copy', label: 'Mediano', mainLabel: 'Chico', priceMinor: 89_000 });
    expect(
      schema.parse({ mode: 'copy', label: 'Grande', mainLabel: '', price: '1290.50' }),
    ).toEqual({ mode: 'copy', label: 'Grande', mainLabel: null, priceMinor: 129_050 });
  });

  it('collega: un prodotto che hai già, senza prezzo nuovo', () => {
    expect(
      schema.parse({ mode: 'link', label: 'Grande', mainLabel: '', existingItemId: id(7) }),
    ).toEqual({ mode: 'link', label: 'Grande', mainLabel: null, existingItemId: id(7) });
  });

  it('gli errori sui campi giusti', () => {
    const errors = (raw: Record<string, unknown>) => {
      const parsed = schema.safeParse(raw);
      expect(parsed.success).toBe(false);
      return toFieldErrors(parsed.error!);
    };
    expect(errors({ mode: 'copy', label: '', price: '' })).toMatchObject({
      label: 'required',
      price: 'required',
    });
    expect(errors({ mode: 'link', label: 'Grande', existingItemId: '' })).toMatchObject({
      existingItemId: 'required',
    });
    expect(errors({ mode: 'link', label: 'Grande', existingItemId: 'rotto' })).toMatchObject({
      existingItemId: 'invalid_option',
    });
    expect(errors({ mode: 'copy', label: 'Chico', mainLabel: 'chico', price: '1' })).toMatchObject({
      label: 'size_label_taken',
    });
    expect(
      errors({ mode: 'copy', label: 'x'.repeat(CATALOG_SIZE_LIMITS.label + 1), price: '1' }),
    ).toMatchObject({ label: 'too_long' });
    expect(errors({ mode: 'altro', label: 'Grande', price: '1' })).toMatchObject({
      mode: 'invalid_option',
    });
  });

  it('lo schema dei servizi rifiuta prezzi negativi e nomi vuoti (input non fidato)', () => {
    expect(
      catalogSizeInputSchema.safeParse({
        mode: 'copy',
        label: 'A',
        mainLabel: null,
        priceMinor: -1,
      }).success,
    ).toBe(false);
    expect(
      catalogSizeInputSchema.safeParse({ mode: 'copy', label: ' ', mainLabel: null, priceMinor: 1 })
        .success,
    ).toBe(false);
    expect(
      catalogSizeInputSchema.safeParse({
        mode: 'link',
        label: 'A',
        mainLabel: null,
        existingItemId: 'rotto',
      }).success,
    ).toBe(false);
  });

  it('«Cambia il nome»', () => {
    expect(catalogSizeLabelFormSchema.parse({ label: ' Extra grande ' })).toEqual({
      label: 'Extra grande',
    });
    expect(catalogSizeLabelFormSchema.safeParse({ label: '' }).success).toBe(false);
  });
});

describe('tamaños in vetrina', () => {
  const chico = option(1, 59_000, { sizeLabel: 'Chico' });
  const mediano = option(2, 89_000, { sizeLabel: 'Mediano' });
  const grande = option(3, 129_000, { sizeLabel: 'Grande' });

  it('in ordine di prezzo, poi di nome', () => {
    expect(orderSizeOptions([grande, chico, mediano]).map((row) => row.sizeLabel)).toEqual([
      'Chico',
      'Mediano',
      'Grande',
    ]);
    const twin = option(4, 89_000, { sizeLabel: 'Alto' });
    expect(orderSizeOptions([mediano, twin]).map((row) => row.sizeLabel)).toEqual([
      'Alto',
      'Mediano',
    ]);
  });

  it('di default il primo ordinabile per prezzo; quello chiesto se è del gruppo', () => {
    const chicoOut = { ...chico, availability: 'OUT_OF_STOCK' };
    expect(defaultSizeOption([grande, chicoOut, mediano])?.id).toBe(mediano.id);
    expect(defaultSizeOption([{ ...grande, availability: 'OUT_OF_STOCK' }, chicoOut])?.id).toBe(
      chico.id,
    );
    expect(defaultSizeOption([])).toBeNull();
    expect(pickSizeOption([chico, mediano, grande], grande.id)?.id).toBe(grande.id);
    // Anche esaurito: la pagina dice «Agotado».
    expect(pickSizeOption([chicoOut, mediano], chicoOut.id)?.id).toBe(chico.id);
    expect(pickSizeOption([chico, mediano], id(99))?.id).toBe(chico.id);
    expect(pickSizeOption([chico, mediano], [mediano.id])?.id).toBe(chico.id);
  });

  it('«Desde»: il più basso fra quelli non esauriti; esaurito solo se lo sono tutti', () => {
    expect(sizeGroupSummary([grande, chico, mediano])).toEqual({
      count: 3,
      fromMinor: 59_000,
      priceVaries: true,
      soldOut: false,
      availability: 'AVAILABLE',
      defaultId: chico.id,
    });
    const chicoOut = { ...chico, availability: 'OUT_OF_STOCK' };
    expect(sizeGroupSummary([chicoOut, mediano, grande])).toMatchObject({
      fromMinor: 89_000,
      soldOut: false,
      defaultId: mediano.id,
    });
    const allOut = [chicoOut, { ...mediano, availability: 'OUT_OF_STOCK' }];
    expect(sizeGroupSummary(allOut)).toMatchObject({
      fromMinor: 59_000,
      soldOut: true,
      availability: 'OUT_OF_STOCK',
    });
    // Un prezzo solo fra quelli ordinabili: la scheda mostra il prezzo e basta.
    expect(
      sizeGroupSummary([chicoOut, mediano, { ...grande, priceMinor: 89_000 }])?.priceVaries,
    ).toBe(false);
    expect(sizeGroupSummary([])).toBeNull();
  });
});

describe('descrizione della riga d’ordine', () => {
  it('nome da mostrare, varietà e colori scelti', () => {
    expect(catalogLineDescription({ displayName: 'Ramo Clásico · Mediano', variety: null })).toBe(
      'Ramo Clásico · Mediano',
    );
    expect(catalogLineDescription({ displayName: 'Rosa', variety: 'Freedom' })).toBe(
      'Rosa · Freedom',
    );
    expect(
      catalogLineDescription({
        displayName: 'Ramo Clásico · Mediano',
        variety: null,
        choicesText: 'Papel coreano (rosa), Listón (blanco)',
      }),
    ).toBe('Ramo Clásico · Mediano — Papel coreano (rosa), Listón (blanco)');
    expect(catalogLineDescription({ displayName: 'Ramo', variety: null, choicesText: '' })).toBe(
      'Ramo',
    );
  });
});
