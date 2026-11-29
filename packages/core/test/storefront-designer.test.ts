import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import type { StoreDesign } from '@floral/domain';
import {
  ChromaKeyBackgroundRemover,
  type ConflictError,
  ForbiddenError,
  MemoryStorage,
  NotFoundError,
  addCatalogItemPhoto,
  addDeliveryWindow,
  archiveCatalogItemPhoto,
  createCatalogItem,
  getStoreDesigner,
  getStoreDesignerItemPhoto,
  getStoreDesignerSettings,
  getStoreDesignerSketch,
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
} from '../src/index';
import { processNextAiJob } from '../src/ai/worker';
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
