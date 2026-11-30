import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptBuyerServiceQuote,
  addCustomLineToQuote,
  addDeliveryClosure,
  addDeliveryWindow,
  changeQuoteStatus,
  createCatalogItem,
  createCustomer,
  createDeliverySubscription,
  createQuote,
  getBuyerServiceRequest,
  getDeliverySubscription,
  getOrdersDay,
  listDeliverySubscriptions,
  pauseBuyerSubscription,
  pauseDeliverySubscription,
  quoteFromServiceRequest,
  resumeBuyerSubscription,
  resumeDeliverySubscription,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  skipBuyerSubscriptionDelivery,
  skipSubscriptionDelivery,
  submitServiceRequest,
  undoSubscriptionSkip,
  updateDeliverySettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-2 «Fiori ogni settimana», la pausa (ADR-095):
 *  - la fioreria mette in pausa dalla consegna del… fino a…, una alla volta, con «Sì, ho avvisato il
 *    cliente» per il banco e l'email per chi ha il conto; «Riprendi» (o «Annulla la pausa»);
 *  - chi compra dal suo conto fino a 3 giorni prima, solo la sua pausa, con l'email ai gestori;
 *  - in pausa non nasce l'ordine, la capienza non la conta, l'elenco salta alla consegna dopo;
 *  - lo staff legge e non cambia; un'altra fioreria e un'altra persona trovano un 404.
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
  addressLine1: 'Av. Universidad 940',
  addressLine2: '',
  neighborhood: 'Bosques del Prado',
  city: 'Aguascalientes',
  region: 'AGU',
  postalCode: '20127',
  deliveryNotes: '',
  placeId: 'ChIJ_pausa_semanal',
  latitude: '21.9100',
  longitude: '-102.3000',
};
const CUSTOMER = {
  type: 'PERSON',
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
let weeklyService = '';

const today = () => todayInTimeZone(TZ);
/** Il primo giorno non domenica (la fioreria chiude la domenica) da `from`, compreso. */
const openFrom = (from: CalendarDate) => (dayOfWeek(from) === 0 ? addDays(from, 1) : from);
const iso = toIsoDate;
const drain = () => mailer.sent.splice(0);

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (caught: unknown) => caught,
  );
}
async function conflictOf(promise: Promise<unknown>): Promise<string | null> {
  const error = await failure(promise);
  return error instanceof ConflictError ? error.reason : null;
}
async function fieldErrorsOf(promise: Promise<unknown>) {
  const error = await failure(promise);
  return error instanceof ValidationError ? error.fieldErrors : null;
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

function plan(start: CalendarDate, over: Record<string, string> = {}) {
  return {
    weekday: String(dayOfWeek(start)),
    window: '09:00-12:00',
    startDate: iso(start),
    duration: 'THREE_MONTHS',
    mode: 'PICKUP',
    deliveryFee: '',
    ...over,
  };
}

/** Il preventivo del banco con il piano (ritiro in negozio), accettato. */
async function counterQuote(name: string, start: CalendarDate): Promise<string> {
  const customer = await createCustomer(shop.owner, { ...CUSTOMER, displayName: name });
  const quote = await createQuote(shop.owner, { customerId: customer.id });
  await addCustomLineToQuote(shop.owner, quote.id, {
    description: 'Ramo de recepción',
    quantity: '1',
    unitPrice: '500',
  });
  await saveQuoteWeeklyPlan(shop.owner, quote.id, plan(start));
  await changeQuoteStatus(shop.owner, quote.id, 'SENT');
  await changeQuoteStatus(shop.owner, quote.id, 'ACCEPTED');
  return quote.id;
}

/** L'abbonamento del banco, avvisato a voce. */
async function createCounter(quoteId: string): Promise<string> {
  const created = await createDeliverySubscription(
    shop.owner,
    quoteId,
    { customerNotified: 'on' },
    deps,
  );
  return created.id;
}

/** Un abbonamento del banco (ritiro in negozio), avvisato a voce. */
async function counterSubscription(name: string, start: CalendarDate): Promise<string> {
  return createCounter(await counterQuote(name, start));
}

/** Un abbonamento di chi compra dalla vetrina (ritiro in negozio). */
async function onlineSubscription(who: BuyerContext, start: CalendarDate) {
  const sent = await submitServiceRequest(
    who,
    shop.tenant.slug,
    weeklyService,
    {
      ...ADDRESS,
      date: iso(start),
      weekday: String(dayOfWeek(start)),
      window: '09:00-12:00',
      duration: 'THREE_MONTHS',
      budget: '600',
      contactPhone: '449 555 0104',
      submitKey: key(),
    },
    [],
    { fromSearch: false },
    deps,
  );
  const { quoteId } = await quoteFromServiceRequest(shop.owner, sent.requestId);
  await saveQuoteWeeklyPlan(shop.owner, quoteId, plan(start));
  await addCustomLineToQuote(shop.owner, quoteId, {
    description: 'Ramo de la semana',
    quantity: '1',
    unitPrice: '650',
  });
  await changeQuoteStatus(shop.owner, quoteId, 'SENT', deps);
  const mine = await getBuyerServiceRequest(who, sent.requestId);
  await acceptBuyerServiceQuote(
    who,
    sent.requestId,
    { quoteId, version: mine.quote!.version },
    deps,
  );
  const created = await createDeliverySubscription(shop.owner, quoteId, {}, deps);
  drain();
  return { requestId: sent.requestId, subscriptionId: created.id };
}

async function stateOf(subscriptionId: string) {
  const detail = await getDeliverySubscription(shop.owner, subscriptionId);
  return Object.fromEntries(detail.deliveries.map((delivery) => [delivery.date, delivery.state]));
}

beforeAll(async () => {
  shop = await createTestShop('Florería Pausas');
  other = await createTestShop('Florería Pausas Ajena');
  for (const target of [shop, other]) {
    await updateTenantProfile(target.owner, {
      displayName: target === shop ? 'Florería Pausas' : 'Florería Pausas Ajena',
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
      itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de la vitrina', isOnline: true }),
    );
    await setOnlineStorePublished(target.owner, true);
  }
  weeklyService = (await saveStorefrontService(shop.owner, { kind: 'WEEKLY' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true);
  drain();
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Metti in pausa» e «Riprendi» della fioreria', () => {
  it('dalla consegna del… fino a…: le consegne in pausa, l’elenco e una pausa alla volta', async () => {
    const start = openFrom(addDays(today(), 10));
    const id = await counterSubscription('Oficina Pausa', start);
    const second = addDays(start, 7);
    const fourth = addDays(start, 21);
    // Il banco: «Sì, ho avvisato il cliente».
    expect(
      await fieldErrorsOf(
        pauseDeliverySubscription(shop.owner, id, {
          startDate: iso(second),
          resumeDate: iso(fourth),
        }),
      ),
    ).toEqual({ customerNotified: 'required' });
    // Un giorno che non è una consegna; il ritorno prima della partenza.
    expect(
      await fieldErrorsOf(
        pauseDeliverySubscription(shop.owner, id, {
          startDate: iso(addDays(second, 1)),
          customerNotified: 'on',
        }),
      ),
    ).toEqual({ startDate: 'pause_not_a_delivery' });
    expect(
      await fieldErrorsOf(
        pauseDeliverySubscription(shop.owner, id, {
          startDate: iso(second),
          resumeDate: iso(start),
          customerNotified: 'on',
        }),
      ),
    ).toEqual({ resumeDate: 'pause_resume_before_start' });

    await pauseDeliverySubscription(
      shop.manager,
      id,
      { startDate: iso(second), resumeDate: iso(fourth), customerNotified: 'on' },
      deps,
    );
    // Il banco non riceve email.
    expect(drain()).toEqual([]);
    const states = await stateOf(id);
    expect(
      [iso(start), iso(second), iso(addDays(start, 14)), iso(fourth)].map((d) => states[d]),
    ).toEqual(['SCHEDULED', 'PAUSED', 'PAUSED', 'SCHEDULED']);
    const detail = await getDeliverySubscription(shop.owner, id);
    expect(detail.pause).toEqual({
      startDate: iso(second),
      resumeDate: iso(fourth),
      byBuyer: false,
      running: false,
    });
    expect(detail.canResume).toBe(true);
    expect(detail.deliveries.every((delivery) => !delivery.canPauseFrom)).toBe(true);
    const listed = await listDeliverySubscriptions(shop.owner, { q: 'Oficina Pausa' });
    expect(listed.items[0]).toMatchObject({
      nextDelivery: iso(start),
      pause: { startDate: iso(second), running: false },
    });
    expect(
      await conflictOf(
        pauseDeliverySubscription(shop.owner, id, {
          startDate: iso(addDays(start, 28)),
          customerNotified: 'on',
        }),
      ),
    ).toBe('subscription_pause_exists');
    // Revisione di M7: una consegna in pausa non si salta (niente avviso «Sin entrega»).
    expect(
      await conflictOf(
        skipSubscriptionDelivery(
          shop.owner,
          id,
          { date: iso(second), customerNotified: 'on' },
          deps,
        ),
      ),
    ).toBe('subscription_delivery_paused');
    expect(drain()).toEqual([]);

    // «Annulla la pausa» prima che cominci: torna tutto in programma.
    expect(await fieldErrorsOf(resumeDeliverySubscription(shop.owner, id, {}))).toEqual({
      customerNotified: 'required',
    });
    await resumeDeliverySubscription(shop.owner, id, { customerNotified: 'on' }, deps);
    expect((await stateOf(id))[iso(second)]).toBe('SCHEDULED');
    const after = await getDeliverySubscription(shop.owner, id);
    expect(after.pause).toBeNull();
    expect(after.canResume).toBe(false);
    expect(
      await conflictOf(resumeDeliverySubscription(shop.owner, id, { customerNotified: 'on' })),
    ).toBe('subscription_pause_none');
  });

  it('una pausa già cominciata: «Riprendi» fa tornare le consegne da oggi', async () => {
    const start = openFrom(addDays(today(), 10));
    const id = await counterSubscription('Consultorio Pausa', start);
    // Una pausa cominciata la settimana scorsa (fixture: oggi nessuno la mette nel passato).
    await withSystemContext(db, { reason: 'test fixture: running pause' }, (tx) =>
      tx.customerSubscriptionPause.create({
        data: {
          tenantId: shop.owner.tenantId,
          subscriptionId: id,
          startDate: new Date(`${iso(addDays(today(), -7))}T00:00:00Z`),
          createdByKind: 'SHOP',
        },
      }),
    );
    const paused = await getDeliverySubscription(shop.owner, id);
    expect(paused.pause).toMatchObject({ running: true, resumeDate: null });
    expect(paused.deliveries.every((delivery) => delivery.state === 'PAUSED')).toBe(true);
    expect(
      (await listDeliverySubscriptions(shop.owner, { q: 'Consultorio Pausa' })).items[0],
    ).toMatchObject({ nextDelivery: null, pause: { running: true } });
    await resumeDeliverySubscription(shop.owner, id, { customerNotified: 'on' }, deps);
    const resumed = await getDeliverySubscription(shop.owner, id);
    expect(resumed.pause).toBeNull();
    expect(resumed.deliveries[0]).toMatchObject({ date: iso(start), state: 'SCHEDULED' });
    const row = await withSystemContext(db, { reason: 'test: pause row' }, (tx) =>
      tx.customerSubscriptionPause.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, subscriptionId: id },
        select: { resumeDate: true, endedByKind: true, endedAt: true },
      }),
    );
    expect(row.resumeDate?.toISOString().slice(0, 10)).toBe(iso(today()));
    expect(row.endedByKind).toBe('SHOP');
  });
});

describe('«Pausar mis entregas» e «Reanudar» di chi compra', () => {
  it('fino a 3 giorni prima, solo la sua pausa, con le email ai gestori', async () => {
    const who = await buyer('Vale Pausa');
    const start = openFrom(addDays(today(), 10));
    const { requestId, subscriptionId } = await onlineSubscription(who, start);
    const second = addDays(start, 7);
    const third = addDays(start, 14);
    let mine = (await getBuyerServiceRequest(who, requestId)).subscription!;
    expect(mine.pause).toBeNull();
    expect(mine.upcoming.find((delivery) => delivery.date === iso(second))?.canPauseFrom).toBe(
      true,
    );

    await pauseBuyerSubscription(
      who,
      requestId,
      { startDate: iso(second), resumeDate: iso(third) },
      deps,
    );
    const [paused] = drain();
    expect(paused?.subject).toMatch(/^Vale Pausa pausó la suscripción SUS-\d{4}$/);
    expect(paused?.text).toContain('Las entregas vuelven el');
    mine = (await getBuyerServiceRequest(who, requestId)).subscription!;
    expect(mine.pause).toMatchObject({ startDate: iso(second), byBuyer: true, running: false });
    expect(mine.canResume).toBe(true);
    expect(mine.upcoming.find((delivery) => delivery.date === iso(second))?.state).toBe('PAUSED');
    expect(mine.upcoming.every((delivery) => !delivery.canPauseFrom)).toBe(true);
    expect(
      await conflictOf(pauseBuyerSubscription(who, requestId, { startDate: iso(third) })),
    ).toBe('subscription_pause_exists');
    // Revisione di M7: saltare una consegna in pausa lo dice (prima: «ya no se puede cambiar»).
    expect(
      await conflictOf(skipBuyerSubscriptionDelivery(who, requestId, { date: iso(second) })),
    ).toBe('subscription_delivery_paused');

    // Annullata prima che cominci: i gestori lo sanno.
    await resumeBuyerSubscription(who, requestId, deps);
    const [resumed] = drain();
    expect(resumed?.subject).toMatch(/^Vale Pausa reanudó la suscripción SUS-\d{4}$/);
    expect((await stateOf(subscriptionId))[iso(second)]).toBe('SCHEDULED');

    // Una pausa della fioreria chi compra non la toglie.
    await pauseDeliverySubscription(shop.owner, subscriptionId, { startDate: iso(third) }, deps);
    const [told] = drain();
    expect(told?.to).toBe(who.email);
    expect(told?.subject).toMatch(/queda en pausa desde el/);
    mine = (await getBuyerServiceRequest(who, requestId)).subscription!;
    expect(mine.pause).toMatchObject({ byBuyer: false });
    expect(mine.canResume).toBe(false);
    expect(await conflictOf(resumeBuyerSubscription(who, requestId))).toBe(
      'subscription_pause_none',
    );
  });

  it('la consegna con l’ordine già nato non si mette in pausa', async () => {
    const who = await buyer('Lalo Pausa');
    const first = openFrom(addDays(today(), 1));
    const { requestId, subscriptionId } = await onlineSubscription(who, first);
    // Il suo ordine nasce subito (manca poco).
    expect((await stateOf(subscriptionId))[iso(first)]).toBe('ORDERED');
    expect(
      await fieldErrorsOf(pauseBuyerSubscription(who, requestId, { startDate: iso(first) })),
    ).toEqual({ startDate: 'pause_too_late' });
    expect(
      await fieldErrorsOf(
        pauseDeliverySubscription(shop.owner, subscriptionId, { startDate: iso(first) }),
      ),
    ).toEqual({ startDate: 'pause_too_late' });
  });
});

describe('chi può, e l’isolamento', () => {
  it('lo staff no; un’altra fioreria e un’altra persona trovano un 404', async () => {
    const who = await buyer('Nora Pausa');
    const stranger = await buyer('Otra Persona');
    const start = openFrom(addDays(today(), 12));
    const { requestId, subscriptionId } = await onlineSubscription(who, start);
    const input = { startDate: iso(addDays(start, 7)), customerNotified: 'on' };
    await expect(
      pauseDeliverySubscription(shop.staff, subscriptionId, input),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resumeDeliverySubscription(shop.staff, subscriptionId, {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      pauseDeliverySubscription(other.owner, subscriptionId, input),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      resumeDeliverySubscription(other.owner, subscriptionId, { customerNotified: 'on' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const events = await withSystemContext(db, { reason: 'test: security events' }, (tx) =>
      tx.auditLog.count({ where: { tenantId: null, entityId: subscriptionId } }),
    );
    expect(events).toBeGreaterThan(0);
    await expect(
      pauseBuyerSubscription(stranger, requestId, { startDate: input.startDate }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(resumeBuyerSubscription(stranger, requestId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await getDeliverySubscription(shop.owner, subscriptionId)).pause).toBeNull();
  });
});

describe('la pausa e il lavoro di ogni giorno', () => {
  // Ultimo del file: la chiusura sui prossimi giorni non disturba gli altri test.
  it('in pausa non nasce l’ordine e la capienza non la conta', async () => {
    // La prima consegna è domani (o dopodomani) e la fioreria quel giorno chiude: salta da sola.
    const first = openFrom(addDays(today(), 1));
    // Come nella M7-1: la fioreria chiude quel giorno dopo aver accettato il preventivo.
    const quoteId = await counterQuote('Hotel Pausa', first);
    await addDeliveryClosure(shop.owner, {
      startDate: iso(first),
      endDate: iso(first),
      note: 'Inventario',
    });
    const id = await createCounter(quoteId);
    expect((await stateOf(id))[iso(first)]).toBe('SKIPPED');
    // Le consegne in programma della settimana dopo (anche di altri abbonamenti di questo file).
    const week = addDays(first, 7);
    const planned = async () =>
      (await getOrdersDay(shop.staff, iso(week))).counts.subscriptionDeliveries;
    const base = await planned();
    // La pausa parte proprio da lì (non c'è l'ordine): «Annulla il salto» non fa nascere l'ordine.
    await pauseDeliverySubscription(shop.owner, id, {
      startDate: iso(first),
      customerNotified: 'on',
    });
    await undoSubscriptionSkip(shop.owner, id, { date: iso(first) }, deps);
    const detail = await getDeliverySubscription(shop.owner, id);
    expect(detail.deliveries[0]).toMatchObject({ date: iso(first), state: 'PAUSED', order: null });
    expect(detail.orders).toEqual([]);
    // La settimana dopo è in pausa: Ordini → Giorno non la conta fra le consegne in programma.
    expect(await planned()).toBe(base - 1);
    // Ripresa: la consegna della settimana dopo torna nei conti.
    await resumeDeliverySubscription(shop.owner, id, { customerNotified: 'on' }, deps);
    expect(await planned()).toBe(base);
  });
});
