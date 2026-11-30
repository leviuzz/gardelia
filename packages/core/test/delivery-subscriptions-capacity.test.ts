import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  MemoryMailer,
  addCustomLineToQuote,
  addDeliveryClosure,
  addDeliveryWindow,
  changeQuoteStatus,
  createCatalogItem,
  createCustomer,
  createDeliverySubscription,
  createQuote,
  getCheckoutForm,
  getDeliveryLoad,
  getDeliverySettings,
  getOrder,
  getOrdersDay,
  getOrdersMonth,
  listOrders,
  placeMarketplaceOrder,
  saveQuoteWeeklyPlan,
  setOnlineStorePublished,
  skipSubscriptionDelivery,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-1 «Fiori ogni settimana» (ADR-095, PROPOSTO 7): le consegne in programma degli
 * abbonamenti, prima che nasca il loro ordine, occupano un posto come un ordine. Le contano il
 * calendario del modulo d'ordine e l'invio, gli avvisi del banco, Ordini → Giorno (con le consegne
 * «in programma») e il Calendario; nato l'ordine conta l'ordine, una volta sola; una consegna
 * saltata o in un giorno chiuso non conta; un'altra fioreria non le vede. La pagina dell'ordine
 * dice da quale abbonamento viene, l'elenco ha il segno e il filtro.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const deps: OrderMailDeps = {
  mailer: new MemoryMailer(),
  appUrl: APP,
  secret: 'segreto-di-prova-per-i-link-pubblici-0123456789',
  links: {
    order: (slug, id) => `${APP}/app/${slug}/orders/${id}`,
    account: `${APP}/cuenta`,
    search: `${APP}/`,
  },
};
const CUSTOMER = {
  type: 'COMPANY',
  legalName: null,
  taxId: null,
  phone: null,
  email: null,
  notes: null,
  preferences: null,
  restrictions: null,
  tags: [],
  acquisitionChannel: null,
  marketingConsent: false,
};

let shop: TestShop;
let other: TestShop;
let itemId = '';

const today = () => todayInTimeZone(TZ);

async function buyer(name = 'Cliente Capienza Semanal'): Promise<BuyerContext> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX' };
}

async function place(date: CalendarDate, window: string) {
  return placeMarketplaceOrder(
    await buyer(),
    shop.tenant.slug,
    {
      [`qty.${itemId}`]: '1',
      fulfillmentMode: 'PICKUP',
      scheduledDate: toIsoDate(date),
      window,
      buyerAddressId: '',
      contactPhone: '449 555 0101',
    },
    { fromSearch: false },
    deps,
  );
}

/** Un cliente del banco con l'abbonamento da `start`, al ritiro, nella fascia 09:00–12:00. */
async function counterSubscription(name: string, start: CalendarDate): Promise<string> {
  const customer = await createCustomer(shop.owner, { ...CUSTOMER, displayName: name });
  const quote = await createQuote(shop.owner, { customerId: customer.id });
  await addCustomLineToQuote(shop.owner, quote.id, {
    description: 'Arreglo de recepción',
    quantity: '1',
    unitPrice: '400',
  });
  await saveQuoteWeeklyPlan(shop.owner, quote.id, {
    weekday: String(dayOfWeek(start)),
    window: '09:00-12:00',
    startDate: toIsoDate(start),
    duration: 'THREE_MONTHS',
    mode: 'PICKUP',
    deliveryFee: '0',
  });
  await changeQuoteStatus(shop.owner, quote.id, 'SENT');
  await changeQuoteStatus(shop.owner, quote.id, 'ACCEPTED');
  return (await createDeliverySubscription(shop.owner, quote.id, { customerNotified: 'on' })).id;
}

async function subscriptionOrders(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: ordini dell’abbonamento' }, (tx) =>
    tx.order.findMany({ where: { subscriptionId }, select: { id: true, subscriptionDate: true } }),
  );
}

beforeAll(async () => {
  shop = await createTestShop('Florería Capienza Semanal');
  other = await createTestShop('Florería Capienza Semanal Ajena');
  for (const target of [shop, other]) {
    await updateTenantProfile(target.owner, {
      displayName: target === shop ? 'Florería Capienza Semanal' : 'Florería Ajena',
      contactEmail: '',
      contactPhone: '449 555 0100',
      timezone: TZ,
    });
  }
  // Aperta tutti i giorni; una sola fascia, con un posto.
  await updateDeliverySettings(shop.owner, { closedWeekdays: [], defaultFee: '50' });
  await addDeliveryWindow(shop.owner, { start: '09:00', end: '12:00', capacity: '1' });
  itemId = (
    await createCatalogItem(
      shop.owner,
      itemInput({
        type: 'BOUQUET',
        name: 'Ramo Capienza Semanal',
        saleUnit: 'PIECE',
        canonicalFlowerId: null,
        variety: null,
        priceMinor: 50000,
        isOnline: true,
      }),
    )
  ).id;
  await updateOnlineStore(shop.owner, {
    description: '',
    paymentMethods: ['CASH'],
    paymentInstructions: '',
  });
  await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
  await setOnlineStorePublished(shop.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('le consegne in programma nei conti dei posti', () => {
  it('occupano il posto: calendario e invio online, banco, Ordini → Giorno e Calendario', async () => {
    const date = addDays(today(), 5);
    const subscriptionId = await counterSubscription('Oficina Capienza', date);
    // Fra 5 giorni: l'ordine non c'è ancora (nasce 2 giorni prima).
    expect(await subscriptionOrders(subscriptionId)).toEqual([]);

    const form = await getCheckoutForm(await buyer(), shop.tenant.slug);
    const calendarDay = form!.delivery.calendar.find((entry) => entry.date === toIsoDate(date));
    expect(calendarDay?.windows).toEqual([{ start: '09:00', end: '12:00', full: true }]);
    await expect(place(date, '09:00-12:00')).rejects.toMatchObject({
      fieldErrors: { window: 'checkout_window_full' },
    });

    const load = await getDeliveryLoad(shop.staff);
    expect(load.loads.find((entry) => toIsoDate(entry.date) === toIsoDate(date))).toEqual({
      date,
      total: 1,
      windows: [{ startMinutes: 540, endMinutes: 720, count: 1 }],
    });

    const view = await getOrdersDay(shop.staff, toIsoDate(date));
    expect(view.counts).toMatchObject({ total: 0, subscriptionDeliveries: 1 });
    expect(view.groups).toEqual([
      {
        start: '09:00',
        end: '12:00',
        capacity: 1,
        orders: [],
        subscriptionDeliveries: [
          {
            subscriptionId,
            numberLabel: expect.stringMatching(/^SUS-\d+$/),
            customerName: 'Oficina Capienza',
            fulfillmentMode: 'PICKUP',
          },
        ],
      },
    ]);
    const month = await getOrdersMonth(shop.staff, toIsoDate(date).slice(0, 7));
    expect(month.days.find((entry) => entry.date === toIsoDate(date))).toEqual({
      date: toIsoDate(date),
      deliveries: 0,
      pickups: 0,
      subscriptionDeliveries: 1,
    });

    // Saltata, la consegna non occupa più il posto.
    await skipSubscriptionDelivery(shop.owner, subscriptionId, {
      date: toIsoDate(date),
      customerNotified: 'on',
    });
    expect((await getOrdersDay(shop.staff, toIsoDate(date))).counts.subscriptionDeliveries).toBe(0);
    await expect(place(date, '09:00-12:00')).resolves.toBeTruthy();
  });

  it('nato l’ordine conta una volta; il giorno chiuso e l’altra fioreria no; ordine ed elenco', async () => {
    const tomorrow = addDays(today(), 1);
    const subscriptionId = await counterSubscription('Hotel Una Vez', tomorrow);
    // La prima consegna è domani: il suo ordine nasce con l'abbonamento.
    const [order] = await subscriptionOrders(subscriptionId);
    expect(order).toBeDefined();
    const load = await getDeliveryLoad(shop.staff);
    expect(load.loads.find((entry) => toIsoDate(entry.date) === toIsoDate(tomorrow))?.total).toBe(
      1,
    );
    const view = await getOrdersDay(shop.staff, toIsoDate(tomorrow));
    expect(view.counts).toMatchObject({ total: 1, subscriptionDeliveries: 0 });

    // La settimana dopo è in programma; con una chiusura quel giorno salta (non conta).
    const next = addDays(tomorrow, 7);
    expect((await getOrdersDay(shop.staff, toIsoDate(next))).counts.subscriptionDeliveries).toBe(1);
    const closure = await addDeliveryClosure(shop.owner, {
      startDate: toIsoDate(next),
      endDate: toIsoDate(next),
      note: 'Inventario',
    });
    expect((await getOrdersDay(shop.staff, toIsoDate(next))).counts.subscriptionDeliveries).toBe(0);
    // Impostazioni → Consegne: la chiusura dice quante consegne di abbonamenti saltano.
    const closures = (await getDeliverySettings(shop.owner)).closures;
    expect(closures.find((entry) => entry.id === closure.id)).toMatchObject({
      openOrders: 0,
      subscriptionDeliveries: 1,
    });

    // Un'altra fioreria non vede le consegne di questa.
    expect((await getDeliveryLoad(other.owner)).loads).toEqual([]);
    expect(
      (await getOrdersDay(other.owner, toIsoDate(addDays(tomorrow, 14)))).counts
        .subscriptionDeliveries,
    ).toBe(0);

    // L'ordine dice da quale abbonamento viene; l'elenco ha il segno e il filtro.
    const detail = await getOrder(shop.staff, order!.id);
    expect(detail.fromSubscription).toBe(true);
    expect(detail.subscription).toEqual({
      id: subscriptionId,
      numberLabel: expect.stringMatching(/^SUS-\d+$/),
      date: toIsoDate(tomorrow),
    });
    const filtered = await listOrders(shop.staff, { when: 'all', subscription: '1' });
    expect(filtered.subscriptionFilter).toBe(true);
    expect(filtered.items.map((item) => item.id)).toContain(order!.id);
    expect(filtered.items.every((item) => item.fromSubscription)).toBe(true);
    const all = await listOrders(shop.staff, { when: 'all' });
    expect(all.items.some((item) => !item.fromSubscription)).toBe(true);
  });
});
