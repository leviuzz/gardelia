import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { addDays, todayInTimeZone } from '@floral/domain';
import {
  ForbiddenError,
  MemoryStorage,
  NotFoundError,
  addDeliveryWindow,
  createCareSlot,
  getCareSettings,
  getCareSetupStatus,
  getDeliverySettings,
  getOnlineStoreSettings,
  listCalendarOccasions,
  setBackgroundRemover,
  setObjectStorage,
  updateCareSettings,
  updateDeliverySettings,
  updateOnlineStore,
} from '../src/index';
import {
  TEST_BOUQUETS,
  TEST_CATALOG,
  TEST_CONTRACT_NOTE,
  TEST_CUSTOMERS,
  TEST_ORDER_NOTE,
  TEST_QUOTE_TITLE,
  TEST_SELF_CUSTOMER,
  TEST_SKU_PREFIX,
  assignTenantPlan,
  fillTestShop,
  placeholderTestPhoto,
  testBouquetRecipeLines,
  testPhotoPrompt,
  type TestCatalogItem,
} from '../src/platform';
import { createTestShop, type TestShop } from '../src/testing';

/**
 * Dati di prova di una fioreria (CLI di piattaforma, ADR-049): passa dai servizi veri, solo per
 * un amministratore che è anche proprietario o manager di quella fioreria, e rilanciata non
 * duplica nulla.
 */

const db = getDb();
const storage = new MemoryStorage();
const WITH_PHOTO = TEST_CATALOG.filter((item) => item.photo !== null).length;
const DATES = TEST_CUSTOMERS.reduce((sum, customer) => sum + customer.occasions.length, 0) + 1;
let shop: TestShop;
let other: TestShop;

async function makePlatformAdmin(userId: string) {
  await withSystemContext(db, { reason: 'test: amministratore di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: userId }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
}

async function countsOf(target: TestShop) {
  const ctx = target.owner;
  return withTenantContext(db, ctx, async (tx) => ({
    customers: await tx.customer.count({ where: { tenantId: ctx.tenantId } }),
    occasions: await tx.customerOccasion.count({ where: { tenantId: ctx.tenantId } }),
    items: await tx.catalogItem.count({ where: { tenantId: ctx.tenantId } }),
    photos: await tx.catalogItemPhoto.count({ where: { tenantId: ctx.tenantId } }),
  }));
}

beforeAll(async () => {
  setObjectStorage(storage);
  // Niente scontorni qui: li prova photos.test.ts.
  setBackgroundRemover(null);
  shop = await createTestShop('Florería Datos de Prueba');
  other = await createTestShop('Florería Ajena');
  await makePlatformAdmin(shop.tenant.owner.id);
});

afterAll(async () => {
  setObjectStorage(null);
  setBackgroundRemover(undefined);
  await disconnectDb();
});

describe('dati di prova di una fioreria', () => {
  it('aggiunge clienti con date, prodotti e foto; rilanciata non duplica nulla', async () => {
    const photo = vi.fn(placeholderTestPhoto);
    const input = { operatorEmail: shop.tenant.owner.email, tenantSlug: shop.tenant.slug, photo };

    const first = await fillTestShop(input);
    expect(first.tenantId).toBe(shop.owner.tenantId);
    expect(first.customers).toEqual({ created: TEST_CUSTOMERS.length + 1, existing: 0 });
    expect(first.dates).toBe(DATES);
    expect(first.items).toEqual({ created: TEST_CATALOG.length, existing: 0 });
    expect(first.photos).toEqual({ added: WITH_PHOTO, existing: 0, failed: 0 });
    expect(await countsOf(shop)).toEqual({
      customers: TEST_CUSTOMERS.length + 1,
      occasions: DATES,
      // I prodotti di prova e i ramos del negozio (02/12).
      items: TEST_CATALOG.length + TEST_BOUQUETS.length,
      // Foto e miniatura sono una riga sola.
      photos: WITH_PHOTO,
    });

    const again = await fillTestShop(input);
    expect(again.customers).toEqual({ created: 0, existing: TEST_CUSTOMERS.length + 1 });
    expect(again.dates).toBe(0);
    expect(again.items).toEqual({ created: 0, existing: TEST_CATALOG.length });
    expect(again.photos).toEqual({ added: 0, existing: WITH_PHOTO, failed: 0 });
    // Nessuna foto generata (e pagata) due volte.
    expect(photo).toHaveBeenCalledTimes(WITH_PHOTO);
    expect((await countsOf(shop)).customers).toBe(TEST_CUSTOMERS.length + 1);
  });

  it('il calendario dei prossimi giorni si riempie; la promo può arrivare solo all’operatore', async () => {
    const ctx = shop.owner;
    const today = todayInTimeZone(ctx.timezone);
    const events = await listCalendarOccasions(ctx, { from: today, to: addDays(today, 30) });
    expect(events.length).toBeGreaterThanOrEqual(10);
    expect(events.map((event) => event.customerName)).toContain(TEST_SELF_CUSTOMER);

    // Email inventate senza consenso: la promo automatica non scrive a indirizzi falsi.
    const consenting = await withTenantContext(db, ctx, (tx) =>
      tx.customer.findMany({
        where: { tenantId: ctx.tenantId, marketingConsent: true },
        select: { displayName: true, email: true },
      }),
    );
    expect(consenting).toEqual([
      { displayName: TEST_SELF_CUSTOMER, email: shop.tenant.owner.email },
    ]);
    const others = await withTenantContext(db, ctx, (tx) =>
      tx.customer.findMany({
        where: { tenantId: ctx.tenantId, displayName: { not: TEST_SELF_CUSTOMER } },
        select: { email: true, tags: true },
      }),
    );
    expect(others.every((customer) => customer.email?.endsWith('@example.com'))).toBe(true);
    expect(others.every((customer) => customer.tags.includes('prueba'))).toBe(true);
  });

  it('i prodotti hanno codice PRB-, specie per fiori e verde e prezzi in pesos', async () => {
    const ctx = shop.owner;
    const items = await withTenantContext(db, ctx, (tx) =>
      tx.catalogItem.findMany({
        where: { tenantId: ctx.tenantId },
        select: { sku: true, type: true, currency: true, canonicalFlowerId: true },
      }),
    );
    expect(items.every((item) => item.sku?.startsWith(TEST_SKU_PREFIX))).toBe(true);
    expect(items.every((item) => item.currency === 'MXN')).toBe(true);
    const plants = items.filter((item) => item.type === 'CUT_FLOWER' || item.type === 'FOLIAGE');
    expect(plants.length).toBe(WITH_PHOTO);
    expect(plants.every((item) => item.canonicalFlowerId !== null)).toBe(true);
  });

  it('una foto che non riesce non ferma le altre', async () => {
    const third = await createTestShop('Florería Fotos Fallidas');
    await makePlatformAdmin(third.tenant.owner.id);
    const failing = (item: TestCatalogItem) =>
      item.sku === `${TEST_SKU_PREFIX}GIRASOL`
        ? Promise.reject(new Error('generatore non disponibile'))
        : placeholderTestPhoto(item);
    const result = await fillTestShop({
      operatorEmail: third.tenant.owner.email,
      tenantSlug: third.tenant.slug,
      photo: failing,
    });
    expect(result.photos).toEqual({ added: WITH_PHOTO - 1, existing: 0, failed: 1 });
    expect(result.items.created).toBe(TEST_CATALOG.length);
  });

  it('chi non è amministratore della piattaforma non può usarla', async () => {
    await expect(
      fillTestShop({ operatorEmail: shop.managerUser.email, tenantSlug: shop.tenant.slug }),
    ).rejects.toMatchObject({ reason: 'platform_admin_required' });
  });

  it('solo una fioreria di cui l’operatore è proprietario o manager', async () => {
    // L'amministratore non entra nella fioreria di un altro: 404, e lì non cambia nulla.
    await expect(
      fillTestShop({ operatorEmail: shop.tenant.owner.email, tenantSlug: other.tenant.slug }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await countsOf(other)).toEqual({ customers: 0, occasions: 0, items: 0, photos: 0 });

    // Lo staff (anche se amministratore della piattaforma) non scrive catalogo e clienti.
    await makePlatformAdmin(shop.staffUser.id);
    await expect(
      fillTestShop({ operatorEmail: shop.staffUser.email, tenantSlug: shop.tenant.slug }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('la foto si chiede su fondo liso, senza testo (grigio chiaro per i fiori bianchi)', () => {
    const rose = TEST_CATALOG.find((item) => item.sku === `${TEST_SKU_PREFIX}ROSA-ROJA`)!;
    const white = TEST_CATALOG.find((item) => item.sku === `${TEST_SKU_PREFIX}ROSA-BLANCA`)!;
    expect(testPhotoPrompt(rose)).toContain('plain pure white seamless background');
    expect(testPhotoPrompt(white)).toContain('plain light grey seamless background');
    for (const item of [rose, white]) {
      expect(testPhotoPrompt(item)).toContain('no text, no watermark');
      expect(testPhotoPrompt(item)).toContain(item.photo!);
    }
  });
});

/**
 * Seconda parte (02/12): Floral Care, consegne, negozio online, ordini al banco e preventivi.
 * Passa dai servizi veri, rilanciata non duplica nulla e non tocca le impostazioni già salvate.
 */
describe('dati di prova: Floral Care, consegne, negozio, ordini e preventivi', () => {
  async function adminShop(name: string): Promise<TestShop> {
    const created = await createTestShop(name);
    await makePlatformAdmin(created.tenant.owner.id);
    return created;
  }
  const inputFor = (target: TestShop) => ({
    operatorEmail: target.tenant.owner.email,
    tenantSlug: target.tenant.slug,
  });

  it('il primo giro prepara tutto; il secondo non duplica nulla', async () => {
    const fresh = await adminShop('Florería Lista para Probar');
    const ctx = fresh.owner;
    const first = await fillTestShop(inputFor(fresh));
    expect(first.flows.care.status).toBe('done');
    expect(first.flows.delivery.status).toBe('done');
    expect(first.flows.store.status).toBe('done');
    expect(first.flows.orders).toEqual({ status: 'done', created: 6 });
    expect(first.flows.quotes).toEqual({ status: 'done', created: 3 });

    // Floral Care: offerta pronta e un contratto confermato con 4 piante e le visite in agenda.
    expect(await getCareSetupStatus(ctx)).toMatchObject({ ready: true, activeSlots: 3 });
    const care = await withTenantContext(db, ctx, async (tx) => ({
      contracts: await tx.customerSubscription.findMany({
        where: { tenantId: ctx.tenantId, kind: 'CARE' },
        select: {
          id: true,
          status: true,
          notes: true,
          customer: { select: { displayName: true } },
        },
      }),
      plants: await tx.carePlant.count({ where: { tenantId: ctx.tenantId, status: 'ACTIVE' } }),
      visits: await tx.careVisit.count({ where: { tenantId: ctx.tenantId, status: 'SCHEDULED' } }),
    }));
    expect(care.contracts).toEqual([
      expect.objectContaining({
        status: 'ACTIVE',
        notes: TEST_CONTRACT_NOTE,
        customer: { displayName: TEST_SELF_CUSTOMER },
      }),
    ]);
    expect(care.plants).toBe(4);
    expect(care.visits).toBeGreaterThan(0);

    // Consegne e negozio: fasce, costo, telefono, pagamenti, ramos online, pubblicato.
    const delivery = await getDeliverySettings(ctx);
    expect(delivery.windows).toHaveLength(3);
    expect(delivery.defaultFeeMinor).toBe(8000);
    const store = await getOnlineStoreSettings(ctx);
    expect(store).toMatchObject({ isPublished: true, ordersEnabled: true, blockers: [] });
    expect([...store.paymentMethods].sort()).toEqual(['CASH', 'TRANSFER']);
    const bouquets = await withTenantContext(db, ctx, (tx) =>
      tx.catalogItem.findMany({
        where: { tenantId: ctx.tenantId, sku: { in: TEST_BOUQUETS.map((item) => item.sku) } },
        select: { sku: true, isOnline: true, featuredAt: true },
      }),
    );
    expect(bouquets).toHaveLength(TEST_BOUQUETS.length);
    expect(bouquets.every((item) => item.isOnline)).toBe(true);
    expect(bouquets.filter((item) => item.featuredAt !== null)).toHaveLength(
      TEST_BOUQUETS.filter((item) => item.featured).length,
    );
    for (const bouquet of TEST_BOUQUETS) {
      expect(await testBouquetRecipeLines(ctx, bouquet.sku)).toBe(bouquet.recipe.length);
    }

    // Ordini al banco in stati diversi, con i pagamenti; preventivi in bozza, inviato, accettato.
    const orders = await withTenantContext(db, ctx, (tx) =>
      tx.order.findMany({
        where: { tenantId: ctx.tenantId },
        select: { status: true, notes: true, totalMinor: true, paidMinor: true },
      }),
    );
    expect(orders.map((order) => order.status).sort()).toEqual([
      'CONFIRMED',
      'CONFIRMED',
      'DELIVERED',
      'DRAFT',
      'IN_PREPARATION',
      'PICKED_UP',
    ]);
    const confirmed = orders.filter((order) => order.status !== 'DRAFT');
    expect(confirmed.every((order) => order.notes === TEST_ORDER_NOTE)).toBe(true);
    for (const order of confirmed) {
      const expected =
        order.status === 'DELIVERED' || order.status === 'PICKED_UP'
          ? order.totalMinor
          : order.status === 'IN_PREPARATION'
            ? Math.floor(order.totalMinor / 2)
            : 0;
      expect(order.paidMinor).toBe(expected);
    }
    const quotes = await withTenantContext(db, ctx, (tx) =>
      tx.quote.findMany({
        where: { tenantId: ctx.tenantId },
        select: { title: true, status: true },
        orderBy: { title: 'asc' },
      }),
    );
    expect(quotes).toEqual([
      { title: `${TEST_QUOTE_TITLE} 1`, status: 'DRAFT' },
      { title: `${TEST_QUOTE_TITLE} 2`, status: 'SENT' },
      { title: `${TEST_QUOTE_TITLE} 3`, status: 'ACCEPTED' },
    ]);

    // Rilanciata: niente di nuovo, da nessuna parte.
    const again = await fillTestShop(inputFor(fresh));
    for (const outcome of Object.values(again.flows)) {
      expect(outcome).toEqual({ status: 'existing', created: 0 });
    }
    const counts = await withTenantContext(db, ctx, async (tx) => ({
      contracts: await tx.customerSubscription.count({ where: { tenantId: ctx.tenantId } }),
      orders: await tx.order.count({ where: { tenantId: ctx.tenantId } }),
      quotes: await tx.quote.count({ where: { tenantId: ctx.tenantId } }),
      addresses: await tx.customerAddress.count({ where: { tenantId: ctx.tenantId } }),
    }));
    expect(counts).toEqual({ contracts: 1, orders: 6, quotes: 3, addresses: 4 });
  });

  it('non sovrascrive quello che la fioreria ha già impostato', async () => {
    const ready = await adminShop('Florería Ya Configurada');
    const ctx = ready.owner;
    await updateCareSettings(ctx, {
      visitFee: '999',
      careFeeSmall: '',
      careFeeMedium: '',
      careFeeLarge: '',
      frequencies: ['MONTHLY_1'],
      maxDistanceKm: '',
      minNoticeHours: '48',
      missedVisitPolicy: 'RECOVER',
      deadPlantPolicy: 'INCLUDED',
      termsText: '',
    });
    const slot = await createCareSlot(ctx, {
      weekday: '2',
      start: '10:00',
      end: '11:00',
      capacity: '1',
    });
    await addDeliveryWindow(ctx, { start: '08:00', end: '09:00' });
    await updateDeliverySettings(ctx, { closedWeekdays: ['0'], defaultFee: '50' });
    await updateOnlineStore(ctx, {
      description: 'Mi descripción',
      paymentMethods: ['CARD_IN_STORE'],
      paymentInstructions: 'Pago con tarjeta en la tienda.',
    });

    const result = await fillTestShop(inputFor(ready));
    expect(result.flows.care.status).toBe('done');

    const settings = await getCareSettings(ctx);
    expect(settings.visitFeeMinor).toBe(99900);
    expect(settings.frequencies).toEqual(['MONTHLY_1']);
    expect(settings.slots.filter((item) => item.active).map((item) => item.id)).toEqual([slot.id]);
    // Il contratto usa l'unica frequenza e l'unica fascia della fioreria.
    const contract = await withTenantContext(db, ctx, (tx) =>
      tx.customerSubscription.findFirstOrThrow({
        where: { tenantId: ctx.tenantId, kind: 'CARE' },
        select: { status: true, frequency: true },
      }),
    );
    expect(contract).toEqual({ status: 'ACTIVE', frequency: 'MONTHLY_1' });

    const delivery = await getDeliverySettings(ctx);
    expect(delivery.windows.map((window) => window.start)).toEqual(['08:00']);
    expect(delivery.defaultFeeMinor).toBe(5000);
    expect(delivery.closedWeekdays).toEqual([0]);
    const store = await getOnlineStoreSettings(ctx);
    expect(store.description).toBe('Mi descripción');
    expect(store.paymentMethods).toEqual(['CARD_IN_STORE']);
  });

  it('senza Floral Care nel piano salta quella parte e fa le altre', async () => {
    const basic = await adminShop('Florería Esencial de Prueba');
    await assignTenantPlan({
      operatorEmail: basic.tenant.owner.email,
      tenantSlug: basic.tenant.slug,
      planCode: 'ESSENTIAL',
      status: 'ACTIVE',
    });
    const result = await fillTestShop(inputFor(basic));
    expect(result.flows.care).toEqual({ status: 'no_plan', created: 0 });
    expect(result.flows.store.status).toBe('done');
    expect(result.flows.orders).toEqual({ status: 'done', created: 6 });
    expect(result.flows.quotes).toEqual({ status: 'done', created: 3 });
    const contracts = await withTenantContext(db, basic.owner, (tx) =>
      tx.customerSubscription.count({ where: { tenantId: basic.owner.tenantId } }),
    );
    expect(contracts).toBe(0);
  });

  it('un’altra fioreria resta intatta', async () => {
    const counts = await withTenantContext(db, other.owner, async (tx) => ({
      contracts: await tx.customerSubscription.count({ where: { tenantId: other.owner.tenantId } }),
      orders: await tx.order.count({ where: { tenantId: other.owner.tenantId } }),
      quotes: await tx.quote.count({ where: { tenantId: other.owner.tenantId } }),
      windows: await tx.deliveryWindow.count({ where: { tenantId: other.owner.tenantId } }),
    }));
    expect(counts).toEqual({ contracts: 0, orders: 0, quotes: 0, windows: 0 });
  });
});
