import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  dayOfWeek,
  parseCsv,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  MemoryMailer,
  ValidationError,
  acceptOnlineOrder,
  addCatalogExtra,
  addCatalogSize,
  addDeliveryWindow,
  buyerReorderLines,
  cancelMarketplaceOrder,
  cancelOrder,
  createCareSlot,
  createCatalogItem,
  exportTenantData,
  getBuyerOrder,
  getCheckoutForm,
  getOrder,
  getPublicOrder,
  getPublicStoreItem,
  getPublicStorefront,
  getStorePreviewItem,
  placeMarketplaceOrder,
  removeOrderLine,
  setCatalogItemArchived,
  setCatalogItemAvailability,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  updateCareSettings,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateStoreArrange,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { orderStockRequest } from '../src/services/order-inventory';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Complementi, «Ármalo en ramo» e l'invito a Floral Care dal lato di chi compra (marketplace M2-2,
 * ADR-091): la pagina del prodotto, «Agrega a tu pedido», la riga della confezione con il prezzo
 * del server, «Pedir de nuevo», «¡Listo!» e l'email di accettazione, l'esportazione; isolamento fra
 * fiorerie.
 */

const db = getDb();
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const mailer = new MemoryMailer();
const deps: OrderMailDeps = {
  mailer,
  appUrl: 'http://localhost:3000',
  secret: SECRET,
  links: {
    order: (slug, id) => `http://localhost:3000/app/${slug}/orders/${id}`,
    account: 'http://localhost:3000/cuenta',
    search: 'http://localhost:3000/',
    storeService: (slug, id) => `http://localhost:3000/f/${slug}/servicios/${id}`,
  },
};
/** Le stesse dipendenze senza il link dei servizi: l'email non ha l'invito. */
const depsWithoutService: OrderMailDeps = {
  ...deps,
  links: { ...deps.links, storeService: undefined },
};

let shop: TestShop;
let other: TestShop;
let ramo: CatalogItemDto;
let mediumId: string;
let florero: CatalogItemDto;
let globo: CatalogItemDto;
let chocolates: CatalogItemDto;
let peluche: CatalogItemDto;
let rosa: CatalogItemDto;
let tulipanes: CatalogItemDto;
let monstera: CatalogItemDto;
let papel: CatalogItemDto;
let rosaB: CatalogItemDto;
let floreroB: CatalogItemDto;
let ana: BuyerContext;
let anaEmail: string;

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

const piece = (type: string, name: string, overrides: Record<string, unknown> = {}) =>
  itemInput({ type, name, saleUnit: 'PIECE', variety: null, colors: [], ...overrides });

/** L'offerta di Floral Care pronta e pubblicata in vetrina: visita 450 + pianta chica 10. */
async function offerFloralCare(target: TestShop) {
  await updateCareSettings(target.owner, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['MONTHLY_1', 'WEEKLY'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: '',
  });
  await createCareSlot(target.owner, { weekday: '2', start: '09:00', end: '11:00', capacity: '2' });
  await setStorefrontServicePublished(target.owner, { kind: 'CARE' }, true);
}

beforeAll(async () => {
  shop = await createTestShop('Florería Extras');
  other = await createTestShop('Florería Extras Ajena');
  await openStore(shop, 'Florería Extras');
  await openStore(other, 'Florería Extras Ajena');

  ramo = await createCatalogItem(
    shop.owner,
    piece('BOUQUET', 'Ramo Clásico', { colors: ['pink'], priceMinor: 59_000, isOnline: true }),
  );
  ({ sizeId: mediumId } = await addCatalogSize(shop.owner, ramo.id, {
    mode: 'copy',
    label: 'Mediano',
    mainLabel: 'Chico',
    priceMinor: 89_000,
  }));
  florero = await createCatalogItem(
    shop.owner,
    piece('CONTAINER', 'Florero de vidrio', { priceMinor: 25_000, isOnline: true }),
  );
  globo = await createCatalogItem(
    shop.owner,
    piece('ACCESSORY', 'Globo', { priceMinor: 12_000, isOnline: true }),
  );
  // Fuori dal negozio e esaurito: complementi che chi compra non vede.
  chocolates = await createCatalogItem(
    shop.owner,
    piece('ACCESSORY', 'Chocolates', { priceMinor: 15_000 }),
  );
  peluche = await createCatalogItem(
    shop.owner,
    piece('ACCESSORY', 'Peluche', { priceMinor: 30_000, isOnline: true }),
  );
  await setCatalogItemAvailability(shop.owner, peluche.id, 'OUT_OF_STOCK');
  rosa = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja', isOnline: true }));
  tulipanes = await createCatalogItem(
    shop.owner,
    itemInput({
      name: 'Tulipanes',
      variety: null,
      saleUnit: 'BUNCH',
      priceMinor: 25_000,
      isOnline: true,
    }),
  );
  monstera = await createCatalogItem(
    shop.owner,
    piece('PLANT', 'Monstera', { priceMinor: 45_000, isOnline: true }),
  );
  papel = await createCatalogItem(
    shop.owner,
    piece('PACKAGING', 'Papel coreano', { colors: ['pink', 'white'] }),
  );
  for (const extra of [chocolates, florero, peluche, globo]) {
    await addCatalogExtra(shop.owner, ramo.id, { extraItemId: extra.id });
  }
  await addCatalogExtra(shop.owner, monstera.id, { extraItemId: florero.id });

  rosaB = await createCatalogItem(other.owner, itemInput({ name: 'Rosa ajena', isOnline: true }));
  floreroB = await createCatalogItem(
    other.owner,
    piece('CONTAINER', 'Florero ajeno', { priceMinor: 100, isOnline: true }),
  );
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
  const user = await createTestUser(db, { name: 'Ana Complementos' });
  ana = { userId: user.id, country: 'MX' };
  anaEmail = user.email;
});

afterAll(async () => {
  await disconnectDb();
});

describe('la pagina del prodotto', () => {
  it('«Complementos»: quelli nel negozio e non esauriti, nell’ordine della fioreria', async () => {
    const detail = await getPublicStoreItem(shop.tenant.slug, ramo.id);
    expect(detail!.item.extras.map((extra) => [extra.name, extra.priceMinor])).toEqual([
      ['Florero de vidrio', 25_000],
      ['Globo', 12_000],
    ]);
    // Un tamaño mostra quelli del principale.
    const size = await getPublicStoreItem(shop.tenant.slug, ramo.id, { sizeId: mediumId });
    expect(size!.item.orderItemId).toBe(mediumId);
    expect(size!.item.extras.map((extra) => extra.id)).toEqual([florero.id, globo.id]);
    // Un complemento archiviato sparisce dalla pagina (resta nella scheda della fioreria).
    const vela = await createCatalogItem(
      shop.owner,
      piece('ACCESSORY', 'Vela', { priceMinor: 9000, isOnline: true }),
    );
    await addCatalogExtra(shop.owner, ramo.id, { extraItemId: vela.id });
    expect(
      (await getPublicStoreItem(shop.tenant.slug, ramo.id))!.item.extras.map((x) => x.id),
    ).toContain(vela.id);
    await setCatalogItemArchived(shop.owner, vela.id, true);
    expect(
      (await getPublicStoreItem(shop.tenant.slug, ramo.id))!.item.extras.map((x) => x.id),
    ).toEqual([florero.id, globo.id]);
    // Anche l'anteprima della fioreria.
    const preview = await getStorePreviewItem(shop.owner, ramo.id);
    expect(preview.detail!.item.extras.map((extra) => extra.id)).toEqual([florero.id, globo.id]);
  });

  it('i floreros sono nel negozio, nella scheda «Accesorios»', async () => {
    const page = await getPublicStorefront(shop.tenant.slug, { categoria: 'accesorios' });
    const ids = page!.items.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([florero.id, globo.id]));
    expect(ids).not.toContain(ramo.id);
    expect(ids).not.toContain(chocolates.id);
  });

  it('«Ármalo en ramo» solo per i fiori sciolti e solo con la confezione accesa', async () => {
    expect((await getPublicStoreItem(shop.tenant.slug, rosa.id))!.item.arrange).toBeNull();
    await updateStoreArrange(shop.owner, { enabled: true, feeMinor: 8000, paperItemId: papel.id });
    expect((await getPublicStoreItem(shop.tenant.slug, rosa.id))!.item.arrange).toEqual({
      feeMinor: 8000,
      paperColors: ['pink', 'white'],
      minStems: 3,
    });
    // I manojos non hanno un minimo di steli; ramos e piante non si confezionano.
    expect((await getPublicStoreItem(shop.tenant.slug, tulipanes.id))!.item.arrange).toMatchObject({
      minStems: null,
    });
    expect((await getPublicStoreItem(shop.tenant.slug, ramo.id))!.item.arrange).toBeNull();
    expect((await getPublicStoreItem(shop.tenant.slug, monstera.id))!.item.arrange).toBeNull();
    // La confezione dell'altra fioreria è sua.
    expect((await getPublicStoreItem(other.tenant.slug, rosaB.id))!.item.arrange).toBeNull();
  });

  it('la barra «Tu pedido» conta la confezione come l’invio (revisione M2)', async () => {
    const cart = [
      { itemId: rosa.id, quantity: 6, arrange: { color: 'pink' as const } },
      { itemId: ramo.id, quantity: 1 },
    ];
    const page = await getPublicStorefront(shop.tenant.slug, {}, { cart });
    expect(page!.cart).toEqual({ lines: 2, units: 7, subtotalMinor: 6 * 3500 + 59_000 + 8000 });
    // Una confezione che non vale (2 tallos, o su un ramo dal cookie cambiato a mano) non si conta.
    const invalid = await getPublicStoreItem(shop.tenant.slug, ramo.id, {
      cart: [
        { itemId: rosa.id, quantity: 2, arrange: { color: null } },
        { itemId: ramo.id, quantity: 1, arrange: { color: null } },
      ],
    });
    expect(invalid!.cart).toMatchObject({ subtotalMinor: 2 * 3500 + 59_000 });
  });

  it('«¿Te la cuidamos?» solo per le piante, con Floral Care offerto in vetrina', async () => {
    expect((await getPublicStoreItem(shop.tenant.slug, monstera.id))!.item.careUpsell).toBeNull();
    await offerFloralCare(shop);
    const plant = await getPublicStoreItem(shop.tenant.slug, monstera.id);
    expect(plant!.item.careUpsell).toEqual({
      shopSlug: shop.tenant.slug,
      serviceId: expect.any(String),
      // Visita + una pianta chica, come la prenotazione (M6-1).
      priceFromMinor: 45_000 + 1000,
    });
    expect((await getPublicStoreItem(shop.tenant.slug, ramo.id))!.item.careUpsell).toBeNull();
    expect((await getPublicStoreItem(shop.tenant.slug, rosa.id))!.item.careUpsell).toBeNull();
  });
});

describe('il modulo d’ordine', () => {
  it('«Agrega a tu pedido»: i complementi dei prodotti scelti, ordinabili e non già nel carrello', async () => {
    const form = await getCheckoutForm(ana, shop.tenant.slug, {
      cart: [
        { itemId: ramo.id, quantity: 1 },
        { itemId: globo.id, quantity: 1 },
        { itemId: rosa.id, quantity: 6, arrange: { color: 'pink' } },
      ],
    });
    expect(form!.suggestedIds).toEqual([florero.id]);
    expect(form!.arrange).toEqual({ feeMinor: 8000, paperColors: ['pink', 'white'], minStems: 3 });
    const byId = new Map(form!.items.map((item) => [item.id, item]));
    expect(byId.get(rosa.id)?.arrangeable).toBe(true);
    expect(byId.get(tulipanes.id)?.arrangeable).toBe(true);
    expect(byId.get(ramo.id)?.arrangeable).toBe(false);
    // Il carrello tiene la confezione chiesta.
    expect(form!.cart.lines).toContainEqual({
      itemId: rosa.id,
      quantity: 6,
      arrange: { color: 'pink' },
    });

    // Un tamaño nel carrello usa i complementi del principale; un florero dell'altra fioreria no.
    const sized = await getCheckoutForm(ana, shop.tenant.slug, {
      cart: [
        { itemId: mediumId, quantity: 1 },
        { itemId: floreroB.id, quantity: 1 },
      ],
    });
    expect(sized!.suggestedIds).toEqual([florero.id, globo.id]);
    expect(sized!.cart.dropped).toBe(1);
    // L'altra fioreria ha la confezione spenta.
    expect((await getCheckoutForm(ana, other.tenant.slug, { cart: [] }))!.arrange).toBeNull();
  });
});

describe('la confezione nell’ordine', () => {
  let orderId: string;
  let trackingPath: string;

  it('una riga a parte subito dopo i fiori, al prezzo delle Impostazioni di adesso', async () => {
    // Il prezzo cambia fra il modulo e l'invio: vale quello del server.
    await updateStoreArrange(shop.owner, { enabled: true, feeMinor: 9000, paperItemId: papel.id });
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({
        [`qty.${ramo.id}`]: '1',
        [`qty.${rosa.id}`]: '6',
        [`arrange.${rosa.id}`]: 'pink',
        // Prezzi dal browser: si ignorano.
        arrangeFeeMinor: '1',
        [`price.${rosa.id}`]: '1',
      }),
      { fromSearch: false },
      deps,
    );
    orderId = placed.orderId;
    trackingPath = placed.trackingPath;
    const order = await getOrder(shop.owner, orderId);
    expect(order.lines.map((line) => [line.kind, line.description, line.quantity])).toEqual([
      ['CATALOG_ITEM', 'Ramo Clásico · Chico', 1],
      ['CATALOG_ITEM', 'Rosa roja · Freedom', 6],
      ['CUSTOM', 'Armado en ramo · Rosa roja · Freedom · papel rosa', 1],
    ]);
    const arrangement = order.lines[2]!;
    expect(arrangement).toMatchObject({ unitPriceMinor: 9000, catalogItemId: null });
    expect(order.subtotalMinor).toBe(59_000 + 6 * 3500 + 9000);
    const row = await withTenantContext(db, shop.owner, (tx) =>
      tx.orderLine.findFirst({
        where: { tenantId: shop.owner.tenantId, orderId, kind: 'CUSTOM' },
        select: { snapshot: true, unitCostMinor: true },
      }),
    );
    expect(row).toEqual({
      snapshot: { arrangement: { forItemId: rosa.id, paperItemId: papel.id, paperColor: 'pink' } },
      unitCostMinor: null,
    });
    // La carta della confezione non si mette da parte né si scarica: solo i prodotti del catalogo.
    const stock = await withTenantContext(db, shop.owner, (tx) =>
      orderStockRequest(tx, shop.owner.tenantId, orderId),
    );
    expect(stock.map((line) => line.catalogItemId)).toContain(rosa.id);
    expect(stock.map((line) => line.catalogItemId)).not.toContain(papel.id);
  });

  it('un colore che la carta non ha lo decide la fioreria; «1» vuol dire senza colore', async () => {
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({
        [`qty.${rosa.id}`]: '3',
        [`arrange.${rosa.id}`]: 'gold',
        [`qty.${tulipanes.id}`]: '1',
        [`arrange.${tulipanes.id}`]: '1',
      }),
      { fromSearch: false },
      deps,
    );
    const lines = (await getOrder(shop.owner, placed.orderId)).lines.map(
      (line) => line.description,
    );
    expect(lines).toEqual([
      'Rosa roja · Freedom',
      'Armado en ramo · Rosa roja · Freedom',
      'Tulipanes',
      'Armado en ramo · Tulipanes',
    ]);
    await cancelMarketplaceOrder(ana, placed.orderId, null);
  });

  it('se la confezione non vale più l’invio si ferma, con il motivo accanto al prodotto', async () => {
    const attempt = (fields: Record<string, string>) =>
      placeMarketplaceOrder(ana, shop.tenant.slug, pickupForm(fields), { fromSearch: false }, deps)
        .then(() => null)
        .catch((error: unknown) => (error instanceof ValidationError ? error.fieldErrors : error));
    expect(await attempt({ [`qty.${rosa.id}`]: '2', [`arrange.${rosa.id}`]: '1' })).toEqual({
      lines: 'checkout_arrange_problem',
      [`qty.${rosa.id}`]: 'arrange_min_stems',
    });
    expect(await attempt({ [`qty.${ramo.id}`]: '1', [`arrange.${ramo.id}`]: '1' })).toEqual({
      lines: 'checkout_arrange_problem',
      [`qty.${ramo.id}`]: 'arrange_not_flowers',
    });
    await updateStoreArrange(shop.owner, { enabled: false, feeMinor: 9000, paperItemId: papel.id });
    expect(await attempt({ [`qty.${rosa.id}`]: '6', [`arrange.${rosa.id}`]: 'pink' })).toEqual({
      lines: 'checkout_arrange_problem',
      [`qty.${rosa.id}`]: 'arrange_unavailable',
    });
    // Senza confezione l'ordine passa come sempre.
    const plain = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({ [`qty.${rosa.id}`]: '2' }),
      { fromSearch: false },
      deps,
    );
    expect((await getOrder(shop.owner, plain.orderId)).lines).toHaveLength(1);
    await cancelMarketplaceOrder(ana, plain.orderId, null);
    await updateStoreArrange(shop.owner, { enabled: true, feeMinor: 9000, paperItemId: papel.id });
    // Un fiore dell'altra fioreria non si confeziona qui: non è nemmeno ordinabile.
    expect(await attempt({ [`qty.${rosaB.id}`]: '6', [`arrange.${rosaB.id}`]: '1' })).toMatchObject(
      { [`qty.${rosaB.id}`]: expect.any(String) },
    );
  });

  it('«¡Listo!» e l’email di accettazione invitano a Floral Care', async () => {
    // Si calcola solo dove si mostra (revisione M2): il link di stato senza «¡Listo!» e la pagina
    // dell'ordine nel conto non lo hanno.
    expect((await getPublicOrder(SECRET, trackingPath.split('/').pop()))?.online?.careUpsell).toBe(
      null,
    );
    expect((await getBuyerOrder(ana, orderId, { secret: SECRET })).order.online?.careUpsell).toBe(
      null,
    );
    const tracking = await getPublicOrder(SECRET, trackingPath.split('/').pop(), {
      careUpsell: true,
    });
    expect(tracking?.online?.careUpsell).toMatchObject({ priceFromMinor: 46_000 });
    const service = tracking!.online!.careUpsell!.serviceId;

    mailer.sent.length = 0;
    await acceptOnlineOrder(shop.owner, orderId, deps);
    const mail = mailer.lastTo(anaEmail)!;
    expect(mail.category).toBe('online_order_accepted');
    expect(mail.text).toContain(
      `¿Tienes plantas? Florería Extras te las cuida con Floral Care desde $460.00 por visita: http://localhost:3000/f/${shop.tenant.slug}/servicios/${service}`,
    );
  });

  it('senza Floral Care in vetrina, o senza il link, nessun invito', async () => {
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({ [`qty.${monstera.id}`]: '1' }),
      { fromSearch: false },
      deps,
    );
    mailer.sent.length = 0;
    await acceptOnlineOrder(shop.owner, placed.orderId, depsWithoutService);
    expect(mailer.lastTo(anaEmail)!.text).not.toContain('¿Tienes plantas?');

    // «¡Listo!» di questo ordine.
    const listo = async () =>
      (
        await getPublicOrder(SECRET, placed.trackingPath.split('/').pop(), {
          careUpsell: true,
        })
      )?.online?.careUpsell ?? null;
    await setStorefrontServicePublished(shop.owner, { kind: 'CARE' }, false);
    expect(await listo()).toBeNull();
    await setStorefrontServicePublished(shop.owner, { kind: 'CARE' }, true);
    expect(await listo()).not.toBeNull();
    // Con il negozio ritirato il link porterebbe a una pagina chiusa: niente invito.
    await setOnlineStorePublished(shop.owner, false);
    expect(await listo()).toBeNull();
    await setOnlineStorePublished(shop.owner, true);
  });

  it('«Pedir de nuevo» rimette la confezione con il colore, e la sua riga non conta fra gli omessi', async () => {
    // Accettato, lo annulla la fioreria: poi chi compra lo può ripetere.
    await cancelOrder(shop.owner, orderId, { reason: 'Prueba de pedir de nuevo' }, deps);
    const reorder = await buyerReorderLines(ana, orderId);
    expect(reorder).toEqual({
      shopSlug: shop.tenant.slug,
      lines: [
        { itemId: ramo.id, quantity: 1, choices: [], arrange: null },
        { itemId: rosa.id, quantity: 6, choices: [], arrange: { color: 'pink' } },
      ],
      design: null,
      skipped: 0,
    });
  });

  it('una confezione rimasta senza i suoi fiori conta fra gli omessi (revisione M2)', async () => {
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      pickupForm({
        [`qty.${ramo.id}`]: '1',
        [`qty.${rosa.id}`]: '4',
        [`arrange.${rosa.id}`]: 'white',
      }),
      { fromSearch: false },
      deps,
    );
    await acceptOnlineOrder(shop.owner, placed.orderId, deps);
    // La fioreria toglie le rose (resta la riga della confezione), poi annulla l'ordine.
    const roses = (await getOrder(shop.owner, placed.orderId)).lines.find(
      (line) => line.catalogItemId === rosa.id,
    )!;
    await removeOrderLine(shop.owner, placed.orderId, roses.id);
    await cancelOrder(shop.owner, placed.orderId, { reason: 'Prueba de omitidos' }, deps);
    expect(await buyerReorderLines(ana, placed.orderId)).toEqual({
      shopSlug: shop.tenant.slug,
      lines: [{ itemId: ramo.id, quantity: 1, choices: [], arrange: null }],
      design: null,
      skipped: 1,
    });
  });
});

describe('esportazione della fioreria', () => {
  it('catalogo_complementos.csv: prodotto, complemento e ordine, solo della fioreria', async () => {
    const entries = unzipSync((await exportTenantData(shop.owner)).bytes);
    const [header, ...rows] = parseCsv(
      strFromU8(entries['catalogo_complementos.csv']!).replace(/^\uFEFF/, ''),
      ',',
    );
    const table = rows.map((row) => Object.fromEntries(header!.map((key, i) => [key, row[i]])));
    expect(table.filter((row) => row.producto_id === ramo.id)).toEqual([
      expect.objectContaining({ Producto: 'Ramo Clásico', Complemento: 'Chocolates', Orden: '1' }),
      expect.objectContaining({ Complemento: 'Florero de vidrio', Orden: '2' }),
      expect.objectContaining({ Complemento: 'Peluche', Orden: '3' }),
      expect.objectContaining({ Complemento: 'Globo', Orden: '4' }),
      expect.objectContaining({ Complemento: 'Vela', Orden: '5' }),
    ]);
    expect(table.find((row) => row.producto_id === monstera.id)).toMatchObject({
      complemento_id: florero.id,
    });
    expect(table.some((row) => row.complemento_id === floreroB.id)).toBe(false);
  });
});
