import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import type * as Domain from '@floral/domain';
import {
  addDays,
  dayOfWeek,
  serializeDesign,
  toIsoDate,
  todayInTimeZone,
  type PlanEntitlements,
  type StoreDesign,
} from '@floral/domain';
import {
  ChromaKeyBackgroundRemover,
  MemoryMailer,
  MemoryStorage,
  PlanRequiredError,
  ValidationError,
  addCatalogItemPhoto,
  addDeliveryWindow,
  createCatalogItem,
  getPublicStorefront,
  getStoreDesigner,
  getStoreDesignerSettings,
  placeMarketplaceOrder,
  setBackgroundRemover,
  setCatalogItemsInDesigner,
  setObjectStorage,
  setOnlineStorePublished,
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
import { assignTenantPlan } from '../src/platform';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * «Disegna il tuo ramo» (M9-1, ADR-092) vive con il Designer di bouquet del piano. Nella fase di
 * prova (D-29) i piani non limitano le funzioni: qui si rimettono i piani veri, come dopo la prova
 * (D-23), per vedere che senza il Designer nel piano il ramo disegnato si spegne per chi compra anche
 * con l'interruttore rimasto acceso, e che la fioreria lo vede e lo può solo spegnere.
 */
vi.mock('@floral/domain', async (importOriginal) => {
  const actual = await importOriginal<typeof Domain>();
  return {
    ...actual,
    effectiveEntitlements: (plan: PlanEntitlements) => actual.effectiveEntitlements(plan, true),
  };
});

const db = getDb();
const storage = new MemoryStorage();
const remover = new ChromaKeyBackgroundRemover();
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

let admin: TestUser;
let shop: TestShop;
let rose: CatalogItemDto;
let ana: BuyerContext;

function setPlan(status: 'PILOT' | 'CANCELLED') {
  return assignTenantPlan({
    operatorEmail: admin.email,
    tenantSlug: shop.tenant.slug,
    planCode: 'PLUS',
    status,
  });
}

function openDay() {
  let day = addDays(todayInTimeZone('America/Mexico_City'), 1);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return day;
}

beforeAll(async () => {
  setObjectStorage(storage);
  setBackgroundRemover(remover);
  const user = await createTestUser(db, { name: 'Equipo de plataforma' });
  await withSystemContext(db, { reason: 'test: promuove admin di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: user.id }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
  admin = user;
  shop = await createTestShop('Florería del Plan');
  await setPlan('PILOT');

  await updateTenantProfile(shop.owner, {
    displayName: 'Florería del Plan',
    contactEmail: `contacto-${shop.tenant.slug}@example.com`,
    contactPhone: '449 555 0100',
    timezone: 'America/Mexico_City',
  });
  await updateDeliverySettings(shop.owner, { closedWeekdays: ['0'], defaultFee: '80' });
  await addDeliveryWindow(shop.owner, { start: '09:00', end: '12:00' });
  await updateOnlineStore(shop.owner, {
    description: '',
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 012 180 0000 0000 0000',
  });
  await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
  await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'BOUQUET',
      name: 'Ramo de la casa',
      saleUnit: 'PIECE',
      variety: null,
      colors: [],
      isOnline: true,
    }),
  );
  await setOnlineStorePublished(shop.owner, true);

  rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja', priceMinor: 3_500 }));
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><rect width="900" height="700" fill="#d9d9d9"/><circle cx="450" cy="330" r="150" fill="#c0392b"/></svg>',
  );
  await addCatalogItemPhoto(
    shop.owner,
    rose.id,
    new Uint8Array(await sharp(svg).jpeg().toBuffer()),
    {},
  );
  expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId, remover })).toBe('succeeded');
  setBackgroundRemover(null);
  await setCatalogItemsInDesigner(shop.owner, [rose.id], true);
  await updateStoreDesigner(shop.owner, { enabled: true });

  const buyer = await createTestUser(db, { name: 'Ana del Plan' });
  ana = { userId: buyer.id, country: 'MX' };
});

afterAll(async () => {
  setBackgroundRemover(null);
  await disconnectDb();
});

describe('senza il Designer di bouquet nel piano', () => {
  const design = (): StoreDesign => ({
    bouquets: 1,
    lines: [{ itemId: rose.id, quantity: 6, color: null }],
  });

  it('con il piano la pagina e la scheda in vetrina ci sono', async () => {
    expect(await getStoreDesigner(shop.tenant.slug)).not.toBeNull();
    expect((await getPublicStorefront(shop.tenant.slug, {}))?.designerAvailable).toBe(true);
    expect(await getStoreDesignerSettings(shop.owner)).toMatchObject({
      enabled: true,
      included: true,
    });
  });

  it('perso il piano, chi compra non lo vede né lo ordina, anche con l’interruttore acceso', async () => {
    await setPlan('CANCELLED');
    expect(await getStoreDesigner(shop.tenant.slug)).toBeNull();
    expect((await getPublicStorefront(shop.tenant.slug, {}))?.designerAvailable).toBe(false);
    await expect(
      placeMarketplaceOrder(
        ana,
        shop.tenant.slug,
        {
          design: serializeDesign(design()),
          designTotal: String(6 * 3_500),
          fulfillmentMode: 'PICKUP',
          scheduledDate: toIsoDate(openDay()),
          window: '',
          contactPhone: '449 555 0101',
          submitKey: crypto.randomUUID(),
        },
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { design: 'designer_unavailable' } });
  });

  it('la fioreria vede la scheda spenta per i clienti e può solo spegnerla', async () => {
    expect(await getStoreDesignerSettings(shop.owner)).toMatchObject({
      enabled: true,
      included: false,
    });
    // Accendere (o «Offri») vuole il piano; spegnere e «Togli» valgono sempre.
    await expect(updateStoreDesigner(shop.owner, { enabled: true })).rejects.toBeInstanceOf(
      PlanRequiredError,
    );
    await expect(setCatalogItemsInDesigner(shop.owner, [rose.id], true)).rejects.toBeInstanceOf(
      PlanRequiredError,
    );
    expect(await setCatalogItemsInDesigner(shop.owner, [rose.id], false)).toEqual({
      changed: 1,
      skipped: 0,
    });
    await updateStoreDesigner(shop.owner, { enabled: false });
    expect(await getStoreDesignerSettings(shop.owner)).toMatchObject({
      enabled: false,
      included: false,
    });
    // Un input sbagliato resta un errore di validazione, con o senza il piano.
    await expect(updateStoreDesigner(shop.owner, { enabled: 'yes' })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});
