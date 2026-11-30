import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, type TransactionClient } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  compareDates,
  dayOfWeek,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptBuyerServiceQuote,
  addCatalogItemToQuote,
  addCustomLineToQuote,
  addDeliveryClosure,
  addDeliveryWindow,
  buyerReorderLines,
  cancelBuyerDeliverySubscription,
  cancelOrder,
  changeOrderStatus,
  changeQuoteStatus,
  createCatalogItem,
  createDeliverySubscription,
  getBuyerOrder,
  getBuyerServiceRequest,
  getDeliverySubscription,
  listBuyerOrders,
  listBuyerServiceRequests,
  publishBuyerOrderReview,
  quoteFromServiceRequest,
  runDeliverySubscriptions,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  skipBuyerSubscriptionDelivery,
  skipSubscriptionDelivery,
  submitServiceRequest,
  undoBuyerSubscriptionSkip,
  updateDeliverySettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-1 «Fiori ogni settimana» (ADR-095), dopo la creazione:
 *  - il lavoro di ogni giorno: l'ordine 2 giorni prima (una volta sola anche con due giri), il
 *    giorno chiuso che diventa un salto, la fine per la durata; registro senza autore;
 *  - chi compra dal suo conto: «Tu suscripción», «Saltar esta entrega» e «Quiero recibirla» fino a
 *    3 giorni prima (solo i propri salti), «Cancelar suscripción» con l'email ai gestori;
 *    isolamento fra persone;
 *  - gli ordini della settimana: «Ver mi suscripción», niente «Pedir de nuevo», fra le email dei
 *    passi solo «Entregado», un'opinione sola per abbonamento (sulla prima consegna).
 *
 * Il database di test è di tutti i file: il lavoro gira su tutte le fiorerie, quindi si guardano
 * solo gli abbonamenti di questo file (e si gira finché i propri sono lavorati).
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
    deliverySubscription: (slug, id) => `${APP}/app/${slug}/orders/subscriptions/${id}`,
  },
};
const key = () => crypto.randomUUID();
const ADDRESS = {
  buyerAddressId: '',
  addressLine1: 'Av. Las Américas 1701',
  addressLine2: '',
  neighborhood: 'La Fuente',
  city: 'Aguascalientes',
  region: 'AGU',
  postalCode: '20239',
  deliveryNotes: '',
  placeId: 'ChIJ_semanal_lavoro',
  latitude: '21.8700',
  longitude: '-102.2900',
};

let shop: TestShop;
let closing: TestShop;
let weeklyService = '';
let closingService = '';
let catalogItem = '';

const today = () => todayInTimeZone(TZ);

/** I giorni aperti (la fioreria chiude la domenica) da oggi a 2 giorni: almeno due. */
function openSoon(): CalendarDate[] {
  return [0, 1, 2].map((n) => addDays(today(), n)).filter((day) => dayOfWeek(day) !== 0);
}

/** Il primo giorno non domenica da `from`, compreso. */
function openFrom(from: CalendarDate): CalendarDate {
  return dayOfWeek(from) === 0 ? addDays(from, 1) : from;
}

function drain() {
  return mailer.sent.splice(0);
}

function mailsTo(email: string) {
  return drain().filter((mail) => mail.to === email);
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

function system<T>(fn: (tx: TransactionClient) => Promise<T>): Promise<T> {
  return withSystemContext(db, { reason: 'test: abbonamenti di consegne' }, fn);
}

async function subscriptionOrders(subscriptionId: string) {
  return system((tx) =>
    tx.order.findMany({
      where: { subscriptionId },
      orderBy: { subscriptionDate: 'asc' },
      select: { id: true, status: true, subscriptionDate: true, createdById: true },
    }),
  );
}

async function subscriptionRow(subscriptionId: string) {
  return system((tx) =>
    tx.customerSubscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: { status: true, endReason: true, endedAt: true },
    }),
  );
}

function isoOf(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

/** Il calendario spostato a mano (come se fossero passati dei giorni). */
async function moveSchedule(
  subscriptionId: string,
  start: CalendarDate,
  end: CalendarDate | null = null,
  weekday = dayOfWeek(start),
) {
  await system((tx) =>
    tx.customerSubscription.update({
      where: { id: subscriptionId },
      data: {
        weekday,
        startDate: new Date(`${toIsoDate(start)}T00:00:00Z`),
        ...(end ? { endDate: new Date(`${toIsoDate(end)}T00:00:00Z`) } : {}),
      },
    }),
  );
}

/** Il lavoro, finché `done` (il database ha anche gli abbonamenti degli altri file). */
async function runJobUntil(done: () => Promise<boolean>): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await runDeliverySubscriptions(deps);
    if (await done()) return;
  }
  throw new Error('il lavoro non ha lavorato l’abbonamento');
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
  const item = await createCatalogItem(
    target.owner,
    itemInput({
      type: 'BOUQUET',
      saleUnit: 'PIECE',
      name: 'Ramo de la semana',
      priceMinor: 35000,
      isOnline: true,
    }),
  );
  await setOnlineStorePublished(target.owner, true);
  const service = (await saveStorefrontService(target.owner, { kind: 'WEEKLY' }, {})).id;
  await setStorefrontServicePublished(target.owner, { kind: 'WEEKLY' }, true);
  if (target === shop) catalogItem = item.id;
  return service;
}

/**
 * Chi compra chiede «Flores cada semana» dal giorno `start`, la fioreria prepara il preventivo con
 * una voce del catalogo ($350) e la consegna ($120), chi compra lo accetta, la fioreria crea
 * l'abbonamento.
 */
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
      contactPhone: '449 555 0105',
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
    deliveryFee: '120',
  });
  if (target === shop) {
    await addCatalogItemToQuote(target.owner, quoteId, {
      catalogItemId: catalogItem,
      quantity: '1',
    });
  } else {
    await addCustomLineToQuote(target.owner, quoteId, {
      description: 'Ramo de oficina',
      quantity: '1',
      unitPrice: '350',
    });
  }
  await changeQuoteStatus(target.owner, quoteId, 'SENT', deps);
  const mine = await getBuyerServiceRequest(who, sent.requestId);
  await acceptBuyerServiceQuote(
    who,
    sent.requestId,
    { quoteId, version: mine.quote!.version },
    deps,
  );
  const created = await createDeliverySubscription(target.owner, quoteId, {}, deps);
  drain();
  return { requestId: sent.requestId, subscriptionId: created.id };
}

async function deliver(target: TestShop, orderId: string) {
  await changeOrderStatus(target.staff, orderId, 'IN_PREPARATION', { mail: deps });
  await changeOrderStatus(target.staff, orderId, 'READY', { mail: deps, confirmShortage: true });
  await changeOrderStatus(target.staff, orderId, 'OUT_FOR_DELIVERY', { mail: deps });
  await changeOrderStatus(target.staff, orderId, 'DELIVERED', { mail: deps });
}

beforeAll(async () => {
  shop = await createTestShop('Florería Lunes a Sábado');
  closing = await createTestShop('Florería Con Cierre');
  weeklyService = await openShop(shop, 'Florería Lunes a Sábado');
  closingService = await openShop(closing, 'Florería Con Cierre');
  drain();
});

afterAll(async () => {
  await disconnectDb();
});

describe('il lavoro di ogni giorno', () => {
  it('crea l’ordine 2 giorni prima, una volta sola anche con due giri, senza autore', async () => {
    const who = await buyer('Mariana Lavoro');
    // Nasce lontana (nessun ordine), poi «passano i giorni»: la consegna è fra oggi e 2 giorni.
    const { subscriptionId } = await subscribe(
      shop,
      weeklyService,
      who,
      openFrom(addDays(today(), 10)),
    );
    expect(await subscriptionOrders(subscriptionId)).toEqual([]);
    const soon = openSoon().at(-1)!;
    await moveSchedule(subscriptionId, soon);

    await runJobUntil(async () => (await subscriptionOrders(subscriptionId)).length > 0);
    const orders = await subscriptionOrders(subscriptionId);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ status: 'CONFIRMED', createdById: null });
    expect(isoOf(orders[0]!.subscriptionDate)).toBe(toIsoDate(soon));
    const mails = mailsTo(who.email);
    expect(mails.map((mail) => mail.category)).toEqual(['subscription_order_created']);

    // Il registro: l'ordine dal lavoro, senza autore.
    const audit = await system((tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: orders[0]!.id, action: 'order.from_subscription' },
        select: { actorUserId: true, metadata: true },
      }),
    );
    expect(audit.actorUserId).toBeNull();
    expect(audit.metadata).toMatchObject({ job: 'subscriptions.orders', date: toIsoDate(soon) });

    // Un altro giro: niente di nuovo.
    await runDeliverySubscriptions(deps);
    expect(await subscriptionOrders(subscriptionId)).toHaveLength(1);
    expect(mailsTo(who.email)).toEqual([]);
  });

  it('un giorno chiuso diventa un salto, con l’avviso a chi compra', async () => {
    const who = await buyer('Ramiro Cierre');
    const { subscriptionId } = await subscribe(
      closing,
      closingService,
      who,
      openFrom(addDays(today(), 10)),
    );
    const soon = openSoon().at(-1)!;
    await addDeliveryClosure(closing.owner, {
      startDate: toIsoDate(soon),
      endDate: toIsoDate(soon),
      note: 'Inventario',
    });
    await moveSchedule(subscriptionId, soon);

    const skipped = async () =>
      system((tx) =>
        tx.customerSubscriptionSkip.findMany({
          where: { subscriptionId },
          select: { reason: true, date: true, createdById: true },
        }),
      );
    await runJobUntil(async () => (await skipped()).length > 0);
    const skips = await skipped();
    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({ reason: 'CLOSED', createdById: null });
    expect(isoOf(skips[0]!.date)).toBe(toIsoDate(soon));
    expect(await subscriptionOrders(subscriptionId)).toEqual([]);
    const mails = mailsTo(who.email);
    expect(mails.map((mail) => mail.category)).toEqual(['subscription_delivery_skipped']);
    expect(mails[0]!.text).toContain('cierra el');
  });

  it('finisce per la durata, con l’email «Pídela otra vez»', async () => {
    const who = await buyer('Teresa Término');
    const { subscriptionId } = await subscribe(
      shop,
      weeklyService,
      who,
      openFrom(addDays(today(), 10)),
    );
    // L'ultima consegna era ieri.
    await moveSchedule(subscriptionId, addDays(today(), -22), addDays(today(), -1));

    await runJobUntil(async () => (await subscriptionRow(subscriptionId)).status === 'ENDED');
    const row = await subscriptionRow(subscriptionId);
    expect(row.endReason).toBe('TERM');
    expect(row.endedAt).not.toBeNull();
    const mails = mailsTo(who.email);
    expect(mails.map((mail) => mail.category)).toEqual(['delivery_subscription_ended']);
    expect(mails[0]!.text).toContain('ya pasó la última entrega');
    expect(mails[0]!.text).toContain(`${APP}/f/${shop.tenant.slug}/servicios/${weeklyService}`);
    const audit = await system((tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: subscriptionId, action: 'customer_subscription.delivery_finished' },
        select: { actorUserId: true, metadata: true },
      }),
    );
    expect(audit.actorUserId).toBeNull();
    expect(audit.metadata).toMatchObject({ reason: 'TERM', job: 'subscriptions.orders' });
    // Finito, il lavoro non crea ordini.
    expect(await subscriptionOrders(subscriptionId)).toEqual([]);
  });
});

describe('chi compra dal suo conto', () => {
  it('vede l’abbonamento, salta e rimette fino a 3 giorni prima, solo i suoi salti', async () => {
    const who = await buyer('Lucía Semanal');
    const start = openFrom(addDays(today(), 1));
    const { requestId, subscriptionId } = await subscribe(shop, weeklyService, who, start);
    const next = addDays(start, 7);
    const after = addDays(start, 14);

    const page = await getBuyerServiceRequest(who, requestId);
    expect(page.subscription).toMatchObject({
      id: subscriptionId,
      status: 'ACTIVE',
      startDate: toIsoDate(start),
      currency: 'MXN',
      perDelivery: { deliveryFeeMinor: 12000, totalMinor: 47000 },
      canCancel: true,
    });
    expect(page.subscription!.deliveryCount).toBeGreaterThanOrEqual(12);
    const [first, second] = page.subscription!.upcoming;
    expect(first).toMatchObject({ date: toIsoDate(start), state: 'ORDERED', canSkip: false });
    expect(first!.order).not.toBeNull();
    expect(second).toMatchObject({
      date: toIsoDate(next),
      state: 'SCHEDULED',
      canSkip: true,
      changeUntil: toIsoDate(addDays(next, -3)),
    });
    expect((await listBuyerServiceRequests(who)).find((r) => r.id === requestId)).toMatchObject({
      status: 'CLOSED',
      subscriptionStatus: 'ACTIVE',
    });

    await skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(next) });
    const shopView = await getDeliverySubscription(shop.owner, subscriptionId);
    expect(shopView.deliveries[1]).toMatchObject({ state: 'SKIPPED', skipReason: 'BUYER' });
    expect(
      await conflictOf(skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(next) })),
    ).toBe('subscription_delivery_skipped');
    // Dentro i 3 giorni (il suo ordine c'è già): si scrive alla fioreria.
    expect(
      await conflictOf(skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(start) })),
    ).toBe('subscription_delivery_too_late');
    expect(
      await conflictOf(
        skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(addDays(next, 1)) }),
      ),
    ).toBe('subscription_delivery_not_scheduled');
    await expect(
      skipBuyerSubscriptionDelivery(who, requestId, { date: 'ayer' }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Rimettere: solo un salto suo.
    expect(
      await conflictOf(undoBuyerSubscriptionSkip(who, requestId, { date: toIsoDate(after) })),
    ).toBe('subscription_delivery_not_skipped');
    await skipSubscriptionDelivery(
      shop.owner,
      subscriptionId,
      { date: toIsoDate(after), note: 'Sin flores' },
      deps,
    );
    expect(
      await conflictOf(undoBuyerSubscriptionSkip(who, requestId, { date: toIsoDate(after) })),
    ).toBe('subscription_skip_not_yours');
    await undoBuyerSubscriptionSkip(who, requestId, { date: toIsoDate(next) });
    const again = await getBuyerServiceRequest(who, requestId);
    expect(again.subscription!.upcoming[1]).toMatchObject({ state: 'SCHEDULED', canSkip: true });
    expect(again.subscription!.upcoming[2]).toMatchObject({
      state: 'SKIPPED',
      skipReason: 'SHOP',
      canUndo: false,
    });

    // Il registro ha chi compra come autore, con il giorno.
    const audits = await system((tx) =>
      tx.auditLog.findMany({
        where: { entityId: subscriptionId, actorUserId: who.userId },
        orderBy: { createdAt: 'asc' },
        select: { action: true, metadata: true },
      }),
    );
    expect(audits.map((audit) => audit.action)).toEqual([
      'customer_subscription.delivery_skipped',
      'customer_subscription.delivery_skip_undone',
    ]);
    expect(audits[0]!.metadata).toMatchObject({ date: toIsoDate(next), by: 'BUYER' });
  });

  it('non salta un giorno chiuso', async () => {
    const who = await buyer('Inés Cerrado');
    const start = openFrom(addDays(today(), 12));
    const { requestId } = await subscribe(closing, closingService, who, start);
    await addDeliveryClosure(closing.owner, {
      startDate: toIsoDate(start),
      endDate: toIsoDate(start),
      note: 'Vacaciones',
    });
    const page = await getBuyerServiceRequest(who, requestId);
    expect(page.subscription!.upcoming[0]).toMatchObject({ state: 'CLOSED', canSkip: false });
    expect(
      await conflictOf(skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(start) })),
    ).toBe('subscription_delivery_closed_day');
  });

  it('«Cancelar suscripción»: l’ordine nato resta, i gestori lo sanno, niente più ordini', async () => {
    const who = await buyer('Paola Cancela');
    const start = openFrom(addDays(today(), 1));
    const { requestId, subscriptionId } = await subscribe(shop, weeklyService, who, start);
    const stranger = await buyer('Persona Ajena');
    // Un'altra persona non la vede né la tocca (come una richiesta che non c'è).
    await expect(getBuyerServiceRequest(stranger, requestId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      skipBuyerSubscriptionDelivery(stranger, requestId, { date: toIsoDate(addDays(start, 7)) }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(cancelBuyerDeliverySubscription(stranger, requestId, deps)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await subscriptionRow(subscriptionId)).status).toBe('ACTIVE');

    await cancelBuyerDeliverySubscription(who, requestId, deps);
    const row = await subscriptionRow(subscriptionId);
    expect(row).toMatchObject({ status: 'ENDED', endReason: 'BUYER' });
    const mails = drain();
    const shopMails = mails.filter((mail) => mail.category === 'delivery_subscription_cancelled');
    expect(shopMails.map((mail) => mail.to).sort()).toEqual(
      [shop.tenant.owner.email, shop.managerUser.email].sort(),
    );
    expect(shopMails[0]!.text).toContain('Paola Cancela canceló su suscripción');
    expect(shopMails[0]!.text).toContain(
      `${APP}/app/${shop.tenant.slug}/orders/subscriptions/${subscriptionId}`,
    );
    expect(mails.some((mail) => mail.to === who.email)).toBe(false);
    // L'ordine già nato resta in piedi.
    expect((await subscriptionOrders(subscriptionId)).map((order) => order.status)).toEqual([
      'CONFIRMED',
    ]);
    expect(await conflictOf(cancelBuyerDeliverySubscription(who, requestId, deps))).toBe(
      'delivery_subscription_closed',
    );
    expect(
      await conflictOf(
        skipBuyerSubscriptionDelivery(who, requestId, { date: toIsoDate(addDays(start, 7)) }),
      ),
    ).toBe('delivery_subscription_closed');
    const page = await getBuyerServiceRequest(who, requestId);
    expect(page.subscription).toMatchObject({
      status: 'ENDED',
      endReason: 'BUYER',
      upcoming: [],
      canCancel: false,
    });
    expect((await listBuyerServiceRequests(who))[0]).toMatchObject({
      id: requestId,
      subscriptionStatus: 'ENDED',
    });
  });
});

describe('gli ordini della settimana', () => {
  it('«Ver mi suscripción», niente «Pedir de nuevo», solo l’email «Entregado», un’opinione sola', async () => {
    const who = await buyer('Graciela Opinión');
    const [early, later] = openSoon().slice(-2) as [CalendarDate, CalendarDate];
    expect(compareDates(early, later)).toBeLessThan(0);
    // Nasce con la consegna `later` (il suo ordine subito), poi il giorno passa a `early`: il
    // lavoro crea l'ordine di `early`. Due ordini dello stesso abbonamento, `early` prima.
    const { requestId, subscriptionId } = await subscribe(shop, weeklyService, who, later);
    await moveSchedule(subscriptionId, early);
    await runJobUntil(async () => (await subscriptionOrders(subscriptionId)).length === 2);
    const [first, second] = await subscriptionOrders(subscriptionId);
    expect(isoOf(first!.subscriptionDate)).toBe(toIsoDate(early));
    expect(isoOf(second!.subscriptionDate)).toBe(toIsoDate(later));
    drain();

    const page = await getBuyerOrder(who, second!.id, { secret: deps.secret });
    expect(page.subscription).toMatchObject({ requestId });
    expect(page.subscription!.numberLabel).toMatch(/^SUS-/);
    expect(page.canReorder).toBe(false);
    // «Mis pedidos»: il segno «Flores cada semana», senza «Pedir de nuevo».
    expect(
      (await listBuyerOrders(who, deps.secret)).find((row) => row.orderId === second!.id),
    ).toMatchObject({ fromSubscription: true, canReorder: false });

    // Fra le email dei passi solo «Entregado».
    await deliver(shop, second!.id);
    const steps = mailsTo(who.email).filter((mail) => mail.category === 'online_order_step');
    expect(steps).toHaveLength(1);
    expect(steps[0]!.subject).toMatch(/^Entregamos tu pedido /);

    // `later` consegnato prima di `early`: è la prima consegna, l'opinione si può dare.
    expect((await getBuyerOrder(who, second!.id, { secret: deps.secret })).review.canWrite).toBe(
      true,
    );
    // Poi arriva `early` (giorno prima): l'opinione va su quella, non più su `later`.
    await deliver(shop, first!.id);
    drain();
    expect((await getBuyerOrder(who, second!.id, { secret: deps.secret })).review.canWrite).toBe(
      false,
    );
    expect(await conflictOf(publishBuyerOrderReview(who, second!.id, { rating: '5' }, deps))).toBe(
      'review_subscription_later',
    );
    await publishBuyerOrderReview(who, first!.id, { rating: '5', comment: 'Muy bonitas' }, deps);
    drain();

    // Un ordine chiuso di un abbonamento non si rimette nel carrello (lo rifà l'abbonamento).
    const third = await subscribe(shop, weeklyService, who, openFrom(addDays(today(), 1)));
    const [order] = await subscriptionOrders(third.subscriptionId);
    await cancelOrder(shop.owner, order!.id, { reason: 'Prueba' }, deps);
    drain();
    expect(await conflictOf(buyerReorderLines(who, order!.id))).toBe('order_not_reorderable');
  });
});
