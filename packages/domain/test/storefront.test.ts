import { describe, expect, it } from 'vitest';
import {
  MARKETPLACE_ORDER_LIMITS,
  STORE_LIMITS,
  addDays,
  addToCart,
  mergeIntoCart,
  dayOfWeek,
  deliveryFeeSummary,
  directoryFee,
  firstOrderableDate,
  isCatalogOccasion,
  normalizeOccasions,
  occasionFromSlug,
  OCCASION_SLUGS,
  CATALOG_OCCASIONS,
  storefrontFiltered,
  marketplaceDateProblem,
  movePhotoId,
  parseCart,
  parseStorefrontQuery,
  planStorefront,
  serializeCart,
  setCartLine,
  storePoliciesSchema,
  storefrontCategoryOf,
  type CalendarDate,
  type StorefrontRow,
} from '../src/index';

/** Vetrina della fioreria (blocco M1, ADR-087). */

const uuid = (n: number) => `0192f5c1-6b2f-7000-8000-${String(n).padStart(12, '0')}`;

function row(n: number, overrides: Partial<StorefrontRow> = {}): StorefrontRow {
  return {
    id: uuid(n),
    type: 'BOUQUET',
    name: `Ramo ${String(n).padStart(3, '0')}`,
    priceMinor: 10_000 + n,
    availability: 'AVAILABLE',
    featuredAt: null,
    ...overrides,
  };
}

const query = (raw: Record<string, unknown> = {}) => parseStorefrontQuery(raw);

describe("parametri dell'indirizzo", () => {
  it('predefiniti e valori sbagliati non sono errori', () => {
    expect(query()).toEqual({
      categoria: undefined,
      q: undefined,
      orden: 'recomendados',
      pagina: 1,
    });
    expect(query({ categoria: 'zapatos', orden: 'barato', pagina: '-3', q: '   ' })).toEqual({
      categoria: undefined,
      q: undefined,
      orden: 'recomendados',
      pagina: 1,
    });
    expect(parseStorefrontQuery(null)).toMatchObject({ pagina: 1 });
  });

  it('valori ripetuti: vale il primo; la ricerca si taglia a 60 caratteri', () => {
    const parsed = query({
      categoria: ['plantas', 'ramos'],
      orden: 'precio-desc',
      pagina: '3',
      q: `  ${'a'.repeat(80)}  `,
    });
    expect(parsed).toMatchObject({ categoria: 'plantas', orden: 'precio-desc', pagina: 3 });
    expect(parsed.q).toHaveLength(60);
  });

  it('le schede corrispondono ai tipi online', () => {
    expect(storefrontCategoryOf('BOUQUET')).toBe('ramos');
    expect(storefrontCategoryOf('PLANT')).toBe('plantas');
    // I floreros (M2-2) stanno con gli accessori.
    expect(storefrontCategoryOf('ACCESSORY')).toBe('accesorios');
    expect(storefrontCategoryOf('CONTAINER')).toBe('accesorios');
    expect(storefrontCategoryOf('FOLIAGE')).toBeNull();
  });
});

describe('vetrina', () => {
  it('schede con i conteggi, ricerca senza accenti e per scheda', () => {
    const rows = [
      row(1, { name: 'Orquídea blanca', type: 'PLANT' }),
      row(2, { name: 'Ramo de rosas' }),
      row(3, { name: 'Globo', type: 'ACCESSORY' }),
    ];
    const all = planStorefront(rows, query());
    expect(all.categories).toEqual([
      { category: 'ramos', count: 1 },
      { category: 'plantas', count: 1 },
      { category: 'accesorios', count: 1 },
    ]);
    expect(planStorefront(rows, query({ q: 'orquidea' })).itemIds).toEqual([uuid(1)]);
    expect(planStorefront(rows, query({ q: 'ROSAS' })).itemIds).toEqual([uuid(2)]);
    expect(planStorefront(rows, query({ categoria: 'accesorios' })).itemIds).toEqual([uuid(3)]);
    // Un florero conta nella scheda «Accesorios» e si trova lì.
    const withVase = [...rows, row(4, { name: 'Florero de vidrio', type: 'CONTAINER' })];
    expect(planStorefront(withVase, query()).categories).toContainEqual({
      category: 'accesorios',
      count: 2,
    });
    expect(planStorefront(withVase, query({ categoria: 'accesorios' })).itemIds).toEqual([
      uuid(4),
      uuid(3),
    ]);
    const none = planStorefront(rows, query({ q: 'tulipán' }));
    expect(none).toMatchObject({ total: 0, page: 1, pageCount: 1, itemIds: [] });
  });

  it('ordini: gli esauriti sempre in fondo', () => {
    const rows = [
      row(1, { name: 'Cesta', priceMinor: 300 }),
      row(2, { name: 'Alba', priceMinor: 100, availability: 'OUT_OF_STOCK' }),
      row(3, { name: 'Bella', priceMinor: 200 }),
    ];
    expect(planStorefront(rows, query({ orden: 'nombre' })).itemIds).toEqual([
      uuid(3),
      uuid(1),
      uuid(2),
    ]);
    expect(planStorefront(rows, query({ orden: 'precio-asc' })).itemIds).toEqual([
      uuid(3),
      uuid(1),
      uuid(2),
    ]);
    expect(planStorefront(rows, query({ orden: 'precio-desc' })).itemIds).toEqual([
      uuid(1),
      uuid(3),
      uuid(2),
    ]);
  });

  it('pagine da 24; una pagina troppo alta mostra l’ultima', () => {
    const rows = Array.from({ length: 50 }, (_, index) => row(index + 1));
    const second = planStorefront(rows, query({ pagina: '2' }));
    expect(second).toMatchObject({ total: 50, page: 2, pageCount: 3 });
    expect(second.itemIds[0]).toBe(uuid(25));
    expect(planStorefront(rows, query({ pagina: '9' }))).toMatchObject({ page: 3 });
    expect(planStorefront(rows, query({ pagina: '9' })).itemIds).toEqual([uuid(49), uuid(50)]);
  });

  it('«Destacados»: al massimo 8, mai esauriti, nell’ordine di scelta e non ripetuti', () => {
    const chosen = (minutes: number) => new Date(Date.UTC(2026, 10, 25, 10, minutes));
    const rows = [
      ...Array.from({ length: 10 }, (_, index) =>
        row(index + 1, { featuredAt: chosen(10 - index) }),
      ),
      row(11, { featuredAt: chosen(0), availability: 'OUT_OF_STOCK' }),
      row(12),
    ];
    const home = planStorefront(rows, query());
    expect(home.featuredIds).toHaveLength(STORE_LIMITS.featured);
    // Scelto per primo = minuti più bassi = l'ultimo dell'elenco.
    expect(home.featuredIds[0]).toBe(uuid(10));
    expect(home.featuredIds).not.toContain(uuid(11));
    expect(home.itemIds.some((id) => home.featuredIds.includes(id))).toBe(false);
    // I due in evidenza rimasti fuori dalla riga vengono prima degli altri; l'esaurito in fondo.
    expect(home.itemIds).toEqual([uuid(2), uuid(1), uuid(12), uuid(11)]);
    expect(home.total).toBe(12);

    // Con un filtro o un altro ordine niente riga: chi è in evidenza sta nella griglia.
    const filtered = planStorefront(rows, query({ categoria: 'ramos' }));
    expect(filtered.featuredIds).toEqual([]);
    expect(filtered.itemIds[0]).toBe(uuid(10));
    expect(planStorefront(rows, query({ orden: 'nombre' })).featuredIds).toEqual([]);
  });
});

describe('primo giorno ordinabile', () => {
  const monday: CalendarDate = { year: 2026, month: 11, day: 23 };

  it('oggi più l’anticipo, saltando i giorni chiusi', () => {
    expect(firstOrderableDate(monday, { minLeadDays: 1, closedWeekdays: [] })).toEqual({
      year: 2026,
      month: 11,
      day: 24,
    });
    // Martedì e mercoledì chiusi: giovedì.
    expect(firstOrderableDate(monday, { minLeadDays: 1, closedWeekdays: [2, 3] })).toEqual({
      year: 2026,
      month: 11,
      day: 26,
    });
    expect(firstOrderableDate(monday, { minLeadDays: 0, closedWeekdays: [] })).toEqual(monday);
  });

  it('tutti i giorni chiusi: nessun giorno', () => {
    expect(
      firstOrderableDate(monday, { minLeadDays: 0, closedWeekdays: [0, 1, 2, 3, 4, 5, 6] }),
    ).toBeNull();
  });

  it('il giorno trovato è sempre accettato dal modulo d’ordine', () => {
    for (let lead = 0; lead <= 14; lead += 1) {
      for (let mask = 0; mask < 127; mask += 7) {
        const closedWeekdays = [0, 1, 2, 3, 4, 5, 6].filter((day) => mask & (1 << day));
        for (let shift = 0; shift < 7; shift += 1) {
          const today = addDays(monday, shift);
          const date = firstOrderableDate(today, { minLeadDays: lead, closedWeekdays });
          expect(date).not.toBeNull();
          expect(marketplaceDateProblem(date!, { today, minLeadDays: lead, closedWeekdays })).toBe(
            null,
          );
          // E il giorno prima no (o è prima dell'anticipo, o è chiuso).
          const before = addDays(date!, -1);
          const beforeProblem = marketplaceDateProblem(before, {
            today,
            minLeadDays: lead,
            closedWeekdays,
          });
          expect(beforeProblem !== null || closedWeekdays.includes(dayOfWeek(before))).toBe(true);
        }
      }
    }
  });
});

describe('costo di consegna in una riga', () => {
  it('fisso, da-a con le fasce, o da confermare; mai «gratis»', () => {
    expect(deliveryFeeSummary({ defaultFeeMinor: 8000, tierFeesMinor: [] })).toEqual({
      kind: 'fixed',
      feeMinor: 8000,
    });
    expect(deliveryFeeSummary({ defaultFeeMinor: 0, tierFeesMinor: [] })).toEqual({
      kind: 'to_confirm',
    });
    expect(deliveryFeeSummary({ defaultFeeMinor: 0, tierFeesMinor: [6000, 9000, 12000] })).toEqual({
      kind: 'range',
      minMinor: 6000,
      maxMinor: 12000,
    });
    expect(deliveryFeeSummary({ defaultFeeMinor: 0, tierFeesMinor: [7000, 7000] })).toEqual({
      kind: 'fixed',
      feeMinor: 7000,
    });
    expect(deliveryFeeSummary({ defaultFeeMinor: 5000, tierFeesMinor: [0, 0] })).toEqual({
      kind: 'to_confirm',
    });
    expect(deliveryFeeSummary({ defaultFeeMinor: 0, tierFeesMinor: [0, 9000] })).toEqual({
      kind: 'range',
      minMinor: 0,
      maxMinor: 9000,
    });
  });
});

describe('carrello', () => {
  it('il cookie rovinato non è un errore: si tiene quello che vale', () => {
    expect(parseCart(undefined)).toEqual([]);
    // Una versione che non conosciamo (`v2` è quella dei colori, M2-1).
    expect(parseCart('v3.' + uuid(1) + '~1')).toEqual([]);
    expect(
      parseCart(
        [
          'v1',
          `${uuid(1)}~2`,
          'rotto',
          `${uuid(1)}~5`,
          `${uuid(2)}~0`,
          `${uuid(3)}~999`,
          `x~1`,
        ].join('.'),
      ),
    ).toEqual([
      { itemId: uuid(1), quantity: 2 },
      { itemId: uuid(3), quantity: MARKETPLACE_ORDER_LIMITS.quantityMax },
    ]);
    const many = ['v1', ...Array.from({ length: 25 }, (_, index) => `${uuid(index + 1)}~1`)].join(
      '.',
    );
    expect(parseCart(many)).toHaveLength(MARKETPLACE_ORDER_LIMITS.lines);
  });

  it('andata e ritorno; carrello vuoto = cookie vuoto', () => {
    const lines = [
      { itemId: uuid(1), quantity: 2 },
      { itemId: uuid(2), quantity: 1 },
    ];
    expect(parseCart(serializeCart(lines))).toEqual(lines);
    expect(serializeCart([])).toBe('');
  });

  it('aggiungere, cambiare, togliere; il 21° prodotto non entra', () => {
    let lines = addToCart([], uuid(1)).lines;
    lines = addToCart(lines, uuid(1), 2).lines;
    expect(lines).toEqual([{ itemId: uuid(1), quantity: 3 }]);
    expect(setCartLine(lines, uuid(1), 80).lines).toEqual([{ itemId: uuid(1), quantity: 50 }]);
    expect(setCartLine(lines, uuid(1), 0).lines).toEqual([]);
    const full = Array.from({ length: 20 }, (_, index) => ({
      itemId: uuid(index + 1),
      quantity: 1,
    }));
    const added = addToCart(full, uuid(99));
    expect(added.full).toBe(true);
    expect(added.lines).toHaveLength(20);
    // Uno già dentro si può sempre cambiare.
    expect(addToCart(full, uuid(1)).full).toBe(false);
  });

  it('«Pedir de nuevo»: somma alle quantità che ci sono, con i limiti; conta quelli fuori', () => {
    const merged = mergeIntoCart(
      [{ itemId: uuid(1), quantity: 2 }],
      [
        { itemId: uuid(1), quantity: 49 },
        { itemId: uuid(2), quantity: 3 },
        { itemId: 'rotto', quantity: 1 },
        { itemId: uuid(3), quantity: 0 },
      ],
    );
    expect(merged).toEqual({
      lines: [
        { itemId: uuid(1), quantity: MARKETPLACE_ORDER_LIMITS.quantityMax },
        { itemId: uuid(2), quantity: 3 },
      ],
      skipped: 0,
    });
    const full = Array.from({ length: 20 }, (_, index) => ({
      itemId: uuid(index + 1),
      quantity: 1,
    }));
    const overflow = mergeIntoCart(full, [
      { itemId: uuid(1), quantity: 1 },
      { itemId: uuid(98), quantity: 1 },
      { itemId: uuid(99), quantity: 2 },
    ]);
    expect(overflow.skipped).toBe(2);
    expect(overflow.lines).toHaveLength(20);
    expect(overflow.lines[0]).toEqual({ itemId: uuid(1), quantity: 2 });
  });
});

describe('carrello con i colori scelti (M2-1)', () => {
  const tag = (n: number) => String(n).padStart(8, '0').replace(/0/g, 'a');
  const pink = { tag: tag(1), color: 'pink' as const };
  const white = { tag: tag(2), color: 'white' as const };

  it('legge `v2` con i colori e il vecchio `v1`; i pezzi con lettere sconosciute si saltano', () => {
    expect(
      parseCart(`v2.${uuid(1)}~2~c${pink.tag}pink_${white.tag}white.${uuid(2)}~1~zfuturo`),
    ).toEqual([
      { itemId: uuid(1), quantity: 2, choices: [pink, white] },
      { itemId: uuid(2), quantity: 1 },
    ]);
    expect(parseCart(`v1.${uuid(1)}~2`)).toEqual([{ itemId: uuid(1), quantity: 2 }]);
    // In `v1` i pezzi dopo la quantità non esistevano: non si leggono come colori.
    expect(parseCart(`v1.${uuid(1)}~2~c${pink.tag}pink`)).toEqual([
      { itemId: uuid(1), quantity: 2 },
    ]);
  });

  it('colori rovinati: si tiene quello che vale, senza errori', () => {
    expect(
      parseCart(
        `v2.${uuid(1)}~1~c${pink.tag}pink_${pink.tag}red_zzzzzzzzpink_${white.tag}viola_${tag(3)}gold_${tag(4)}blue_${tag(5)}green`,
      ),
    ).toEqual([
      {
        itemId: uuid(1),
        quantity: 1,
        // Tag ripetuto (vale il primo), tag non esadecimale e colore sconosciuto scartati; al massimo 3.
        choices: [pink, { tag: tag(3), color: 'gold' }, { tag: tag(4), color: 'blue' }],
      },
    ]);
    expect(parseCart(`v2.${uuid(1)}~1~c`)).toEqual([{ itemId: uuid(1), quantity: 1 }]);
  });

  it('scrive `v1` senza colori e `v2` con i colori; andata e ritorno', () => {
    expect(serializeCart([{ itemId: uuid(1), quantity: 2 }])).toBe(`v1.${uuid(1)}~2`);
    const lines = [
      { itemId: uuid(1), quantity: 2, choices: [pink, white] },
      { itemId: uuid(2), quantity: 1 },
    ];
    const value = serializeCart(lines);
    expect(value).toBe(`v2.${uuid(1)}~2~c${pink.tag}pink_${white.tag}white.${uuid(2)}~1`);
    // Solo caratteri che il cookie non trasforma.
    expect(encodeURIComponent(value)).toBe(value);
    expect(parseCart(value)).toEqual(lines);
    // Una scelta non valida non entra nel cookie (non può rompere righe e pezzi).
    expect(
      serializeCart([
        {
          itemId: uuid(1),
          quantity: 1,
          choices: [{ tag: 'aaaa.bbb', color: 'pink' }] as unknown as (typeof lines)[0]['choices'],
        },
      ]),
    ).toBe(`v1.${uuid(1)}~1`);
  });

  it("i colori nuovi sostituiscono; senza colori restano quelli che c'erano", () => {
    const start = setCartLine([], uuid(1), 1, { choices: [pink] }).lines;
    expect(start).toEqual([{ itemId: uuid(1), quantity: 1, choices: [pink] }]);
    // «Agregar» dalla griglia: uno in più, i colori restano.
    expect(addToCart(start, uuid(1)).lines).toEqual([
      { itemId: uuid(1), quantity: 2, choices: [pink] },
    ]);
    // La scatola del prodotto: quantità e colori nuovi, non si somma.
    expect(setCartLine(start, uuid(1), 3, { choices: [white] }).lines).toEqual([
      { itemId: uuid(1), quantity: 3, choices: [white] },
    ]);
    // «Que elija la florería»: un elenco vuoto toglie i colori.
    expect(setCartLine(start, uuid(1), 1, { choices: [] }).lines).toEqual([
      { itemId: uuid(1), quantity: 1 },
    ]);
  });

  it('«Pedir de nuevo» rimette i colori di allora; senza colori tiene quelli del carrello', () => {
    const merged = mergeIntoCart(
      [
        { itemId: uuid(1), quantity: 1, choices: [pink] },
        { itemId: uuid(2), quantity: 1, choices: [pink] },
      ],
      [
        { itemId: uuid(1), quantity: 1, choices: [white] },
        { itemId: uuid(2), quantity: 1, choices: [] },
        { itemId: uuid(3), quantity: 2, choices: [white] },
      ],
    );
    expect(merged.lines).toEqual([
      { itemId: uuid(1), quantity: 2, choices: [white] },
      { itemId: uuid(2), quantity: 2, choices: [pink] },
      { itemId: uuid(3), quantity: 2, choices: [white] },
    ]);
  });

  it('la confezione (M2-2): `~a` con il colore della carta o vuoto, andata e ritorno', () => {
    const lines = [
      { itemId: uuid(1), quantity: 12, arrange: { color: 'pink' as const } },
      { itemId: uuid(2), quantity: 1, arrange: { color: null } },
      { itemId: uuid(3), quantity: 1, choices: [pink], arrange: { color: 'white' as const } },
      { itemId: uuid(4), quantity: 2 },
    ];
    const value = serializeCart(lines);
    expect(value).toBe(
      `v2.${uuid(1)}~12~apink.${uuid(2)}~1~a.${uuid(3)}~1~c${pink.tag}pink~awhite.${uuid(4)}~2`,
    );
    expect(encodeURIComponent(value)).toBe(value);
    expect(parseCart(value)).toEqual(lines);
    // Un colore sconosciuto vale «sceglie la fioreria»; in `v1` la lettera non si legge.
    expect(parseCart(`v2.${uuid(1)}~3~aviola`)).toEqual([
      { itemId: uuid(1), quantity: 3, arrange: { color: null } },
    ]);
    expect(parseCart(`v1.${uuid(1)}~3~apink`)).toEqual([{ itemId: uuid(1), quantity: 3 }]);
  });

  it("la confezione si mette, si toglie con null e senza indicazione resta com'era", () => {
    const start = setCartLine([], uuid(1), 5, { arrange: { color: 'pink' } }).lines;
    expect(start).toEqual([{ itemId: uuid(1), quantity: 5, arrange: { color: 'pink' } }]);
    expect(addToCart(start, uuid(1)).lines).toEqual([
      { itemId: uuid(1), quantity: 6, arrange: { color: 'pink' } },
    ]);
    expect(setCartLine(start, uuid(1), 5, { choices: [white] }).lines).toEqual([
      { itemId: uuid(1), quantity: 5, choices: [white], arrange: { color: 'pink' } },
    ]);
    expect(setCartLine(start, uuid(1), 5, { arrange: null }).lines).toEqual([
      { itemId: uuid(1), quantity: 5 },
    ]);
    // «Pedir de nuevo» rimette la confezione di allora; senza, il carrello tiene la sua.
    const merged = mergeIntoCart(start, [
      { itemId: uuid(1), quantity: 1, arrange: { color: null } },
      { itemId: uuid(2), quantity: 3, arrange: { color: 'white' } },
      { itemId: uuid(3), quantity: 1 },
    ]);
    expect(merged.lines).toEqual([
      { itemId: uuid(1), quantity: 6, arrange: { color: null } },
      { itemId: uuid(2), quantity: 3, arrange: { color: 'white' } },
      { itemId: uuid(3), quantity: 1 },
    ]);
    const kept = mergeIntoCart(start, [{ itemId: uuid(1), quantity: 1 }]);
    expect(kept.lines).toEqual([{ itemId: uuid(1), quantity: 6, arrange: { color: 'pink' } }]);
  });

  it('il caso peggiore sta in un cookie: 20 righe con 3 colori lunghi', () => {
    const worst = Array.from({ length: MARKETPLACE_ORDER_LIMITS.lines }, (_, index) => ({
      itemId: uuid(index + 1),
      quantity: MARKETPLACE_ORDER_LIMITS.quantityMax,
      choices: [
        { tag: tag(1), color: 'transparent' as const },
        { tag: tag(2), color: 'multicolor' as const },
        { tag: tag(3), color: 'burgundy' as const },
      ],
    }));
    const value = serializeCart(worst);
    expect(value.length).toBeLessThan(2_200);
    expect(parseCart(value)).toEqual(worst);
  });
});

describe('ordine delle foto', () => {
  const order = ['a', 'b', 'c'];

  it('copertina, prima e dopo; ai bordi resta com’è', () => {
    expect(movePhotoId(order, 'c', 'first')).toEqual(['c', 'a', 'b']);
    expect(movePhotoId(order, 'b', 'earlier')).toEqual(['b', 'a', 'c']);
    expect(movePhotoId(order, 'b', 'later')).toEqual(['a', 'c', 'b']);
    expect(movePhotoId(order, 'a', 'earlier')).toEqual(order);
    expect(movePhotoId(order, 'c', 'later')).toEqual(order);
    expect(movePhotoId(order, 'z', 'first')).toBeNull();
  });
});

describe('politiche della fioreria', () => {
  it('facoltative, fino a 1000 caratteri', () => {
    expect(
      storePoliciesSchema.parse({
        policyChanges: '  ',
        policyCancellations: 'Hasta 24 horas antes.',
        policySubstitutions: '',
      }),
    ).toEqual({
      policyChanges: null,
      policyCancellations: 'Hasta 24 horas antes.',
      policySubstitutions: null,
    });
    expect(
      storePoliciesSchema.safeParse({ policyChanges: 'x'.repeat(STORE_LIMITS.policy + 1) }).success,
    ).toBe(false);
  });
});

/** Occasioni (M1-2, ADR-087): valori, indirizzi in spagnolo, filtro e chip della vetrina. */
describe('occasioni', () => {
  it('nove occasioni con un indirizzo in spagnolo senza accenti, una per una', () => {
    expect(CATALOG_OCCASIONS).toHaveLength(9);
    const slugs = CATALOG_OCCASIONS.map((occasion) => OCCASION_SLUGS[occasion]);
    expect(new Set(slugs).size).toBe(9);
    expect(slugs.every((slug) => /^[a-z]+(?:-[a-z]+)*$/.test(slug))).toBe(true);
    expect(occasionFromSlug('cumpleanos')).toBe('BIRTHDAY');
    expect(occasionFromSlug('dia-de-las-madres')).toBe('MOTHERS_DAY');
    expect(occasionFromSlug('BIRTHDAY')).toBeNull();
    expect(occasionFromSlug(undefined)).toBeNull();
    expect(isCatalogOccasion('LOVE')).toBe(true);
    expect(isCatalogOccasion('love')).toBe(false);
  });

  it('senza doppioni né valori sconosciuti, nell’ordine fisso', () => {
    expect(normalizeOccasions(['LOVE', 'BIRTHDAY', 'LOVE', 'NOPE'])).toEqual(['BIRTHDAY', 'LOVE']);
  });

  it('la vetrina filtra per occasione e mostra solo i chip con prodotti', () => {
    const rows = [
      row(1, { occasions: ['BIRTHDAY', 'LOVE'] }),
      row(2, { occasions: ['BIRTHDAY'] }),
      row(3, { type: 'PLANT', occasions: ['GET_WELL'] }),
      row(4),
    ];
    const all = planStorefront(rows, query());
    expect(all.occasions).toEqual([
      { occasion: 'BIRTHDAY', count: 2 },
      { occasion: 'LOVE', count: 1 },
      { occasion: 'GET_WELL', count: 1 },
    ]);
    const birthday = planStorefront(rows, query({ ocasion: 'cumpleanos' }));
    expect(birthday.itemIds).toEqual([uuid(1), uuid(2)]);
    expect(birthday.total).toBe(2);
    // I chip restano quelli di tutta la vetrina; il filtro si somma alla scheda.
    expect(birthday.occasions).toEqual(all.occasions);
    expect(planStorefront(rows, query({ ocasion: 'cumpleanos', categoria: 'plantas' })).total).toBe(
      0,
    );
    expect(storefrontFiltered(query({ ocasion: 'cumpleanos' }))).toBe(true);
    // Un valore sconosciuto si ignora.
    expect(query({ ocasion: 'boda' }).ocasion).toBeUndefined();
  });
});

describe('costo nella scheda della ricerca (M1-2)', () => {
  const tiers = [
    { maxMeters: 3000, feeMinor: 5000 },
    { maxMeters: 8000, feeMinor: 9000 },
  ];

  it('con la distanza: la fascia che ci arriva; oltre: il riassunto', () => {
    expect(directoryFee({ tiers, defaultFeeMinor: 0, distanceKm: 2.4 })).toEqual({
      summary: { kind: 'fixed', feeMinor: 5000 },
      exact: true,
    });
    expect(directoryFee({ tiers, defaultFeeMinor: 0, distanceKm: 12 })).toEqual({
      summary: { kind: 'range', minMinor: 5000, maxMinor: 9000 },
      exact: false,
    });
  });

  it('senza distanza o senza fasce il riassunto; mai «gratis» per un costo a 0', () => {
    expect(directoryFee({ tiers, defaultFeeMinor: 0, distanceKm: null }).exact).toBe(false);
    expect(directoryFee({ tiers: [], defaultFeeMinor: 0, distanceKm: 1 })).toEqual({
      summary: { kind: 'to_confirm' },
      exact: false,
    });
    expect(
      directoryFee({
        tiers: [{ maxMeters: 5000, feeMinor: 0 }],
        defaultFeeMinor: 0,
        distanceKm: 1,
      }),
    ).toEqual({ summary: { kind: 'to_confirm' }, exact: true });
  });
});
