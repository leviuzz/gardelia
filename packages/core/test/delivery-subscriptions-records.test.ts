import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { disconnectDb, getDb, withSystemContext, type TransactionClient } from '@floral/db';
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
  ConflictError,
  MemoryMailer,
  acceptBuyerServiceQuote,
  addCustomLineToQuote,
  addDeliveryWindow,
  archiveCustomerAddress,
  cancelOrder,
  changeOrderStatus,
  changeQuoteStatus,
  createCatalogItem,
  createDeliverySubscription,
  endBuyerSubscriptionsForDeletion,
  endDeliverySubscription,
  exportBuyerData,
  exportTenantData,
  getBuyerServiceRequest,
  getDeliverySubscription,
  getOnlineReport,
  getTenantDeletionOverview,
  purgeDeletedTenants,
  quoteFromServiceRequest,
  requestTenantDeletion,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setCustomerArchived,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  skipBuyerSubscriptionDelivery,
  submitServiceRequest,
  updateDeliverySettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-1 «Fiori ogni settimana» (ADR-095) nei registri della fioreria e della persona:
 *  - Report → «Negozio online»: gli ordini degli abbonamenti hanno il loro canale e non sono
 *    «ordini online arrivati» (nascono già confermati);
 *  - un cliente o un indirizzo con un abbonamento aperto non si archiviano (prima si termina);
 *  - il conto eliminato termina gli abbonamenti (`ACCOUNT_DELETED`), i gestori lo sanno;
 *  - esportazioni: `suscripciones.csv`, `suscripciones_saltos.csv`, il numero nell'ordine,
 *    `floral_care_contratos.csv` solo Floral Care; «Descargar mis datos» con l'abbonamento;
 *  - una fioreria con abbonamenti, ordini e salti si cancella davvero dopo i 30 giorni.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const mailer = new MemoryMailer();
const deps: OrderMailDeps = {
  mailer,
  appUrl: APP,
  secret: 'segreto-di-prova-per-i-link-pubblici-0123456789',
  links: {
    order: (slug, id) => `${APP}/app/${slug}/orders/${id}`,
    account: `${APP}/cuenta`,
    search: `${APP}/`,
    buyerOrder: (id) => `${APP}/cuenta/pedidos/${id}`,
    serviceRequest: (slug, id) => `${APP}/app/${slug}/requests/${id}`,
    buyerServiceRequest: (id) => `${APP}/cuenta/solicitudes/${id}`,
    storeService: (slug, id) => `${APP}/f/${slug}/servicios/${id}`,
  },
};
const ADDRESS = {
  buyerAddressId: '',
  addressLine1: 'Calle Nieto 214',
  addressLine2: '',
  neighborhood: 'Centro',
  city: 'Aguascalientes',
  region: 'AGU',
  postalCode: '20000',
  deliveryNotes: '',
  placeId: 'ChIJ_registros_semanal',
  latitude: '21.8800',
  longitude: '-102.2950',
};

let shop: TestShop;
let weeklyService = '';

const today = () => todayInTimeZone(TZ);
const key = () => crypto.randomUUID();

function openFrom(from: CalendarDate): CalendarDate {
  return dayOfWeek(from) === 0 ? addDays(from, 1) : from;
}

function system<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T> {
  return withSystemContext(db, { reason: 'test: registri degli abbonamenti' }, fn);
}

async function conflictOf(promise: Promise<unknown>): Promise<string | null> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  return error instanceof ConflictError ? error.reason : null;
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

async function openShop(target: TestShop, name: string): Promise<string> {
  await updateTenantProfile(target.owner, {
    displayName: name,
    contactEmail: `contacto-${target.tenant.slug}@example.com`,
    contactPhone: '449 555 0100',
    timezone: TZ,
  });
  await updateDeliverySettings(target.owner, { closedWeekdays: ['0'], defaultFee: '50' });
  await addDeliveryWindow(target.owner, { start: '09:00', end: '12:00' });
  await updateOnlineStore(target.owner, {
    description: '',
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 0123',
  });
  await createCatalogItem(
    target.owner,
    itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de vitrina', isOnline: true }),
  );
  await setOnlineStorePublished(target.owner, true);
  const service = (await saveStorefrontService(target.owner, { kind: 'WEEKLY' }, {})).id;
  await setStorefrontServicePublished(target.owner, { kind: 'WEEKLY' }, true);
  return service;
}

/** Chi compra chiede «Flores cada semana» da `start`, accetta il preventivo; nasce l'abbonamento. */
async function subscribe(
  target: TestShop,
  service: string,
  who: BuyerContext,
  start: CalendarDate,
): Promise<{ requestId: string; subscriptionId: string }> {
  const sent = await submitServiceRequest(
    who,
    target.tenant.slug,
    service,
    {
      ...ADDRESS,
      date: toIsoDate(start),
      weekday: String(dayOfWeek(start)),
      window: '09:00-12:00',
      duration: 'THREE_MONTHS',
      budget: '500',
      contactPhone: '449 555 0106',
      submitKey: key(),
    },
    [],
    { fromSearch: false },
    deps,
  );
  const { quoteId } = await quoteFromServiceRequest(target.owner, sent.requestId);
  await saveQuoteWeeklyPlan(target.owner, quoteId, {
    weekday: String(dayOfWeek(start)),
    window: '09:00-12:00',
    startDate: toIsoDate(start),
    duration: 'THREE_MONTHS',
    mode: 'DELIVERY',
    deliveryFee: '100',
  });
  await addCustomLineToQuote(target.owner, quoteId, {
    description: 'Ramo semanal',
    quantity: '1',
    unitPrice: '400',
  });
  await changeQuoteStatus(target.owner, quoteId, 'SENT', deps);
  const mine = await getBuyerServiceRequest(who, sent.requestId);
  await acceptBuyerServiceQuote(
    who,
    sent.requestId,
    { quoteId, version: mine.quote!.version },
    deps,
  );
  const created = await createDeliverySubscription(target.owner, quoteId, {}, deps);
  mailer.sent.splice(0);
  return { requestId: sent.requestId, subscriptionId: created.id };
}

async function subscriptionOrders(subscriptionId: string) {
  return system((tx) =>
    tx.order.findMany({
      where: { subscriptionId },
      orderBy: { subscriptionDate: 'asc' },
      select: { id: true, status: true, totalMinor: true },
    }),
  );
}

async function subscriptionRow(subscriptionId: string) {
  return system((tx) =>
    tx.customerSubscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        status: true,
        endReason: true,
        number: true,
        customerId: true,
        customerAddressId: true,
      },
    }),
  );
}

beforeAll(async () => {
  shop = await createTestShop('Florería Registros Semanal');
  weeklyService = await openShop(shop, 'Florería Registros Semanal');
  mailer.sent.splice(0);
});

afterAll(async () => {
  await disconnectDb();
});

describe('Report → «Negozio online»', () => {
  it('gli ordini dell’abbonamento hanno il loro canale e non sono ordini online arrivati', async () => {
    const who = await buyer('Ramona Reporte');
    const start = openFrom(addDays(today(), 1));
    const { subscriptionId } = await subscribe(shop, weeklyService, who, start);
    const [order] = await subscriptionOrders(subscriptionId);
    for (const step of ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const) {
      await changeOrderStatus(shop.staff, order!.id, step, { confirmShortage: true });
    }
    // Il report conta per giorno di consegna: la consegna di oggi (il mese di oggi).
    await system((tx) =>
      tx.order.update({
        where: { id: order!.id },
        data: { scheduledDate: new Date(`${toIsoDate(today())}T00:00:00Z`) },
      }),
    );
    const report = await getOnlineReport(shop.manager);
    expect(report.channels.SUBSCRIPTION).toEqual({ orders: 1, totalMinor: order!.totalMinor });
    expect(report.channels.ONLINE).toEqual({ orders: 0, totalMinor: 0 });
    expect(report.channels.REQUEST).toEqual({ orders: 0, totalMinor: 0 });
    // Non arriva da accettare: fuori dagli ordini online arrivati.
    expect(report.arrived).toBe(0);
  });
});

describe('archivio, conto eliminato', () => {
  it('cliente e indirizzo con un abbonamento aperto non si archiviano; dopo la fine sì', async () => {
    const who = await buyer('Celia Archivo');
    const { subscriptionId } = await subscribe(
      shop,
      weeklyService,
      who,
      openFrom(addDays(today(), 10)),
    );
    const row = await subscriptionRow(subscriptionId);
    expect(await conflictOf(setCustomerArchived(shop.owner, row.customerId, true))).toBe(
      'customer_has_subscription',
    );
    expect(
      await conflictOf(archiveCustomerAddress(shop.owner, row.customerId, row.customerAddressId!)),
    ).toBe('address_has_subscription');

    await endDeliverySubscription(shop.owner, subscriptionId, { message: '' }, deps);
    await archiveCustomerAddress(shop.owner, row.customerId, row.customerAddressId!);
    await setCustomerArchived(shop.owner, row.customerId, true);
    await setCustomerArchived(shop.owner, row.customerId, false);
  });

  it('il conto eliminato termina l’abbonamento, i gestori lo sanno, gli ordini restano', async () => {
    const who = await buyer('Diana Borra');
    const { subscriptionId } = await subscribe(
      shop,
      weeklyService,
      who,
      openFrom(addDays(today(), 1)),
    );
    expect(await endBuyerSubscriptionsForDeletion({ userId: who.userId }, deps)).toBe(1);
    expect(await subscriptionRow(subscriptionId)).toMatchObject({
      status: 'ENDED',
      endReason: 'ACCOUNT_DELETED',
    });
    const mails = mailer.sent.splice(0);
    expect(mails.map((mail) => mail.category)).toEqual([
      'delivery_subscription_cancelled',
      'delivery_subscription_cancelled',
    ]);
    expect(mails[0]!.text).toContain('Diana Borra eliminó su cuenta');
    expect((await subscriptionOrders(subscriptionId)).map((order) => order.status)).toEqual([
      'CONFIRMED',
    ]);
    // Già finito: un altro giro non trova niente.
    expect(await endBuyerSubscriptionsForDeletion({ userId: who.userId }, deps)).toBe(0);
  });

  it('il conto eliminato termina anche un abbonamento più vecchio delle ultime 100 richieste', async () => {
    // Revisione di M7: prima si guardavano solo le 100 richieste più recenti della persona.
    const who = await buyer('Inés Muchas');
    const { requestId, subscriptionId } = await subscribe(
      shop,
      weeklyService,
      who,
      openFrom(addDays(today(), 10)),
    );
    await system(async (tx) => {
      const first = await tx.serviceRequest.findUniqueOrThrow({
        where: { id: requestId },
        select: { customerId: true, serviceId: true },
      });
      // Numeri lontani dal contatore della fioreria (le richieste vere dei test dopo).
      const base = 900_000;
      await tx.serviceRequest.createMany({
        data: Array.from({ length: 100 }, (_, index) => ({
          tenantId: shop.owner.tenantId,
          number: base + index + 1,
          serviceId: first.serviceId,
          kind: 'WEEKLY' as const,
          status: 'CANCELLED' as const,
          buyerUserId: who.userId,
          customerId: first.customerId,
          currency: 'MXN',
          contactPhone: '+524495550123',
          submitKey: key(),
          createdAt: new Date(Date.now() + (index + 1) * 1000),
        })),
      });
    });
    expect(await endBuyerSubscriptionsForDeletion({ userId: who.userId }, deps)).toBe(1);
    expect(await subscriptionRow(subscriptionId)).toMatchObject({
      status: 'ENDED',
      endReason: 'ACCOUNT_DELETED',
    });
    mailer.sent.splice(0);
  });
});

describe('esportazioni', () => {
  it('la fioreria: suscripciones, saltos e il numero nell’ordine; la persona: i suoi dati', async () => {
    const who = await buyer('Elena Exporta');
    const start = openFrom(addDays(today(), 1));
    const { requestId, subscriptionId } = await subscribe(shop, weeklyService, who, start);
    await skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(addDays(start, 7)) });
    const detail = await getDeliverySubscription(shop.owner, subscriptionId);

    const file = await exportTenantData(shop.owner);
    const entries = unzipSync(file.bytes);
    const table = (name: string) => {
      const [header, ...rows] = parseCsv(strFromU8(entries[name]!).replace(/^\uFEFF/, ''), ',');
      return rows.map((row) => Object.fromEntries(header!.map((k, i) => [k, row[i] ?? ''])));
    };
    const subscriptionRowCsv = table('suscripciones.csv').find(
      (entry) => entry['Número'] === detail.numberLabel,
    );
    expect(subscriptionRowCsv).toMatchObject({
      Cliente: detail.customer.displayName,
      Estado: 'Activo',
      Desde: '09:00',
      Hasta: '12:00',
      Entrega: 'Envío a domicilio',
      Inicio: toIsoDate(start),
      'Total por entrega': '500.00',
      'Envío por entrega': '100.00',
    });
    expect(
      table('suscripciones_saltos.csv').filter(
        (entry) => entry['Suscripción'] === detail.numberLabel,
      ),
    ).toEqual([
      expect.objectContaining({ Fecha: toIsoDate(addDays(start, 7)), Motivo: 'El cliente' }),
    ]);
    // L'ordine della settimana dice il suo abbonamento; i contratti di Floral Care sono solo loro.
    const [order] = await subscriptionOrders(subscriptionId);
    const orderCsv = table('pedidos.csv').find((entry) => entry.id === order!.id);
    expect(orderCsv?.['Suscripción']).toBe(detail.numberLabel);
    expect(
      table('floral_care_contratos.csv').some((entry) => entry['Número'] === detail.numberLabel),
    ).toBe(false);

    // «Descargar mis datos»: l'abbonamento con la richiesta e il proprio salto.
    const mine = await exportBuyerData(who);
    expect(mine.deliverySubscriptions).toEqual([
      expect.objectContaining({
        shop: 'Florería Registros Semanal',
        number: detail.numberLabel,
        status: 'ACTIVE',
        window: '09:00-12:00',
        mode: 'DELIVERY',
        startDate: toIsoDate(start),
        perDeliveryMinor: 50000,
        skippedDates: [toIsoDate(addDays(start, 7))],
      }),
    ]);
    expect(JSON.stringify(mine.deliverySubscriptions)).not.toContain(ADDRESS.addressLine1);
  });
});

describe('fioreria cancellata', () => {
  it('gli abbonamenti attivi la bloccano; terminati, si cancella davvero con ordini e salti', async () => {
    const leaving = await createTestShop('Florería Semanal Que Se Va');
    const service = await openShop(leaving, 'Florería Semanal Que Se Va');
    const who = await buyer('Fabiola Final');
    // Uno lontano (niente ordini, con un salto) e uno da domani (con il suo ordine).
    const far = openFrom(addDays(today(), 10));
    const first = await subscribe(leaving, service, who, far);
    await skipBuyerSubscriptionDelivery(who, first.requestId, { date: toIsoDate(far) });
    const second = await subscribe(
      leaving,
      service,
      await buyer('Gina Final'),
      openFrom(addDays(today(), 1)),
    );
    const [order] = await subscriptionOrders(second.subscriptionId);
    await cancelOrder(leaving.owner, order!.id, { reason: 'Cierre de la florería' }, deps);

    const confirm = { confirmName: 'Florería Semanal Que Se Va' };
    expect(await getTenantDeletionOverview(leaving.owner)).toMatchObject({
      blockers: ['tenant_deletion_open_subscriptions'],
      openOrders: 0,
      openSubscriptions: 2,
    });
    expect(await conflictOf(requestTenantDeletion(leaving.owner, confirm, null))).toBe(
      'tenant_deletion_open_subscriptions',
    );
    for (const { subscriptionId } of [first, second]) {
      await endDeliverySubscription(leaving.owner, subscriptionId, { message: '' }, deps);
    }
    expect((await getTenantDeletionOverview(leaving.owner)).blockers).toEqual([]);

    await requestTenantDeletion(leaving.owner, confirm, null);
    const past = new Date(Date.now() - 60 * 1000);
    await system((tx) =>
      tx.tenant.update({
        where: { id: leaving.owner.tenantId },
        data: {
          deletionRequestedAt: new Date(past.getTime() - 31 * 86_400_000),
          deleteAfter: past,
        },
      }),
    );
    expect(await purgeDeletedTenants()).toBeGreaterThanOrEqual(1);
    const left = await system((tx) => tx.tenant.count({ where: { id: leaving.owner.tenantId } }));
    expect(left).toBe(0);
    mailer.sent.splice(0);
  });
});
