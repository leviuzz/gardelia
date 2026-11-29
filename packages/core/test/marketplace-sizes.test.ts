import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  colorChoiceTag,
  dayOfWeek,
  parseCsv,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  MemoryMailer,
  addCatalogItemToOrder,
  addCatalogSize,
  addDeliveryWindow,
  addRecipeLine,
  buyerReorderLines,
  cancelMarketplaceOrder,
  createCatalogItem,
  exportTenantData,
  getCheckoutForm,
  getOrder,
  getPublicStoreItem,
  getPublicStorefront,
  getRecipe,
  placeMarketplaceOrder,
  setCatalogItemArchived,
  setCatalogItemAvailability,
  setCatalogItemOnline,
  setOnlineStorePublished,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateRecipeLineOptions,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Tamaños e colori in vetrina e nell'ordine online (marketplace M2-1, ADR-091): il gruppo una
 * volta sola al prezzo «desde», la pagina con il tamaño scelto, i colori validati sul server, la
 * riga con tamaño e colori, «Pedir de nuevo» con i colori di allora; isolamento fra fiorerie.
 */

const db = getDb();
const mailer = new MemoryMailer();
const deps: OrderMailDeps = {
  mailer,
  appUrl: 'http://localhost:3000',
  secret: 'segreto-di-prova-per-i-link-pubblici-0123456789',
  links: {
    order: (slug, id) => `http://localhost:3000/app/${slug}/orders/${id}`,
    account: 'http://localhost:3000/cuenta',
    search: 'http://localhost:3000/',
  },
};

let shop: TestShop;
let other: TestShop;
let main: CatalogItemDto;
let rose: CatalogItemDto;
let paper: CatalogItemDto;
let ribbon: CatalogItemDto;
let mediumId: string;
let largeId: string;
let foreignSizeId: string;
let ana: BuyerContext;

function openDay(): CalendarDate {
  let day = addDays(todayInTimeZone('America/Mexico_City'), 1);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return day;
}

function pickupForm(fields: Record<string, string>) {
  return {
    ...fields,
    fulfillmentMode: 'PICKUP',
    scheduledDate: toIsoDate(openDay()),
    window: '',
    contactPhone: '449 555 0101',
  };
}

async function openStore(target: TestShop, name: string) {
  await updateTenantProfile(target.owner, {
    displayName: name,
    contactEmail: `contacto-${target.tenant.slug}@example.com`,
    contactPhone: '449 555 0100',
    timezone: 'America/Mexico_City',
  });
  await updateDeliverySettings(target.owner, { closedWeekdays: ['0'], defaultFee: '80' });
  await addDeliveryWindow(target.owner, { start: '09:00', end: '12:00' });
  await updateOnlineStore(target.owner, {
    description: '',
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 012 180 0000 0000 0000',
  });
  await updateOnlineOrderSettings(target.owner, { ordersEnabled: 'on', minLeadDays: '1' });
}

const bouquet = (name: string, overrides: Record<string, unknown> = {}) =>
  itemInput({
    type: 'BOUQUET',
    name,
    saleUnit: 'PIECE',
    variety: null,
    colors: ['pink'],
    priceMinor: 59_000,
    isOnline: true,
    ...overrides,
  });

beforeAll(async () => {
  shop = await createTestShop('Florería Tamaños');
  other = await createTestShop('Florería Tamaños Ajena');
  await openStore(shop, 'Florería Tamaños');
  await openStore(other, 'Florería Tamaños Ajena');

  paper = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'PACKAGING',
      name: 'Papel coreano',
      saleUnit: 'PIECE',
      variety: null,
      colors: ['pink', 'white'],
    }),
  );
  ribbon = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'ACCESSORY',
      name: 'Listón',
      saleUnit: 'PIECE',
      variety: null,
      colors: ['white', 'gold'],
    }),
  );
  const sponge = await createCatalogItem(
    shop.owner,
    itemInput({ type: 'PACKAGING', name: 'Espuma', saleUnit: 'PIECE', variety: null, colors: [] }),
  );
  main = await createCatalogItem(shop.owner, bouquet('Ramo Clásico'));
  for (const ingredient of [paper, ribbon, sponge]) {
    await addRecipeLine(shop.owner, main.id, { ingredientItemId: ingredient.id, quantity: 1 });
  }
  const lines = (await getRecipe(shop.owner, main.id)).lines;
  for (const line of lines) {
    const isSponge = line.ingredient.id === sponge.id;
    await updateRecipeLineOptions(shop.owner, main.id, line.id, {
      customerPicksColor: !isSponge,
      showOnline: !isSponge,
    });
  }
  ({ sizeId: mediumId } = await addCatalogSize(shop.owner, main.id, {
    mode: 'copy',
    label: 'Mediano',
    mainLabel: 'Chico',
    priceMinor: 89_000,
  }));
  ({ sizeId: largeId } = await addCatalogSize(shop.owner, main.id, {
    mode: 'copy',
    label: 'Grande',
    mainLabel: null,
    priceMinor: 129_000,
  }));
  rose = await createCatalogItem(
    shop.owner,
    itemInput({ name: 'Rosa roja', priceMinor: 3500, isOnline: true }),
  );

  const foreignMain = await createCatalogItem(other.owner, bouquet('Ramo ajeno'));
  ({ sizeId: foreignSizeId } = await addCatalogSize(other.owner, foreignMain.id, {
    mode: 'copy',
    label: 'Grande',
    mainLabel: 'Chico',
    priceMinor: 100,
  }));
  // Si pubblica con almeno un prodotto online.
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
  const user = await createTestUser(db, { name: 'Ana Tamaños' });
  ana = { userId: user.id, country: 'MX' };
});

afterAll(async () => {
  await disconnectDb();
});

describe('il gruppo in vetrina', () => {
  it('una scheda sola al prezzo «desde», i tamaños non compaiono da soli', async () => {
    const page = await getPublicStorefront(shop.tenant.slug, {});
    const ids = page!.items.map((item) => item.id);
    expect(ids).toContain(main.id);
    expect(ids).not.toContain(mediumId);
    expect(ids).not.toContain(largeId);
    expect(page!.onlineCount).toBe(2);
    expect(page!.items.find((item) => item.id === main.id)).toMatchObject({
      name: 'Ramo Clásico',
      priceMinor: 59_000,
      sizeGroup: { count: 3, priceVaries: true },
    });
    expect(page!.items.find((item) => item.id === rose.id)?.sizeGroup).toBeNull();
  });

  it('«desde» salta gli esauriti; il gruppo è esaurito solo se lo sono tutti', async () => {
    await setCatalogItemAvailability(shop.owner, main.id, 'OUT_OF_STOCK');
    let card = (await getPublicStorefront(shop.tenant.slug, {}))!.items.find(
      (item) => item.id === main.id,
    );
    expect(card).toMatchObject({ priceMinor: 89_000, availability: 'AVAILABLE' });
    await setCatalogItemAvailability(shop.owner, mediumId, 'OUT_OF_STOCK');
    await setCatalogItemAvailability(shop.owner, largeId, 'OUT_OF_STOCK');
    card = (await getPublicStorefront(shop.tenant.slug, {}))!.items.find(
      (item) => item.id === main.id,
    );
    expect(card).toMatchObject({ priceMinor: 59_000, availability: 'OUT_OF_STOCK' });
    for (const id of [main.id, mediumId, largeId]) {
      await setCatalogItemAvailability(shop.owner, id, 'AVAILABLE');
    }
  });
});

describe('la pagina del prodotto', () => {
  it('i tamaños in ordine di prezzo; di default il primo; «Incluye» e colori del tamaño', async () => {
    const detail = await getPublicStoreItem(shop.tenant.slug, main.id);
    expect(detail!.requestedSizeId).toBeNull();
    expect(detail!.item.sizes.map((size) => [size.label, size.priceMinor])).toEqual([
      ['Chico', 59_000],
      ['Mediano', 89_000],
      ['Grande', 129_000],
    ]);
    expect(detail!.item).toMatchObject({ id: main.id, orderItemId: main.id, priceMinor: 59_000 });
    // La spugna è spenta in «Incluye»; carta e nastro si vedono (e si sceglie il colore).
    expect(detail!.item.includes.map((line) => line.name)).toEqual(['Papel coreano', 'Listón']);
    expect(detail!.item.colorChoices).toEqual([
      { tag: colorChoiceTag(paper.id), name: 'Papel coreano', colors: ['pink', 'white'] },
      { tag: colorChoiceTag(ribbon.id), name: 'Listón', colors: ['white', 'gold'] },
    ]);
  });

  it('`?tamano=` sceglie un tamaño; l’indirizzo di un tamaño dà la pagina del principale', async () => {
    const chosen = await getPublicStoreItem(shop.tenant.slug, main.id, { sizeId: mediumId });
    expect(chosen!.item).toMatchObject({ orderItemId: mediumId, priceMinor: 89_000 });
    // Le foto: il tamaño non ne ha, quindi quelle del principale.
    expect(chosen!.item.photoItemId).toBe(main.id);
    const direct = await getPublicStoreItem(shop.tenant.slug, largeId);
    expect(direct!.requestedSizeId).toBe(largeId);
    expect(direct!.item).toMatchObject({ id: main.id, orderItemId: largeId, priceMinor: 129_000 });
    // Un tamaño di un'altra fioreria qui non esiste.
    expect(await getPublicStoreItem(shop.tenant.slug, foreignSizeId)).toBeNull();
  });
});

describe('carrello e modulo d’ordine', () => {
  it('i tamaños si ordinano: carrello, nomi con il tamaño, scelte dei colori', async () => {
    const cart = [{ itemId: mediumId, quantity: 2 }];
    const page = await getPublicStorefront(shop.tenant.slug, {}, { cart });
    expect(page!.cart).toEqual({ lines: 1, units: 2, subtotalMinor: 178_000 });

    const form = await getCheckoutForm(ana, shop.tenant.slug, {
      cart: [
        {
          itemId: mediumId,
          quantity: 1,
          choices: [{ tag: colorChoiceTag(paper.id), color: 'pink' }],
        },
        { itemId: foreignSizeId, quantity: 1 },
      ],
    });
    const byId = new Map(form!.items.map((item) => [item.id, item]));
    expect(byId.get(main.id)?.name).toBe('Ramo Clásico · Chico');
    expect(byId.get(mediumId)).toMatchObject({
      name: 'Ramo Clásico · Mediano',
      productId: main.id,
      priceMinor: 89_000,
    });
    expect(byId.get(mediumId)?.colorChoices.map((line) => line.name)).toEqual([
      'Papel coreano',
      'Listón',
    ]);
    expect(byId.has(foreignSizeId)).toBe(false);
    // Il carrello tiene le scelte; il tamaño dell'altra fioreria si toglie.
    expect(form!.cart).toEqual({
      lines: [
        {
          itemId: mediumId,
          quantity: 1,
          choices: [{ tag: colorChoiceTag(paper.id), color: 'pink' }],
        },
      ],
      dropped: 1,
    });
  });

  it('la riga dice tamaño e colori; i colori che non valgono li decide la fioreria', async () => {
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({
        [`qty.${mediumId}`]: '1',
        // La carta in rosso non c'è, la spugna non permette la scelta, un tag sconosciuto.
        [`choices.${mediumId}`]: [
          `${colorChoiceTag(ribbon.id)}gold`,
          `${colorChoiceTag(paper.id)}red`,
          'ffffffffpink',
        ].join('_'),
        [`qty.${rose.id}`]: '2',
        [`choices.${rose.id}`]: `${colorChoiceTag(paper.id)}pink`,
        // Prezzi dal browser: si ignorano.
        priceMinor: '1',
      }),
      { fromSearch: false },
      deps,
    );
    const order = await getOrder(shop.owner, placed.orderId);
    const size = order.lines.find((line) => line.catalogItemId === mediumId)!;
    expect(size).toMatchObject({
      description: 'Ramo Clásico · Mediano — Listón (dorado)',
      unitPriceMinor: 89_000,
    });
    expect(size.recipe?.map((line) => [line.name, line.color ?? null])).toEqual([
      ['Papel coreano', null],
      ['Listón', 'gold'],
      ['Espuma', null],
    ]);
    // Un prodotto senza colori a scelta resta com'è.
    expect(order.lines.find((line) => line.catalogItemId === rose.id)?.description).toBe(
      'Rosa roja · Freedom',
    );

    // La fioreria aggiunge lo stesso tamaño: si somma, e tiene i colori del cliente.
    await addCatalogItemToOrder(shop.owner, placed.orderId, {
      catalogItemId: mediumId,
      quantity: '1',
    });
    const after = (await getOrder(shop.owner, placed.orderId)).lines.find(
      (line) => line.catalogItemId === mediumId,
    )!;
    expect(after).toMatchObject({
      quantity: 2,
      description: 'Ramo Clásico · Mediano — Listón (dorado)',
    });

    // «Pedir de nuevo» rimette i colori di allora (il carrello li ricontrolla).
    await cancelMarketplaceOrder(ana, placed.orderId, null);
    const reorder = await buyerReorderLines(ana, placed.orderId);
    expect(reorder.lines).toEqual(
      expect.arrayContaining([
        {
          itemId: mediumId,
          quantity: 2,
          choices: [{ tag: colorChoiceTag(ribbon.id), color: 'gold' }],
          arrange: null,
        },
        { itemId: rose.id, quantity: 2, choices: [], arrange: null },
      ]),
    );
  });

  it('un tamaño non si ordina se il principale esce dal negozio, né quello di un’altra fioreria', async () => {
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        pickupForm({ [`qty.${foreignSizeId}`]: '1' }),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { lines: 'checkout_item_unavailable' } });
    await setCatalogItemOnline(shop.owner, main.id, false);
    try {
      await expect(
        placeMarketplaceOrder(
          ana,
          shop.tenant.slug,
          pickupForm({ [`qty.${largeId}`]: '1' }),
          { fromSearch: false },
          deps,
        ),
      ).rejects.toMatchObject({ fieldErrors: { [`qty.${largeId}`]: 'checkout_item_gone' } });
      expect(await getPublicStoreItem(shop.tenant.slug, largeId)).toBeNull();
    } finally {
      await setCatalogItemOnline(shop.owner, main.id, true);
    }
  });

  it('con i soli tamaños archiviati il principale torna un prodotto solo (revisione M2)', async () => {
    const single = await createCatalogItem(shop.owner, bouquet('Ramo Solo'));
    const { sizeId } = await addCatalogSize(shop.owner, single.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: 'Chico',
      priceMinor: 99_000,
    });
    const nameOf = async () =>
      (await getCheckoutForm(ana, shop.tenant.slug, { cart: [] }))!.items.find(
        (item) => item.id === single.id,
      );
    expect(await nameOf()).toMatchObject({ name: 'Ramo Solo · Chico', inSizeGroup: true });
    await setCatalogItemArchived(shop.owner, sizeId, true);
    // Il principale tiene il suo nome di tamaño per quando «Grande» torna, ma chi compra vede un
    // prodotto solo: niente «· Chico» né «Cambiar», e la riga dell'ordine lo dice uguale.
    expect(await nameOf()).toMatchObject({ name: 'Ramo Solo', inSizeGroup: false });
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({ [`qty.${single.id}`]: '1' }),
      { fromSearch: false },
      deps,
    );
    const line = (await getOrder(shop.owner, placed.orderId)).lines[0]!;
    expect(line.description).toBe('Ramo Solo');
    await cancelMarketplaceOrder(ana, placed.orderId, null);
    await setCatalogItemArchived(shop.owner, sizeId, false);
    expect(await nameOf()).toMatchObject({ name: 'Ramo Solo · Chico', inSizeGroup: true });
  });
});

describe('esportazione della fioreria', () => {
  it('il catalogo dice il tamaño e di chi; le ricette le due caselle', async () => {
    const entries = unzipSync((await exportTenantData(shop.owner)).bytes);
    const table = (name: string) => {
      const [header, ...rows] = parseCsv(strFromU8(entries[name]!).replace(/^\uFEFF/, ''), ',');
      return rows.map((row) => Object.fromEntries(header!.map((key, i) => [key, row[i] ?? ''])));
    };
    expect(table('catalogo.csv').find((row) => row.id === mediumId)).toMatchObject({
      Nombre: 'Ramo Clásico · Mediano',
      Tamaño: 'Mediano',
      tamaño_de_id: main.id,
      'Tamaño de': 'Ramo Clásico',
    });
    expect(table('catalogo.csv').find((row) => row.id === main.id)).toMatchObject({
      Tamaño: 'Chico',
      'Tamaño de': '',
    });
    const paperLine = table('recetas.csv').find(
      (row) => row.producto_id === main.id && row.ingrediente_id === paper.id,
    );
    expect(paperLine).toMatchObject({
      'El cliente elige el color': 'sí',
      'Se muestra en «Incluye»': 'sí',
    });
  });
});
