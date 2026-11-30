import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, type TransactionClient } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptBuyerServiceQuote,
  acceptBuyerSubscriptionChange,
  addCustomLineToQuote,
  addCustomerAddress,
  addDeliveryClosure,
  addDeliveryWindow,
  archiveCustomerAddress,
  cancelBuyerDeliverySubscription,
  changeQuoteStatus,
  countDeclinedDeliverySubscriptionChanges,
  createCatalogItem,
  createCustomer,
  createDeliverySubscription,
  createQuote,
  declineBuyerSubscriptionChange,
  endBuyerSubscriptionsForDeletion,
  endDeliverySubscription,
  getBuyerServiceRequest,
  getDeliverySubscription,
  getDeliverySubscriptionChangeForm,
  keepDeliverySubscriptionAfterDecline,
  listDeliverySubscriptions,
  proposeDeliverySubscriptionChange,
  quoteFromServiceRequest,
  runDeliverySubscriptions,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  submitServiceRequest,
  undoSubscriptionSkip,
  updateDeliverySettings,
  updateOnlineStore,
  updateTenantProfile,
  withdrawDeliverySubscriptionChange,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-2 «Fiori ogni settimana», il cambio (ADR-095):
 *  - il cliente del banco: vale subito con «Sì, ho avvisato il cliente», senza email;
 *  - chi ha il conto: il cambio aspetta il suo sì (email), «Aceptar cambio» lo applica dalla prima
 *    consegna senza ordine, «No, gracias» resta in «Da gestire» finché la fioreria tiene com'era o
 *    ne manda un altro; «Ritira»; un cambio in attesa alla volta, vecchio se cambia la versione;
 *  - le quattro fini lo ritirano; l'indirizzo di un cambio in attesa non si archivia;
 *  - gli ordini che nascono dopo prendono le voci nuove, quelli già nati restano;
 *  - lo staff no; un'altra fioreria e un'altra persona trovano un 404.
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
  placeId: 'ChIJ_cambio_semanal',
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
const BOOK_ADDRESS = {
  label: 'Oficina',
  recipientName: 'Recepción',
  recipientPhone: '449 555 0122',
  addressLine1: 'Av. Convención 1914',
  addressLine2: '',
  neighborhood: 'Centro',
  city: 'Aguascalientes',
  region: 'AGU',
  postalCode: '20000',
  deliveryNotes: '',
};

let shop: TestShop;
let other: TestShop;
let weeklyService = '';

const today = () => todayInTimeZone(TZ);
/** Il primo giorno non domenica (la fioreria chiude la domenica) da `from`, compreso. */
const openFrom = (from: CalendarDate) => (dayOfWeek(from) === 0 ? addDays(from, 1) : from);
const iso = toIsoDate;
const drain = () => mailer.sent.splice(0);
const system = <T>(fn: (tx: TransactionClient) => Promise<T>) =>
  withSystemContext(db, { reason: 'test: subscription changes' }, fn);
/** "HH:MM" da minuti. */
const hhmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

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

/** Il preventivo del banco con il piano (ritiro in negozio, 1 × $500), accettato. */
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

async function createCounter(quoteId: string): Promise<string> {
  const created = await createDeliverySubscription(
    shop.owner,
    quoteId,
    { customerNotified: 'on' },
    deps,
  );
  return created.id;
}

/** Un abbonamento di chi compra dalla vetrina (ritiro in negozio, 1 × $650). */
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

/** Il modulo con le voci di adesso, cambiate da `lines` (prezzi in pesos, come nel modulo). */
async function changeValues(
  subscriptionId: string,
  over: {
    readonly lines?: Readonly<Record<number, { qty?: string; price?: string; remove?: boolean }>>;
    readonly values?: Record<string, string>;
  } = {},
) {
  const form = await getDeliverySubscriptionChangeForm(shop.owner, subscriptionId);
  const values: Record<string, string> = {
    mode: form.terms.mode,
    window: form.terms.window
      ? `${hhmm(form.terms.window.start)}-${hhmm(form.terms.window.end)}`
      : '',
    discount: String(form.terms.discountMinor / 100),
    deliveryFee: String(form.terms.deliveryFeeMinor / 100),
    customerAddressId: form.terms.address?.id ?? '',
  };
  form.terms.lines.forEach((line, index) => {
    const edit = over.lines?.[index] ?? {};
    values[`qty.${line.ref}`] = edit.qty ?? String(line.quantity);
    values[`price.${line.ref}`] = edit.price ?? String(line.unitPriceMinor / 100);
    if (edit.remove) values[`remove.${line.ref}`] = 'on';
  });
  return { ...values, ...over.values };
}

async function changeRows(subscriptionId: string) {
  return system((tx) =>
    tx.customerSubscriptionChange.findMany({
      where: { subscriptionId },
      orderBy: { sentAt: 'asc' },
      select: { status: true, handledAt: true, answeredByUserId: true, effectiveFrom: true },
    }),
  );
}

async function priceVersionOf(subscriptionId: string): Promise<number> {
  const row = await system((tx) =>
    tx.customerSubscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: { priceVersion: true },
    }),
  );
  return row.priceVersion;
}

beforeAll(async () => {
  shop = await createTestShop('Florería Cambios');
  other = await createTestShop('Florería Cambios Ajena');
  for (const target of [shop, other]) {
    await updateTenantProfile(target.owner, {
      displayName: target === shop ? 'Florería Cambios' : 'Florería Cambios Ajena',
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
  // Una seconda fascia, solo il sabato: non vale per un abbonamento di un altro giorno.
  await addDeliveryWindow(shop.owner, { start: '16:00', end: '19:00', weekdays: ['6'] });
  weeklyService = (await saveStorefrontService(shop.owner, { kind: 'WEEKLY' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true);
  drain();
});

afterAll(async () => {
  await disconnectDb();
});

describe('il cambio del cliente del banco', () => {
  it('vale subito con «Sì, ho avvisato il cliente», senza email; i problemi del modulo', async () => {
    // Un giorno diverso dal sabato: la fascia del sabato non vale.
    let start = openFrom(addDays(today(), 10));
    if (dayOfWeek(start) === 6) start = addDays(start, 2);
    const id = await createCounter(await counterQuote('Notaría Cambio', start));
    const form = await getDeliverySubscriptionChangeForm(shop.owner, id);
    expect(form).toMatchObject({
      online: false,
      pending: false,
      effectiveFrom: iso(start),
      weekday: dayOfWeek(start),
      addresses: [],
    });
    expect(form.windows.map((window) => window.value)).toEqual(['09:00-12:00']);
    expect(form.terms.lines).toHaveLength(1);
    expect(form.terms).toMatchObject({ totalMinor: 50000, mode: 'PICKUP', address: null });

    // Niente cambiato; la fascia del sabato; a domicilio senza indirizzo.
    expect(
      await conflictOf(proposeDeliverySubscriptionChange(shop.owner, id, await changeValues(id))),
    ).toBe('subscription_change_nothing');
    expect(
      await fieldErrorsOf(
        proposeDeliverySubscriptionChange(
          shop.owner,
          id,
          await changeValues(id, { values: { window: '16:00-19:00' } }),
        ),
      ),
    ).toEqual({ window: 'weekly_window_not_that_day' });
    expect(
      await fieldErrorsOf(
        proposeDeliverySubscriptionChange(
          shop.owner,
          id,
          await changeValues(id, { values: { mode: 'DELIVERY', deliveryFee: '80' } }),
        ),
      ),
    ).toEqual({ customerAddressId: 'required' });
    // L'indirizzo di un altro cliente della fioreria non vale.
    const stranger = await createCustomer(shop.owner, { ...CUSTOMER, displayName: 'Otro Cliente' });
    const strangerAddress = await addCustomerAddress(shop.owner, stranger.id, BOOK_ADDRESS);
    expect(
      await fieldErrorsOf(
        proposeDeliverySubscriptionChange(
          shop.owner,
          id,
          await changeValues(id, {
            values: { mode: 'DELIVERY', customerAddressId: strangerAddress.id },
          }),
        ),
      ),
    ).toEqual({ customerAddressId: 'invalid_option' });
    // Lo sconto più grande delle voci.
    expect(
      await fieldErrorsOf(
        proposeDeliverySubscriptionChange(
          shop.owner,
          id,
          await changeValues(id, { values: { discount: '900', customerNotified: 'on' } }),
        ),
      ),
    ).toEqual({ discount: 'discount_exceeds_subtotal' });
    // Tutte le voci tolte.
    expect(
      await conflictOf(
        proposeDeliverySubscriptionChange(
          shop.owner,
          id,
          await changeValues(id, { lines: { 0: { remove: true } } }),
        ),
      ),
    ).toBe('subscription_change_no_lines');
    // Il banco: senza «Sì, ho avvisato il cliente» no.
    const values = await changeValues(id, {
      lines: { 0: { qty: '2', price: '550' } },
      values: {
        discount: '100',
        'newDescription.0': 'Florero de cristal',
        'newQuantity.0': '1',
        'newPrice.0': '200',
      },
    });
    expect(await fieldErrorsOf(proposeDeliverySubscriptionChange(shop.owner, id, values))).toEqual({
      customerNotified: 'required',
    });

    const result = await proposeDeliverySubscriptionChange(
      shop.manager,
      id,
      { ...values, customerNotified: 'on' },
      deps,
    );
    expect(result).toEqual({ status: 'APPLIED' });
    expect(drain()).toEqual([]);
    const detail = await getDeliverySubscription(shop.owner, id);
    expect(
      detail.lines.map((line) => [line.description, line.quantity, line.unitPriceMinor]),
    ).toEqual([
      ['Ramo de recepción', 2, 55000],
      ['Florero de cristal', 1, 20000],
    ]);
    expect(detail).toMatchObject({
      subtotalMinor: 130000,
      discountMinor: 10000,
      perDeliveryTotalMinor: 120000,
      canPropose: true,
      changeSign: null,
    });
    expect(detail.change).toMatchObject({
      status: 'APPLIED',
      answeredByBuyer: false,
      effectiveFrom: iso(start),
      before: { totalMinor: 50000 },
      after: { totalMinor: 120000 },
    });
    expect(detail.change!.diff.lines.map((line) => line.changed)).toEqual([true, true]);
    expect(await priceVersionOf(id)).toBe(2);
    const audit = await system((tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: id, action: 'customer_subscription.delivery_change_applied' },
        select: { actorUserId: true, metadata: true },
      }),
    );
    expect(audit.actorUserId).toBe(shop.manager.userId);
    expect(audit.metadata).toMatchObject({
      totalBefore: 50000,
      totalAfter: 120000,
      changed: ['lines', 'discount'],
      customerNotified: true,
    });
    // Mai testi né indirizzi nel registro.
    expect(JSON.stringify(audit.metadata)).not.toContain('Florero');

    // A domicilio, con un indirizzo della sua rubrica e la fascia di adesso.
    const address = await addCustomerAddress(shop.owner, detail.customer.id, BOOK_ADDRESS);
    await proposeDeliverySubscriptionChange(
      shop.owner,
      id,
      await changeValues(id, {
        values: {
          mode: 'DELIVERY',
          deliveryFee: '80',
          customerAddressId: address.id,
          customerNotified: 'on',
        },
      }),
    );
    const delivered = await getDeliverySubscription(shop.owner, id);
    expect(delivered).toMatchObject({
      fulfillmentMode: 'DELIVERY',
      deliveryFeeMinor: 8000,
      perDeliveryTotalMinor: 128000,
      address: { addressLine1: 'Av. Convención 1914' },
    });
    expect(delivered.change?.after.address?.label).toBe(
      'Oficina · Av. Convención 1914, Centro, Aguascalientes',
    );
    // Ora l'indirizzo lo usa l'abbonamento: non si archivia.
    expect(
      await conflictOf(archiveCustomerAddress(shop.owner, detail.customer.id, address.id)),
    ).toBe('address_has_subscription');
  });
});

describe('il cambio di chi ha il conto', () => {
  it('aspetta il sì: email, una alla volta, «Aceptar cambio» lo applica', async () => {
    const who = await buyer('Inés Cambio');
    const start = openFrom(addDays(today(), 10));
    const { requestId, subscriptionId } = await onlineSubscription(who, start);
    const result = await proposeDeliverySubscriptionChange(
      shop.owner,
      subscriptionId,
      await changeValues(subscriptionId, {
        lines: { 0: { price: '700' } },
        values: { message: 'Subió el precio de la flor de temporada' },
      }),
      deps,
    );
    expect(result).toEqual({ status: 'PENDING' });
    const [proposed] = drain();
    expect(proposed?.to).toBe(who.email);
    expect(proposed?.subject).toMatch(
      /^Florería Cambios te propone un cambio en tu suscripción SUS-\d{4}$/,
    );
    expect(proposed?.text).toContain('antes $650.00, ahora $700.00');
    expect(proposed?.text).toContain(`${APP}/cuenta/solicitudes/${requestId}`);
    // Mai il messaggio della fioreria nell'email.
    expect(proposed?.text).not.toContain('temporada');

    // Chi compra lo vede; la fioreria lo vede in attesa.
    let mine = (await getBuyerServiceRequest(who, requestId)).subscription!;
    expect(mine.change).toMatchObject({
      status: 'PENDING',
      canAnswer: true,
      message: 'Subió el precio de la flor de temporada',
      effectiveFrom: iso(start),
      before: { totalMinor: 65000 },
      after: { totalMinor: 70000 },
    });
    expect(mine.change!.diff.lines[0]).toMatchObject({
      changed: true,
      before: { unitPriceMinor: 65000 },
      after: { unitPriceMinor: 70000 },
    });
    // Finché non risponde, l'abbonamento resta com'era.
    expect(mine.perDelivery.totalMinor).toBe(65000);
    const detail = await getDeliverySubscription(shop.owner, subscriptionId);
    expect(detail).toMatchObject({ canPropose: false, changeSign: 'PENDING' });
    expect(detail.change).toMatchObject({ status: 'PENDING', handled: false });
    expect(
      (await listDeliverySubscriptions(shop.owner, { q: detail.numberLabel })).items[0]?.changeSign,
    ).toBe('PENDING');
    expect((await getDeliverySubscriptionChangeForm(shop.owner, subscriptionId)).pending).toBe(
      true,
    );
    // Un altro cambio no.
    expect(
      await conflictOf(
        proposeDeliverySubscriptionChange(
          shop.owner,
          subscriptionId,
          await changeValues(subscriptionId, { lines: { 0: { qty: '2' } } }),
        ),
      ),
    ).toBe('subscription_change_pending');

    // Un cambio che non è quello in attesa: «Esta propuesta ya no está vigente».
    expect(
      await conflictOf(acceptBuyerSubscriptionChange(who, requestId, { changeId: key() })),
    ).toBe('subscription_change_not_pending');
    await acceptBuyerSubscriptionChange(who, requestId, { changeId: mine.change!.id }, deps);
    const answered = drain();
    expect(answered.length).toBeGreaterThan(0);
    expect(answered.every((mail) => mail.to !== who.email)).toBe(true);
    expect(answered[0]?.subject).toMatch(
      /^Inés Cambio aceptó el cambio de la suscripción SUS-\d{4}$/,
    );
    expect(answered[0]?.text).toContain('vale desde la entrega del');

    mine = (await getBuyerServiceRequest(who, requestId)).subscription!;
    expect(mine.perDelivery.totalMinor).toBe(70000);
    expect(mine.change).toMatchObject({ status: 'APPLIED', canAnswer: false });
    const applied = await getDeliverySubscription(shop.owner, subscriptionId);
    expect(applied).toMatchObject({
      perDeliveryTotalMinor: 70000,
      canPropose: true,
      changeSign: null,
    });
    expect(applied.change).toMatchObject({ status: 'APPLIED', answeredByBuyer: true });
    expect(await changeRows(subscriptionId)).toEqual([
      expect.objectContaining({ status: 'APPLIED', answeredByUserId: who.userId }),
    ]);
    const audit = await system((tx) =>
      tx.auditLog.findFirstOrThrow({
        where: {
          entityId: subscriptionId,
          action: 'customer_subscription.delivery_change_accepted',
        },
        select: { actorUserId: true, metadata: true },
      }),
    );
    expect(audit.actorUserId).toBe(who.userId);
    expect(audit.metadata).toMatchObject({ totalBefore: 65000, totalAfter: 70000 });
    // Una seconda volta no.
    expect(
      await conflictOf(
        acceptBuyerSubscriptionChange(who, requestId, { changeId: mine.change!.id }),
      ),
    ).toBe('subscription_change_not_pending');
  });

  it('«No, gracias»: in «Da gestire» finché la fioreria tiene com’era o ne manda un altro', async () => {
    const who = await buyer('Rosa Cambio');
    const start = openFrom(addDays(today(), 10));
    const { requestId, subscriptionId } = await onlineSubscription(who, start);
    const base = (await countDeclinedDeliverySubscriptionChanges(shop.owner)) ?? 0;
    const propose = async (price: string) => {
      await proposeDeliverySubscriptionChange(
        shop.owner,
        subscriptionId,
        await changeValues(subscriptionId, { lines: { 0: { price } } }),
        deps,
      );
      drain();
      return (await getBuyerServiceRequest(who, requestId)).subscription!.change!.id;
    };
    const first = await propose('800');
    await declineBuyerSubscriptionChange(
      who,
      requestId,
      { changeId: first, reason: '  Está muy caro para mí  ' },
      deps,
    );
    const [told] = drain();
    expect(told?.subject).toMatch(/^Rosa Cambio no aceptó el cambio de la suscripción SUS-\d{4}$/);
    // Mai il motivo di chi compra nell'email.
    expect(told?.text).not.toContain('caro');
    expect((await getBuyerServiceRequest(who, requestId)).subscription!.change).toMatchObject({
      status: 'DECLINED',
      canAnswer: false,
    });
    const detail = await getDeliverySubscription(shop.owner, subscriptionId);
    expect(detail).toMatchObject({ changeSign: 'DECLINED', perDeliveryTotalMinor: 65000 });
    expect(detail.change).toMatchObject({
      status: 'DECLINED',
      declineReason: 'Está muy caro para mí',
      handled: false,
    });
    // «Da gestire», il filtro dell'elenco e lo staff (che non risponde).
    expect(await countDeclinedDeliverySubscriptionChanges(shop.owner)).toBe(base + 1);
    expect(await countDeclinedDeliverySubscriptionChanges(shop.staff)).toBeNull();
    const declined = await listDeliverySubscriptions(shop.owner, { change: 'declined' });
    expect(declined.declinedOnly).toBe(true);
    expect(declined.total).toBe(base + 1);
    expect(declined.items.map((item) => item.id)).toContain(subscriptionId);
    expect(declined.items.every((item) => item.changeSign === 'DECLINED')).toBe(true);

    // «Tieni com'era».
    await keepDeliverySubscriptionAfterDecline(shop.owner, subscriptionId);
    expect(await countDeclinedDeliverySubscriptionChanges(shop.owner)).toBe(base);
    expect((await getDeliverySubscription(shop.owner, subscriptionId)).change).toBeNull();
    expect(await conflictOf(keepDeliverySubscriptionAfterDecline(shop.owner, subscriptionId))).toBe(
      'subscription_change_not_declined',
    );

    // Un altro «no», poi un altro cambio: il «no» è gestito da solo.
    const second = await propose('750');
    await declineBuyerSubscriptionChange(who, requestId, { changeId: second }, deps);
    drain();
    expect(await countDeclinedDeliverySubscriptionChanges(shop.owner)).toBe(base + 1);
    await propose('720');
    expect(await countDeclinedDeliverySubscriptionChanges(shop.owner)).toBe(base);
    expect(
      (await changeRows(subscriptionId)).map((row) => [row.status, row.handledAt !== null]),
    ).toEqual([
      ['DECLINED', true],
      ['DECLINED', true],
      ['PENDING', false],
    ]);
  });

  it('«Ritira», la versione cambiata e l’indirizzo del cambio in attesa', async () => {
    const who = await buyer('Tomás Cambio');
    const start = openFrom(addDays(today(), 10));
    const { requestId, subscriptionId } = await onlineSubscription(who, start);
    const customerId = (await getDeliverySubscription(shop.owner, subscriptionId)).customer.id;
    const address = await addCustomerAddress(shop.owner, customerId, BOOK_ADDRESS);
    await proposeDeliverySubscriptionChange(
      shop.owner,
      subscriptionId,
      await changeValues(subscriptionId, {
        values: { mode: 'DELIVERY', deliveryFee: '80', customerAddressId: address.id },
      }),
      deps,
    );
    drain();
    const pending = (await getBuyerServiceRequest(who, requestId)).subscription!.change!;
    expect(pending.after).toMatchObject({ mode: 'DELIVERY', address: { id: address.id } });
    // L'indirizzo del cambio in attesa non si archivia.
    expect(await conflictOf(archiveCustomerAddress(shop.owner, customerId, address.id))).toBe(
      'address_has_subscription',
    );

    // «Ritira»: chi compra non lo accetta più.
    await withdrawDeliverySubscriptionChange(shop.owner, subscriptionId);
    expect(
      await conflictOf(acceptBuyerSubscriptionChange(who, requestId, { changeId: pending.id })),
    ).toBe('subscription_change_not_pending');
    expect((await getBuyerServiceRequest(who, requestId)).subscription!.change).toBeNull();
    expect(await conflictOf(withdrawDeliverySubscriptionChange(shop.owner, subscriptionId))).toBe(
      'subscription_change_not_pending',
    );
    // Ritirato, l'indirizzo si archivia di nuovo.
    await archiveCustomerAddress(shop.owner, customerId, address.id);

    // Un cambio partito da un'altra versione non si accetta (difesa in profondità).
    await proposeDeliverySubscriptionChange(
      shop.owner,
      subscriptionId,
      await changeValues(subscriptionId, { lines: { 0: { qty: '3' } } }),
      deps,
    );
    drain();
    const stale = (await getBuyerServiceRequest(who, requestId)).subscription!.change!;
    await system((tx) =>
      tx.customerSubscription.update({
        where: { id: subscriptionId },
        data: { priceVersion: { increment: 1 } },
      }),
    );
    expect(
      await conflictOf(acceptBuyerSubscriptionChange(who, requestId, { changeId: stale.id })),
    ).toBe('subscription_change_outdated');
  });
});

describe('le fini ritirano il cambio in attesa', () => {
  async function pendingFor(who: BuyerContext) {
    const start = openFrom(addDays(today(), 10));
    const subscription = await onlineSubscription(who, start);
    await proposeDeliverySubscriptionChange(
      shop.owner,
      subscription.subscriptionId,
      await changeValues(subscription.subscriptionId, { lines: { 0: { price: '690' } } }),
      deps,
    );
    drain();
    return subscription;
  }

  it('la fioreria termina, chi compra annulla, il conto eliminato', async () => {
    const shopEnd = await pendingFor(await buyer('Fin Florería'));
    await endDeliverySubscription(shop.owner, shopEnd.subscriptionId, {}, deps);
    expect((await changeRows(shopEnd.subscriptionId)).map((row) => row.status)).toEqual([
      'WITHDRAWN',
    ]);
    const audit = await system((tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: shopEnd.subscriptionId, action: 'customer_subscription.delivery_ended' },
        select: { metadata: true },
      }),
    );
    expect(audit.metadata).toMatchObject({ reason: 'SHOP', changeWithdrawn: true });

    const canceller = await buyer('Fin Cliente');
    const buyerEnd = await pendingFor(canceller);
    await cancelBuyerDeliverySubscription(canceller, buyerEnd.requestId, deps);
    expect((await changeRows(buyerEnd.subscriptionId)).map((row) => row.status)).toEqual([
      'WITHDRAWN',
    ]);

    const leaving = await buyer('Fin Cuenta');
    const deleted = await pendingFor(leaving);
    expect(await endBuyerSubscriptionsForDeletion(leaving, deps)).toBe(1);
    expect((await changeRows(deleted.subscriptionId)).map((row) => row.status)).toEqual([
      'WITHDRAWN',
    ]);
    drain();
  });

  it('la durata finita (il lavoro di ogni giorno)', async () => {
    const term = await pendingFor(await buyer('Fin Durata'));
    // L'ultima consegna era ieri.
    const begin = addDays(today(), -22);
    await system((tx) =>
      tx.customerSubscription.update({
        where: { id: term.subscriptionId },
        data: {
          weekday: dayOfWeek(begin),
          startDate: new Date(`${iso(begin)}T00:00:00Z`),
          endDate: new Date(`${iso(addDays(today(), -1))}T00:00:00Z`),
        },
      }),
    );
    // Il database ha anche gli abbonamenti degli altri file: qualche giro, finché non finisce.
    for (let round = 0; round < 4; round += 1) {
      await runDeliverySubscriptions(null);
      const ended = await system((tx) =>
        tx.customerSubscription.findUniqueOrThrow({
          where: { id: term.subscriptionId },
          select: { status: true },
        }),
      );
      if (ended.status === 'ENDED') break;
    }
    expect((await changeRows(term.subscriptionId)).map((row) => row.status)).toEqual(['WITHDRAWN']);
  });
});

describe('chi può, e l’isolamento', () => {
  it('lo staff no; un’altra fioreria e un’altra persona trovano un 404', async () => {
    const who = await buyer('Nora Cambio');
    const stranger = await buyer('Otra Persona Cambio');
    const start = openFrom(addDays(today(), 12));
    const { requestId, subscriptionId } = await onlineSubscription(who, start);
    const values = await changeValues(subscriptionId, { lines: { 0: { price: '660' } } });
    await expect(
      getDeliverySubscriptionChangeForm(shop.staff, subscriptionId),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      proposeDeliverySubscriptionChange(shop.staff, subscriptionId, values),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      withdrawDeliverySubscriptionChange(shop.staff, subscriptionId),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      keepDeliverySubscriptionAfterDecline(shop.staff, subscriptionId),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Un'altra fioreria: 404 con l'evento.
    await expect(
      getDeliverySubscriptionChangeForm(other.owner, subscriptionId),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      proposeDeliverySubscriptionChange(other.owner, subscriptionId, values),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      withdrawDeliverySubscriptionChange(other.owner, subscriptionId),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      keepDeliverySubscriptionAfterDecline(other.owner, subscriptionId),
    ).rejects.toBeInstanceOf(NotFoundError);
    const events = await system((tx) =>
      tx.auditLog.count({ where: { tenantId: null, entityId: subscriptionId } }),
    );
    expect(events).toBeGreaterThan(0);
    // Nessun cambio nato.
    expect(await changeRows(subscriptionId)).toEqual([]);

    await proposeDeliverySubscriptionChange(shop.owner, subscriptionId, values, deps);
    drain();
    const changeId = (await getBuyerServiceRequest(who, requestId)).subscription!.change!.id;
    // Un'altra persona non risponde (né sì né no).
    await expect(
      acceptBuyerSubscriptionChange(stranger, requestId, { changeId }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      declineBuyerSubscriptionChange(stranger, requestId, { changeId }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await changeRows(subscriptionId)).map((row) => row.status)).toEqual(['PENDING']);
  });
});

describe('gli ordini che nascono dopo il cambio', () => {
  // Ultimo del file: la chiusura sui prossimi giorni non disturba gli altri test.
  it('prendono le voci nuove; quelli già nati restano come erano', async () => {
    // La prima consegna è domani (o dopodomani) e la fioreria quel giorno chiude: salta da sola.
    const first = openFrom(addDays(today(), 1));
    const quoteId = await counterQuote('Hotel Cambio', first);
    await addDeliveryClosure(shop.owner, {
      startDate: iso(first),
      endDate: iso(first),
      note: 'Inventario',
    });
    const id = await createCounter(quoteId);
    expect((await getDeliverySubscription(shop.owner, id)).deliveries[0]).toMatchObject({
      date: iso(first),
      state: 'SKIPPED',
    });
    await proposeDeliverySubscriptionChange(
      shop.owner,
      id,
      await changeValues(id, {
        lines: { 0: { qty: '3' } },
        values: { customerNotified: 'on' },
      }),
    );
    // Vale dalla prima consegna senza ordine: proprio quella saltata.
    expect((await getDeliverySubscription(shop.owner, id)).change?.effectiveFrom).toBe(iso(first));
    // «Annulla il salto»: l'ordine nasce ora, con le voci nuove.
    await undoSubscriptionSkip(shop.owner, id, { date: iso(first) }, deps);
    const order = await system((tx) =>
      tx.order.findFirstOrThrow({
        where: { subscriptionId: id },
        select: { totalMinor: true, lines: { select: { quantity: true, lineTotalMinor: true } } },
      }),
    );
    expect(order.totalMinor).toBe(150000);
    expect(order.lines).toEqual([{ quantity: 3, lineTotalMinor: 150000 }]);

    // Un altro cambio dopo: l'ordine già nato resta com'era; vale dalla consegna dopo.
    await proposeDeliverySubscriptionChange(
      shop.owner,
      id,
      await changeValues(id, { lines: { 0: { qty: '1' } }, values: { customerNotified: 'on' } }),
    );
    const detail = await getDeliverySubscription(shop.owner, id);
    expect(detail.change?.effectiveFrom).toBe(iso(addDays(first, 7)));
    const again = await system((tx) =>
      tx.order.findFirstOrThrow({ where: { subscriptionId: id }, select: { totalMinor: true } }),
    );
    expect(again.totalMinor).toBe(150000);
    drain();
  });
});
