import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  MARKETPLACE_EXPIRED_REASON,
  addDays,
  dayOfWeek,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  ForbiddenError,
  MemoryMailer,
  acceptOnlineOrder,
  addCatalogItemToOrder,
  addDeliveryWindow,
  askForOrderReviews,
  cancelMarketplaceOrder,
  cancelOrder,
  changeOrderStatus,
  confirmDraftOrder,
  createCatalogItem,
  createCustomer,
  createDraftOrder,
  declineBuyerOrderChange,
  getOnlineReport,
  placeMarketplaceOrder,
  proposeOrderDate,
  publishBuyerOrderReview,
  setOnlineStorePublished,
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
 * Marketplace M8-2 (ADR-094): Report → «Negozio online» (canali, clienti da Gardelia, esiti degli
 * ordini online, tempo della prima risposta, codici, opinioni), la prima risposta scritta da
 * «Accetta», «Rifiuta» e «Proponi un'altra data» (mai da chi compra), e l'email «¿Cómo te fue?» del
 * lavoro di ogni giorno: una volta, dopo 12 ore, solo senza opinione.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const HOUR = 60 * 60 * 1000;
const mailer = new MemoryMailer();
const deps: OrderMailDeps = {
  mailer,
  appUrl: APP,
  secret: SECRET,
  links: {
    order: (slug, id) => `${APP}/app/${slug}/orders/${id}`,
    account: `${APP}/cuenta`,
    search: `${APP}/`,
    buyerOrder: (id) => `${APP}/cuenta/pedidos/${id}`,
  },
};

let shop: TestShop;
let other: TestShop;
let bouquet: CatalogItemDto;

function openDay(extra = 0): CalendarDate {
  let day = addDays(todayInTimeZone(TZ), 1);
  let left = extra;
  for (;;) {
    if (dayOfWeek(day) !== 0) {
      if (left === 0) return day;
      left -= 1;
    }
    day = addDays(day, 1);
  }
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

async function place(who: BuyerContext, fromSearch = false): Promise<string> {
  const placed = await placeMarketplaceOrder(
    who,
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
    { fromSearch },
    deps,
  );
  return placed.orderId;
}

/** Accettato, preparato, pronto e ritirato. */
async function handOver(orderId: string, accept = true): Promise<void> {
  if (accept) await acceptOnlineOrder(shop.owner, orderId, deps);
  await changeOrderStatus(shop.staff, orderId, 'IN_PREPARATION', { mail: deps });
  await changeOrderStatus(shop.staff, orderId, 'READY', { mail: deps, confirmShortage: true });
  await changeOrderStatus(shop.staff, orderId, 'PICKED_UP', { mail: deps });
}

async function orderRow(orderId: string) {
  return withTenantContext(db, shop.owner, (tx) =>
    tx.order.findFirstOrThrow({
      where: { tenantId: shop.owner.tenantId, id: orderId },
      select: { createdAt: true, firstResponseAt: true, totalMinor: true },
    }),
  );
}

async function setOrder(orderId: string, data: Record<string, unknown>): Promise<void> {
  await withTenantContext(db, shop.owner, (tx) =>
    tx.order.updateMany({ where: { tenantId: shop.owner.tenantId, id: orderId }, data }),
  );
}

/** Il giro «¿Cómo te fue?» finché trova qualcosa (a lotti, per tutte le fiorerie). */
async function askUntilDone(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    if ((await askForOrderReviews(deps)) === 0) return;
  }
}

/** La prima risposta `minutes` minuti dopo l'arrivo (per una mediana prevedibile). */
async function answeredAfter(orderId: string, minutes: number): Promise<void> {
  const { createdAt } = await orderRow(orderId);
  await setOrder(orderId, { firstResponseAt: new Date(createdAt.getTime() + minutes * 60_000) });
}

beforeAll(async () => {
  shop = await createTestShop('Florería Reporte Online');
  other = await createTestShop('Florería Reporte Ajena');
  for (const [target, name] of [
    [shop, 'Florería Reporte Online'],
    [other, 'Florería Reporte Ajena'],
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
    itemInput({
      type: 'BOUQUET',
      saleUnit: 'PIECE',
      canonicalFlowerId: null,
      variety: null,
      isOnline: true,
      name: 'Ramo Reporte',
      priceMinor: 50000,
    }),
  );
  await createCatalogItem(
    other.owner,
    itemInput({
      type: 'BOUQUET',
      saleUnit: 'PIECE',
      canonicalFlowerId: null,
      variety: null,
      isOnline: true,
      name: 'Ramo Ajeno',
      priceMinor: 40000,
    }),
  );
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('Report → «Negozio online»', () => {
  it('canali, clienti da Gardelia, esiti, prima risposta, codici e opinioni', async () => {
    const today = toIsoDate(todayInTimeZone(TZ));
    const [lia, beto, caro, dani, eva] = await Promise.all([
      buyer('Lía Gardelia'),
      buyer('Beto Reporte'),
      buyer('Caro Reporte'),
      buyer('Dani Reporte'),
      buyer('Eva Reporte'),
    ]);

    // Dalla ricerca (cliente nuovo di Gardelia): accettato e ritirato, con 5 stelle.
    const fromSearch = await place(lia, true);
    await handOver(fromSearch);
    await setOrder(fromSearch, { scheduledDate: new Date(`${today}T00:00:00Z`) });
    await publishBuyerOrderReview(lia, fromSearch, { rating: '5', comment: 'Precioso.' }, null);
    // Rifiutato dalla fioreria, annullato da chi compra, ancora da accettare.
    const declined = await place(beto);
    await cancelOrder(shop.owner, declined, { reasonCode: 'NO_AVAILABILITY', detail: '' }, deps);
    const withdrawn = await place(beto);
    await cancelMarketplaceOrder(beto, withdrawn, deps);
    const pending = await place(caro);
    // «Proponi un'altra data»: aspetta chi compra, ma la fioreria ha già risposto.
    const proposed = await place(caro);
    const nextDay = toIsoDate(openDay(1));
    await proposeOrderDate(
      shop.owner,
      proposed,
      { scheduledDate: nextDay, windowStart: '09:00', windowEnd: '12:00', message: '' },
      deps,
    );
    // Accettato e poi annullato; accettato con il codice di una promo.
    const cancelledAfter = await place(dani);
    await acceptOnlineOrder(shop.owner, cancelledAfter, deps);
    await cancelOrder(shop.owner, cancelledAfter, { reason: 'Se nos acabaron las rosas' }, deps);
    const withCode = await place(dani);
    await acceptOnlineOrder(shop.owner, withCode, deps);
    // Il codice come lo scrive l'invio (M8-1): la fotografia sull'ordine e lo sconto.
    await setOrder(withCode, {
      promoCode: 'GRCS42',
      promoDiscountKind: 'PERCENT',
      promoDiscountValue: 10,
      discountMinor: 5000,
      totalMinor: 45000,
    });
    // Scaduto: nessuno ha risposto (come lo annulla il lavoro di ogni giorno).
    const expired = await place(eva);
    await setOrder(expired, {
      status: 'CANCELLED',
      statusChangedAt: new Date(),
      cancelReason: MARKETPLACE_EXPIRED_REASON,
    });

    // La prima risposta: scritta da «Accetta», «Rifiuta» e «Proponi»; mai da chi compra o dal lavoro.
    for (const id of [fromSearch, declined, proposed, cancelledAfter, withCode]) {
      expect((await orderRow(id)).firstResponseAt).toBeInstanceOf(Date);
    }
    for (const id of [withdrawn, pending, expired]) {
      expect((await orderRow(id)).firstResponseAt).toBeNull();
    }
    // Una seconda risposta non la sposta: chi compra dice no, la fioreria propone di nuovo.
    const first = (await orderRow(proposed)).firstResponseAt;
    await declineBuyerOrderChange(caro, proposed, { round: '1', reason: '' }, deps);
    await proposeOrderDate(
      shop.owner,
      proposed,
      {
        scheduledDate: toIsoDate(openDay(2)),
        windowStart: '09:00',
        windowEnd: '12:00',
        message: '',
      },
      deps,
    );
    expect((await orderRow(proposed)).firstResponseAt).toEqual(first);
    await answeredAfter(fromSearch, 30);
    await answeredAfter(declined, 25 * 60);
    await answeredAfter(proposed, 60);
    await answeredAfter(cancelledAfter, 10);
    await answeredAfter(withCode, 2000);

    // Al banco, ritirato oggi.
    const { id: customerId } = await createCustomer(shop.owner, {
      type: 'PERSON',
      displayName: 'Cliente Banco',
      legalName: null,
      taxId: null,
      email: null,
      phone: null,
      notes: null,
      preferences: null,
      restrictions: null,
      tags: [],
      acquisitionChannel: null,
      marketingConsent: false,
    });
    const { id: counter } = await createDraftOrder(shop.owner, { customerId });
    await addCatalogItemToOrder(shop.owner, counter, { catalogItemId: bouquet.id, quantity: '2' });
    await confirmDraftOrder(shop.owner, counter, {
      fulfillmentMode: 'PICKUP',
      scheduledDate: toIsoDate(openDay()),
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
    await handOver(counter, false);
    await setOrder(counter, { scheduledDate: new Date(`${today}T00:00:00Z`) });

    const report = await getOnlineReport(shop.manager);
    expect(report.channels).toEqual({
      COUNTER: { totalMinor: 100000, orders: 1 },
      ONLINE: { totalMinor: 50000, orders: 1 },
      REQUEST: { totalMinor: 0, orders: 0 },
      SUBSCRIPTION: { totalMinor: 0, orders: 0 },
    });
    expect(report.fromGardelia).toEqual({ totalMinor: 50000, orders: 1 });
    expect(report.arrived).toBe(8);
    expect(report.outcomes).toEqual({
      PENDING: 2,
      ACCEPTED: 2,
      CANCELLED_AFTER: 1,
      DECLINED: 1,
      EXPIRED: 1,
      WITHDRAWN: 1,
    });
    // [10, 30, 60, 1500, 2000]: la mediana è 60, entro 24 ore tre.
    expect(report.response).toEqual({ answered: 5, medianMinutes: 60, withinDay: 3 });
    expect(report.promoCodes).toEqual({ orders: 1, discountMinor: 5000 });
    expect(report.reviews).toEqual({
      count: 1,
      average: 5,
      distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 },
    });
  });

  it('solo chi gestisce; un’altra fioreria non vede niente di questa', async () => {
    await expect(getOnlineReport(shop.staff)).rejects.toBeInstanceOf(ForbiddenError);
    const foreign = await getOnlineReport(other.owner);
    expect(foreign.arrived).toBe(0);
    expect(foreign.channels.ONLINE).toEqual({ totalMinor: 0, orders: 0 });
    expect(foreign.reviews.count).toBe(0);
  });
});

describe('«¿Cómo te fue?» il giorno dopo', () => {
  it('una volta, fra 12 ore e 7 giorni dalla consegna, solo senza opinione', async () => {
    const [fer, gil] = await Promise.all([buyer('Fer Pregunta'), buyer('Gil Opinión')]);
    const due = await place(fer);
    await handOver(due);
    const tooSoon = await place(fer);
    await handOver(tooSoon);
    const reviewed = await place(gil);
    await handOver(reviewed);
    await publishBuyerOrderReview(gil, reviewed, { rating: '4', comment: '' }, null);
    await setOrder(due, { statusChangedAt: new Date(Date.now() - 13 * HOUR) });
    await setOrder(tooSoon, { statusChangedAt: new Date(Date.now() - 2 * HOUR) });
    await setOrder(reviewed, { statusChangedAt: new Date(Date.now() - 13 * HOUR) });
    mailer.sent.splice(0);

    // Senza le email non si prende in carico niente (l'avviso non andrebbe perso).
    expect(await askForOrderReviews(null)).toBe(0);
    // Il lavoro è di tutte le fiorerie (e il database di test non si svuota): si gira finché
    // resta qualcosa, poi si guardano solo le email di queste persone.
    await askUntilDone();
    const mine = [fer.email, gil.email];
    const asks = mailer.sent.filter(
      (mail) => mail.category === 'online_order_review_ask' && mine.includes(mail.to),
    );
    expect(asks.map((mail) => mail.to)).toEqual([fer.email]);
    expect(asks[0]!.subject).toContain('¿Cómo te fue con tu pedido');
    expect(asks[0]!.text).toContain(`/cuenta/pedidos/${due}#opinion`);
    // Una volta sola.
    mailer.sent.splice(0);
    await askUntilDone();
    expect(
      mailer.sent.filter(
        (mail) => mail.category === 'online_order_review_ask' && mine.includes(mail.to),
      ),
    ).toEqual([]);
  });
});
