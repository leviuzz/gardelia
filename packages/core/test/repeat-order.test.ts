import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  acceptOnlineOrder,
  addBuyerAddress,
  addCustomLineToOrder,
  addDeliveryWindow,
  buyerReorderLines,
  changeOrderStatus,
  createCatalogItem,
  createDraftOrder,
  getBuyerOrder,
  getBuyerReorderDelivery,
  getOrder,
  listBuyerOrders,
  openBuyerAccount,
  placeMarketplaceOrder,
  removeOrderLine,
  repeatOrder,
  setCatalogItemArchived,
  setCustomerArchived,
  setOnlineStorePublished,
  updateCatalogItem,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M8-2 (ADR-094): «Ripeti l'ordine» della fioreria (una bozza ai prezzi di oggi, con le
 * righe libere com'erano, il modo, l'indirizzo e chi riceve; senza giorno, biglietto, codice né
 * sconto) e «Pedir de nuevo» di chi compra con gli stessi dati di consegna (la dirección guardada
 * uguale, o l'indirizzo da confermare), più il segno sulle righe di «Mis pedidos».
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const deps: OrderMailDeps = {
  mailer: new MemoryMailer(),
  appUrl: APP,
  secret: SECRET,
  links: {
    order: (slug, id) => `${APP}/app/${slug}/orders/${id}`,
    account: `${APP}/cuenta`,
    search: `${APP}/`,
    buyerOrder: (id) => `${APP}/cuenta/pedidos/${id}`,
  },
};
const bouquetInput = {
  type: 'BOUQUET',
  saleUnit: 'PIECE',
  canonicalFlowerId: null,
  variety: null,
  isOnline: true,
};

let shop: TestShop;
let other: TestShop;
let bouquet: CatalogItemDto;
let vase: CatalogItemDto;

function openDay(): CalendarDate {
  let day = addDays(todayInTimeZone(TZ), 1);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return day;
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

/** Un ordine online a domicilio (2 ramos e un florero), accettato, con una riga libera, consegnato. */
async function deliveredOrder(
  who: BuyerContext,
  options: {
    readonly place?: {
      readonly placeId: string;
      readonly latitude: number;
      readonly longitude: number;
    };
    /** Prima della consegna (righe libere in più, per esempio). */
    readonly beforeDelivery?: (orderId: string) => Promise<void>;
  } = {},
): Promise<string> {
  const placed = await placeMarketplaceOrder(
    who,
    shop.tenant.slug,
    {
      [`qty.${bouquet.id}`]: '2',
      [`qty.${vase.id}`]: '1',
      fulfillmentMode: 'DELIVERY',
      scheduledDate: toIsoDate(openDay()),
      window: '09:00-12:00',
      buyerAddressId: '',
      addressLine1: 'Av. Madero 120',
      addressLine2: '',
      neighborhood: 'Centro',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      recipientName: 'Lucía',
      recipientPhone: '449 555 0199',
      deliveryNotes: 'Portón verde',
      cardMessage: '¡Feliz cumpleaños!',
      cardSignature: 'Ana',
      contactPhone: '449 555 0101',
      ...(options.place
        ? {
            placeId: options.place.placeId,
            latitude: String(options.place.latitude),
            longitude: String(options.place.longitude),
          }
        : {}),
    },
    { fromSearch: false },
    deps,
  );
  await acceptOnlineOrder(shop.owner, placed.orderId, deps);
  await addCustomLineToOrder(shop.owner, placed.orderId, {
    description: 'Globo metálico',
    quantity: '1',
    unitPrice: '45',
  });
  await options.beforeDelivery?.(placed.orderId);
  for (const status of ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const) {
    await changeOrderStatus(shop.staff, placed.orderId, status, {
      mail: deps,
      confirmShortage: true,
    });
  }
  return placed.orderId;
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

beforeAll(async () => {
  shop = await createTestShop('Florería Repite');
  other = await createTestShop('Florería Repite Ajena');
  for (const [target, name] of [
    [shop, 'Florería Repite'],
    [other, 'Florería Repite Ajena'],
  ] as const) {
    await updateTenantProfile(target.owner, {
      displayName: name,
      contactEmail: `contacto-${target.tenant.slug}@example.com`,
      contactPhone: '449 555 0100',
      timezone: TZ,
    });
    await updateDeliverySettings(target.owner, { closedWeekdays: ['0'], defaultFee: '80' });
    await addDeliveryWindow(target.owner, { start: '09:00', end: '12:00' });
    await updateOnlineStore(target.owner, {
      description: '',
      paymentMethods: ['CASH'],
      paymentInstructions: '',
    });
    await updateOnlineOrderSettings(target.owner, { ordersEnabled: 'on', minLeadDays: '1' });
  }
  bouquet = await createCatalogItem(
    shop.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Repite', priceMinor: 50000 }),
  );
  vase = await createCatalogItem(
    shop.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Florero', priceMinor: 30000 }),
  );
  await createCatalogItem(
    other.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Ajeno', priceMinor: 40000 }),
  );
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Ripeti l’ordine» della fioreria', () => {
  it('una bozza ai prezzi di oggi, con le righe libere, il modo, l’indirizzo e chi riceve', async () => {
    const lia = await buyer('Lía Repite');
    const source = await deliveredOrder(lia);
    // Dopo: il ramo costa di più, il secondo non c'è più.
    await updateCatalogItem(
      shop.owner,
      bouquet.id,
      itemInput({ ...bouquetInput, name: 'Ramo Repite', priceMinor: 60000 }),
    );
    await setCatalogItemArchived(shop.owner, vase.id, true);
    try {
      await expect(repeatOrder(shop.staff, source)).rejects.toBeInstanceOf(ForbiddenError);
      const repeated = await repeatOrder(shop.manager, source);
      expect(repeated.skipped).toBe(1);
      const draft = await getOrder(shop.owner, repeated.orderId);
      const original = await getOrder(shop.owner, source);
      expect(draft).toMatchObject({
        status: 'DRAFT',
        customer: { id: original.customer.id },
        fulfillmentMode: 'DELIVERY',
        recipientName: 'Lucía',
        recipientPhone: original.recipientPhone,
        cardMessage: null,
        scheduledDate: null,
        discountMinor: 0,
        deliveryFeeMinor: 0,
        subtotalMinor: 2 * 60000 + 4500,
        totalMinor: 2 * 60000 + 4500,
      });
      expect(draft.deliveryAddress).toMatchObject({
        addressLine1: 'Av. Madero 120',
        postalCode: '20000',
      });
      // La bozza ricorda da dove nasce (la pagina riparte dai suoi dati e lo dice).
      expect(draft.repeatedFrom).toEqual({ id: source, numberLabel: original.numberLabel });
      expect(original.repeatedFrom).toBeNull();
      expect(
        draft.lines.map((line) => [line.description, line.quantity, line.unitPriceMinor]),
      ).toEqual([
        ['Ramo Repite', 2, 60000],
        ['Globo metálico', 1, 4500],
      ]);
      // Nel registro: da quale ordine, quante righe e quante saltate (mai i testi).
      const audit = await withSystemContext(db, { reason: 'test: registro' }, (tx) =>
        tx.auditLog.findFirst({
          where: { tenantId: shop.owner.tenantId, entityId: repeated.orderId },
          orderBy: { createdAt: 'desc' },
        }),
      );
      expect(audit).toMatchObject({
        action: 'order.repeated',
        metadata: { from: original.numberLabel, fromOrderId: source, lines: 2, skipped: 1 },
      });
    } finally {
      await setCatalogItemArchived(shop.owner, vase.id, false);
    }
  });

  it('non una bozza, non senza righe, non per un cliente archiviato', async () => {
    const mara = await buyer('Mara Repite');
    const source = await deliveredOrder(mara);
    const original = await getOrder(shop.owner, source);
    const { id: draftId } = await createDraftOrder(shop.owner, {
      customerId: original.customer.id,
    });
    await expect(repeatOrder(shop.owner, draftId)).rejects.toMatchObject({
      reason: 'order_not_confirmed',
    });
    // Nessun prodotto più disponibile e nessuna riga libera: niente da ripetere.
    const onlyProducts = await placeMarketplaceOrder(
      mara,
      shop.tenant.slug,
      {
        [`qty.${vase.id}`]: '1',
        fulfillmentMode: 'PICKUP',
        scheduledDate: toIsoDate(openDay()),
        window: '09:00-12:00',
        cardMessage: '',
        cardSignature: '',
        contactPhone: '449 555 0101',
      },
      { fromSearch: false },
      deps,
    );
    await setCatalogItemArchived(shop.owner, vase.id, true);
    try {
      await expect(repeatOrder(shop.owner, onlyProducts.orderId)).rejects.toMatchObject({
        reason: 'repeat_nothing',
      });
    } finally {
      await setCatalogItemArchived(shop.owner, vase.id, false);
    }
    await setCustomerArchived(shop.owner, original.customer.id, true);
    try {
      await expect(repeatOrder(shop.owner, source)).rejects.toMatchObject({
        reason: 'repeat_customer_archived',
      });
    } finally {
      await setCustomerArchived(shop.owner, original.customer.id, false);
    }
  });

  it('«Armado en ramo» solo con i suoi fiori; il luogo di Google con le coordinate', async () => {
    const eva = await buyer('Eva Repite');
    const place = { placeId: 'ChIJrepiteLugar0001', latitude: 21.8818, longitude: -102.2916 };
    const source = await deliveredOrder(eva, {
      place,
      beforeDelivery: async (orderId) => {
        // Una confezione per i ramos e una per i floreros (righe libere legate ai fiori, M2-2).
        for (const forItemId of [bouquet.id, vase.id]) {
          await addCustomLineToOrder(shop.owner, orderId, {
            description: 'Armado en ramo',
            quantity: '1',
            unitPrice: '80',
          });
          await withTenantContext(db, shop.owner, async (tx) => {
            const line = await tx.orderLine.findFirstOrThrow({
              where: { tenantId: shop.owner.tenantId, orderId, description: 'Armado en ramo' },
              orderBy: { createdAt: 'desc' },
              select: { id: true },
            });
            await tx.orderLine.updateMany({
              where: { tenantId: shop.owner.tenantId, id: line.id },
              data: {
                snapshot: { arrangement: { forItemId, paperItemId: null, paperColor: null } },
              },
            });
          });
        }
      },
    });
    const stored = await withTenantContext(db, shop.owner, (tx) =>
      tx.order.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, id: source },
        select: { deliveryPlaceId: true, deliveryCoordinatesAt: true },
      }),
    );
    expect(stored.deliveryPlaceId).toBe(place.placeId);
    // Il florero non c'è più: si salta, e la sua confezione con lui.
    await setCatalogItemArchived(shop.owner, vase.id, true);
    try {
      const repeated = await repeatOrder(shop.owner, source);
      expect(repeated.skipped).toBe(2);
      const draft = await getOrder(shop.owner, repeated.orderId);
      expect(draft.lines.map((line) => [line.description, line.quantity])).toEqual([
        ['Ramo Repite', 2],
        ['Globo metálico', 1],
        ['Armado en ramo', 1],
      ]);
      const row = await withTenantContext(db, shop.owner, (tx) =>
        tx.order.findFirstOrThrow({
          where: { tenantId: shop.owner.tenantId, id: repeated.orderId },
          select: {
            deliveryPlaceId: true,
            deliveryLatitude: true,
            deliveryLongitude: true,
            deliveryCoordinatesAt: true,
          },
        }),
      );
      // Le coordinate con la loro data: la cache di Google non si allunga.
      expect(row).toEqual({
        deliveryPlaceId: place.placeId,
        deliveryLatitude: place.latitude,
        deliveryLongitude: place.longitude,
        deliveryCoordinatesAt: stored.deliveryCoordinatesAt,
      });
    } finally {
      await setCatalogItemArchived(shop.owner, vase.id, false);
    }
  });

  it('l’ordine di un’altra fioreria è 404 con l’evento, e niente nasce', async () => {
    const nora = await buyer('Nora Repite');
    const source = await deliveredOrder(nora);
    await expect(repeatOrder(other.owner, source)).rejects.toBeInstanceOf(NotFoundError);
    expect((await crossTenantEvents(source)).length).toBeGreaterThanOrEqual(1);
    const drafts = await withTenantContext(db, other.owner, (tx) =>
      tx.order.count({ where: { tenantId: other.owner.tenantId, status: 'DRAFT' } }),
    );
    expect(drafts).toBe(0);
  });
});

describe('«Pedir de nuevo» con gli stessi dati di consegna', () => {
  it('la dirección guardada uguale, o l’indirizzo da confermare; chi riceve e il telefono', async () => {
    const ines = await buyer('Inés Repite');
    const source = await deliveredOrder(ines);
    const fresh = await getBuyerReorderDelivery(ines, source);
    expect(fresh).toEqual({
      shopSlug: shop.tenant.slug,
      fulfillmentMode: 'DELIVERY',
      buyerAddressId: null,
      address: {
        line1: 'Av. Madero 120',
        line2: null,
        neighborhood: 'Centro',
        city: 'Aguascalientes',
        region: 'AGU',
        postalCode: '20000',
        placeId: null,
      },
      recipientName: 'Lucía',
      recipientPhone: '+524495550199',
    });
    // Con la stessa dirección guardada (maiuscole e spazi diversi) si sceglie quella.
    await openBuyerAccount(ines);
    await addBuyerAddress(ines, {
      label: 'Otra',
      recipientName: '',
      recipientPhone: '',
      addressLine1: 'Calle Otra 1',
      addressLine2: '',
      neighborhood: '',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20010',
      deliveryNotes: '',
    });
    const saved = await addBuyerAddress(ines, {
      label: 'Mamá',
      recipientName: '',
      recipientPhone: '',
      addressLine1: '  AV. MADERO  120 ',
      addressLine2: '',
      neighborhood: 'Centro',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      deliveryNotes: '',
    });
    expect(await getBuyerReorderDelivery(ines, source)).toMatchObject({
      buyerAddressId: saved.id,
      address: null,
    });
  });

  it('il luogo di Google torna nel modulo e l’invio riusa le coordinate di chi compra', async () => {
    const uma = await buyer('Uma Repite');
    const place = { placeId: 'ChIJrepiteLugar0002', latitude: 21.9, longitude: -102.3 };
    const source = await deliveredOrder(uma, { place });
    const delivery = await getBuyerReorderDelivery(uma, source);
    expect(delivery.address).toMatchObject({ line1: 'Av. Madero 120', placeId: place.placeId });
    const first = await withTenantContext(db, shop.owner, (tx) =>
      tx.order.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, id: source },
        select: { deliveryCoordinatesAt: true },
      }),
    );
    // Il modulo rimanda solo il luogo (come fa `AddressFields` con il place ID già scelto).
    const again = (who: BuyerContext) =>
      placeMarketplaceOrder(
        who,
        shop.tenant.slug,
        {
          [`qty.${bouquet.id}`]: '1',
          fulfillmentMode: 'DELIVERY',
          scheduledDate: toIsoDate(openDay()),
          window: '09:00-12:00',
          buyerAddressId: '',
          addressLine1: 'Av. Madero 120',
          addressLine2: '',
          neighborhood: 'Centro',
          city: 'Aguascalientes',
          region: 'AGU',
          postalCode: '20000',
          placeId: place.placeId,
          latitude: '',
          longitude: '',
          recipientName: 'Lucía',
          recipientPhone: '449 555 0199',
          deliveryNotes: '',
          cardMessage: '',
          cardSignature: '',
          contactPhone: '449 555 0101',
        },
        { fromSearch: false },
        deps,
      );
    const placeOf = (orderId: string) =>
      withTenantContext(db, shop.owner, (tx) =>
        tx.order.findFirstOrThrow({
          where: { tenantId: shop.owner.tenantId, id: orderId },
          select: {
            deliveryPlaceId: true,
            deliveryLatitude: true,
            deliveryLongitude: true,
            deliveryCoordinatesAt: true,
          },
        }),
      );
    const repeated = await again(uma);
    expect(await placeOf(repeated.orderId)).toEqual({
      deliveryPlaceId: place.placeId,
      deliveryLatitude: place.latitude,
      deliveryLongitude: place.longitude,
      deliveryCoordinatesAt: first.deliveryCoordinatesAt,
    });
    // Un'altra persona con lo stesso luogo non usa le coordinate di Uma.
    const vera = await buyer('Vera Repite');
    const stranger = await again(vera);
    expect(await placeOf(stranger.orderId)).toEqual({
      deliveryPlaceId: place.placeId,
      deliveryLatitude: null,
      deliveryLongitude: null,
      deliveryCoordinatesAt: null,
    });
  });

  it('solo per un ordine chiuso di chi l’ha fatto; il segno sulle righe di «Mis pedidos»', async () => {
    const ofe = await buyer('Ofe Repite');
    const delivered = await deliveredOrder(ofe);
    const pending = await placeMarketplaceOrder(
      ofe,
      shop.tenant.slug,
      {
        [`qty.${bouquet.id}`]: '1',
        fulfillmentMode: 'PICKUP',
        scheduledDate: toIsoDate(openDay()),
        window: '09:00-12:00',
        cardMessage: '',
        cardSignature: '',
        contactPhone: '449 555 0101',
      },
      { fromSearch: false },
      deps,
    );
    await expect(getBuyerReorderDelivery(ofe, pending.orderId)).rejects.toBeInstanceOf(
      ConflictError,
    );
    const stranger = await buyer('Extraña Repite');
    await expect(getBuyerReorderDelivery(stranger, delivered)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const rows = async () =>
      new Map((await listBuyerOrders(ofe, SECRET)).map((row) => [row.orderId, row.canReorder]));
    expect(await rows()).toEqual(
      new Map([
        [pending.orderId, false],
        [delivered, true],
      ]),
    );
    // Con gli ordini online spenti nessuna riga lo offre.
    await updateOnlineOrderSettings(shop.owner, { ordersEnabled: '', minLeadDays: '1' });
    try {
      expect([...(await rows()).values()]).toEqual([false, false]);
    } finally {
      await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
    }
  });

  it('righe, pagina e rotta dicono lo stesso: tienda ritirata o niente da rimettere, niente', async () => {
    const pia = await buyer('Pía Repite');
    const delivered = await deliveredOrder(pia);
    // Un ordine che alla fine ha solo una riga libera: il ramo tolto dalla fioreria.
    const placed = await placeMarketplaceOrder(
      pia,
      shop.tenant.slug,
      {
        [`qty.${bouquet.id}`]: '1',
        fulfillmentMode: 'PICKUP',
        scheduledDate: toIsoDate(openDay()),
        window: '09:00-12:00',
        cardMessage: '',
        cardSignature: '',
        contactPhone: '449 555 0101',
      },
      { fromSearch: false },
      deps,
    );
    await acceptOnlineOrder(shop.owner, placed.orderId, deps);
    await addCustomLineToOrder(shop.owner, placed.orderId, {
      description: 'Arreglo especial',
      quantity: '1',
      unitPrice: '500',
    });
    const catalogLine = (await getOrder(shop.owner, placed.orderId)).lines.find(
      (line) => line.kind === 'CATALOG_ITEM',
    );
    await removeOrderLine(shop.owner, placed.orderId, catalogLine!.id);
    for (const status of ['IN_PREPARATION', 'READY', 'PICKED_UP'] as const) {
      await changeOrderStatus(shop.staff, placed.orderId, status, {
        mail: deps,
        confirmShortage: true,
      });
    }
    const customOnly = placed.orderId;
    const rows = async () =>
      new Map((await listBuyerOrders(pia, SECRET)).map((row) => [row.orderId, row.canReorder]));
    const page = async (orderId: string) =>
      (await getBuyerOrder(pia, orderId, { secret: SECRET })).canReorder;

    expect(await rows()).toEqual(
      new Map([
        [customOnly, false],
        [delivered, true],
      ]),
    );
    expect(await page(customOnly)).toBe(false);
    expect(await page(delivered)).toBe(true);
    await expect(buyerReorderLines(pia, customOnly)).rejects.toMatchObject({
      reason: 'order_not_reorderable',
    });
    expect((await buyerReorderLines(pia, delivered)).lines).toHaveLength(2);

    // La tienda ritirata: `publishedAt` resta, ma nessuna riga, pagina o rotta lo offre.
    await setOnlineStorePublished(shop.owner, false);
    try {
      expect([...(await rows()).values()]).toEqual([false, false]);
      expect(await page(delivered)).toBe(false);
      await expect(buyerReorderLines(pia, delivered)).rejects.toMatchObject({
        reason: 'order_not_reorderable',
      });
    } finally {
      await setOnlineStorePublished(shop.owner, true);
    }
    expect(await page(delivered)).toBe(true);
  });
});
