import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  dayOfWeek,
  parseCsv,
  serializeDesign,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
  type StoreDesign,
} from '@floral/domain';
import {
  ChromaKeyBackgroundRemover,
  type ConflictError,
  ForbiddenError,
  MemoryMailer,
  MemoryStorage,
  NotFoundError,
  ValidationError,
  acceptOnlineOrder,
  addCatalogItemPhoto,
  buyerReorderLines,
  cancelOrder,
  exportTenantData,
  getBouquetConfiguration,
  getBuyerOrder,
  getBuyerOrderLineImage,
  getCheckoutForm,
  getOrder,
  getOrderLineImage,
  getPublicOrder,
  getPublicStorefront,
  listBouquetConfigurations,
  listBuyerOrders,
  placeMarketplaceOrder,
  addDeliveryWindow,
  archiveCatalogItemPhoto,
  createCatalogItem,
  getStoreDesigner,
  getStoreDesignerItemPhoto,
  getStoreDesignerSettings,
  getStoreDesignerSketch,
  listCatalogItems,
  setBackgroundRemover,
  setCatalogItemArchived,
  setCatalogItemAvailability,
  setCatalogItemsInDesigner,
  setObjectStorage,
  setOnlineStorePublished,
  updateBuilderSettings,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateStoreDesigner,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { processNextAiJob } from '../src/ai/worker';
import { orderStockRequest } from '../src/services/order-inventory';
import { resolveDesignTx } from '../src/storefront-designer';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * «Disegna il tuo ramo» (marketplace M9-1, ADR-092), la fioreria e la vetrina: il consenso articolo
 * per articolo, la scheda delle Impostazioni, la pagina con gli articoli offerti (mai i costi), il
 * disegno rifatto nel server e il boceto per chi ha il conto; isolamento fra fiorerie con l'evento
 * di sicurezza.
 */

const db = getDb();
const storage = new MemoryStorage();
const remover = new ChromaKeyBackgroundRemover();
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
  },
};

let shop: TestShop;
let other: TestShop;
let rose: CatalogItemDto;
let tulip: CatalogItemDto;
let eucalyptus: CatalogItemDto;
let paper: CatalogItemDto;
let vase: CatalogItemDto;
let bouquet: CatalogItemDto;
let roseB: CatalogItemDto;
let ana: BuyerContext;

/** Fiore su fondo grigio liso: lo scontorno locale funziona e il ritaglio diventa pronto. */
async function flowerPhoto(color: string): Promise<Uint8Array> {
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="900" height="700" fill="#d9d9d9"/><circle cx="450" cy="330" r="150" fill="${color}"/><rect x="440" y="470" width="20" height="200" fill="#3d7a3a"/></svg>`,
  );
  return new Uint8Array(await sharp(svg).jpeg({ quality: 90 }).toBuffer());
}

/** Una foto con il suo ritaglio pronto (come dopo il caricamento dal Catalogo). */
async function photoWithCutout(target: TestShop, itemId: string, color: string) {
  const photo = await addCatalogItemPhoto(target.owner, itemId, await flowerPhoto(color), {});
  expect(await processNextAiJob({ onlyTenantId: target.tenant.tenantId, remover })).toBe(
    'succeeded',
  );
  return photo;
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
  // Per pubblicare serve almeno un prodotto nel negozio.
  await createCatalogItem(
    target.owner,
    itemInput({
      type: 'BOUQUET',
      name: 'Ramo de la casa',
      saleUnit: 'PIECE',
      variety: null,
      colors: [],
      isOnline: true,
    }),
  );
  await setOnlineStorePublished(target.owner, true);
}

const piece = (type: string, name: string, overrides: Record<string, unknown> = {}) =>
  itemInput({ type, name, saleUnit: 'PIECE', variety: null, colors: [], ...overrides });

async function auditOf(target: TestShop, entityId: string) {
  return withTenantContext(db, target.owner, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: target.owner.tenantId, entityId },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

async function securityEventsFor(entityId: string) {
  return withSystemContext(db, { reason: 'test: eventi di sicurezza del disegno' }, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: null, entityId, action: 'security.cross_tenant_access_attempt' },
    }),
  );
}

async function offeredFlag(itemId: string) {
  return withSystemContext(db, { reason: 'test: consenso' }, (tx) =>
    tx.catalogItem.findUniqueOrThrow({ where: { id: itemId }, select: { isDesignerOnline: true } }),
  );
}

function openDay(): CalendarDate {
  let day = addDays(todayInTimeZone('America/Mexico_City'), 1);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return day;
}

/** Il modulo d'ordine con il ritiro in negozio e il ramo disegnato (i campi nascosti del web). */
function designForm(
  design: StoreDesign,
  seenTotal: number | null,
  fields: Record<string, string> = {},
) {
  return {
    ...fields,
    design: serializeDesign(design),
    designTotal: seenTotal === null ? '' : String(seenTotal),
    fulfillmentMode: 'PICKUP',
    scheduledDate: toIsoDate(openDay()),
    window: '',
    contactPhone: '449 555 0101',
  };
}

const sketchKeys = () =>
  [...storage.objects.keys()].filter((key) => key.includes('/order-sketches/'));

function resolve(design: StoreDesign, target: TestShop = shop) {
  return withTenantContext(db, { tenantId: target.tenant.tenantId, userId: null }, (tx) =>
    resolveDesignTx(tx, target.tenant.tenantId, design),
  );
}

beforeAll(async () => {
  setObjectStorage(storage);
  setBackgroundRemover(remover);
  shop = await createTestShop('Florería Diseña');
  other = await createTestShop('Florería Diseña Ajena');
  await openStore(shop, 'Florería Diseña');
  await openStore(other, 'Florería Diseña Ajena');
  await updateBuilderSettings(shop.owner, { laborFee: '80' });

  rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja', priceMinor: 3_500 }));
  tulip = await createCatalogItem(
    shop.owner,
    itemInput({ name: 'Tulipán', variety: null, colors: ['pink'], priceMinor: 6_000 }),
  );
  eucalyptus = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'FOLIAGE',
      name: 'Eucalipto',
      saleUnit: 'BUNCH',
      variety: null,
      colors: ['green'],
      priceMinor: 4_000,
    }),
  );
  paper = await createCatalogItem(
    shop.owner,
    piece('PACKAGING', 'Papel coreano', { colors: ['pink', 'white'], priceMinor: 2_500 }),
  );
  vase = await createCatalogItem(
    shop.owner,
    piece('CONTAINER', 'Florero de vidrio', { colors: ['transparent'], priceMinor: 25_000 }),
  );
  bouquet = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Clásico'));
  roseB = await createCatalogItem(other.owner, itemInput({ name: 'Rosa ajena' }));

  await photoWithCutout(shop, rose.id, '#c0392b');
  await photoWithCutout(shop, eucalyptus.id, '#3d7a3a');
  await photoWithCutout(other, roseB.id, '#c0392b');
  // Carta e vaso: una foto basta (non si disegnano nel boceto).
  for (const item of [paper, vase]) {
    await addCatalogItemPhoto(shop.owner, item.id, await flowerPhoto('#f4a6c1'), {});
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId, remover })).toBe(
      'succeeded',
    );
  }
  setBackgroundRemover(null);

  const user = await createTestUser(db, { name: 'Ana Diseña' });
  ana = { userId: user.id, country: 'MX' };
});

afterAll(async () => {
  setBackgroundRemover(null);
  await disconnectDb();
});

describe('il consenso, articolo per articolo', () => {
  it('si offrono fiori, verde, carta e vasi con foto; il resto si salta e si conta', async () => {
    const result = await setCatalogItemsInDesigner(
      shop.owner,
      [rose.id, eucalyptus.id, paper.id, vase.id, tulip.id, bouquet.id],
      true,
    );
    // Il tulipano non ha foto; un ramo non è un componente.
    expect(result).toEqual({ changed: 4, skipped: 2 });
    expect(await offeredFlag(rose.id)).toEqual({ isDesignerOnline: true });
    expect(await offeredFlag(tulip.id)).toEqual({ isDesignerOnline: false });
    expect(await offeredFlag(bouquet.id)).toEqual({ isDesignerOnline: false });
    const audit = await auditOf(shop, rose.id);
    expect(audit.at(-1)).toMatchObject({
      action: 'catalog_item.updated',
      metadata: { name: 'Rosa roja', changes: { isDesignerOnline: { from: false, to: true } } },
    });
    // Di nuovo: niente da cambiare, niente registro.
    expect(await setCatalogItemsInDesigner(shop.owner, [rose.id], true)).toEqual({
      changed: 0,
      skipped: 0,
    });
  });

  it('lo staff non lo cambia; gli ID sbagliati o troppi si fermano', async () => {
    await expect(setCatalogItemsInDesigner(shop.staff, [rose.id], false)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(setCatalogItemsInDesigner(shop.owner, [], true)).rejects.toMatchObject({
      fieldErrors: { items: 'catalog_bulk_empty' },
    });
    await expect(setCatalogItemsInDesigner(shop.owner, ['nope'], true)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(setCatalogItemsInDesigner(shop.owner, [rose.id], 'yes')).rejects.toMatchObject({
      fieldErrors: { offered: 'invalid_option' },
    });
  });

  it('A↔B: un articolo di un’altra fioreria risponde 404 con l’evento, e niente cambia', async () => {
    await expect(
      setCatalogItemsInDesigner(shop.owner, [eucalyptus.id, roseB.id], false),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await securityEventsFor(roseB.id)).toHaveLength(1);
    // Tutta la richiesta respinta: il verde di A resta offerto, la rosa di B com'era.
    expect(await offeredFlag(eucalyptus.id)).toEqual({ isDesignerOnline: true });
    expect(await offeredFlag(roseB.id)).toEqual({ isDesignerOnline: false });
  });

  it('archiviare un articolo toglie il consenso; ripristinato, si ridà a mano', async () => {
    const lily = await createCatalogItem(shop.owner, itemInput({ name: 'Lilium', variety: null }));
    await addCatalogItemPhoto(shop.owner, lily.id, await flowerPhoto('#ffffff'), {});
    await setCatalogItemsInDesigner(shop.owner, [lily.id], true);
    await setCatalogItemArchived(shop.owner, lily.id, true);
    expect(await offeredFlag(lily.id)).toEqual({ isDesignerOnline: false });
    await setCatalogItemArchived(shop.owner, lily.id, false);
    expect(await offeredFlag(lily.id)).toEqual({ isDesignerOnline: false });
  });
});

describe('il filtro del Catalogo', () => {
  it('«offerti» e «non offerti» guardano solo i componenti del Diseñador della fioreria', async () => {
    const offered = await listCatalogItems(shop.owner, { designer: 'yes' });
    expect(offered.items.map((item) => item.name).sort()).toEqual(
      ['Eucalipto', 'Florero de vidrio', 'Papel coreano', 'Rosa roja'].sort(),
    );
    expect(offered.items.every((item) => item.isDesignerOnline)).toBe(true);
    const notOffered = await listCatalogItems(shop.owner, { designer: 'no' });
    const names = notOffered.items.map((item) => item.name);
    expect(names).toEqual(expect.arrayContaining(['Tulipán', 'Lilium']));
    // Un ramo non è un componente; la rosa di un'altra fioreria non c'è.
    expect(names).not.toContain('Ramo Clásico');
    expect(names).not.toContain('Rosa ajena');
    // Con il tipo: si sommano.
    const flowers = await listCatalogItems(shop.owner, { designer: 'no', type: 'FOLIAGE' });
    expect(flowers.items).toHaveLength(0);
    // Un valore strano vale «tutti».
    expect((await listCatalogItems(shop.owner, { designer: 'boh' })).total).toBeGreaterThan(
      offered.total,
    );
  });
});

describe('la scheda «Disegna il tuo ramo»', () => {
  it('si accende solo con gli ordini online; spegnendoli si spegne anche lei', async () => {
    const closed = await createTestShop('Florería Sin Pedidos');
    await expect(updateStoreDesigner(closed.owner, { enabled: true })).rejects.toMatchObject({
      reason: 'designer_needs_orders',
    } satisfies Partial<ConflictError>);

    await updateStoreDesigner(shop.owner, { enabled: true });
    const audit = await withTenantContext(db, shop.owner, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId: shop.owner.tenantId, action: 'store.designer_updated' },
      }),
    );
    expect(audit.at(-1)?.metadata).toEqual({
      changes: { designerEnabled: { from: false, to: true } },
    });
    expect((await getStoreDesignerSettings(shop.owner)).enabled).toBe(true);

    await updateOnlineOrderSettings(shop.owner, { ordersEnabled: '', minLeadDays: '1' });
    expect((await getStoreDesignerSettings(shop.owner)).enabled).toBe(false);
    await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
    await updateStoreDesigner(shop.owner, { enabled: true });
  });

  it('conta gli offerti per passo, quelli senza foto e i fiori senza ritaglio', async () => {
    const settings = await getStoreDesignerSettings(shop.owner);
    expect(settings).toMatchObject({
      enabled: true,
      ordersEnabled: true,
      laborFeeMinor: 8_000,
      offered: { FLOWER: 1, FOLIAGE: 1, PACKAGING: 2, ACCESSORY: 0 },
      offeredWithoutPhoto: 0,
      withoutCutout: 0,
      limit: 150,
    });
    await expect(getStoreDesignerSettings(shop.staff)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateStoreDesigner(shop.staff, { enabled: false })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe('la pagina della vetrina', () => {
  it('solo gli articoli offerti con foto, mai i costi; i colori a scelta della carta', async () => {
    const page = await getStoreDesigner(shop.tenant.slug);
    expect(page).not.toBeNull();
    expect(page!.laborFeeMinor).toBe(8_000);
    expect(page!.items.map((item) => [item.name, item.step])).toEqual([
      ['Rosa roja', 'FLOWER'],
      ['Eucalipto', 'FOLIAGE'],
      ['Florero de vidrio', 'PACKAGING'],
      ['Papel coreano', 'PACKAGING'],
    ]);
    const paperRow = page!.items.find((item) => item.id === paper.id)!;
    expect(paperRow.colors).toEqual(['pink', 'white']);
    // Il vaso ha un colore solo: niente da scegliere.
    expect(page!.items.find((item) => item.id === vase.id)!.colors).toEqual([]);
    expect(JSON.stringify(page)).not.toMatch(/costMinor/);
    // Le foto: solo degli articoli offerti.
    const photoId = page!.items[0]!.photoId!;
    expect(await getStoreDesignerItemPhoto(shop.tenant.slug, rose.id, photoId, 'thumb')).not.toBe(
      null,
    );
    const tulipPhoto = await addCatalogItemPhoto(
      shop.owner,
      tulip.id,
      await flowerPhoto('#f4a6c1'),
      {},
    );
    expect(
      await getStoreDesignerItemPhoto(shop.tenant.slug, tulip.id, tulipPhoto.id, 'thumb'),
    ).toBeNull();
  });

  it('un articolo senza foto non si vede; la pagina c’è solo con un fiore offerto', async () => {
    // L'altra fioreria non ha acceso «Disegna il tuo ramo».
    expect(await getStoreDesigner(other.tenant.slug)).toBeNull();
    await updateStoreDesigner(other.owner, { enabled: true });
    expect(await getStoreDesigner(other.tenant.slug)).toBeNull();
    await setCatalogItemsInDesigner(other.owner, [roseB.id], true);
    const page = await getStoreDesigner(other.tenant.slug);
    expect(page!.items.map((item) => item.id)).toEqual([roseB.id]);
    // Le righe di A non compaiono mai nella pagina di B.
    expect(page!.items.some((item) => item.id === rose.id)).toBe(false);

    const photos = await withTenantContext(db, other.owner, (tx) =>
      tx.catalogItemPhoto.findMany({
        where: { tenantId: other.owner.tenantId, catalogItemId: roseB.id },
      }),
    );
    // Con l'unico fiore esaurito, niente pagina né scheda in vetrina (revisione M9-1).
    await setCatalogItemAvailability(other.owner, roseB.id, 'OUT_OF_STOCK');
    expect(await getStoreDesigner(other.tenant.slug)).toBeNull();
    expect((await getPublicStorefront(other.tenant.slug, {}))?.designerAvailable).toBe(false);
    await setCatalogItemAvailability(other.owner, roseB.id, 'AVAILABLE');
    expect((await getPublicStorefront(other.tenant.slug, {}))?.designerAvailable).toBe(true);

    await archiveCatalogItemPhoto(other.owner, photos[0]!.id);
    expect(await getStoreDesigner(other.tenant.slug)).toBeNull();
    expect((await getStoreDesignerSettings(other.owner)).offeredWithoutPhoto).toBe(1);
  });
});

describe('il disegno rifatto nel server', () => {
  it('scarta quello che non vale, decide i colori e il prezzo con la manodopera', async () => {
    const resolved = await resolve({
      bouquets: 1,
      lines: [
        { itemId: rose.id, quantity: 12, color: null },
        { itemId: eucalyptus.id, quantity: 2, color: null },
        // La carta in un colore che non ha: sceglie la fioreria.
        { itemId: paper.id, quantity: 1, color: 'black' },
        // Non offerti: il tulipano, la rosa di un'altra fioreria.
        { itemId: tulip.id, quantity: 3, color: null },
        { itemId: roseB.id, quantity: 5, color: null },
      ],
    });
    expect(resolved.dropped).toBe(2);
    expect(resolved.problem).toBeNull();
    expect(resolved.lines).toEqual([
      { itemId: rose.id, quantity: 12, color: null },
      { itemId: eucalyptus.id, quantity: 2, color: null },
      { itemId: paper.id, quantity: 1, color: null },
    ]);
    // 12 × 35 + 2 × 40 + 25 + 80 di manodopera.
    expect(resolved.pricing).toMatchObject({
      componentsMinor: 42_000 + 8_000 + 2_500,
      laborMinor: 8_000,
      totalMinor: 60_500,
    });
    // La carta rosa vale: è uno dei suoi colori.
    const pink = await resolve({
      bouquets: 1,
      lines: [
        { itemId: rose.id, quantity: 6, color: null },
        { itemId: paper.id, quantity: 1, color: 'pink' },
      ],
    });
    expect(pink.lines[1]).toEqual({ itemId: paper.id, quantity: 1, color: 'pink' });
  });

  it('un fiore esaurito esce; carta e vaso insieme o senza fiori non si ordina', async () => {
    await setCatalogItemAvailability(shop.owner, eucalyptus.id, 'OUT_OF_STOCK');
    const withoutFoliage = await resolve({
      bouquets: 1,
      lines: [
        { itemId: rose.id, quantity: 6, color: null },
        { itemId: eucalyptus.id, quantity: 1, color: null },
      ],
    });
    expect(withoutFoliage.dropped).toBe(1);
    await setCatalogItemAvailability(shop.owner, eucalyptus.id, 'AVAILABLE');

    const both = await resolve({
      bouquets: 1,
      lines: [
        { itemId: rose.id, quantity: 6, color: null },
        { itemId: paper.id, quantity: 1, color: null },
        { itemId: vase.id, quantity: 1, color: null },
      ],
    });
    expect(both.problem).toBe('builder_one_packaging');
    expect(both.pricing).toBeNull();
    const noFlowers = await resolve({
      bouquets: 1,
      lines: [{ itemId: paper.id, quantity: 1, color: null }],
    });
    expect(noFlowers.problem).toBe('builder_needs_flower');
    expect((await resolve({ bouquets: 0, lines: [] })).problem).toBe('builder_needs_flower');
  });
});

describe('il boceto per chi compra', () => {
  it('con i ritagli pronti si disegna; senza o con più di 24 steli no', async () => {
    const sketch = await getStoreDesignerSketch(ana, shop.tenant.slug, {
      bouquets: 1,
      lines: [
        { itemId: rose.id, quantity: 9, color: null },
        { itemId: eucalyptus.id, quantity: 1, color: null },
        { itemId: paper.id, quantity: 1, color: 'pink' },
      ],
    });
    expect(sketch?.contentType).toBe('image/png');
    expect(sketch!.bytes.byteLength).toBeGreaterThan(1000);

    expect(
      await getStoreDesignerSketch(ana, shop.tenant.slug, {
        bouquets: 1,
        lines: [{ itemId: rose.id, quantity: 30, color: null }],
      }),
    ).toBeNull();
    // Un fiore offerto senza ritaglio pronto.
    const carnation = await createCatalogItem(
      shop.owner,
      itemInput({ name: 'Clavel', variety: null }),
    );
    await addCatalogItemPhoto(shop.owner, carnation.id, await flowerPhoto('#e74c3c'), {});
    await setCatalogItemsInDesigner(shop.owner, [carnation.id], true);
    expect((await getStoreDesignerSettings(shop.owner)).withoutCutout).toBe(1);
    expect(
      await getStoreDesignerSketch(ana, shop.tenant.slug, {
        bouquets: 1,
        lines: [{ itemId: carnation.id, quantity: 6, color: null }],
      }),
    ).toBeNull();
  });

  it('con «Disegna il tuo ramo» spento niente boceto', async () => {
    await updateStoreDesigner(shop.owner, { enabled: false });
    expect(
      await getStoreDesignerSketch(ana, shop.tenant.slug, {
        bouquets: 1,
        lines: [{ itemId: rose.id, quantity: 6, color: null }],
      }),
    ).toBeNull();
    expect(await getStoreDesigner(shop.tenant.slug)).toBeNull();
    await updateStoreDesigner(shop.owner, { enabled: true });
  });
});

describe('l’ordine con il ramo disegnato', () => {
  // I componenti si leggono dopo il beforeAll: il disegno si costruisce nei test.
  const designNow = (): StoreDesign => ({
    bouquets: 2,
    lines: [
      { itemId: rose.id, quantity: 9, color: null },
      { itemId: eucalyptus.id, quantity: 1, color: null },
      { itemId: paper.id, quantity: 1, color: 'pink' },
    ],
  });
  // 9 × 35 + 40 + 25 + 80 di manodopera.
  const unitTotal = 31_500 + 4_000 + 2_500 + 8_000;
  let orderId: string;

  it('il modulo d’ordine e la barra «Tu pedido» contano il ramo con i prezzi di adesso', async () => {
    const form = await getCheckoutForm(ana, shop.tenant.slug, { design: designNow() });
    expect(form?.design).toMatchObject({
      bouquets: 2,
      dropped: 0,
      problem: null,
      unitTotalMinor: unitTotal,
      laborMinor: 8_000,
    });
    expect(form!.design!.components.map((row) => [row.name, row.quantity, row.color])).toEqual([
      ['Rosa roja', 9, null],
      ['Eucalipto', 1, null],
      ['Papel coreano', 1, 'pink'],
    ]);
    expect(JSON.stringify(form!.design)).not.toMatch(/costMinor/);
    // Fuori dal pedido (0 rami) il modulo non lo mostra.
    expect(
      (await getCheckoutForm(ana, shop.tenant.slug, { design: { ...designNow(), bouquets: 0 } }))
        ?.design,
    ).toBeNull();

    const store = await getPublicStorefront(shop.tenant.slug, {}, { design: designNow() });
    expect(store?.cart).toEqual({ lines: 1, units: 2, subtotalMinor: 2 * unitTotal });
  });

  it('si ordina con il solo ramo: disegno STOREFRONT, riga del Diseñador, boceto salvato', async () => {
    const submitKey = crypto.randomUUID();
    const before = sketchKeys().length;
    const placed = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      designForm(designNow(), unitTotal, { submitKey }),
      { fromSearch: false },
      deps,
    );
    orderId = placed.orderId;
    const order = await getOrder(shop.owner, orderId);
    expect(order.status).toBe('PENDING_ACCEPTANCE');
    expect(order.totalMinor).toBe(2 * unitTotal);
    expect(order.lines).toHaveLength(1);
    const line = order.lines[0]!;
    expect(line).toMatchObject({
      kind: 'BUILDER',
      quantity: 2,
      unitPriceMinor: unitTotal,
      lineTotalMinor: 2 * unitTotal,
      description: 'Ramo personalizado: 9 Rosa roja, 1 Eucalipto, 1 Papel coreano (rosa)',
      designedByBuyer: true,
      image: { source: 'sketch' },
    });
    expect(line.recipe?.map((row) => [row.name, row.quantity, row.color ?? null])).toEqual([
      ['Rosa roja', 9, null],
      ['Eucalipto', 1, null],
      ['Papel coreano', 1, 'pink'],
    ]);

    const rows = await withTenantContext(db, shop.owner, (tx) =>
      tx.orderLine.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, orderId },
        select: {
          sketchKey: true,
          snapshot: true,
          bouquetConfiguration: { select: { origin: true, createdById: true, totalMinor: true } },
        },
      }),
    );
    expect(rows.bouquetConfiguration).toEqual({
      origin: 'STOREFRONT',
      createdById: ana.userId,
      totalMinor: unitTotal,
    });
    expect(rows.snapshot).toMatchObject({ builder: { origin: 'STOREFRONT', laborMinor: 8_000 } });
    expect(rows.sketchKey).toMatch(
      new RegExp(`^tenants/${shop.owner.tenantId}/order-sketches/[0-9a-f-]+\\.png$`),
    );
    expect(sketchKeys()).toHaveLength(before + 1);
    // La fioreria e chi compra vedono il boceto che ha visto il cliente.
    const image = await getOrderLineImage(shop.owner, orderId, line.id);
    expect(image.contentType).toBe('image/png');
    expect(await getBuyerOrderLineImage(ana, orderId, line.id)).not.toBeNull();
    const tracking = await getPublicOrder(SECRET, placed.trackingPath.split('/').pop());
    expect(tracking?.lines[0]?.hasImage).toBe(true);

    const audit = await auditOf(shop, orderId);
    expect(audit.find((row) => row.action === 'order.placed_online')?.metadata).toMatchObject({
      designed: true,
    });

    // Lo stesso invio una seconda volta: lo stesso ordine, nessun boceto in più.
    const orders = () =>
      withTenantContext(db, shop.owner, (tx) =>
        tx.order.count({ where: { tenantId: shop.owner.tenantId, buyerUserId: ana.userId } }),
      );
    const placedSoFar = await orders();
    const again = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      designForm(designNow(), unitTotal, { submitKey }),
      { fromSearch: false },
      deps,
    );
    expect(again.orderId).toBe(orderId);
    expect(sketchKeys()).toHaveLength(before + 1);
    expect(await orders()).toBe(placedSoFar);

    // Il modulo riaperto con la stessa chiave (tornando indietro dopo l'invio) ma un ordine diverso:
    // è un ordine nuovo, non quello di prima (revisione M9-1).
    const other = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      designForm({ ...designNow(), bouquets: 1 }, unitTotal, { submitKey }),
      { fromSearch: false },
      deps,
    );
    expect(other.orderId).not.toBe(orderId);
    expect((await getOrder(shop.owner, other.orderId)).totalMinor).toBe(unitTotal);
    expect(await orders()).toBe(placedSoFar + 1);
    await cancelOrder(shop.owner, other.orderId, { reason: 'Prueba de la clave de envío' }, deps);
  });

  it('il disegno del cliente non è fra i disegni del Designer', async () => {
    const configId = (
      await withTenantContext(db, shop.owner, (tx) =>
        tx.orderLine.findFirstOrThrow({
          where: { tenantId: shop.owner.tenantId, orderId },
          select: { bouquetConfigurationId: true },
        }),
      )
    ).bouquetConfigurationId!;
    const list = await listBouquetConfigurations(shop.owner);
    expect(list.items.some((item) => item.id === configId)).toBe(false);
    await expect(getBouquetConfiguration(shop.owner, configId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    // Della stessa fioreria: nessun evento di sicurezza.
    expect(await securityEventsFor(configId)).toHaveLength(0);
  });

  it('accettato, l’inventario legge i componenti per i rami dell’ordine', async () => {
    await acceptOnlineOrder(shop.owner, orderId, deps);
    const request = await withTenantContext(db, shop.owner, (tx) =>
      orderStockRequest(tx, shop.owner.tenantId, orderId),
    );
    expect(request).toEqual(
      expect.arrayContaining([
        { catalogItemId: rose.id, quantity: 18 },
        { catalogItemId: eucalyptus.id, quantity: 2 },
        { catalogItemId: paper.id, quantity: 2 },
      ]),
    );
  });

  it('«Pedir de nuevo» rimette il ramo nel disegno, con i rami dell’ordine', async () => {
    await cancelOrder(shop.owner, orderId, { reason: 'Prueba de pedir de nuevo' }, deps);
    // Anche un ordine con il solo ramo disegnato si ripete (revisione M9-1).
    expect((await getBuyerOrder(ana, orderId, { secret: SECRET })).canReorder).toBe(true);
    expect(await buyerReorderLines(ana, orderId)).toEqual({
      shopSlug: shop.tenant.slug,
      lines: [],
      design: {
        bouquets: 2,
        lines: [
          { itemId: rose.id, quantity: 9, color: null },
          { itemId: eucalyptus.id, quantity: 1, color: null },
          { itemId: paper.id, quantity: 1, color: 'pink' },
        ],
      },
      skipped: 0,
    });
    // Anche la riga di «Mis pedidos» (la funzione SQL guarda il ramo disegnato nella vetrina).
    const row = async () =>
      (await listBuyerOrders(ana, SECRET)).find((item) => item.orderId === orderId)?.canReorder;
    expect(await row()).toBe(true);
    // Con «Disegna il tuo ramo» spento il ramo non torna, e un ordine con il solo ramo non si
    // ripete: niente pulsante sulla pagina né sulla riga, e la rotta non apre un modulo vuoto
    // (revisione di M8).
    await updateStoreDesigner(shop.owner, { enabled: false });
    try {
      await expect(buyerReorderLines(ana, orderId)).rejects.toMatchObject({
        reason: 'order_not_reorderable',
      });
      expect((await getBuyerOrder(ana, orderId, { secret: SECRET })).canReorder).toBe(false);
      expect(await row()).toBe(false);
    } finally {
      await updateStoreDesigner(shop.owner, { enabled: true });
    }
  });

  it('se cambia il prezzo o un articolo si esaurisce l’invio si ferma, senza ordine né boceto', async () => {
    const before = sketchKeys().length;
    const count = () =>
      withTenantContext(db, shop.owner, (tx) =>
        tx.order.count({ where: { tenantId: shop.owner.tenantId, buyerUserId: ana.userId } }),
      );
    const orders = await count();
    // Il totale visto non è quello di adesso.
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        designForm(designNow(), unitTotal - 100),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { design: 'designer_changed' } });
    // Senza il totale visto, lo stesso.
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        designForm(designNow(), null),
        {
          fromSearch: false,
        },
        deps,
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await setCatalogItemAvailability(shop.owner, eucalyptus.id, 'OUT_OF_STOCK');
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        designForm(designNow(), unitTotal),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { design: 'designer_changed' } });
    await setCatalogItemAvailability(shop.owner, eucalyptus.id, 'AVAILABLE');
    expect(await count()).toBe(orders);
    expect(sketchKeys()).toHaveLength(before);
  });

  it('il boceto è un aiuto: se non si salva o non si disegna, l’ordine parte con la ricetta', async () => {
    const before = sketchKeys().length;
    const one = { ...designNow(), bouquets: 1 };
    // L'archivio non risponde proprio mentre si salva il boceto.
    const put = vi.spyOn(storage, 'put').mockRejectedValueOnce(new Error('archivio giù'));
    const first = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      designForm(one, unitTotal),
      { fromSearch: false },
      deps,
    );
    put.mockRestore();
    // Un ritaglio che non si legge (un errore dell'archivio, non un file mancante).
    const get = vi.spyOn(storage, 'get').mockRejectedValue(new Error('lettura non riuscita'));
    const second = await placeMarketplaceOrder(
      ana,
      shop.tenant.slug,
      designForm(one, unitTotal),
      { fromSearch: false },
      deps,
    );
    get.mockRestore();
    for (const placed of [first, second]) {
      const order = await getOrder(shop.owner, placed.orderId);
      expect(order.lines[0]).toMatchObject({
        kind: 'BUILDER',
        description: 'Ramo personalizado: 9 Rosa roja, 1 Eucalipto, 1 Papel coreano (rosa)',
        image: null,
      });
      await cancelOrder(shop.owner, placed.orderId, { reason: 'Prueba del boceto' }, deps);
    }
    expect(sketchKeys()).toHaveLength(before);
  });

  it('spento si ferma con il suo messaggio; senza ordini online, quello di sempre', async () => {
    await updateStoreDesigner(shop.owner, { enabled: false });
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        designForm(designNow(), unitTotal),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { design: 'designer_unavailable' } });
    expect((await getCheckoutForm(ana, shop.tenant.slug, { design: designNow() }))?.design).toBe(
      null,
    );
    expect(
      (await getPublicStorefront(shop.tenant.slug, {}, { design: designNow() }))?.cart,
    ).toBeNull();
    await updateOnlineOrderSettings(shop.owner, { ordersEnabled: '', minLeadDays: '1' });
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        designForm(designNow(), unitTotal),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ reason: 'checkout_closed' } satisfies Partial<ConflictError>);
    await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
    await updateStoreDesigner(shop.owner, { enabled: true });
  });

  it('A↔B: un articolo di un’altra fioreria nel disegno ferma l’invio; l’ordine non si vede da B', async () => {
    const mixed: StoreDesign = {
      bouquets: 1,
      lines: [
        { itemId: rose.id, quantity: 6, color: null },
        { itemId: roseB.id, quantity: 3, color: null },
      ],
    };
    const form = await getCheckoutForm(ana, shop.tenant.slug, { design: mixed });
    expect(form?.design?.dropped).toBe(1);
    expect(form!.design!.components.map((row) => row.itemId)).toEqual([rose.id]);
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        designForm(mixed, 6 * 3_500 + 8_000),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { design: 'designer_changed' } });
    // Il boceto con un articolo di B non si disegna in A.
    expect(
      await getStoreDesignerSketch(ana, shop.tenant.slug, {
        bouquets: 1,
        lines: [{ itemId: roseB.id, quantity: 6, color: null }],
      }),
    ).toBeNull();
    // L'ordine di A con il ramo disegnato non esiste per B: 404 con l'evento di sicurezza.
    await expect(getOrder(other.owner, orderId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await securityEventsFor(orderId)).toHaveLength(1);
    const lineId = (await getOrder(shop.owner, orderId)).lines[0]!.id;
    await expect(getOrderLineImage(other.owner, orderId, lineId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('catalogo.csv dice quali articoli sono in «Diseña tu ramo»', async () => {
    const entries = unzipSync((await exportTenantData(shop.owner)).bytes);
    const [header, ...rows] = parseCsv(
      strFromU8(entries['catalogo.csv']!).replace(/^\uFEFF/, ''),
      ',',
    );
    const column = header!.indexOf('En «Diseña tu ramo»');
    expect(column).toBeGreaterThan(-1);
    const byId = new Map(rows.map((row) => [row[0], row[column]]));
    expect(byId.get(rose.id)).toBe('sí');
    expect(byId.get(tulip.id)).toBe('no');
  });
});
