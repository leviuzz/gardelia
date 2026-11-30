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
  addCustomerAddress,
  addDeliveryClosure,
  addDeliveryWindow,
  changeQuoteStatus,
  createCatalogItem,
  createCustomer,
  createDeliverySubscription,
  createOrderFromQuote,
  createQuote,
  endDeliverySubscription,
  getBuyerServiceRequest,
  getCareContract,
  getDeliverySubscription,
  getQuote,
  getServiceRequest,
  listDeliverySubscriptions,
  previewDeliverySubscription,
  quoteFromServiceRequest,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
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
 * Marketplace M7-1 «Fiori ogni settimana» (ADR-095): l'abbonamento nato dal preventivo accettato
 * con il piano della settimana. Una volta sola; l'indirizzo della richiesta entra nella rubrica;
 * l'ordine della prima consegna nasce subito se manca poco (già confermato, online per chi compra);
 * un giorno chiuso diventa un salto; «Salta», «Annulla il salto» e «Termina» con le email; il
 * cliente del banco con «Sì, ho avvisato il cliente»; lo staff legge; isolamento fra fiorerie; un
 * abbonamento non è un contratto di Floral Care.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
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
    serviceRequest: (slug, id) => `${APP}/app/${slug}/requests/${id}`,
    buyerServiceRequest: (id) => `${APP}/cuenta/solicitudes/${id}`,
    storeService: (slug, id) => `${APP}/f/${slug}/servicios/${id}`,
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
  deliveryNotes: 'Oficina 3',
  placeId: 'ChIJ_oficina_semanal',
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
function openFrom(from: CalendarDate): CalendarDate {
  return dayOfWeek(from) === 0 ? addDays(from, 1) : from;
}

function drain() {
  return mailer.sent.splice(0);
}

async function conflictOf(promise: Promise<unknown>): Promise<string | null> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  return error instanceof ConflictError ? error.reason : null;
}

async function fieldErrorsOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  return error instanceof ValidationError ? error.fieldErrors : null;
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

async function subscriptionOrders(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: ordini dell’abbonamento' }, (tx) =>
    tx.order.findMany({
      where: { subscriptionId },
      orderBy: { subscriptionDate: 'asc' },
      select: {
        id: true,
        status: true,
        placedOnline: true,
        buyerUserId: true,
        subscriptionDate: true,
        scheduledDate: true,
        windowStartMinutes: true,
        fulfillmentMode: true,
        deliveryAddressLine1: true,
        recipientName: true,
        subtotalMinor: true,
        deliveryFeeMinor: true,
        totalMinor: true,
        quoteId: true,
        createdById: true,
        lines: { select: { description: true, quantity: true, unitPriceMinor: true } },
      },
    }),
  );
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

/** Il piano: ogni `weekday` da `start`, 09:00–12:00, a domicilio con $120 (o al ritiro). */
function plan(start: CalendarDate, over: Record<string, string> = {}) {
  return {
    weekday: String(dayOfWeek(start)),
    window: '09:00-12:00',
    startDate: toIsoDate(start),
    duration: 'THREE_MONTHS',
    mode: 'DELIVERY',
    deliveryFee: '120',
    ...over,
  };
}

/**
 * Chi compra chiede «Flores cada semana» dal giorno `start`, la fioreria prepara il preventivo
 * (piano già compilato, una voce da $650) e lo invia, chi compra lo accetta.
 */
async function acceptedWeeklyQuote(who: BuyerContext, start: CalendarDate) {
  const sent = await submitServiceRequest(
    who,
    shop.tenant.slug,
    weeklyService,
    {
      ...ADDRESS,
      date: toIsoDate(start),
      weekday: String(dayOfWeek(start)),
      window: '09:00-12:00',
      duration: 'THREE_MONTHS',
      budget: '700',
      contactPhone: '449 555 0104',
      submitKey: key(),
    },
    [],
    { fromSearch: false },
    deps,
  );
  const { quoteId } = await quoteFromServiceRequest(shop.owner, sent.requestId);
  // La consegna costa $120 (la fioreria la cambia nella scheda).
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
  drain();
  return { requestId: sent.requestId, quoteId };
}

/** Un preventivo del banco con il piano, accettato a mano dalla fioreria. */
async function acceptedCounterQuote(
  target: TestShop,
  name: string,
  start: CalendarDate,
  over: Record<string, string> = {},
) {
  const customer = await createCustomer(target.owner, { ...CUSTOMER, displayName: name });
  const quote = await createQuote(target.owner, { customerId: customer.id });
  await addCustomLineToQuote(target.owner, quote.id, {
    description: 'Ramo de oficina',
    quantity: '2',
    unitPrice: '300',
  });
  await saveQuoteWeeklyPlan(target.owner, quote.id, plan(start, over));
  await changeQuoteStatus(target.owner, quote.id, 'SENT');
  await changeQuoteStatus(target.owner, quote.id, 'ACCEPTED');
  return { customerId: customer.id, quoteId: quote.id };
}

async function openShop(target: TestShop, name: string): Promise<void> {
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
    itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de la vetrina', isOnline: true }),
  );
  await setOnlineStorePublished(target.owner, true);
}

beforeAll(async () => {
  shop = await createTestShop('Florería Suscripciones');
  other = await createTestShop('Florería Suscripciones Ajena');
  await openShop(shop, 'Florería Suscripciones');
  await openShop(other, 'Florería Suscripciones Ajena');
  weeklyService = (await saveStorefrontService(shop.owner, { kind: 'WEEKLY' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true);
  drain();
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Crea l’abbonamento» dal preventivo accettato', () => {
  it('chi compra: l’indirizzo in rubrica, la richiesta chiusa, il primo ordine subito, una volta sola', async () => {
    const who = await buyer('Sofía Semanal');
    const start = openFrom(addDays(today(), 1));
    const { requestId, quoteId } = await acceptedWeeklyQuote(who, start);

    const draft = await previewDeliverySubscription(shop.owner, quoteId);
    expect(draft).toMatchObject({
      online: true,
      startDate: toIsoDate(start),
      requestAddress: { addressLine1: 'Av. Universidad 940' },
      existing: null,
      plan: { perDeliveryTotalMinor: 77000, deliveryFeeMinor: 12000 },
    });
    expect(draft.deliveries).toHaveLength(8);
    expect(draft.deliveries[0]).toEqual({ date: toIsoDate(start), closed: false });
    // La richiesta offre «Crea l'abbonamento» (mai «Crea l'ordine»), solo a chi può crearlo.
    expect(await getServiceRequest(shop.owner, requestId)).toMatchObject({
      quote: { id: quoteId, status: 'ACCEPTED', weekly: true },
      canCreateOrder: false,
      canCreateSubscription: true,
      subscription: null,
    });
    expect((await getServiceRequest(shop.staff, requestId)).canCreateSubscription).toBe(false);
    expect((await getQuote(shop.owner, quoteId)).fromCareContract).toBe(false);

    // Chi ha il conto riceve le email: niente «Sì, ho avvisato il cliente».
    const created = await createDeliverySubscription(shop.manager, quoteId, {}, deps);
    expect(created).toMatchObject({ existing: false, ordersCreated: 1 });
    const mails = drain();
    expect(mails.map((mail) => mail.category).sort()).toEqual([
      'delivery_subscription_started',
      'subscription_order_created',
    ]);
    expect(mails.every((mail) => mail.to === who.email)).toBe(true);
    const started = mails.find((mail) => mail.category === 'delivery_subscription_started')!;
    expect(started.subject).toMatch(/^Tu suscripción con Florería Suscripciones empieza el /);
    expect(started.text).toContain('Por entrega: $770.00.');
    expect(started.text).toContain(`${APP}/cuenta/solicitudes/${requestId}`);

    const [order] = await subscriptionOrders(created.id);
    expect(order).toMatchObject({
      status: 'CONFIRMED',
      placedOnline: true,
      buyerUserId: who.userId,
      fulfillmentMode: 'DELIVERY',
      deliveryAddressLine1: 'Av. Universidad 940',
      windowStartMinutes: 540,
      subtotalMinor: 65000,
      deliveryFeeMinor: 12000,
      totalMinor: 77000,
      quoteId: null,
      lines: [{ description: 'Ramo de la semana', quantity: 1, unitPriceMinor: 65000 }],
    });
    expect(toIsoDate(order!.subscriptionDate ? dateParts(order!.subscriptionDate) : start)).toBe(
      toIsoDate(start),
    );

    // L'indirizzo della richiesta è nella rubrica del cliente, con la posizione di Google.
    const detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail).toMatchObject({
      status: 'ACTIVE',
      online: true,
      request: { id: requestId },
      quote: { id: quoteId },
      perDeliveryTotalMinor: 77000,
      address: { label: 'Flores cada semana', addressLine1: 'Av. Universidad 940' },
      canWrite: true,
    });
    expect(detail.deliveries[0]).toMatchObject({ date: toIsoDate(start), state: 'ORDERED' });
    expect(detail.deliveries[1]).toMatchObject({ state: 'SCHEDULED', shopCanSkip: true });
    const request = await withSystemContext(db, { reason: 'test: richiesta' }, (tx) =>
      tx.serviceRequest.findUniqueOrThrow({ where: { id: requestId }, select: { status: true } }),
    );
    expect(request.status).toBe('CLOSED');
    expect((await getQuote(shop.owner, quoteId)).deliverySubscription).toMatchObject({
      id: created.id,
      status: 'ACTIVE',
    });
    expect(await getServiceRequest(shop.owner, requestId)).toMatchObject({
      canCreateSubscription: false,
      subscription: { id: created.id, numberLabel: expect.stringMatching(/^SUS-\d+$/) },
    });

    // Due volte: lo stesso abbonamento, niente ordini nuovi; un ordine dal preventivo mai.
    expect(await createDeliverySubscription(shop.owner, quoteId, {}, deps)).toMatchObject({
      id: created.id,
      existing: true,
      ordersCreated: 0,
    });
    expect(await subscriptionOrders(created.id)).toHaveLength(1);
    expect(drain()).toEqual([]);
    expect(
      await conflictOf(
        createOrderFromQuote(shop.owner, quoteId, {
          fulfillmentMode: 'PICKUP',
          scheduledDate: toIsoDate(addDays(today(), 3)),
        }),
      ),
    ).toBe('quote_is_weekly');
  });

  it('il cliente del banco: avvisato a voce, l’indirizzo dalla rubrica, nessuna email', async () => {
    const start = openFrom(addDays(today(), 10));
    const { customerId, quoteId } = await acceptedCounterQuote(shop, 'Oficina Centro', start);
    expect((await previewDeliverySubscription(shop.owner, quoteId)).online).toBe(false);
    expect(await fieldErrorsOf(createDeliverySubscription(shop.owner, quoteId, {}))).toEqual({
      customerNotified: 'required',
    });
    expect(
      await fieldErrorsOf(
        createDeliverySubscription(shop.owner, quoteId, { customerNotified: 'on' }),
      ),
    ).toEqual({ customerAddressId: 'required' });
    // L'indirizzo di un altro cliente non vale.
    const stranger = await createCustomer(shop.owner, { ...CUSTOMER, displayName: 'Otro cliente' });
    const strangerAddress = await addCustomerAddress(shop.owner, stranger.id, {
      label: 'Casa',
      recipientName: 'Otro',
      recipientPhone: '449 555 0111',
      addressLine1: 'Calle Falsa 1',
      addressLine2: '',
      neighborhood: '',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      deliveryNotes: '',
    });
    expect(
      await fieldErrorsOf(
        createDeliverySubscription(shop.owner, quoteId, {
          customerNotified: 'on',
          customerAddressId: strangerAddress.id,
        }),
      ),
    ).toEqual({ customerAddressId: 'invalid_option' });
    const address = await addCustomerAddress(shop.owner, customerId, {
      label: 'Oficina',
      recipientName: 'Recepción',
      recipientPhone: '449 555 0122',
      addressLine1: 'Av. Convención 1914',
      addressLine2: '',
      neighborhood: 'Centro',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      deliveryNotes: 'Piso 2',
    });
    const created = await createDeliverySubscription(
      shop.owner,
      quoteId,
      { customerNotified: 'on', customerAddressId: address.id },
      deps,
    );
    // La prima consegna è fra più di 2 giorni: nessun ordine ancora, nessuna email.
    expect(created.ordersCreated).toBe(0);
    expect(drain()).toEqual([]);
    const detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail).toMatchObject({
      online: false,
      request: null,
      perDeliveryTotalMinor: 72000,
      address: { recipientName: 'Recepción' },
      nextDelivery: toIsoDate(start),
    });
  });

  it('solo un preventivo accettato e con il piano; il cliente archiviato no', async () => {
    const customer = await createCustomer(shop.owner, { ...CUSTOMER, displayName: 'Sin plan' });
    const quote = await createQuote(shop.owner, { customerId: customer.id });
    await addCustomLineToQuote(shop.owner, quote.id, {
      description: 'Ramo',
      quantity: '1',
      unitPrice: '500',
    });
    expect(await conflictOf(createDeliverySubscription(shop.owner, quote.id, {}))).toBe(
      'quote_not_accepted',
    );
    await changeQuoteStatus(shop.owner, quote.id, 'SENT');
    await changeQuoteStatus(shop.owner, quote.id, 'ACCEPTED');
    expect(await conflictOf(createDeliverySubscription(shop.owner, quote.id, {}))).toBe(
      'quote_not_weekly',
    );
  });
});

describe('salti, giorni chiusi e fine', () => {
  it('«Salta» e «Annulla il salto» della fioreria, con le email a chi compra', async () => {
    const who = await buyer('Tere Salta');
    const start = openFrom(addDays(today(), 10));
    const { quoteId } = await acceptedWeeklyQuote(who, start);
    const created = await createDeliverySubscription(shop.owner, quoteId, {}, deps);
    drain();
    const second = addDays(start, 7);

    await skipSubscriptionDelivery(
      shop.manager,
      created.id,
      { date: toIsoDate(second), note: 'Vacaciones del repartidor' },
      deps,
    );
    const [skipped] = drain();
    expect(skipped?.subject).toMatch(/^Sin entrega el /);
    expect(skipped?.text).not.toContain('Vacaciones');
    let detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail.deliveries.find((delivery) => delivery.date === toIsoDate(second))).toMatchObject(
      { state: 'SKIPPED', skipReason: 'SHOP', shopCanUndo: true },
    );
    expect(
      await conflictOf(
        skipSubscriptionDelivery(shop.owner, created.id, { date: toIsoDate(second) }),
      ),
    ).toBe('subscription_delivery_skipped');
    // Un giorno che non è una consegna, o già passato.
    expect(
      await conflictOf(
        skipSubscriptionDelivery(shop.owner, created.id, { date: toIsoDate(addDays(start, 1)) }),
      ),
    ).toBe('subscription_delivery_not_scheduled');
    expect(
      await conflictOf(
        undoSubscriptionSkip(shop.owner, created.id, { date: toIsoDate(addDays(start, 14)) }),
      ),
    ).toBe('subscription_delivery_not_skipped');

    await undoSubscriptionSkip(shop.owner, created.id, { date: toIsoDate(second) }, deps);
    const [restored] = drain();
    expect(restored?.subject).toMatch(/sigue en pie$/);
    detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail.deliveries.find((delivery) => delivery.date === toIsoDate(second))?.state).toBe(
      'SCHEDULED',
    );
  });

  it('«Termina l’abbonamento»: l’ordine già nato resta, niente più cambi, email con il messaggio', async () => {
    const who = await buyer('Lola Termina');
    const start = openFrom(addDays(today(), 1));
    const { quoteId } = await acceptedWeeklyQuote(who, start);
    const created = await createDeliverySubscription(shop.owner, quoteId, {}, deps);
    drain();
    await endDeliverySubscription(
      shop.owner,
      created.id,
      { message: 'Cerramos la temporada, ¡gracias!' },
      deps,
    );
    const [ended] = drain();
    expect(ended?.subject).toMatch(/terminó tu suscripción SUS-\d{4}$/);
    expect(ended?.text).toContain('Mensaje de la florería: Cerramos la temporada, ¡gracias!');
    expect(ended?.text).toContain(`${APP}/f/${shop.tenant.slug}/servicios/${weeklyService}`);
    const detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail).toMatchObject({
      status: 'ENDED',
      endReason: 'SHOP',
      endMessage: 'Cerramos la temporada, ¡gracias!',
      canWrite: false,
      deliveries: [],
    });
    expect(detail.orders).toHaveLength(1);
    expect((await subscriptionOrders(created.id))[0]?.status).toBe('CONFIRMED');
    expect(
      await conflictOf(
        skipSubscriptionDelivery(shop.owner, created.id, { date: toIsoDate(addDays(start, 7)) }),
      ),
    ).toBe('delivery_subscription_closed');
    expect(await conflictOf(endDeliverySubscription(shop.owner, created.id, {}))).toBe(
      'delivery_subscription_closed',
    );
    const ended2 = await listDeliverySubscriptions(shop.owner, { filter: 'ended' });
    expect(ended2.items.map((item) => item.id)).toContain(created.id);
  });
  it('un piano che parte fra mesi: 8 consegne dalla prima; l’elenco salta chiusura e salto', async () => {
    // Fra 10 settimane: le «prossime 8» non stanno nelle prossime 8 settimane da oggi.
    const start = openFrom(addDays(today(), 70));
    const { quoteId } = await acceptedCounterQuote(shop, 'Restaurante Lejano', start, {
      mode: 'PICKUP',
    });
    const created = await createDeliverySubscription(
      shop.owner,
      quoteId,
      { customerNotified: 'on' },
      deps,
    );
    const detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail.deliveries.map((delivery) => delivery.date)).toEqual(
      Array.from({ length: 8 }, (_, week) => toIsoDate(addDays(start, 7 * week))),
    );
    expect(detail.nextDelivery).toBe(toIsoDate(start));
    const nextInList = async () =>
      (await listDeliverySubscriptions(shop.owner, { q: 'Restaurante Lejano' })).items[0]
        ?.nextDelivery;
    expect(await nextInList()).toBe(toIsoDate(start));

    // La fioreria chiude il giorno della prima: la pagina dice «Chiusa», l'elenco la seconda.
    await addDeliveryClosure(shop.owner, {
      startDate: toIsoDate(start),
      endDate: toIsoDate(start),
      note: 'Vacaciones',
    });
    const closed = await getDeliverySubscription(shop.owner, created.id);
    expect(closed.deliveries[0]?.state).toBe('CLOSED');
    const second = addDays(start, 7);
    expect(closed.nextDelivery).toBe(toIsoDate(second));
    expect(await nextInList()).toBe(toIsoDate(second));
    // Saltata anche la seconda: la terza.
    await skipSubscriptionDelivery(
      shop.owner,
      created.id,
      { date: toIsoDate(second), customerNotified: 'on' },
      deps,
    );
    expect(await nextInList()).toBe(toIsoDate(addDays(start, 14)));
    drain();
  });

  it('la prima consegna in un giorno chiuso salta da sola; «Annulla il salto» fa nascere l’ordine', async () => {
    const who = await buyer('Ceci Cerrado');
    // Ultimo dei test che usano i prossimi giorni: la chiusura non disturba gli altri.
    const { quoteId } = await acceptedWeeklyQuote(who, openFrom(addDays(today(), 1)));
    // La fioreria chiude il giorno della prima consegna dopo aver mandato il preventivo.
    const first = (await previewDeliverySubscription(shop.owner, quoteId)).deliveries[0]!.date;
    await addDeliveryClosure(shop.owner, { startDate: first, endDate: first, note: 'Inventario' });
    const created = await createDeliverySubscription(shop.owner, quoteId, {}, deps);
    expect(created.ordersCreated).toBe(0);
    const mails = drain();
    expect(mails.map((mail) => mail.category).sort()).toEqual([
      'delivery_subscription_started',
      'subscription_delivery_skipped',
    ]);
    expect(mails.find((mail) => mail.category === 'subscription_delivery_skipped')?.text).toContain(
      'cierra el',
    );
    const detail = await getDeliverySubscription(shop.owner, created.id);
    expect(detail.deliveries[0]).toMatchObject({
      date: first,
      state: 'SKIPPED',
      skipReason: 'CLOSED',
    });

    // La fioreria consegna lo stesso: l'ordine nasce subito (manca poco).
    await undoSubscriptionSkip(shop.owner, created.id, { date: first }, deps);
    const orders = await subscriptionOrders(created.id);
    expect(orders).toHaveLength(1);
    expect(orders[0]?.status).toBe('CONFIRMED');
    expect((await getDeliverySubscription(shop.owner, created.id)).deliveries[0]?.state).toBe(
      'ORDERED',
    );
    // Con l'ordine nato la consegna non si salta più dall'abbonamento.
    expect(
      await conflictOf(skipSubscriptionDelivery(shop.owner, created.id, { date: first })),
    ).toBe('subscription_delivery_ordered');
  });
});

describe('chi può, e l’isolamento', () => {
  it('lo staff legge e non cambia; un’altra fioreria trova un 404 con l’evento', async () => {
    const start = openFrom(addDays(today(), 12));
    const { quoteId } = await acceptedCounterQuote(shop, 'Hotel Protegido', start, {
      mode: 'PICKUP',
    });
    await expect(createDeliverySubscription(shop.staff, quoteId, {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(createDeliverySubscription(other.owner, quoteId, {})).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await crossTenantEvents(quoteId)).not.toHaveLength(0);
    const created = await createDeliverySubscription(shop.owner, quoteId, {
      customerNotified: 'on',
    });

    // Lo staff vede l'elenco e la pagina, senza i pulsanti.
    const list = await listDeliverySubscriptions(shop.staff, {});
    expect(list.canWrite).toBe(false);
    expect(list.items.map((item) => item.id)).toContain(created.id);
    const byNumber = await listDeliverySubscriptions(shop.owner, {
      q: list.items.find((item) => item.id === created.id)!.numberLabel,
    });
    expect(byNumber.items.map((item) => item.id)).toEqual([created.id]);
    const seen = await getDeliverySubscription(shop.staff, created.id);
    expect(seen.canWrite).toBe(false);
    expect(seen.deliveries.every((delivery) => !delivery.shopCanSkip)).toBe(true);
    const date = { date: toIsoDate(addDays(start, 7)), customerNotified: 'on' };
    await expect(skipSubscriptionDelivery(shop.staff, created.id, date)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(endDeliverySubscription(shop.staff, created.id, {})).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    // Un'altra fioreria: 404 con l'evento, niente cambiato.
    await expect(getDeliverySubscription(other.owner, created.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(skipSubscriptionDelivery(other.owner, created.id, date)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      undoSubscriptionSkip(other.owner, created.id, { date: date.date }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      endDeliverySubscription(other.owner, created.id, { customerNotified: 'on' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await crossTenantEvents(created.id)).not.toHaveLength(0);
    expect((await getDeliverySubscription(shop.owner, created.id)).status).toBe('ACTIVE');
    expect((await listDeliverySubscriptions(other.owner, {})).items).toEqual([]);

    // Un abbonamento di consegne non è un contratto di Floral Care (e viceversa).
    await expect(getCareContract(shop.owner, created.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

function dateParts(date: Date): CalendarDate {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}
