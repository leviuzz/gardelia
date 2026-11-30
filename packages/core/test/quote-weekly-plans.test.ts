import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  addMonths,
  dayOfWeek,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptBuyerServiceQuote,
  acceptPublicQuote,
  addCustomLineToQuote,
  addDeliveryClosure,
  addDeliveryFeeTier,
  addDeliveryWindow,
  changeQuoteStatus,
  createCatalogItem,
  createCustomer,
  createOrderFromQuote,
  createQuote,
  getBuyerServiceRequest,
  getPublicQuote,
  getQuote,
  getServiceRequestForm,
  quoteFromServiceRequest,
  removeQuoteWeeklyPlan,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  sharePublicLink,
  submitServiceRequest,
  updateDeliverySettings,
  updateOnlineStore,
  updatePrimaryLocation,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-1 «Fiori ogni settimana» (ADR-095): il piano della settimana nel preventivo. Nasce
 * dalla richiesta «Flores cada semana» con il costo di consegna dalla distanza, si cambia solo in
 * bozza con le regole di oggi (giorni chiusi, fasce del giorno, chiusure), si ricontrolla all'invio,
 * chi compra lo vede con il prezzo di ogni consegna, e un preventivo che si ripete non diventa mai un
 * ordine. Il modulo di chi compra offre solo le fasce del giorno scelto. Isolamento fra fiorerie.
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
  },
};
const key = () => crypto.randomUUID();
const STORE = { latitude: 21.8818, longitude: -102.2916 };
/** Un punto a `km` a nord della tienda (~0.008993 gradi di latitudine per km). */
const north = (km: number) => ({
  latitude: STORE.latitude + km * 0.008993,
  longitude: STORE.longitude,
});
const ADDRESS = {
  buyerAddressId: '',
  addressLine1: 'Av. Universidad 940',
  addressLine2: '',
  neighborhood: 'Bosques del Prado',
  city: 'Aguascalientes',
  region: 'AGU',
  postalCode: '20127',
  deliveryNotes: '',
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

/** Il primo giorno con quel giorno della settimana da `from` (compreso). */
function nextWeekday(weekday: number, from: CalendarDate): CalendarDate {
  let day = from;
  while (dayOfWeek(day) !== weekday) day = addDays(day, 1);
  return day;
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

async function auditActions(entityId: string): Promise<string[]> {
  const rows = await withSystemContext(db, { reason: 'test: registro del preventivo' }, (tx) =>
    tx.auditLog.findMany({
      where: { entityId },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    }),
  );
  return rows.map((row) => row.action);
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

/** Un preventivo del banco con una voce da $650. */
async function counterQuote(target: TestShop, name: string): Promise<string> {
  const customer = await createCustomer(target.owner, { ...CUSTOMER, displayName: name });
  const quote = await createQuote(target.owner, { customerId: customer.id });
  await addCustomLineToQuote(target.owner, quote.id, {
    description: 'Ramo de temporada',
    quantity: '1',
    unitPrice: '650',
  });
  return quote.id;
}

/** Il piano di ogni lunedì da `start`, a domicilio con $120 di consegna. */
function mondays(start: CalendarDate, over: Record<string, string> = {}) {
  return {
    weekday: '1',
    window: '09:00-12:00',
    startDate: toIsoDate(start),
    duration: 'THREE_MONTHS',
    mode: 'DELIVERY',
    deliveryFee: '120',
    ...over,
  };
}

/** Una richiesta «Flores cada semana» di ogni lunedì, con l'indirizzo scelto da Google. */
async function weeklyRequest(who: BuyerContext, over: Record<string, string> = {}) {
  const point = north(4.5);
  return submitServiceRequest(
    who,
    shop.tenant.slug,
    weeklyService,
    {
      ...ADDRESS,
      placeId: 'ChIJ_semana_4km',
      latitude: String(point.latitude),
      longitude: String(point.longitude),
      date: toIsoDate(nextWeekday(1, addDays(today(), 2))),
      weekday: '1',
      window: '09:00-12:00',
      duration: 'THREE_MONTHS',
      budget: '700',
      contactPhone: '449 555 0104',
      submitKey: key(),
      ...over,
    },
    [],
    { fromSearch: false },
    deps,
  );
}

async function openShop(target: TestShop, name: string): Promise<void> {
  await updateTenantProfile(target.owner, {
    displayName: name,
    contactEmail: `contacto-${target.tenant.slug}@example.com`,
    contactPhone: '449 555 0100',
    timezone: TZ,
  });
  await updatePrimaryLocation(target.owner, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '',
    placeId: `ChIJ_tienda_${target.tenant.slug}`,
    latitude: String(STORE.latitude),
    longitude: String(STORE.longitude),
  });
  await updateDeliverySettings(target.owner, { closedWeekdays: ['0'], defaultFee: '50' });
  await addDeliveryFeeTier(target.owner, { upToKm: '3', fee: '80' });
  await addDeliveryFeeTier(target.owner, { upToKm: '6', fee: '120' });
  // Ogni giorno 09:00–12:00; il sabato anche 15:00–18:00.
  await addDeliveryWindow(target.owner, { start: '09:00', end: '12:00' });
  await addDeliveryWindow(target.owner, { start: '15:00', end: '18:00', weekdays: ['6'] });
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
  shop = await createTestShop('Florería Cada Semana');
  other = await createTestShop('Florería Cada Semana Ajena');
  await openShop(shop, 'Florería Cada Semana');
  await openShop(other, 'Florería Cada Semana Ajena');
  weeklyService = (await saveStorefrontService(shop.owner, { kind: 'WEEKLY' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true);
  drain();
});

afterAll(async () => {
  await disconnectDb();
});

describe('il piano della settimana dalla richiesta «Flores cada semana»', () => {
  it('nasce già compilato, con il costo di consegna dalla distanza, e chi compra lo vede', async () => {
    const who = await buyer('Wendy Semanal');
    const sent = await weeklyRequest(who);
    const saved = await withSystemContext(db, { reason: 'test: posizione' }, (tx) =>
      tx.serviceRequest.findUniqueOrThrow({
        where: { id: sent.requestId },
        select: { placeId: true, latitude: true, preferredDate: true },
      }),
    );
    // La posizione dell'indirizzo resta (si cancella dopo 30 giorni) per il costo della consegna.
    expect(saved.placeId).toBe('ChIJ_semana_4km');
    expect(saved.latitude).not.toBeNull();
    drain();

    const { quoteId } = await quoteFromServiceRequest(shop.owner, sent.requestId);
    const draft = await getQuote(shop.owner, quoteId);
    const start = nextWeekday(1, addDays(today(), 2));
    expect(draft.weeklyPlan).toMatchObject({
      weekday: 1,
      windowStart: '09:00',
      windowEnd: '12:00',
      startDate: toIsoDate(start),
      firstDelivery: toIsoDate(start),
      duration: 'THREE_MONTHS',
      fulfillmentMode: 'DELIVERY',
      // 4,5 km: la fascia fino a 6 km.
      deliveryFeeMinor: 12000,
    });
    expect(draft.weeklyPlan?.deliveries).toBeGreaterThanOrEqual(13);
    expect(draft.weeklyPlanProblem).toBeNull();
    expect(draft.deliverySubscription).toBeNull();
    expect(await auditActions(quoteId)).toContain('quote.weekly_plan_saved');

    await addCustomLineToQuote(shop.owner, quoteId, {
      description: 'Ramo de la semana',
      quantity: '1',
      unitPrice: '650',
    });
    expect((await getQuote(shop.owner, quoteId)).weeklyPlan?.perDeliveryTotalMinor).toBe(77000);

    await changeQuoteStatus(shop.owner, quoteId, 'SENT', deps);
    const [mail] = drain();
    expect(mail?.to).toBe(who.email);
    expect(mail?.text).toContain('Por entrega: $770.00.');
    expect(mail?.text).toContain('Cada lunes, de 09:00 a 12:00, desde el ');
    expect(mail?.text).toContain('a domicilio');
    expect(mail?.text).toContain('Pagas cada entrega directo a Florería Cada Semana');
    expect(mail?.text).not.toContain('Total:');

    const mine = await getBuyerServiceRequest(who, sent.requestId);
    expect(mine.quote?.weeklyPlan).toMatchObject({
      weekday: 1,
      deliveryFeeMinor: 12000,
      perDeliveryTotalMinor: 77000,
    });
    await acceptBuyerServiceQuote(
      who,
      sent.requestId,
      { quoteId, version: mine.quote!.version },
      deps,
    );
    // Accettato: si ripete ogni settimana, quindi diventa un abbonamento, mai un ordine.
    expect(
      await conflictOf(
        createOrderFromQuote(shop.owner, quoteId, {
          fulfillmentMode: 'PICKUP',
          scheduledDate: toIsoDate(addDays(today(), 3)),
        }),
      ),
    ).toBe('quote_is_weekly');
  });

  it('il modulo di chi compra: le fasce con i loro giorni, e solo quelle del giorno scelto', async () => {
    const who = await buyer('Wanda Horario');
    const form = await getServiceRequestForm(who, shop.tenant.slug, weeklyService);
    expect(form?.windows).toEqual([
      { start: '09:00', end: '12:00', weekdays: [0, 1, 2, 3, 4, 5, 6] },
      { start: '15:00', end: '18:00', weekdays: [6] },
    ]);
    expect(form?.closedWeekdays).toEqual([0]);
    // La fascia del sabato non vale il lunedì; la domenica la fioreria non consegna.
    expect(await fieldErrorsOf(weeklyRequest(who, { window: '15:00-18:00' }))).toEqual({
      window: 'weekly_window_not_that_day',
    });
    expect(await fieldErrorsOf(weeklyRequest(who, { weekday: '0' }))).toEqual({
      weekday: 'weekly_day_closed',
    });
    const saturday = nextWeekday(6, addDays(today(), 2));
    const ok = await weeklyRequest(who, {
      weekday: '6',
      window: '15:00-18:00',
      date: toIsoDate(saturday),
    });
    expect(ok.duplicate).toBe(false);
    drain();
  });
});

describe('il piano della settimana nel preventivo della fioreria', () => {
  it('si salva in bozza con le regole di oggi; ritiro senza costo; si toglie', async () => {
    const quoteId = await counterQuote(shop, 'Cliente del mostrador semanal');
    const monday = nextWeekday(1, addDays(today(), 1));
    await saveQuoteWeeklyPlan(shop.manager, quoteId, mondays(monday, { mode: 'PICKUP' }));
    expect((await getQuote(shop.owner, quoteId)).weeklyPlan).toMatchObject({
      fulfillmentMode: 'PICKUP',
      // Con il ritiro il costo di consegna è sempre 0, qualunque cosa arrivi dal modulo.
      deliveryFeeMinor: 0,
      perDeliveryTotalMinor: 65000,
    });
    await saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(monday, { duration: 'OPEN' }));
    expect((await getQuote(shop.owner, quoteId)).weeklyPlan).toMatchObject({
      fulfillmentMode: 'DELIVERY',
      deliveryFeeMinor: 12000,
      perDeliveryTotalMinor: 77000,
      duration: 'OPEN',
      endDate: null,
      deliveries: null,
    });

    // Le regole di oggi, sul campo giusto.
    expect(
      await fieldErrorsOf(
        saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(monday, { weekday: '0' })),
      ),
    ).toEqual({ weekday: 'weekly_day_closed' });
    expect(
      await fieldErrorsOf(
        saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(monday, { window: '15:00-18:00' })),
      ),
    ).toEqual({ window: 'weekly_window_not_that_day' });
    expect(
      await fieldErrorsOf(saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(addDays(today(), -1)))),
    ).toEqual({ startDate: 'weekly_start_past' });
    expect(
      await fieldErrorsOf(
        saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(addDays(addMonths(today(), 12), 1))),
      ),
    ).toEqual({ startDate: 'weekly_start_too_far' });
    // Il sabato con la sua fascia va bene.
    await saveQuoteWeeklyPlan(
      shop.owner,
      quoteId,
      mondays(nextWeekday(6, addDays(today(), 1)), { weekday: '6', window: '15:00-18:00' }),
    );
    expect((await getQuote(shop.owner, quoteId)).weeklyPlan).toMatchObject({
      weekday: 6,
      windowStart: '15:00',
    });

    await removeQuoteWeeklyPlan(shop.owner, quoteId);
    expect((await getQuote(shop.owner, quoteId)).weeklyPlan).toBeNull();
    // Togliere un piano che non c'è non scrive niente.
    await removeQuoteWeeklyPlan(shop.owner, quoteId);
    const actions = await auditActions(quoteId);
    expect(actions.filter((action) => action === 'quote.weekly_plan_saved')).toHaveLength(3);
    expect(actions.filter((action) => action === 'quote.weekly_plan_removed')).toHaveLength(1);
  });

  it('la prima consegna in una chiusura: non si salva, e un piano salvato non si invia', async () => {
    const quoteId = await counterQuote(shop, 'Cliente de la chiusura');
    // Un lunedì fra 5 mesi, chiuso per ferie dopo aver salvato il piano.
    const far = nextWeekday(1, addMonths(today(), 5));
    await saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(far));
    await addDeliveryClosure(shop.owner, {
      startDate: toIsoDate(far),
      endDate: toIsoDate(addDays(far, 2)),
      note: 'Vacaciones',
    });
    expect((await getQuote(shop.owner, quoteId)).weeklyPlanProblem).toBe('weekly_first_closed');
    expect(await fieldErrorsOf(saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(far)))).toEqual({
      startDate: 'weekly_first_closed',
    });
    expect(await conflictOf(changeQuoteStatus(shop.owner, quoteId, 'SENT'))).toBe(
      'quote_weekly_plan_outdated',
    );
    // Dalla settimana dopo va bene: si salva e si invia.
    await saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(addDays(far, 7)));
    expect((await getQuote(shop.owner, quoteId)).weeklyPlanProblem).toBeNull();
    expect(await changeQuoteStatus(shop.owner, quoteId, 'SENT')).toBe('SENT');
    // Inviato: il piano non si cambia più (si torna in bozza per cambiarlo).
    expect(
      await conflictOf(saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(addDays(far, 14)))),
    ).toBe('quote_not_editable');
    expect(await conflictOf(removeQuoteWeeklyPlan(shop.owner, quoteId))).toBe('quote_not_editable');
  });

  it('dal link del preventivo il cliente del banco vede il piano; accettato non diventa un ordine', async () => {
    const quoteId = await counterQuote(shop, 'Cliente del enlace');
    await saveQuoteWeeklyPlan(shop.owner, quoteId, mondays(nextWeekday(1, addDays(today(), 1))));
    await changeQuoteStatus(shop.owner, quoteId, 'SENT');
    const link = await sharePublicLink(shop.owner, SECRET, { kind: 'QUOTE', id: quoteId });
    const seen = await getPublicQuote(SECRET, link.token);
    expect(seen?.weeklyPlan).toMatchObject({ weekday: 1, perDeliveryTotalMinor: 77000 });
    expect(await acceptPublicQuote(SECRET, link.token)).toBe('accepted');
    expect(
      await conflictOf(
        createOrderFromQuote(shop.owner, quoteId, {
          fulfillmentMode: 'PICKUP',
          scheduledDate: toIsoDate(addDays(today(), 3)),
        }),
      ),
    ).toBe('quote_is_weekly');
  });

  it('chi può: lo staff no; un preventivo di un’altra fioreria risponde 404 con l’evento', async () => {
    const quoteId = await counterQuote(shop, 'Cliente protegido');
    const plan = mondays(nextWeekday(1, addDays(today(), 1)));
    await expect(saveQuoteWeeklyPlan(shop.staff, quoteId, plan)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(removeQuoteWeeklyPlan(shop.staff, quoteId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveQuoteWeeklyPlan(other.owner, quoteId, plan)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(removeQuoteWeeklyPlan(other.owner, quoteId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await crossTenantEvents(quoteId)).not.toHaveLength(0);
    // Niente è cambiato nel preventivo della fioreria.
    expect((await getQuote(shop.owner, quoteId)).weeklyPlan).toBeNull();
    // Lo staff legge il preventivo con il piano (quando c'è).
    await saveQuoteWeeklyPlan(shop.owner, quoteId, plan);
    expect((await getQuote(shop.staff, quoteId)).weeklyPlan?.weekday).toBe(1);
  });
});
