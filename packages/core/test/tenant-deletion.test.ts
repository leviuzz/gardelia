import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  disconnectDb,
  getDb,
  withSystemContext,
  withTenantContext,
  withUserContext,
} from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { todayInTimeZone } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  MemoryStorage,
  NotFoundError,
  ValidationError,
  addCatalogItemPhoto,
  addStorefrontServicePhoto,
  addCatalogItemToOrder,
  cancelMarketplaceOrder,
  cancelOrder,
  confirmDraftOrder,
  addCatalogSize,
  addCatalogExtra,
  createCatalogItem,
  createCustomer,
  createDraftOrder,
  exportBuyerData,
  getTenantDeletionOverview,
  listBuyerOrders,
  listTenantsPendingDeletion,
  listBuyerOccasions,
  listUserTenants,
  openBuyerAccount,
  placeMarketplaceOrder,
  purgeDeletedTenants,
  repeatOrder,
  requestTenantDeletion,
  resolveTenantContext,
  restoreTenant,
  setObjectStorage,
  setOnlineStorePublished,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateStoreArrange,
  updateTenantProfile,
  type ObjectStorage,
  type OrderMailDeps,
  type TenantContext,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * "Eliminar florería" (ADR-074): solo il titolare, scrivendo il nome, senza ordini in corso; la
 * fioreria sparisce subito per tutti, si recupera per 30 giorni, poi la manutenzione la cancella con
 * i suoi file. Isolamento: il titolare di un'altra fioreria non la vede e non la recupera.
 */

const db = getDb();
const storage = new MemoryStorage();
const mailer = new MemoryMailer();
const mail = { mailer, restoreUrl: 'http://localhost:3000/app' };

function tomorrow(): string {
  const today = todayInTimeZone('America/Mexico_City');
  const date = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  return date.toISOString().slice(0, 10);
}

const pickup = () => ({
  fulfillmentMode: 'PICKUP',
  scheduledDate: tomorrow(),
  windowStart: '',
  windowEnd: '',
  customerAddressId: '',
  recipientName: '',
  recipientPhone: '',
  deliveryNotes: '',
  cardMessage: '',
  cardSignature: '',
  deliveryFee: '',
  notes: '',
});

async function confirmedOrder(shop: TestShop): Promise<string> {
  const customer = await createCustomer(shop.owner, {
    type: 'PERSON',
    displayName: 'Cliente Eliminación',
    legalName: null,
    taxId: null,
    email: null,
    phone: '+524495550199',
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  });
  const item = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa de prueba' }));
  const { id } = await createDraftOrder(shop.owner, { customerId: customer.id });
  await addCatalogItemToOrder(shop.owner, id, { catalogItemId: item.id, quantity: '3' });
  await confirmDraftOrder(shop.owner, id, pickup());
  return id;
}

async function tenantExists(tenantId: string): Promise<boolean> {
  const count = await withSystemContext(db, { reason: 'test: esiste la fioreria?' }, (tx) =>
    tx.tenant.count({ where: { id: tenantId } }),
  );
  return count === 1;
}

/** La data della cancellazione è passata (come dopo 30 giorni). */
async function makeDue(tenantId: string): Promise<void> {
  const past = new Date(Date.now() - 60 * 1000);
  await withSystemContext(db, { reason: 'test: 30 giorni passati' }, (tx) =>
    tx.tenant.update({
      where: { id: tenantId },
      data: { deletionRequestedAt: new Date(past.getTime() - 31 * 86_400_000), deleteAfter: past },
    }),
  );
}

let other: TestShop;

beforeAll(() => {
  setObjectStorage(storage);
});

afterAll(async () => {
  setObjectStorage(null);
  await disconnectDb();
});

describe('chi può eliminare e quando', () => {
  let shop: TestShop;

  beforeAll(async () => {
    shop = await createTestShop('Florería Para Eliminar');
    other = await createTestShop('Florería Vecina');
  });

  it('solo il titolare; un ordine in corso blocca finché non si chiude', async () => {
    await expect(getTenantDeletionOverview(shop.manager)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      requestTenantDeletion(shop.manager, { confirmName: 'Florería Para Eliminar' }, null),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const orderId = await confirmedOrder(shop);
    expect(await getTenantDeletionOverview(shop.owner)).toMatchObject({
      blockers: ['tenant_deletion_open_orders'],
      openOrders: 1,
      graceDays: 30,
    });
    await expect(
      requestTenantDeletion(shop.owner, { confirmName: 'Florería Para Eliminar' }, null),
    ).rejects.toMatchObject({ reason: 'tenant_deletion_open_orders' });
    expect(ConflictError).toBeDefined();

    await cancelOrder(shop.owner, orderId, { reason: 'Prueba de eliminación' });
    expect((await getTenantDeletionOverview(shop.owner)).blockers).toEqual([]);
  });

  it('si conferma scrivendo il nome della fioreria', async () => {
    await expect(
      requestTenantDeletion(shop.owner, { confirmName: 'Florería Vecina' }, null),
    ).rejects.toMatchObject({ fieldErrors: { confirmName: 'tenant_deletion_name_mismatch' } });
    expect(ValidationError).toBeDefined();
  });

  it("dopo la richiesta sparisce per tutti, la tienda si spegne e i titolari ricevono un'email", async () => {
    const { deleteAfter } = await requestTenantDeletion(
      shop.owner,
      { confirmName: '  florería para eliminar ' },
      mail,
    );
    const days = (deleteAfter.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);

    const slug = shop.tenant.slug;
    for (const ctx of [shop.owner, shop.manager, shop.staff]) {
      expect(await resolveTenantContext({ userId: ctx.userId, slug })).toBeNull();
    }
    expect((await listUserTenants(shop.owner.userId)).map((t) => t.slug)).not.toContain(slug);
    // Solo il titolare la vede, per recuperarla; il manager no.
    expect(await listTenantsPendingDeletion(shop.owner.userId)).toEqual([
      expect.objectContaining({ slug, displayName: 'Florería Para Eliminar' }),
    ]);
    expect(await listTenantsPendingDeletion(shop.manager.userId)).toEqual([]);

    const store = await withSystemContext(db, { reason: 'test: tienda spenta' }, (tx) =>
      tx.onlineStore.findMany({ where: { tenantId: shop.owner.tenantId } }),
    );
    expect(store.every((row) => !row.isPublished)).toBe(true);
    const email = mailer.sent.find((message) => message.category === 'tenant_deletion_scheduled');
    expect(email?.subject).toContain('Florería Para Eliminar se eliminará el');
    expect(email?.text).toContain('http://localhost:3000/app');
  });

  it("la recupera solo il titolare, non il manager né il titolare di un'altra fioreria", async () => {
    const slug = shop.tenant.slug;
    await expect(restoreTenant({ userId: shop.manager.userId, slug })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(restoreTenant({ userId: other.owner.userId, slug })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(restoreTenant({ userId: shop.owner.userId, slug })).resolves.toEqual({ slug });
    expect(await resolveTenantContext({ userId: shop.staff.userId, slug })).not.toBeNull();
    expect(await listTenantsPendingDeletion(shop.owner.userId)).toEqual([]);
    // Una seconda volta non c'è più niente da recuperare.
    await expect(restoreTenant({ userId: shop.owner.userId, slug })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('cancellazione definitiva (manutenzione)', () => {
  async function jpeg(): Promise<Uint8Array> {
    return new Uint8Array(
      await sharp({
        create: { width: 900, height: 900, channels: 3, background: { r: 190, g: 40, b: 60 } },
      })
        .jpeg()
        .toBuffer(),
    );
  }

  it("dopo 30 giorni si cancellano dati e foto; resta solo l'evento di piattaforma", async () => {
    const shop = await createTestShop('Florería Que Se Va');
    const rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa con foto' }));
    await addCatalogItemPhoto(shop.owner, rose.id, await jpeg(), {});
    // M2-1: un gruppo di tamaños (il principale e un tamaño) va via con la fioreria.
    const group = await createCatalogItem(
      shop.owner,
      itemInput({ type: 'BOUQUET', name: 'Ramo con tamaños', saleUnit: 'PIECE', variety: null }),
    );
    await addCatalogSize(shop.owner, group.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: 'Chico',
      priceMinor: 9000,
    });
    // M2-2: un complemento del ramo e la carta della confezione vanno via con la fioreria (la
    // carta è legata al negozio senza CASCADE: non deve bloccare la cancellazione).
    const vase = await createCatalogItem(
      shop.owner,
      itemInput({ type: 'CONTAINER', name: 'Florero', saleUnit: 'PIECE', variety: null }),
    );
    await addCatalogExtra(shop.owner, group.id, { extraItemId: vase.id });
    const paper = await createCatalogItem(
      shop.owner,
      itemInput({ type: 'PACKAGING', name: 'Papel', saleUnit: 'PIECE', variety: null }),
    );
    await updateStoreArrange(shop.owner, {
      enabled: true,
      feeMinor: 8000,
      paperItemId: paper.id,
    });
    const prefix = `tenants/${shop.owner.tenantId}/`;
    expect([...storage.objects.keys()].some((key) => key.startsWith(prefix))).toBe(true);
    // M3: la foto di un messaggio di un ordine va via con la fioreria.
    const orderId = await confirmedOrder(shop);
    await cancelOrder(shop.owner, orderId, { reason: 'Prueba de eliminación' });
    const messageKeys = [
      `${prefix}order-messages/${orderId}-foto.jpg`,
      `${prefix}order-messages/${orderId}-foto-thumb.jpg`,
    ];
    for (const key of messageKeys) await storage.put(key, await jpeg());
    await withTenantContext(db, shop.owner, (tx) =>
      tx.orderMessage.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          authorKind: 'SHOP',
          authorUserId: shop.owner.userId,
          body: '',
          photoKey: messageKeys[0]!,
          photoThumbKey: messageKeys[1]!,
          photoWidth: 900,
          photoHeight: 900,
          submitKey: crypto.randomUUID(),
        },
      }),
    );
    // M3-2: una domanda con la sua risposta e una richiesta di cambi vanno via con la fioreria.
    await withTenantContext(db, shop.owner, async (tx) => {
      const question = await tx.orderMessage.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          authorKind: 'SHOP',
          kind: 'QUESTION',
          body: '¿Te parece el sábado?',
          submitKey: crypto.randomUUID(),
        },
      });
      await tx.orderMessage.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          authorKind: 'BUYER',
          kind: 'ANSWER',
          answer: 'YES',
          answersMessageId: question.id,
          submitKey: crypto.randomUUID(),
        },
      });
      await tx.orderChangeRequest.create({
        data: { tenantId: shop.owner.tenantId, orderId, before: {} },
      });
      // M8-2: un'opinione con la risposta e la segnalazione va via con la fioreria.
      await tx.orderReview.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          rating: 5,
          comment: 'Muy bonito',
          reply: 'Gracias',
          repliedAt: new Date(),
          repliedById: shop.owner.userId,
          reportReason: 'OTHER',
          reportNote: 'Prueba de eliminación',
          reportedAt: new Date(),
          reportedById: shop.owner.userId,
        },
      });
    });
    // M8-2: una bozza di «Ripeti l'ordine» punta all'ordine di prima: vanno via insieme.
    await repeatOrder(shop.owner, orderId);
    // M3-3: una prova di pagamento confermata (con la foto) e dei contanti confermati vanno via con
    // la fioreria, anche se puntano a un pagamento e a un membro.
    const proofKeys = [
      `${prefix}order-payment-proofs/${orderId}-prova.jpg`,
      `${prefix}order-payment-proofs/${orderId}-prova-thumb.jpg`,
    ];
    for (const key of proofKeys) await storage.put(key, await jpeg());
    await withTenantContext(db, shop.owner, async (tx) => {
      const payment = await tx.orderPayment.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          kind: 'DEPOSIT',
          method: 'TRANSFER',
          amountMinor: 1000,
          paidOn: new Date(),
        },
      });
      await tx.orderPaymentProof.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          amountMinor: 1000,
          photoKey: proofKeys[0]!,
          photoThumbKey: proofKeys[1]!,
          photoWidth: 900,
          photoHeight: 900,
          status: 'CONFIRMED',
          paymentId: payment.id,
          reviewedAt: new Date(),
          submitKey: crypto.randomUUID(),
        },
      });
      const cash = await tx.orderPayment.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          kind: 'BALANCE',
          method: 'CASH',
          amountMinor: 500,
          paidOn: new Date(),
        },
      });
      await tx.orderCashCollection.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          collectedByMembershipId: shop.staff.membershipId,
          amountMinor: 500,
          status: 'CONFIRMED',
          paymentId: cash.id,
          reviewedAt: new Date(),
          submitKey: crypto.randomUUID(),
        },
      });
    });

    // M5: un servizio in vetrina con la foto e una richiesta con la foto di ispirazione, legata al
    // servizio e al cliente (vincoli RESTRICT), vanno via con la fioreria.
    const service = await addStorefrontServicePhoto(shop.owner, { kind: 'EVENT' }, await jpeg());
    const requestKeys = [
      `${prefix}service-requests/${orderId}-idea.jpg`,
      `${prefix}service-requests/${orderId}-idea-thumb.jpg`,
    ];
    for (const key of requestKeys) await storage.put(key, await jpeg());
    await withTenantContext(db, shop.owner, async (tx) => {
      const order = await tx.order.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, id: orderId },
        select: { customerId: true },
      });
      const request = await tx.serviceRequest.create({
        data: {
          tenantId: shop.owner.tenantId,
          number: 1,
          serviceId: service.serviceId,
          kind: 'EVENT',
          customerId: order.customerId,
          currency: 'MXN',
          contactPhone: '+524495550101',
          submitKey: crypto.randomUUID(),
        },
      });
      await tx.serviceRequestPhoto.create({
        data: {
          tenantId: shop.owner.tenantId,
          requestId: request.id,
          photoKey: requestKeys[0]!,
          photoThumbKey: requestKeys[1]!,
          photoWidth: 900,
          photoHeight: 900,
        },
      });
    });

    // M9-1: il ramo disegnato da un cliente (disegno STOREFRONT, riga del Diseñador) e il suo
    // boceto salvato con l'ordine vanno via con la fioreria.
    const sketchKey = `${prefix}order-sketches/${orderId}.png`;
    await storage.put(sketchKey, await jpeg());
    await withTenantContext(db, shop.owner, async (tx) => {
      const config = await tx.bouquetConfiguration.create({
        data: {
          tenantId: shop.owner.tenantId,
          name: 'Ramo personalizado',
          currency: 'MXN',
          componentsMinor: 5000,
          laborMinor: 8000,
          totalMinor: 13000,
          pricingVersion: 'v1',
          origin: 'STOREFRONT',
          createdById: shop.owner.userId,
        },
      });
      await tx.orderLine.create({
        data: {
          tenantId: shop.owner.tenantId,
          orderId,
          kind: 'BUILDER',
          bouquetConfigurationId: config.id,
          description: 'Ramo personalizado: 6 Rosa',
          quantity: 1,
          unitPriceMinor: 13000,
          lineTotalMinor: 13000,
          sketchKey,
        },
      });
    });

    // M8-1: un ordine con il codice di una promo (FK senza CASCADE verso il codice), una data
    // condivisa dal cliente e la data speciale di una persona nata da un ordine di questa fioreria:
    // i primi vanno via con la fioreria, la data della persona resta senza la fioreria.
    const person = await createTestUser(db, { name: 'Persona con fecha' });
    const personCtx = { userId: person.id, country: 'MX' as const };
    await openBuyerAccount(personCtx);
    await withUserContext(db, person.id, (tx) =>
      tx.buyerOccasion.create({
        data: {
          userId: person.id,
          type: 'BIRTHDAY',
          personName: 'Mamá',
          month: 5,
          day: 14,
          shopTenantId: shop.owner.tenantId,
        },
      }),
    );
    await withTenantContext(db, shop.owner, async (tx) => {
      const order = await tx.order.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, id: orderId },
        select: { customerId: true },
      });
      const occasion = await tx.customerOccasion.create({
        data: {
          tenantId: shop.owner.tenantId,
          customerId: order.customerId,
          type: 'BIRTHDAY',
          month: 5,
          day: 14,
          fromBuyerAt: new Date(),
        },
      });
      const promo = await tx.occasionPromoEmail.create({
        data: {
          tenantId: shop.owner.tenantId,
          occasionId: occasion.id,
          customerId: order.customerId,
          occurrenceDate: new Date(Date.UTC(2027, 4, 14)),
          status: 'SENT',
          sentAt: new Date(),
          discountKind: 'PERCENT',
          discountValue: 10,
          currency: 'MXN',
          code: 'QWE234',
        },
      });
      await tx.order.update({
        where: { tenantId_id: { tenantId: shop.owner.tenantId, id: orderId } },
        data: {
          promoEmailId: promo.id,
          promoCode: promo.code,
          promoDiscountKind: 'PERCENT',
          promoDiscountValue: 10,
        },
      });
    });

    await requestTenantDeletion(shop.owner, { confirmName: 'Florería Que Se Va' }, null);
    // Prima della data non si tocca nulla.
    await purgeDeletedTenants();
    expect(await tenantExists(shop.owner.tenantId)).toBe(true);

    await makeDue(shop.owner.tenantId);
    expect(await purgeDeletedTenants()).toBeGreaterThanOrEqual(1);
    expect(await tenantExists(shop.owner.tenantId)).toBe(false);
    expect([...storage.objects.keys()].some((key) => key.startsWith(prefix))).toBe(false);
    expect(messageKeys.some((key) => storage.objects.has(key))).toBe(false);
    expect(proofKeys.some((key) => storage.objects.has(key))).toBe(false);
    expect(requestKeys.some((key) => storage.objects.has(key))).toBe(false);
    expect(storage.objects.has(sketchKey)).toBe(false);
    // M8-1: la data della persona resta, senza la fioreria.
    expect(await listBuyerOccasions(personCtx)).toEqual([
      expect.objectContaining({ personName: 'Mamá', month: 5, day: 14, shop: null }),
    ]);
    const event = await withSystemContext(db, { reason: 'test: evento' }, (tx) =>
      tx.auditLog.findFirst({
        where: { tenantId: null, action: 'platform.tenant_purged', entityId: shop.owner.tenantId },
      }),
    );
    expect(event).toMatchObject({ actorUserId: shop.owner.userId, entityType: 'Tenant' });
    // L'altra fioreria è intatta.
    expect(
      await resolveTenantContext({ userId: other.owner.userId, slug: other.tenant.slug }),
    ).not.toBeNull();
  });

  it("se l'archivio dei file non risponde, la fioreria resta e si riprova", async () => {
    const shop = await createTestShop('Florería Archivio Caído');
    const rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa archivio' }));
    await addCatalogItemPhoto(shop.owner, rose.id, await jpeg(), {});
    await requestTenantDeletion(shop.owner, { confirmName: 'Florería Archivio Caído' }, null);
    await makeDue(shop.owner.tenantId);

    const failing: ObjectStorage = {
      driver: 'memory',
      put: (key, bytes) => storage.put(key, bytes),
      get: (key) => storage.get(key),
      delete: async () => {
        throw new Error('R2 non raggiungibile');
      },
    };
    setObjectStorage(failing);
    try {
      await purgeDeletedTenants();
    } finally {
      setObjectStorage(storage);
    }
    expect(await tenantExists(shop.owner.tenantId)).toBe(true);
    await purgeDeletedTenants();
    expect(await tenantExists(shop.owner.tenantId)).toBe(false);
  });

  it('una fioreria recuperata non si cancella', async () => {
    const shop = await createTestShop('Florería Que Se Queda');
    await requestTenantDeletion(shop.owner, { confirmName: 'Florería Que Se Queda' }, null);
    await restoreTenant({ userId: shop.owner.userId, slug: shop.tenant.slug });
    await purgeDeletedTenants();
    expect(await tenantExists(shop.owner.tenantId)).toBe(true);
    const ctx: TenantContext | null = await resolveTenantContext({
      userId: shop.owner.userId,
      slug: shop.tenant.slug,
    });
    expect(ctx?.tenantId).toBe(shop.owner.tenantId);
  });
});

describe('chi compra e una fioreria in eliminazione', () => {
  const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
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

  it('"Mis pedidos" la nasconde finché non si recupera; "Descargar mis datos" la tiene', async () => {
    const shop = await createTestShop('Florería Del Comprador');
    await updateTenantProfile(shop.owner, {
      displayName: 'Florería Del Comprador',
      contactEmail: `contacto-${shop.tenant.slug}@example.com`,
      contactPhone: '449 555 0100',
      timezone: 'America/Mexico_City',
    });
    const rose = await createCatalogItem(
      shop.owner,
      itemInput({ name: 'Rosa en línea', priceMinor: 3500, isOnline: true }),
    );
    await updateOnlineStore(shop.owner, {
      description: '',
      paymentMethods: ['CASH'],
      paymentInstructions: '',
    });
    await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
    await setOnlineStorePublished(shop.owner, true);
    const user = await createTestUser(db, { name: 'Diana Compradora' });
    const buyer = { userId: user.id, country: 'MX' as const };
    const { orderId } = await placeMarketplaceOrder(
      buyer,
      shop.tenant.slug,
      {
        [`qty.${rose.id}`]: '2',
        fulfillmentMode: 'PICKUP',
        scheduledDate: tomorrow(),
        window: '',
        contactPhone: '449 555 0101',
      },
      { fromSearch: false },
      deps,
    );
    // Un ordine in attesa blocca: la fioreria lo chiude prima di eliminarsi.
    await cancelOrder(shop.owner, orderId, { reason: 'Cerramos la florería' });
    await requestTenantDeletion(shop.owner, { confirmName: 'Florería Del Comprador' }, null);

    expect((await listBuyerOrders(buyer, SECRET)).map((order) => order.orderId)).toEqual([]);
    await expect(cancelMarketplaceOrder(buyer, orderId, null)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await exportBuyerData(buyer)).orders).toEqual([
      expect.objectContaining({ shop: 'Florería Del Comprador', status: 'CANCELLED' }),
    ]);

    await restoreTenant({ userId: shop.owner.userId, slug: shop.tenant.slug });
    expect((await listBuyerOrders(buyer, SECRET)).map((order) => order.orderId)).toEqual([orderId]);
  });
});
