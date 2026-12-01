import { describe, expect, it } from 'vitest';
import {
  DESIGNER_LIMITS,
  EMPTY_DESIGN,
  designFromOrderSnapshot,
  designOrderField,
  designSeenTotalField,
  designerBouquetName,
  designerItemAccess,
  designerItemProblem,
  designerLineDescription,
  designerStepOf,
  marketplaceOrderSchema,
  parseDesign,
  resolveDesignerColor,
  replacesDesignInProgress,
  serializeDesign,
  setDesignBouquets,
  setDesignLine,
  storeDesignerFormSchema,
} from '../src/index';

/**
 * «Disegna il tuo ramo» (marketplace M9-1): cosa si può offrire, il cookie del disegno, il colore di
 * carta e nastro, la descrizione della riga e il modulo d'ordine con il ramo disegnato.
 */

const ROSE = '11111111-1111-4111-8111-111111111111';
const EUCALYPTUS = '22222222-2222-4222-8222-222222222222';
const PAPER = '33333333-3333-4333-8333-333333333333';
const VASE = '44444444-4444-4444-8444-444444444444';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('cosa si può offrire', () => {
  const offered = {
    type: 'CUT_FLOWER',
    status: 'ACTIVE',
    sizeOfItemId: null,
    photoCount: 1,
  } as const;

  it('un componente del Diseñador attivo, non una misura, con almeno una foto', () => {
    expect(designerItemProblem(offered)).toBeNull();
    for (const type of ['FOLIAGE', 'PACKAGING', 'CONTAINER', 'ACCESSORY'] as const) {
      expect(designerItemProblem({ ...offered, type })).toBeNull();
    }
  });

  it('mai ramos, piante o servizi; mai archiviati, misure o senza foto', () => {
    for (const type of ['BOUQUET', 'PLANT', 'SERVICE'] as const) {
      expect(designerItemProblem({ ...offered, type })).toBe('designer_item_type');
    }
    expect(designerItemProblem({ ...offered, status: 'ARCHIVED' })).toBe('designer_item_archived');
    expect(designerItemProblem({ ...offered, sizeOfItemId: ROSE })).toBe('designer_item_size');
    expect(designerItemProblem({ ...offered, photoCount: 0 })).toBe('designer_item_no_photo');
  });

  it('i passi della pagina: un vaso sta con la carta', () => {
    expect(designerStepOf('CUT_FLOWER')).toBe('FLOWER');
    expect(designerStepOf('FOLIAGE')).toBe('FOLIAGE');
    expect(designerStepOf('PACKAGING')).toBe('PACKAGING');
    expect(designerStepOf('CONTAINER')).toBe('PACKAGING');
    expect(designerStepOf('ACCESSORY')).toBe('ACCESSORY');
    expect(designerStepOf('BOUQUET')).toBeNull();
  });
});

describe('il colore di carta, vaso e nastro', () => {
  it('con più colori quello scelto, se l’articolo lo ha; se no sceglie la fioreria', () => {
    expect(resolveDesignerColor('PACKAGING', ['pink', 'white'], 'pink')).toBe('pink');
    expect(resolveDesignerColor('PACKAGING', ['pink', 'white'], 'black')).toBeNull();
    expect(resolveDesignerColor('PACKAGING', ['pink', 'white'], null)).toBeNull();
    expect(resolveDesignerColor('ACCESSORY', ['white', 'gold'], 'gold')).toBe('gold');
  });

  it('con un colore solo vale quello; fiori e verde nessuno', () => {
    expect(resolveDesignerColor('PACKAGING', ['white'], null)).toBe('white');
    expect(resolveDesignerColor('PACKAGING', ['white'], 'pink')).toBe('white');
    expect(resolveDesignerColor('PACKAGING', [], 'pink')).toBeNull();
    expect(resolveDesignerColor('FLOWER', ['red'], 'red')).toBeNull();
    expect(resolveDesignerColor('FOLIAGE', ['green'], null)).toBeNull();
  });
});

describe('il cookie del disegno', () => {
  it('va e torna uguale, con i colori e i rami nel pedido', () => {
    const design = {
      bouquets: 2,
      lines: [
        { itemId: ROSE, quantity: 12, color: null },
        { itemId: PAPER, quantity: 1, color: 'pink' as const },
      ],
    };
    const raw = serializeDesign(design);
    expect(raw).toBe(`d1.2.${ROSE}~12.${PAPER}~1~pink`);
    expect(parseDesign(raw)).toEqual(design);
  });

  it('un disegno vuoto è una stringa vuota; un valore rovinato non è un errore', () => {
    expect(serializeDesign(EMPTY_DESIGN)).toBe('');
    expect(parseDesign(undefined)).toEqual(EMPTY_DESIGN);
    expect(parseDesign('v2.abc')).toEqual(EMPTY_DESIGN);
    expect(parseDesign('d1')).toEqual(EMPTY_DESIGN);
    expect(
      parseDesign(
        `d1.1.non-un-id~3.${ROSE}~0.${ROSE}~abc.${ROSE}~5~verdeacqua.${ROSE}~9.${EUCALYPTUS}~2`,
      ),
    ).toEqual({
      bouquets: 1,
      lines: [
        // Il colore sconosciuto vale «sceglie la fioreria»; il doppione si scarta.
        { itemId: ROSE, quantity: 5, color: null },
        { itemId: EUCALYPTUS, quantity: 2, color: null },
      ],
    });
  });

  it('le quantità si fermano a 300, le righe a 30, i rami a 10; senza righe niente pedido', () => {
    const many = Array.from({ length: 35 }, (_, index) => `${uuid(index + 1)}~1`).join('.');
    const parsed = parseDesign(`d1.99.${ROSE}~5000.${many}`);
    expect(parsed.bouquets).toBe(DESIGNER_LIMITS.bouquetsMax);
    expect(parsed.lines).toHaveLength(DESIGNER_LIMITS.lines);
    expect(parsed.lines[0]).toEqual({ itemId: ROSE, quantity: 300, color: null });
    expect(parseDesign('d1.3.')).toEqual(EMPTY_DESIGN);
  });
});

describe('cambiare il disegno', () => {
  const start = { bouquets: 1, lines: [{ itemId: ROSE, quantity: 6, color: null }] };

  it('aggiunge, cambia quantità e colore, toglie con 0', () => {
    const added = setDesignLine(start, { itemId: PAPER, quantity: 1, color: 'pink' });
    expect(added).toEqual({
      design: {
        bouquets: 1,
        lines: [
          { itemId: ROSE, quantity: 6, color: null },
          { itemId: PAPER, quantity: 1, color: 'pink' },
        ],
      },
      full: false,
    });
    const more = setDesignLine(added.design, { itemId: ROSE, quantity: 12 });
    expect(more.design.lines[0]).toEqual({ itemId: ROSE, quantity: 12, color: null });
    const recolored = setDesignLine(more.design, { itemId: PAPER, quantity: 1, color: 'white' });
    expect(recolored.design.lines[1]!.color).toBe('white');
    expect(setDesignLine(recolored.design, { itemId: PAPER, quantity: 0 }).design.lines).toEqual([
      { itemId: ROSE, quantity: 12, color: null },
    ]);
  });

  it('carta e vaso sono uno solo: scegliere il vaso toglie la carta', () => {
    const withPaper = setDesignLine(start, { itemId: PAPER, quantity: 1, color: 'pink' }).design;
    const withVase = setDesignLine(withPaper, {
      itemId: VASE,
      quantity: 1,
      replaces: [PAPER, VASE],
    }).design;
    expect(withVase.lines.map((line) => line.itemId)).toEqual([ROSE, VASE]);
  });

  it('con 30 righe un articolo nuovo non entra; senza righe il disegno esce dal pedido', () => {
    const full = {
      bouquets: 1,
      lines: Array.from({ length: 30 }, (_, index) => ({
        itemId: uuid(index + 1),
        quantity: 1,
        color: null,
      })),
    };
    expect(setDesignLine(full, { itemId: ROSE, quantity: 1 })).toEqual({
      design: full,
      full: true,
    });
    // Cambiare una riga che c'è già si può.
    expect(setDesignLine(full, { itemId: uuid(1), quantity: 2 }).full).toBe(false);
    expect(setDesignLine(start, { itemId: ROSE, quantity: 0 }).design).toEqual(EMPTY_DESIGN);
  });

  it('i rami nel pedido da 0 a 10', () => {
    expect(setDesignBouquets(start, 3).bouquets).toBe(3);
    expect(setDesignBouquets(start, 40).bouquets).toBe(10);
    expect(setDesignBouquets(start, -2).bouquets).toBe(0);
    expect(setDesignBouquets(EMPTY_DESIGN, 3)).toEqual(EMPTY_DESIGN);
  });
});

describe('«Pedir de nuevo» con il ramo disegnato', () => {
  it('sostituisce solo un ramo diverso che chi compra stava disegnando', () => {
    const old = { bouquets: 2, lines: [{ itemId: ROSE, quantity: 12, color: null }] };
    const other = { bouquets: 0, lines: [{ itemId: ROSE, quantity: 6, color: null }] };
    expect(replacesDesignInProgress(EMPTY_DESIGN, old)).toBe(false);
    // Lo stesso ramo, anche con un altro numero di rami nel pedido: niente da dire.
    expect(replacesDesignInProgress({ ...old, bouquets: 0 }, old)).toBe(false);
    expect(replacesDesignInProgress(other, old)).toBe(true);
  });

  const snapshot = {
    builder: { configurationId: uuid(9), origin: 'STOREFRONT' },
    components: [
      { catalogItemId: ROSE, quantity: 12, color: 'red', role: 'FLOWER' },
      { catalogItemId: EUCALYPTUS, quantity: 3, color: null, role: 'FOLIAGE' },
      { catalogItemId: PAPER, quantity: 1, color: 'pink', role: 'WRAP' },
    ],
  };

  it('dalla fotografia della riga torna il disegno, con i colori e i rami dell’ordine', () => {
    expect(designFromOrderSnapshot(snapshot, 2)).toEqual({
      bouquets: 2,
      lines: [
        { itemId: ROSE, quantity: 12, color: 'red' },
        { itemId: EUCALYPTUS, quantity: 3, color: null },
        { itemId: PAPER, quantity: 1, color: 'pink' },
      ],
    });
    // I rami stanno fra 1 e 10: il disegno torna nel pedido.
    expect(designFromOrderSnapshot(snapshot, 0)?.bouquets).toBe(1);
    expect(designFromOrderSnapshot(snapshot, 40)?.bouquets).toBe(10);
  });

  it('solo i rami disegnati da chi compra; le parti rovinate si scartano', () => {
    expect(designFromOrderSnapshot({ ...snapshot, builder: { origin: 'SHOP' } }, 1)).toBeNull();
    expect(designFromOrderSnapshot({ components: snapshot.components }, 1)).toBeNull();
    expect(designFromOrderSnapshot(null, 1)).toBeNull();
    expect(designFromOrderSnapshot([snapshot], 1)).toBeNull();
    const broken = {
      builder: { origin: 'STOREFRONT' },
      components: [
        { catalogItemId: 'non-un-id', quantity: 2 },
        { catalogItemId: ROSE, quantity: 0 },
        { catalogItemId: PAPER, quantity: 1, color: 'fucsia-strano' },
        null,
      ],
    };
    expect(designFromOrderSnapshot(broken, 1)).toEqual({
      bouquets: 1,
      lines: [{ itemId: PAPER, quantity: 1, color: null }],
    });
    expect(
      designFromOrderSnapshot({ builder: { origin: 'STOREFRONT' }, components: [] }, 1),
    ).toBeNull();
  });
});

describe('il modulo d’ordine con il ramo disegnato', () => {
  const valid = {
    lines: [],
    fulfillmentMode: 'PICKUP',
    scheduledDate: '2026-12-20',
    window: '',
    contactPhone: '4495550101',
  };

  it('il disegno arriva solo se è nel pedido; il totale visto è un intero', () => {
    expect(designOrderField.parse(`d1.2.${ROSE}~12`)).toEqual({
      bouquets: 2,
      lines: [{ itemId: ROSE, quantity: 12, color: null }],
    });
    expect(designOrderField.parse(`d1.0.${ROSE}~12`)).toBeNull();
    expect(designOrderField.parse('')).toBeNull();
    expect(designOrderField.parse(undefined)).toBeNull();
    expect(designSeenTotalField.parse('56000')).toBe(56_000);
    expect(designSeenTotalField.parse('56.5')).toBeNull();
    expect(designSeenTotalField.parse('-1')).toBeNull();
    expect(designSeenTotalField.parse(undefined)).toBeNull();
  });

  it('basta il ramo disegnato; senza prodotti e senza ramo no', () => {
    const designOnly = marketplaceOrderSchema('MX').safeParse({
      ...valid,
      design: `d1.1.${ROSE}~12`,
      designTotal: '56000',
      submitKey: '55555555-5555-4555-8555-555555555555',
    });
    expect(designOnly.success).toBe(true);
    expect(designOnly.data!.design!.lines).toHaveLength(1);
    expect(designOnly.data!.designTotal).toBe(56_000);
    expect(designOnly.data!.submitKey).toBe('55555555-5555-4555-8555-555555555555');

    const nothing = marketplaceOrderSchema('MX').safeParse({ ...valid, design: `d1.0.${ROSE}~12` });
    expect(nothing.success).toBe(false);
    expect(nothing.error!.issues.find((issue) => issue.path[0] === 'lines')!.message).toBe(
      'checkout_no_items',
    );
  });

  it('la chiave d’invio è facoltativa; una chiave strana no', () => {
    const base = { ...valid, lines: [{ itemId: ROSE, quantity: 1 }] };
    expect(marketplaceOrderSchema('MX').parse(base).submitKey).toBeNull();
    expect(marketplaceOrderSchema('MX').safeParse({ ...base, submitKey: 'abc' }).success).toBe(
      false,
    );
  });
});

describe('la riga dell’ordine e la scheda', () => {
  it('nome e descrizione nella lingua del mercato, con i colori', () => {
    expect(designerBouquetName('es-MX')).toBe('Ramo personalizado');
    expect(designerBouquetName('it-IT')).toBe('Bouquet personalizzato');
    expect(designerBouquetName('en-US')).toBe('Custom bouquet');
    expect(
      designerLineDescription(
        [
          { name: 'Rosa roja', quantity: 12, color: null },
          { name: 'Eucalipto', quantity: 3, color: null },
          { name: 'Papel coreano', quantity: 1, color: 'pink' },
        ],
        'es-MX',
      ),
    ).toBe('Ramo personalizado: 12 Rosa roja, 3 Eucalipto, 1 Papel coreano (rosa)');
  });

  it('una descrizione lunga si ferma a 160 caratteri con «…»', () => {
    const components = Array.from({ length: 12 }, (_, index) => ({
      name: `Flor muy larga número ${index + 1}`,
      quantity: 10,
      color: null,
    }));
    const text = designerLineDescription(components, 'es-MX');
    expect(text).toHaveLength(DESIGNER_LIMITS.description);
    expect(text.endsWith('…')).toBe(true);
  });

  it('la scheda «Disegna il tuo ramo»: accesa o spenta', () => {
    expect(storeDesignerFormSchema.parse({ enabled: 'on' })).toEqual({ enabled: true });
    expect(storeDesignerFormSchema.parse({})).toEqual({ enabled: false });
  });
});

describe('«Disegna il tuo ramo» nel catalogo secondo il livello (ADR-102)', () => {
  const access = (
    bouquetBuilder: boolean,
    storefrontDesigner: boolean,
    isDesignerOnline: boolean,
  ) => designerItemAccess({ bouquetBuilder, storefrontDesigner, isDesignerOnline });

  it('con il Premium (o tutto incluso) si offre e si toglie', () => {
    expect(access(true, true, false)).toBe('manage');
    expect(access(true, true, true)).toBe('manage');
  });

  it('nel Profesional un articolo già offerto si può solo togliere, gli altri niente', () => {
    expect(access(true, false, true)).toBe('withdrawOnly');
    expect(access(true, false, false)).toBe('none');
  });

  it('senza il Designer nel livello non c’è niente da mostrare', () => {
    expect(access(false, false, true)).toBe('none');
    expect(access(false, true, true)).toBe('none');
  });
});
