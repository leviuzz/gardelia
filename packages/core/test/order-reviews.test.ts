import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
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
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptOnlineOrder,
  addDeliveryWindow,
  changeOrderStatus,
  countOrderReviewsToAnswer,
  createCatalogItem,
  deleteBuyerOrderReview,
  exportBuyerData,
  exportTenantData,
  getBuyerOrder,
  getOrderInbox,
  getOrderReview,
  getPublicStoreReviews,
  getPublicStorefront,
  listOrderReviews,
  placeMarketplaceOrder,
  publishBuyerOrderReview,
  replyToOrderReview,
  reportOrderReview,
  searchPublicStores,
  setOnlineStorePublished,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { listReportedReviews, moderateReview } from '../src/platform';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M8-2 (ADR-094): le opinioni di chi compra sugli ordini online. Solo dopo la consegna
 * o il ritiro e fino a 30 giorni dopo, una per ordine, dal suo conto; si cancella (non una nascosta)
 * e si riscrive; la fioreria la legge (tutta la squadra), risponde e la segnala (proprietario e
 * gerente); «Da rispondere»; l'email ai gestori senza il testo; isolamento fra fiorerie e persone.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const DAY = 24 * 60 * 60 * 1000;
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
let foreignBouquet: CatalogItemDto;

function openDay(): CalendarDate {
  let day = addDays(todayInTimeZone(TZ), 1);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return day;
}

function orderForm(item: CatalogItemDto) {
  return {
    [`qty.${item.id}`]: '1',
    fulfillmentMode: 'PICKUP',
    scheduledDate: toIsoDate(openDay()),
    window: '09:00-12:00',
    buyerAddressId: '',
    recipientName: '',
    recipientPhone: '',
    deliveryNotes: '',
    cardMessage: '',
    cardSignature: '',
    contactPhone: '449 555 0101',
  };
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
    paymentMethods: ['CASH'],
    paymentInstructions: '',
  });
  await updateOnlineOrderSettings(target.owner, { ordersEnabled: 'on', minLeadDays: '1' });
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

/** Un ordine online ritirato (accettato, preparato, pronto, ritirato) di `who`. */
async function pickedUp(
  who: BuyerContext,
  target: TestShop = shop,
  item: CatalogItemDto = bouquet,
): Promise<string> {
  const placed = await placeMarketplaceOrder(
    who,
    target.tenant.slug,
    orderForm(item),
    { fromSearch: false },
    deps,
  );
  await acceptOnlineOrder(target.owner, placed.orderId, deps);
  await changeOrderStatus(target.staff, placed.orderId, 'IN_PREPARATION', { mail: deps });
  await changeOrderStatus(target.staff, placed.orderId, 'READY', {
    mail: deps,
    confirmShortage: true,
  });
  await changeOrderStatus(target.staff, placed.orderId, 'PICKED_UP', { mail: deps });
  return placed.orderId;
}

/** Sposta indietro la consegna (come se fossero passati dei giorni). */
async function handedOverAgo(target: TestShop, orderId: string, ms: number): Promise<void> {
  await withTenantContext(db, target.owner, (tx) =>
    tx.order.updateMany({
      where: { tenantId: target.owner.tenantId, id: orderId },
      data: { statusChangedAt: new Date(Date.now() - ms) },
    }),
  );
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

async function auditOf(tenantId: string, entityId: string) {
  return withSystemContext(db, { reason: 'test: registro delle opinioni' }, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId, entityId, action: { startsWith: 'order.review' } },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

beforeAll(async () => {
  shop = await createTestShop('Florería Opiniones');
  other = await createTestShop('Florería Opiniones Ajena');
  await openShop(shop, 'Florería Opiniones');
  await openShop(other, 'Florería Opiniones Ajena');
  const bouquetInput = {
    type: 'BOUQUET',
    saleUnit: 'PIECE',
    canonicalFlowerId: null,
    variety: null,
    isOnline: true,
  };
  bouquet = await createCatalogItem(
    shop.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Opiniones', priceMinor: 50000 }),
  );
  foreignBouquet = await createCatalogItem(
    other.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Ajeno', priceMinor: 40000 }),
  );
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('chi compra scrive la sua opinione', () => {
  it('dopo il ritiro, una per ordine; la fioreria la legge e riceve l’email senza il testo', async () => {
    const lucia = await buyer('Lucía Pérez López');
    const placed = await placeMarketplaceOrder(
      lucia,
      shop.tenant.slug,
      orderForm(bouquet),
      { fromSearch: false },
      deps,
    );
    // Prima della consegna no.
    await expect(
      publishBuyerOrderReview(lucia, placed.orderId, { rating: '5', comment: '' }, deps),
    ).rejects.toMatchObject({ reason: 'review_not_delivered' });
    const before = await getBuyerOrder(lucia, placed.orderId, { secret: SECRET });
    expect(before.review).toEqual({ mine: null, until: null, canWrite: false, canDelete: false });

    await acceptOnlineOrder(shop.owner, placed.orderId, deps);
    await changeOrderStatus(shop.staff, placed.orderId, 'IN_PREPARATION', { mail: deps });
    await changeOrderStatus(shop.staff, placed.orderId, 'READY', {
      mail: deps,
      confirmShortage: true,
    });
    await changeOrderStatus(shop.staff, placed.orderId, 'PICKED_UP', { mail: deps });
    const open = await getBuyerOrder(lucia, placed.orderId, { secret: SECRET });
    expect(open.review.canWrite).toBe(true);
    expect(open.review.until).toBeInstanceOf(Date);

    // Le stelle sono obbligatorie.
    await expect(
      publishBuyerOrderReview(lucia, placed.orderId, { rating: '', comment: 'Hola' }, deps),
    ).rejects.toBeInstanceOf(ValidationError);
    mailer.sent.splice(0);
    await publishBuyerOrderReview(
      lucia,
      placed.orderId,
      { rating: '4', comment: ' Muy bonito, llegó a tiempo. ' },
      deps,
    );
    // Una sola.
    await expect(
      publishBuyerOrderReview(lucia, placed.orderId, { rating: '1', comment: '' }, deps),
    ).rejects.toMatchObject({ reason: 'review_exists' });

    const mine = await getBuyerOrder(lucia, placed.orderId, { secret: SECRET });
    expect(mine.review).toMatchObject({
      mine: { rating: 4, comment: 'Muy bonito, llegó a tiempo.', reply: null, hidden: false },
      canWrite: false,
      canDelete: true,
    });
    // La fioreria (anche lo staff) la vede nell'ordine, con il nome pubblico.
    expect(await getOrderReview(shop.staff, placed.orderId)).toMatchObject({
      rating: 4,
      comment: 'Muy bonito, llegó a tiempo.',
      authorLabel: 'Lucía L.',
      report: null,
      status: 'VISIBLE',
    });
    // L'email ai gestori: le stelle e il nome, mai il testo.
    const toShop = mailer.sent.filter((mail) => mail.category === 'online_order_review_new');
    expect(toShop.length).toBeGreaterThan(0);
    expect(toShop[0]!.subject).toContain('4 estrellas');
    expect(toShop[0]!.text).toContain('Lucía L. dejó una opinión de 4 estrellas');
    expect(toShop[0]!.text).not.toContain('Muy bonito');
    expect(toShop[0]!.text).toContain(`/orders/${placed.orderId}#opinion`);
    // Il registro: chi compra come autore, le stelle, mai il testo.
    const audits = await auditOf(shop.owner.tenantId, placed.orderId);
    expect(audits.map((audit) => audit.action)).toEqual(['order.review_published']);
    expect(audits[0]!.actorUserId).toBe(lucia.userId);
    expect(JSON.stringify(audits[0]!.metadata)).not.toContain('bonito');
  });

  it('fino a 30 giorni dopo; si cancella e, entro i 30 giorni, se ne scrive un’altra', async () => {
    const mara = await buyer('Mara Ruiz');
    const late = await pickedUp(mara);
    await handedOverAgo(shop, late, 31 * DAY);
    await expect(
      publishBuyerOrderReview(mara, late, { rating: '5', comment: '' }, null),
    ).rejects.toMatchObject({ reason: 'review_window_closed' });

    const orderId = await pickedUp(mara);
    await publishBuyerOrderReview(mara, orderId, { rating: '2', comment: 'Tardó.' }, null);
    await deleteBuyerOrderReview(mara, orderId);
    expect(await getOrderReview(shop.owner, orderId)).toBeNull();
    await publishBuyerOrderReview(mara, orderId, { rating: '5', comment: '' }, null);
    expect(await getOrderReview(shop.owner, orderId)).toMatchObject({ rating: 5, comment: null });
    expect((await auditOf(shop.owner.tenantId, orderId)).map((audit) => audit.action)).toEqual([
      'order.review_published',
      'order.review_deleted',
      'order.review_published',
    ]);
    // Senza opinione non c'è niente da cancellare.
    await expect(deleteBuyerOrderReview(mara, late)).rejects.toBeInstanceOf(NotFoundError);

    // Passati i 30 giorni la sua resta cancellabile, ma la data non si promette più (revisione di
    // M8: il dialogo dice che non se ne scrive un'altra).
    await handedOverAgo(shop, orderId, 31 * DAY);
    expect((await getBuyerOrder(mara, orderId, { secret: SECRET })).review).toMatchObject({
      mine: { rating: 5 },
      until: null,
      canWrite: false,
      canDelete: true,
    });
  });

  it('una nascosta da Gardelia non si cancella (e quindi non si ripubblica)', async () => {
    const tere = await buyer('Tere Gómez');
    const orderId = await pickedUp(tere);
    await publishBuyerOrderReview(tere, orderId, { rating: '1', comment: 'Pésimo.' }, null);
    await withSystemContext(db, { reason: 'test: Gardelia la nasconde' }, (tx) =>
      tx.orderReview.updateMany({
        where: { orderId },
        data: { status: 'HIDDEN', moderatedAt: new Date() },
      }),
    );
    const page = await getBuyerOrder(tere, orderId, { secret: SECRET });
    expect(page.review).toMatchObject({
      mine: { hidden: true },
      canWrite: false,
      canDelete: false,
    });
    await expect(deleteBuyerOrderReview(tere, orderId)).rejects.toMatchObject({
      reason: 'review_hidden',
    });
    // La fioreria non risponde a una nascosta (revisione di M8); togliere una risposta sì.
    await expect(
      replyToOrderReview(shop.owner, orderId, { reply: 'Lo sentimos.' }),
    ).rejects.toMatchObject({ reason: 'review_hidden_reply' });
    await expect(replyToOrderReview(shop.owner, orderId, { reply: '' })).resolves.toEqual({
      removed: true,
    });
    expect(await getOrderReview(shop.owner, orderId)).toMatchObject({ reply: null });
  });
});

describe('la fioreria risponde e segnala', () => {
  let orderId: string;

  beforeAll(async () => {
    const paco = await buyer('Paco Hernández');
    orderId = await pickedUp(paco);
    await publishBuyerOrderReview(
      paco,
      orderId,
      { rating: '2', comment: 'Las rosas venían tristes.' },
      null,
    );
  });

  it('«Rispondi» e «Togli»: proprietario e gerente sì, lo staff no', async () => {
    await expect(replyToOrderReview(shop.staff, orderId, { reply: 'Hola' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(await countOrderReviewsToAnswer(shop.owner)).toBeGreaterThanOrEqual(1);
    const toAnswer = await listOrderReviews(shop.owner, { filtro: 'to_answer' });
    expect(toAnswer.items.map((item) => item.orderId)).toContain(orderId);
    await expect(
      replyToOrderReview(shop.manager, orderId, { reply: ' Lo sentimos, te escribimos. ' }),
    ).resolves.toEqual({ removed: false });
    expect(await getOrderReview(shop.staff, orderId)).toMatchObject({
      reply: 'Lo sentimos, te escribimos.',
    });
    // Con la risposta non è più «Da rispondere».
    expect(
      (await listOrderReviews(shop.owner, { filtro: 'to_answer' })).items.map(
        (item) => item.orderId,
      ),
    ).not.toContain(orderId);
    await expect(replyToOrderReview(shop.owner, orderId, { reply: '' })).resolves.toEqual({
      removed: true,
    });
    expect((await getOrderReview(shop.owner, orderId))?.reply).toBeNull();
    expect((await auditOf(shop.owner.tenantId, orderId)).map((audit) => audit.action)).toEqual([
      'order.review_published',
      'order.review_replied',
      'order.review_reply_removed',
    ]);
  });

  it('«Segnala a Gardelia» una volta, con il motivo; resta visibile', async () => {
    await expect(
      reportOrderReview(shop.owner, orderId, { reason: 'OTHER', note: '' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      reportOrderReview(shop.staff, orderId, { reason: 'OFFENSIVE', note: '' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await reportOrderReview(shop.owner, orderId, { reason: 'NOT_ABOUT_ORDER', note: '' });
    expect(await getOrderReview(shop.owner, orderId)).toMatchObject({
      status: 'VISIBLE',
      report: { reason: 'NOT_ABOUT_ORDER', note: null },
    });
    await expect(
      reportOrderReview(shop.owner, orderId, { reason: 'OFFENSIVE', note: '' }),
    ).rejects.toMatchObject({ reason: 'review_already_reported' });
    expect(
      (await listOrderReviews(shop.owner, { filtro: 'reported' })).items.map(
        (item) => item.orderId,
      ),
    ).toContain(orderId);
    const reported = (await auditOf(shop.owner.tenantId, orderId)).at(-1);
    expect(reported?.action).toBe('order.review_reported');
    expect(reported?.metadata).toMatchObject({ reason: 'NOT_ABOUT_ORDER' });
  });

  it('«Da rispondere»: solo con un commento, senza risposta, degli ultimi 30 giorni', async () => {
    const nora = await buyer('Nora Sin Texto');
    const silent = await pickedUp(nora);
    await publishBuyerOrderReview(nora, silent, { rating: '5', comment: '' }, null);
    const toAnswer = (await listOrderReviews(shop.owner, { filtro: 'to_answer' })).items.map(
      (item) => item.orderId,
    );
    expect(toAnswer).not.toContain(silent);
    // Dopo 31 giorni nessuna è più «Da rispondere», e il conto di «Da gestire» è lo stesso.
    const later = new Date(Date.now() + 31 * DAY);
    expect(await countOrderReviewsToAnswer(shop.owner, later)).toBe(0);
    expect(
      (await listOrderReviews(shop.owner, { filtro: 'to_answer' }, later)).counts.to_answer,
    ).toBe(0);
    const now = await listOrderReviews(shop.owner, { filtro: 'to_answer' });
    expect(now.counts.to_answer).toBe(await countOrderReviewsToAnswer(shop.owner));
    expect(now.total).toBe(now.counts.to_answer);
    // «Da gestire» dice lo stesso numero a chi risponde; lo staff non risponde (0).
    expect((await getOrderInbox(shop.manager)).reviewsToAnswer).toBe(now.counts.to_answer);
    expect((await getOrderInbox(shop.staff)).reviewsToAnswer).toBe(0);
  });

  it('l’elenco: media dalla terza, conti per filtro', async () => {
    const result = await listOrderReviews(shop.owner);
    expect(result.counts.all).toBeGreaterThanOrEqual(3);
    expect(result.summary?.count).toBeGreaterThanOrEqual(3);
    expect(result.items.length).toBeLessThanOrEqual(20);
  });
});

describe('Gardelia decide sulle segnalate (operazioni di piattaforma)', () => {
  it('l’elenco senza testi; «Nascondi» e «Tieni» con il registro della fioreria senza la nota', async () => {
    const operator = await createTestUser(db, { name: 'Equipo de plataforma' });
    await withSystemContext(db, { reason: 'test: promuove admin di piattaforma' }, (tx) =>
      tx.user.update({ where: { id: operator.id }, data: { platformRole: 'SUPER_ADMIN' } }),
    );
    const rita = await buyer('Rita Reportada');
    const orderId = await pickedUp(rita);
    await publishBuyerOrderReview(rita, orderId, { rating: '1', comment: 'Texto ofensivo.' }, null);
    await reportOrderReview(shop.manager, orderId, { reason: 'OFFENSIVE', note: '' });
    const review = await getOrderReview(shop.owner, orderId);

    // Solo un SUPER_ADMIN; l'elenco dice id, fioreria, giorno, motivo e stelle, mai il testo.
    await expect(listReportedReviews({ operatorEmail: rita.email })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const pending = await listReportedReviews({ operatorEmail: operator.email });
    const row = pending.find((item) => item.reviewId === review!.id);
    expect(row).toMatchObject({
      tenantSlug: shop.tenant.slug,
      reason: 'OFFENSIVE',
      rating: 1,
      status: 'VISIBLE',
    });
    expect(JSON.stringify(row)).not.toContain('ofensivo');

    await expect(
      moderateReview({ operatorEmail: operator.email, reviewId: review!.id, decision: 'MAYBE' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      moderateReview({
        operatorEmail: operator.email,
        reviewId: crypto.randomUUID(),
        decision: 'HIDE',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      moderateReview({
        operatorEmail: operator.email,
        reviewId: review!.id,
        decision: 'HIDE',
        note: 'Insulto a la florería',
      }),
    ).resolves.toEqual({ tenantSlug: shop.tenant.slug, status: 'HIDDEN' });
    // Decisa: esce dall'elenco; la fioreria la vede nascosta, chi l'ha scritta lo legge.
    expect(
      (await listReportedReviews({ operatorEmail: operator.email })).map((item) => item.reviewId),
    ).not.toContain(review!.id);
    expect(await getOrderReview(shop.owner, orderId)).toMatchObject({
      status: 'HIDDEN',
      moderatedAt: expect.any(Date),
    });
    expect((await getBuyerOrder(rita, orderId, { secret: SECRET })).review.mine?.hidden).toBe(true);
    const moderated = (await auditOf(shop.owner.tenantId, orderId)).at(-1);
    expect(moderated).toMatchObject({
      action: 'order.review_moderated',
      actorUserId: operator.id,
      metadata: { decision: 'HIDE', via: 'platform-cli' },
    });
    expect(JSON.stringify(moderated?.metadata)).not.toContain('Insulto');
    // «Tieni» dopo un errore: torna visibile.
    await expect(
      moderateReview({ operatorEmail: operator.email, reviewId: review!.id, decision: 'KEEP' }),
    ).resolves.toMatchObject({ status: 'VISIBLE' });
    expect((await getOrderReview(shop.owner, orderId))?.status).toBe('VISIBLE');
  });
});

describe('le opinioni nei dati', () => {
  it('lo ZIP della fioreria ha `pedidos_opiniones.csv` con le sue; «Descargar mis datos» le tue', async () => {
    const sol = await buyer('Sol Datos Pérez');
    const orderId = await pickedUp(sol);
    await publishBuyerOrderReview(sol, orderId, { rating: '4', comment: 'Muy lindo.' }, null);
    await replyToOrderReview(shop.owner, orderId, { reply: '¡Gracias, Sol!' });
    const foreigner = await buyer('Fede Ajeno');
    const foreignOrder = await pickedUp(foreigner, other, foreignBouquet);
    await publishBuyerOrderReview(
      foreigner,
      foreignOrder,
      { rating: '2', comment: 'Ajeno.' },
      null,
    );

    const rowsOf = async (target: TestShop) => {
      const entries = unzipSync((await exportTenantData(target.owner)).bytes);
      const [header, ...rows] = parseCsv(
        strFromU8(entries['pedidos_opiniones.csv']!).replace(/^\uFEFF/, ''),
        ',',
      );
      return rows.map((row) => Object.fromEntries(header!.map((k, i) => [k, row[i] ?? ''])));
    };
    const rows = await rowsOf(shop);
    expect(rows.find((row) => row.Comentario === 'Muy lindo.')).toMatchObject({
      Cliente: 'Sol P.',
      Estrellas: '4',
      'Respuesta de la florería': '¡Gracias, Sol!',
      Estado: 'Visible',
    });
    expect(rows.some((row) => row.Comentario === 'Ajeno.')).toBe(false);
    expect((await rowsOf(other)).map((row) => row.Comentario)).toEqual(['Ajeno.']);

    const mine = await exportBuyerData(sol);
    expect(mine.orderReviews).toEqual([
      expect.objectContaining({
        shop: 'Florería Opiniones',
        rating: 4,
        comment: 'Muy lindo.',
        reply: '¡Gracias, Sol!',
        status: 'VISIBLE',
      }),
    ]);
    expect((await exportBuyerData(await buyer('Sin Opiniones'))).orderReviews).toEqual([]);
  });
});

describe('isolamento fra fiorerie e fra persone', () => {
  it('l’ordine di un’altra fioreria è 404 con l’evento; quello di un’altra persona è 404', async () => {
    const ines = await buyer('Inés Ajena');
    const foreignOrder = await pickedUp(ines, other, foreignBouquet);
    await publishBuyerOrderReview(ines, foreignOrder, { rating: '3', comment: 'Bien.' }, null);
    // La fioreria A non la vede, non risponde e non la segnala.
    expect(await getOrderReview(shop.owner, foreignOrder)).toBeNull();
    await expect(
      replyToOrderReview(shop.owner, foreignOrder, { reply: 'Hola' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      reportOrderReview(shop.owner, foreignOrder, { reason: 'OFFENSIVE', note: '' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await crossTenantEvents(foreignOrder)).length).toBeGreaterThanOrEqual(2);
    expect((await listOrderReviews(shop.owner)).items.map((item) => item.orderId)).not.toContain(
      foreignOrder,
    );
    // Un'altra persona non scrive né cancella sull'ordine di Inés.
    const intruder = await buyer('Intrusa');
    await expect(
      publishBuyerOrderReview(intruder, foreignOrder, { rating: '1', comment: '' }, null),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteBuyerOrderReview(intruder, foreignOrder)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await getOrderReview(other.owner, foreignOrder)).toMatchObject({ rating: 3 });
  });
});

describe('le opinioni nella vetrina', () => {
  it('niente media né elenco prima della terza; poi media, ultime con un commento, nome pubblico', async () => {
    const quiet = await createTestShop('Florería Opiniones Nueva');
    await openShop(quiet, 'Florería Opiniones Nueva');
    const ramo = await createCatalogItem(
      quiet.owner,
      itemInput({
        type: 'BOUQUET',
        saleUnit: 'PIECE',
        canonicalFlowerId: null,
        variety: null,
        isOnline: true,
        name: 'Ramo Nuevo',
        priceMinor: 45000,
      }),
    );
    await setOnlineStorePublished(quiet.owner, true);
    const people = await Promise.all([
      buyer('Ana María Torres'),
      buyer('Beto Ruiz'),
      buyer('Ceci Luna'),
      buyer('Dora Paz'),
    ]);
    const orders: string[] = [];
    for (const person of people) orders.push(await pickedUp(person, quiet, ramo));
    await publishBuyerOrderReview(
      people[0]!,
      orders[0]!,
      { rating: '5', comment: 'Hermoso.' },
      null,
    );
    await publishBuyerOrderReview(people[1]!, orders[1]!, { rating: '4', comment: '' }, null);
    const early = await getPublicStorefront(quiet.tenant.slug, {});
    expect(early?.store.reviews).toBeNull();
    expect(early?.latestReviews).toEqual([]);
    expect((await getPublicStoreReviews(quiet.tenant.slug))?.items).toEqual([]);

    await publishBuyerOrderReview(people[2]!, orders[2]!, { rating: '3', comment: 'Bien.' }, null);
    // Una nascosta da Gardelia non si vede e non conta.
    await publishBuyerOrderReview(
      people[3]!,
      orders[3]!,
      { rating: '1', comment: 'Oculta.' },
      null,
    );
    await withSystemContext(db, { reason: 'test: Gardelia la nasconde' }, (tx) =>
      tx.orderReview.updateMany({
        where: { orderId: orders[3]! },
        data: { status: 'HIDDEN', moderatedAt: new Date() },
      }),
    );
    await replyToOrderReview(quiet.owner, orders[0]!, { reply: '¡Gracias, Ana!' });

    const front = await getPublicStorefront(quiet.tenant.slug, {});
    expect(front?.store.reviews).toEqual({ count: 3, average: 4 });
    expect(front?.latestReviews.map((review) => review.comment)).toEqual(['Bien.', 'Hermoso.']);
    const ana = front?.latestReviews.find((review) => review.comment === 'Hermoso.');
    // Solo quello che si mostra: mai il nome intero, l'ordine o la segnalazione.
    expect(Object.keys(ana ?? {}).sort()).toEqual(
      ['authorLabel', 'comment', 'createdAt', 'id', 'rating', 'reply'].sort(),
    );
    expect(ana).toMatchObject({ authorLabel: 'Ana T.', rating: 5, reply: '¡Gracias, Ana!' });
    expect(JSON.stringify(front)).not.toContain('María');
    const page = await getPublicStoreReviews(quiet.tenant.slug, { pagina: '7' });
    expect(page).toMatchObject({ page: 1, pageCount: 1, total: 2 });
    expect(page?.items.map((review) => review.comment)).toEqual(['Bien.', 'Hermoso.']);
    // La scheda della ricerca dice lo stesso «★ 4 (3)».
    const found = await searchPublicStores({ city: 'Aguascalientes' });
    const card = [...found.nearby, ...found.sameCity].find(
      (entry) => entry.slug === quiet.tenant.slug,
    );
    expect(card?.reviews).toEqual({ count: 3, average: 4 });
    // Una fioreria non pubblicata non ha la pagina.
    expect(await getPublicStoreReviews('no-existe-esta-floreria')).toBeNull();
  });
});
