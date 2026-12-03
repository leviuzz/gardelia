import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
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
  ForbiddenError,
  MemoryMailer,
  MemoryStorage,
  NotFoundError,
  acceptBuyerServiceQuote,
  acceptPublicQuote,
  addCustomLineToQuote,
  addDeliveryWindow,
  cancelBuyerServiceRequest,
  changeQuoteStatus,
  closeServiceRequest,
  countUnreadServiceRequestMessages,
  createCareSlot,
  createCatalogItem,
  createOrderFromQuote,
  declineBuyerServiceQuote,
  declineServiceRequest,
  exportBuyerData,
  exportTenantData,
  getBuyerOrder,
  getBuyerServiceRequest,
  getBuyerServiceRequestMessagePhoto,
  getQuote,
  getServiceRequest,
  getServiceRequestInbox,
  getServiceRequestThread,
  listBuyerServiceRequests,
  listServiceRequests,
  markBuyerServiceRequestRead,
  markServiceRequestThreadRead,
  postBuyerServiceRequestMessage,
  postServiceRequestMessage,
  prepareCareContractFromRequest,
  purgeServiceRequestMessagePhotos,
  quoteFromServiceRequest,
  removeServiceRequestMessagePhoto,
  saveStorefrontService,
  serviceRequestsMenuCount,
  setObjectStorage,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  sharePublicLink,
  submitServiceRequest,
  updateCareSettings,
  updateDeliverySettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M5-2 «Dal preventivo all'ordine» (ADR-089): il preventivo nato dalla richiesta (uno
 * aperto per richiesta), inviato a chi compra che lo accetta o dice di no dal conto (mai una versione
 * vecchia né scaduta), l'ordine che segue chi compra nel conto e chiude la richiesta, la chiusura a
 * mano, la scorciatoia del contratto di Floral Care, i messaggi nei due sensi con gli avvisi, i
 * conteggi, i dati e l'isolamento fra fiorerie e fra persone.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const DAY = 24 * 60 * 60 * 1000;
const mailer = new MemoryMailer();
const storage = new MemoryStorage();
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
const PRIVATE_REASON = 'Es más de lo que puedo pagar';

let shop: TestShop;
let other: TestShop;
let careSlot = '';
let eventService = '';
let careService = '';

/** Un giorno da domani in poi che non è domenica. */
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

async function openShop(target: TestShop, name: string): Promise<void> {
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
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 0123',
  });
  await createCatalogItem(
    target.owner,
    itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de la vetrina', isOnline: true }),
  );
  await setOnlineStorePublished(target.owner, true);
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

async function jpeg(color = '#7a5bc2'): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 640, height: 480, channels: 3, background: color } })
      .jpeg()
      .toBuffer(),
  );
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

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

async function requestRow(id: string) {
  return withSystemContext(db, { reason: 'test: stato della richiesta' }, (tx) =>
    tx.serviceRequest.findUniqueOrThrow({
      where: { id },
      select: { status: true, quoteDeclinedAt: true, quoteDeclineReason: true },
    }),
  );
}

async function quoteStatus(id: string) {
  return withSystemContext(
    db,
    { reason: 'test: stato del preventivo' },
    async (tx) =>
      (await tx.quote.findUniqueOrThrow({ where: { id }, select: { status: true } })).status,
  );
}

/** Una richiesta di un evento da `who` (nella fioreria del test). */
async function eventRequest(who: BuyerContext): Promise<string> {
  const sent = await submitServiceRequest(
    who,
    shop.tenant.slug,
    eventService,
    {
      date: toIsoDate(openDay(12)),
      eventType: 'WEDDING',
      guests: '80',
      place: 'Hacienda San Blas',
      budget: '18000',
      message: 'Flores blancas',
      contactPhone: '449 555 0199',
      submitKey: key(),
    },
    [],
    { fromSearch: false },
    deps,
  );
  return sent.requestId;
}

/** Un preventivo dalla richiesta con una riga, inviato. */
async function sentQuote(requestId: string): Promise<string> {
  const { quoteId } = await quoteFromServiceRequest(shop.owner, requestId);
  await addCustomLineToQuote(shop.owner, quoteId, {
    description: 'Centros de mesa',
    quantity: '10',
    unitPrice: '950',
  });
  await changeQuoteStatus(shop.owner, quoteId, 'SENT', deps);
  return quoteId;
}

beforeAll(async () => {
  setObjectStorage(storage);
  shop = await createTestShop('Florería Cotiza');
  other = await createTestShop('Florería Cotiza Ajena');
  await openShop(shop, 'Florería Cotiza');
  await openShop(other, 'Florería Cotiza Ajena');
  await updateCareSettings(shop.owner, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['MONTHLY_1', 'WEEKLY'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: '',
  });
  careSlot = (
    await createCareSlot(shop.owner, { weekday: '2', start: '09:00', end: '11:00', capacity: '2' })
  ).id;
  eventService = (await saveStorefrontService(shop.owner, { kind: 'EVENT' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'EVENT' }, true);
  careService = (await saveStorefrontService(shop.owner, { kind: 'CARE' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'CARE' }, true);
  drain();
});

afterAll(async () => {
  setObjectStorage(null);
  await disconnectDb();
});

describe('dalla richiesta al preventivo', () => {
  it('«Prepara preventivo»: bozza legata, titolo e note, una sola anche con due clic', async () => {
    const who = await buyer('Ana Boda');
    const requestId = await eventRequest(who);
    drain();
    const [first, second] = await Promise.all([
      quoteFromServiceRequest(shop.owner, requestId),
      quoteFromServiceRequest(shop.manager, requestId),
    ]);
    expect(first.quoteId).toBe(second.quoteId);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    const quote = await getQuote(shop.owner, first.quoteId);
    expect(quote).toMatchObject({
      status: 'DRAFT',
      title: 'Eventos y bodas',
      serviceRequest: { id: requestId, kind: 'EVENT' },
    });
    expect(quote.notes).toContain('de tu tienda en línea («Eventos y bodas»)');
    expect(quote.notes).toContain('Tipo: Boda; Invitados: 80; Lugar: Hacienda San Blas');
    // Mai il budget né il messaggio di chi compra nelle note.
    expect(quote.notes).not.toContain('Flores blancas');
    // (il budget è 18000: il giorno dell'evento può essere il 18, quindi si cerca la cifra intera)
    expect(quote.notes).not.toMatch(/18[,.\s]?000/);
    // La bozza non cambia la richiesta e chi compra non la vede.
    expect((await requestRow(requestId)).status).toBe('NEW');
    expect((await getBuyerServiceRequest(who, requestId)).quote).toBeNull();
    // Lo staff non prepara preventivi; l'altra fioreria trova un 404 con l'evento.
    await expect(quoteFromServiceRequest(shop.staff, requestId)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(quoteFromServiceRequest(other.owner, requestId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await crossTenantEvents(requestId)).not.toHaveLength(0);
  });

  it('inviato: «Con preventivo», email a chi compra, lo vede nel conto con le righe', async () => {
    const who = await buyer('Bea Fiesta');
    const requestId = await eventRequest(who);
    drain();
    const quoteId = await sentQuote(requestId);
    expect((await requestRow(requestId)).status).toBe('QUOTED');
    const mails = drain();
    expect(mails.map((mail) => mail.to)).toEqual([who.email]);
    expect(mails[0]!.subject).toMatch(
      /^Florería Cotiza te envió la cotización COT-\d{4} para tu solicitud SOL-\d{4}$/,
    );
    expect(mails[0]!.text).toContain('Total: $9,500.00');
    expect(mails[0]!.text).toContain(`${APP}/cuenta/solicitudes/${requestId}`);

    const mine = await getBuyerServiceRequest(who, requestId);
    expect(mine.request.status).toBe('QUOTED');
    expect(mine.canCancel).toBe(true);
    expect(mine.quote).toMatchObject({
      id: quoteId,
      status: 'SENT',
      canAnswer: true,
      totalMinor: 950000,
      lines: [{ description: 'Centros de mesa', quantity: 10, unitPriceMinor: 95000 }],
    });
    const list = await listServiceRequests(shop.owner, { filter: 'quoted' });
    expect(list.items.map((item) => item.id)).toContain(requestId);
  });

  it('«Aceptar»: solo la versione vista; la richiesta è accettata, email ai gestori, una volta', async () => {
    const who = await buyer('Carla Acepta');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const seen = (await getBuyerServiceRequest(who, requestId)).quote!;
    // La fioreria lo ritira e lo rimanda: la versione vista non vale più.
    await changeQuoteStatus(shop.owner, quoteId, 'DRAFT');
    expect((await requestRow(requestId)).status).toBe('NEW');
    expect(
      await conflictOf(
        acceptBuyerServiceQuote(who, requestId, { quoteId, version: seen.version }, deps),
      ),
    ).toBe('service_quote_unavailable');
    await changeQuoteStatus(shop.owner, quoteId, 'SENT', deps);
    expect(
      await conflictOf(
        acceptBuyerServiceQuote(who, requestId, { quoteId, version: seen.version }, deps),
      ),
    ).toBe('service_quote_changed');
    drain();

    const fresh = (await getBuyerServiceRequest(who, requestId)).quote!;
    await acceptBuyerServiceQuote(who, requestId, { quoteId, version: fresh.version }, deps, {
      requestId: 'req-accept',
    });
    expect(await quoteStatus(quoteId)).toBe('ACCEPTED');
    expect((await requestRow(requestId)).status).toBe('ACCEPTED');
    const mails = drain();
    expect(mails.length).toBeGreaterThan(0);
    expect(mails.every((mail) => mail.subject.startsWith('El cliente aceptó la cotización'))).toBe(
      true,
    );
    expect(mails.map((mail) => mail.to)).not.toContain(who.email);
    const mine = await getBuyerServiceRequest(who, requestId);
    expect(mine).toMatchObject({
      canCancel: false,
      quote: { status: 'ACCEPTED', canAnswer: false },
    });
    expect(
      await conflictOf(
        acceptBuyerServiceQuote(who, requestId, { quoteId, version: fresh.version }, deps),
      ),
    ).toBe('service_quote_unavailable');
    // Il registro: autore chi compra, numeri e niente testi.
    const audit = await withSystemContext(db, { reason: 'test: registro' }, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: requestId, action: 'service_request.quote_accepted' },
      }),
    );
    expect(audit).toMatchObject({ actorUserId: who.userId, requestId: 'req-accept' });
    // Un'altra persona e un'altra fioreria non lo toccano.
    const stranger = await buyer('Persona Ajena');
    await expect(
      acceptBuyerServiceQuote(stranger, requestId, { quoteId, version: fresh.version }, deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getServiceRequest(other.owner, requestId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('«No, gracias»: torna fra le nuove con il motivo, email senza il motivo, poi un altro', async () => {
    const who = await buyer('Diana Duda');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const seen = (await getBuyerServiceRequest(who, requestId)).quote!;
    drain();
    await declineBuyerServiceQuote(
      who,
      requestId,
      { quoteId, version: seen.version, reason: PRIVATE_REASON },
      deps,
    );
    expect(await quoteStatus(quoteId)).toBe('REJECTED');
    expect(await requestRow(requestId)).toMatchObject({
      status: 'NEW',
      quoteDeclineReason: PRIVATE_REASON,
    });
    const mails = drain();
    expect(
      mails.every((mail) => mail.subject.startsWith('El cliente no aceptó la cotización')),
    ).toBe(true);
    expect(mails.some((mail) => mail.text.includes(PRIVATE_REASON))).toBe(false);

    const shopView = await getServiceRequest(shop.owner, requestId);
    expect(shopView).toMatchObject({
      quoteDeclined: { reason: PRIVATE_REASON },
      quote: { status: 'REJECTED' },
      canPrepareQuote: true,
    });
    const listed = await listServiceRequests(shop.owner, { filter: 'new' });
    expect(listed.items.find((item) => item.id === requestId)?.quoteDeclined).toBe(true);
    expect((await getBuyerServiceRequest(who, requestId)).quoteDeclined?.reason).toBe(
      PRIVATE_REASON,
    );

    // Un preventivo nuovo, inviato: il «no» di prima si azzera.
    const next = await sentQuote(requestId);
    expect(next).not.toBe(quoteId);
    expect(await requestRow(requestId)).toMatchObject({
      status: 'QUOTED',
      quoteDeclinedAt: null,
      quoteDeclineReason: null,
    });
  });

  it('scaduto: chi compra non lo accetta; «Prepara» lo chiude e ne fa uno nuovo', async () => {
    const who = await buyer('Elena Tarde');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    await withSystemContext(db, { reason: 'test: preventivo scaduto' }, (tx) =>
      tx.quote.update({ where: { id: quoteId }, data: { validUntil: new Date('2020-01-01') } }),
    );
    const mine = await getBuyerServiceRequest(who, requestId);
    expect(mine.quote).toMatchObject({ status: 'EXPIRED', canAnswer: false });
    expect(
      await conflictOf(
        acceptBuyerServiceQuote(who, requestId, { quoteId, version: mine.quote!.version }, deps),
      ),
    ).toBe('service_quote_expired');
    const again = await quoteFromServiceRequest(shop.owner, requestId);
    expect(again.created).toBe(true);
    expect(await quoteStatus(quoteId)).toBe('EXPIRED');
    expect((await requestRow(requestId)).status).toBe('NEW');
  });

  it('il lavoro giornaliero lo salva scaduto: la richiesta torna fra le nuove, chi compra lo vede', async () => {
    const who = await buyer('Nora Vence');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const before = await getServiceRequestInbox(shop.owner);
    await withSystemContext(db, { reason: 'test: preventivo scaduto' }, (tx) =>
      tx.quote.update({ where: { id: quoteId }, data: { validUntil: new Date('2020-01-01') } }),
    );
    await db.$queryRaw`SELECT * FROM app_expire_overdue()`;
    expect(await quoteStatus(quoteId)).toBe('EXPIRED');
    expect((await requestRow(requestId)).status).toBe('NEW');
    expect((await getServiceRequestInbox(shop.owner)).newCount).toBe(before.newCount + 1);
    // Chi compra vede ancora l'ultimo preventivo, scaduto, senza poter rispondere.
    const mine = await getBuyerServiceRequest(who, requestId);
    expect(mine.request.status).toBe('NEW');
    expect(mine.quote).toMatchObject({ id: quoteId, status: 'EXPIRED', canAnswer: false });
    // Una bozza nuova non si vede finché non si invia; la scaduta resta dietro.
    const again = await quoteFromServiceRequest(shop.owner, requestId);
    expect(again.created).toBe(true);
    expect((await getBuyerServiceRequest(who, requestId)).quote).toBeNull();
  });

  it('accettato dal link pubblico: anche la richiesta diventa accettata', async () => {
    const who = await buyer('Fer Link');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const link = await sharePublicLink(shop.owner, SECRET, { kind: 'QUOTE', id: quoteId });
    expect(await acceptPublicQuote(SECRET, link.token)).toBe('accepted');
    expect((await requestRow(requestId)).status).toBe('ACCEPTED');
  });
});

describe("dal preventivo accettato all'ordine", () => {
  it("l'ordine segue chi compra nel conto e chiude la richiesta", async () => {
    const who = await buyer('Gaby Pedido');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const seen = (await getBuyerServiceRequest(who, requestId)).quote!;
    await acceptBuyerServiceQuote(who, requestId, { quoteId, version: seen.version }, null);
    const before = await getServiceRequest(shop.owner, requestId);
    expect(before.canCreateOrder).toBe(true);
    expect((await getServiceRequestInbox(shop.owner)).acceptedCount).toBeGreaterThan(0);
    drain();

    const order = await createOrderFromQuote(
      shop.owner,
      quoteId,
      {
        fulfillmentMode: 'PICKUP',
        scheduledDate: toIsoDate(openDay(12)),
        windowStart: '',
        windowEnd: '',
        recipientName: '',
        recipientPhone: '',
        deliveryNotes: '',
        cardMessage: '',
        cardSignature: '',
        deliveryFee: '',
        notes: '',
      },
      deps,
    );
    expect(order.customerNotified).toBe(true);
    expect((await requestRow(requestId)).status).toBe('CLOSED');
    const mails = drain();
    expect(mails.map((mail) => mail.to)).toEqual([who.email]);
    expect(mails[0]!.subject).toMatch(/^Florería Cotiza aceptó tu pedido PED-\d{4}$/);

    // Nel conto: «Ver mi pedido» e la pagina dell'ordine, già confermato.
    const mine = await getBuyerServiceRequest(who, requestId);
    expect(mine.order?.id).toBe(order.id);
    const buyerOrder = await getBuyerOrder(who, order.id, { secret: SECRET });
    expect(buyerOrder.order.status).toBe('CONFIRMED');
    const after = await getServiceRequest(shop.owner, requestId);
    expect(after).toMatchObject({
      canCreateOrder: false,
      canClose: false,
      order: { id: order.id },
    });
  });
});

describe('chiusura, rifiuto e annullamento annullano il preventivo aperto', () => {
  it('«Chiudi la richiesta»: proprietario e gerente; il preventivo inviato non si accetta più', async () => {
    const who = await buyer('Hilda Cierre');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const seen = (await getBuyerServiceRequest(who, requestId)).quote!;
    await expect(closeServiceRequest(shop.staff, requestId)).rejects.toBeInstanceOf(ForbiddenError);
    await closeServiceRequest(shop.manager, requestId);
    expect((await requestRow(requestId)).status).toBe('CLOSED');
    expect(await quoteStatus(quoteId)).toBe('CANCELLED');
    expect(
      await conflictOf(
        acceptBuyerServiceQuote(who, requestId, { quoteId, version: seen.version }, deps),
      ),
    ).toBe('service_quote_unavailable');
    expect(await conflictOf(closeServiceRequest(shop.owner, requestId))).toBe(
      'service_request_closed',
    );
    // Chiusa: niente preventivo nuovo, e un annullato non torna inviato.
    expect(await conflictOf(quoteFromServiceRequest(shop.owner, requestId))).toBe(
      'service_request_closed',
    );
    expect(await conflictOf(changeQuoteStatus(shop.owner, quoteId, 'SENT'))).toBe(
      'invalid_status_transition',
    );
  });

  it('«Rifiuta» della fioreria e «Cancelar» di chi compra', async () => {
    const who = await buyer('Isa Cancela');
    const declined = await eventRequest(who);
    const declinedQuote = await sentQuote(declined);
    await declineServiceRequest(shop.owner, declined, { reasonCode: 'NO_AVAILABILITY' }, null);
    expect(await quoteStatus(declinedQuote)).toBe('CANCELLED');

    const cancelled = await eventRequest(who);
    const cancelledQuote = await sentQuote(cancelled);
    await cancelBuyerServiceRequest(who, cancelled, null);
    expect(await quoteStatus(cancelledQuote)).toBe('CANCELLED');
    expect((await getBuyerServiceRequest(who, cancelled)).quote).toBeNull();
  });
});

describe('Floral Care: dalla richiesta al contratto', () => {
  it("l'indirizzo entra nella rubrica una volta sola; solo per Floral Care", async () => {
    const who = await buyer('Julia Plantas');
    const sent = await submitServiceRequest(
      who,
      shop.tenant.slug,
      careService,
      {
        buyerAddressId: '',
        addressLine1: 'Av. Las Américas 120',
        addressLine2: '',
        neighborhood: 'La Fuente',
        city: 'Aguascalientes',
        region: 'AGU',
        postalCode: '20239',
        deliveryNotes: 'Casa azul',
        plantsSmall: '9',
        slotIds: careSlot,
        startDate: toIsoDate(openDay(2)),
        termsAccepted: 'on',
        frequency: 'WEEKLY',
        contactPhone: '449 555 0177',
        submitKey: key(),
      },
      [],
      { fromSearch: false },
      null,
    );
    const view = await getServiceRequest(shop.owner, sent.requestId);
    // M6-1: è una prenotazione (si accetta dalla sua scheda); la scorciatoia resta per le vecchie.
    expect(view.booking).not.toBeNull();
    expect(view.canCreateContract).toBe(false);
    expect(view.canPrepareQuote).toBe(false);
    // Revisione di M6: anche il servizio la rimanda ad «Accetta la prenotazione».
    expect(await conflictOf(prepareCareContractFromRequest(shop.owner, sent.requestId))).toBe(
      'care_booking_use_accept',
    );
    // Una richiesta di Floral Care di prima di M6-1 (senza prenotazione): la scorciatoia c'è.
    await withSystemContext(db, { reason: 'test: richiesta di prima di M6-1' }, (tx) =>
      tx.careBookingRequest.deleteMany({ where: { requestId: sent.requestId } }),
    );
    expect((await getServiceRequest(shop.owner, sent.requestId)).canCreateContract).toBe(true);
    const first = await prepareCareContractFromRequest(shop.owner, sent.requestId);
    expect(first).toMatchObject({ frequency: 'WEEKLY' });
    expect(first.customerAddressId).not.toBeNull();
    const second = await prepareCareContractFromRequest(shop.manager, sent.requestId);
    expect(second.customerAddressId).toBe(first.customerAddressId);
    const address = await withSystemContext(db, { reason: 'test: rubrica' }, (tx) =>
      tx.customerAddress.findUniqueOrThrow({ where: { id: first.customerAddressId! } }),
    );
    expect(address).toMatchObject({
      customerId: first.customerId,
      addressLine1: 'Av. Las Américas 120',
      recipientPhone: '+524495550177',
      deliveryNotes: 'Casa azul',
    });
    await expect(prepareCareContractFromRequest(shop.staff, sent.requestId)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const eventId = await eventRequest(who);
    expect(await conflictOf(prepareCareContractFromRequest(shop.owner, eventId))).toBe(
      'service_request_not_care',
    );
  });
});

describe('messaggi sulla richiesta', () => {
  it('nei due sensi, con foto, avvisi alla prima da leggere e segni di lettura', async () => {
    const who = await buyer('Karla Mensajes');
    const requestId = await eventRequest(who);
    drain();

    // La fioreria scrive con una foto: chi compra riceve l'avviso, mai il testo.
    const posted = await postServiceRequestMessage(
      shop.staff,
      requestId,
      { body: 'Hola, ¿qué colores prefieres?', submitKey: key() },
      await jpeg(),
      deps,
    );
    expect(posted.notified).toBe(true);
    let mails = drain();
    expect(mails.map((mail) => [mail.to, mail.subject])).toEqual([
      [who.email, expect.stringMatching(/^Florería Cotiza te escribió sobre tu solicitud SOL-/)],
    ]);
    expect(mails[0]!.text).not.toContain('colores');
    // Un secondo messaggio prima che legga: nessuna email in più.
    const again = await postServiceRequestMessage(
      shop.owner,
      requestId,
      { body: 'También tenemos follaje.', submitKey: key() },
      null,
      deps,
    );
    expect(again.notified).toBe(false);

    const mine = await getBuyerServiceRequest(who, requestId);
    expect(mine.thread).toMatchObject({ open: true, unreadCount: 2 });
    expect(mine.thread.messages[0]).toMatchObject({ authorKind: 'SHOP', hasPhoto: true });
    const photo = await getBuyerServiceRequestMessagePhoto(
      who,
      requestId,
      mine.thread.messages[0]!.id,
      'thumb',
    );
    expect(photo.bytes.byteLength).toBeGreaterThan(0);
    expect(
      (await listBuyerServiceRequests(who)).find((row) => row.id === requestId)?.newMessages,
    ).toBe(2);
    await markBuyerServiceRequestRead(who, requestId);
    expect((await getBuyerServiceRequest(who, requestId)).thread.unreadCount).toBe(0);

    // Chi compra risponde: avviso a proprietari e gerenti; la stessa chiave non scrive due volte.
    const submitKey = key();
    const reply = await postBuyerServiceRequestMessage(
      who,
      requestId,
      { body: 'Blanco y verde, gracias', submitKey },
      null,
      deps,
    );
    expect(reply.notified).toBe(true);
    const duplicate = await postBuyerServiceRequestMessage(
      who,
      requestId,
      { body: 'Blanco y verde, gracias', submitKey },
      null,
      deps,
    );
    expect(duplicate).toMatchObject({ id: reply.id, duplicate: true, notified: false });
    mails = drain();
    expect(mails.length).toBeGreaterThan(0);
    expect(
      mails.every((mail) => mail.subject.startsWith('Mensaje del cliente sobre la solicitud')),
    ).toBe(true);
    expect(mails.some((mail) => mail.text.includes('Blanco y verde'))).toBe(false);

    // La fioreria: uno da leggere, nelle righe e in «Da gestire»; aperta la richiesta, letto.
    const thread = await getServiceRequestThread(shop.owner, requestId);
    expect(thread).toMatchObject({ open: true, unreadCount: 1, canRemovePhotos: true });
    expect((await countUnreadServiceRequestMessages(shop.owner)).messages).toBeGreaterThan(0);
    const listed = await listServiceRequests(shop.owner, { filter: 'new' });
    expect(listed.items.find((item) => item.id === requestId)?.unreadMessages).toBe(1);
    await markServiceRequestThreadRead(shop.staff, requestId);
    expect((await getServiceRequestThread(shop.owner, requestId)).unreadCount).toBe(0);

    // Lo staff non toglie le foto; il proprietario sì, e i file spariscono subito.
    const photoMessage = thread.messages[0]!;
    await expect(
      removeServiceRequestMessagePhoto(shop.staff, requestId, photoMessage.id),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const keys = [...storage.objects.keys()].filter((name) =>
      name.includes(`/service-request-messages/${requestId}-`),
    );
    expect(keys).toHaveLength(2);
    await removeServiceRequestMessagePhoto(shop.owner, requestId, photoMessage.id);
    expect(keys.every((name) => !storage.objects.has(name))).toBe(true);
    await expect(
      getBuyerServiceRequestMessagePhoto(who, requestId, photoMessage.id, 'full'),
    ).rejects.toBeInstanceOf(NotFoundError);

    // Un'altra persona e un'altra fioreria: 404 (con l'evento per la fioreria).
    const stranger = await buyer('Persona Curiosa');
    await expect(
      postBuyerServiceRequestMessage(
        stranger,
        requestId,
        { body: 'Hola', submitKey: key() },
        null,
        deps,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getServiceRequestThread(other.owner, requestId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      postServiceRequestMessage(
        other.owner,
        requestId,
        { body: 'Hola', submitKey: key() },
        null,
        null,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('una richiesta chiusa da più di 7 giorni si legge e basta; le foto si cancellano dopo 30', async () => {
    const who = await buyer('Lola Vieja');
    const requestId = await eventRequest(who);
    await postBuyerServiceRequestMessage(
      who,
      requestId,
      { body: '', submitKey: key() },
      await jpeg('#2f8f5b'),
      null,
    );
    await closeServiceRequest(shop.owner, requestId);
    await withSystemContext(db, { reason: 'test: chiusa da 31 giorni' }, (tx) =>
      tx.serviceRequest.update({
        where: { id: requestId },
        data: { statusChangedAt: new Date(Date.now() - 31 * DAY) },
      }),
    );
    expect(
      await conflictOf(
        postBuyerServiceRequestMessage(
          who,
          requestId,
          { body: 'Hola', submitKey: key() },
          null,
          null,
        ),
      ),
    ).toBe('service_request_message_closed');
    expect((await getServiceRequestThread(shop.owner, requestId)).open).toBe(false);
    const keys = [...storage.objects.keys()].filter((name) =>
      name.includes(`/service-request-messages/${requestId}-`),
    );
    expect(keys).toHaveLength(2);
    expect(await purgeServiceRequestMessagePhotos()).toBeGreaterThan(0);
    expect(keys.every((name) => !storage.objects.has(name))).toBe(true);
    const thread = await getServiceRequestThread(shop.owner, requestId);
    expect(thread.messages[0]).toMatchObject({ hasPhoto: false, photoGone: true });
  });
});

describe('conteggi e dati', () => {
  it('menu = nuove + accettate per chi risponde, 0 per lo staff; gli stessi numeri dei filtri', async () => {
    const inbox = await getServiceRequestInbox(shop.owner);
    const list = await listServiceRequests(shop.owner, { filter: 'open' });
    expect(list.newCount).toBe(inbox.newCount);
    expect(list.acceptedCount).toBe(inbox.acceptedCount);
    expect(await serviceRequestsMenuCount(shop.owner)).toBe(inbox.newCount + inbox.acceptedCount);
    expect(await serviceRequestsMenuCount(shop.staff)).toBe(0);
    const accepted = await listServiceRequests(shop.owner, { filter: 'accepted' });
    expect(accepted.total).toBe(inbox.acceptedCount);
  });

  it('esportazione della fioreria e «Descargar mis datos» con messaggi e «no»', async () => {
    const who = await buyer('Mara Datos');
    const requestId = await eventRequest(who);
    const quoteId = await sentQuote(requestId);
    const seen = (await getBuyerServiceRequest(who, requestId)).quote!;
    await declineBuyerServiceQuote(
      who,
      requestId,
      { quoteId, version: seen.version, reason: 'Muy caro' },
      null,
    );
    await postBuyerServiceRequestMessage(
      who,
      requestId,
      { body: '¿Pueden bajar el precio?', submitKey: key() },
      null,
      null,
    );
    const entries = unzipSync((await exportTenantData(shop.owner)).bytes);
    const csv = (name: string) => parseCsv(strFromU8(entries[name]!).replace(/^\uFEFF/, ''));
    const messages = csv('solicitudes_mensajes.csv');
    expect(messages.some((row) => row.includes('¿Pueden bajar el precio?'))).toBe(true);
    const requests = csv('solicitudes.csv');
    const header = requests[0]!;
    const row = requests.find((cells) => cells.includes(requestId))!;
    expect(row[header.indexOf('Motivo del cliente')]).toBe('Muy caro');
    expect(row[header.indexOf('Cotización')]).toMatch(/^COT-\d{4}$/);

    const data = await exportBuyerData(who);
    expect(data.serviceRequestMessages.map((message) => message.text)).toEqual([
      '¿Pueden bajar el precio?',
    ]);
    expect(data.serviceRequests[0]!.quoteDeclineReason).toBe('Muy caro');
  });
});
