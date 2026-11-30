import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  acceptPublicQuote,
  addCatalogItemToQuote,
  addCustomLineToQuote,
  addDeliveryWindow,
  changeQuoteStatus,
  createCatalogItem,
  createCustomer,
  createQuote,
  emailQuoteToCustomer,
  getPublicQuote,
  getQuote,
  markQuoteSent,
  quoteFromServiceRequest,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  sharePublicLink,
  submitServiceRequest,
  updateDeliverySettings,
  updateOnlineStore,
  updateQuoteDetails,
  updateTenantProfile,
  type CatalogItemDto,
  type EmailMessage,
  type Mailer,
  type OrderMailDeps,
  type TenantContext,
} from '../src/index';
import type * as Audit from '../src/audit';
import { contextFor, createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Il preventivo per email al cliente del banco (ADR-096): «Segna come inviato» con la casella e
 * «Manda per email» su un preventivo già inviato, solo dalle fiorerie LIVE, solo al cliente con
 * l'email e mai per il preventivo di una richiesta (quello ha la sua email, M5-2); al massimo 5
 * volte, di nuovo non prima di 10 minuti; il posto torna libero se il server di posta non la
 * prende; il link è quello di «Condividi il link» e vale fino alla fine della validità. Quando il
 * cliente accetta dal link, un'email a proprietari e gerenti, una volta sola.
 */

// Revisione del blocco: un errore del database DOPO l'invio (il registro) non deve far credere
// «non partita» un'email arrivata. Qui il registro di `quote.emailed` si può far fallire.
const audit = vi.hoisted(() => ({ failEmailed: false }));
vi.mock('../src/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof Audit>();
  return {
    ...actual,
    recordAudit: async (...args: Parameters<typeof actual.recordAudit>) => {
      if (audit.failEmailed && args[2].action === 'quote.emailed') {
        throw new Error('database giù dopo l’invio');
      }
      return actual.recordAudit(...args);
    },
  };
});

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const STAMP = Date.now().toString(36);
const DAY = 24 * 60 * 60 * 1000;

const mailer = new MemoryMailer();
const deps = (sender: Mailer = mailer): OrderMailDeps => ({
  mailer: sender,
  appUrl: APP,
  secret: SECRET,
  links: {
    order: (slug, id) => `${APP}/app/${slug}/orders/${id}`,
    account: `${APP}/cuenta`,
    search: `${APP}/`,
    quote: (slug, id) => `${APP}/app/${slug}/quotes/${id}`,
    serviceRequest: (slug, id) => `${APP}/app/${slug}/requests/${id}`,
    buyerServiceRequest: (id) => `${APP}/cuenta/solicitudes/${id}`,
  },
});

class FailingMailer implements Mailer {
  readonly kind = 'memory' as const;
  async send(_message: EmailMessage): Promise<void> {
    throw new Error('smtp giù');
  }
}

let shop: TestShop;
let live: TenantContext;
let demo: TestShop;
let other: TestShop;
let rose: CatalogItemDto;
let anaId: string;
let anaEmail: string;
let betoId: string;
let demoCustomerId: string;
const contactEmail = `contacto-${STAMP}@cotiza-correo.example.test`;

function person(name: string, email: string | null) {
  return {
    type: 'PERSON',
    displayName: name,
    legalName: null,
    taxId: null,
    email,
    phone: '+524495550142',
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  };
}

async function liveShop(name: string): Promise<TestShop> {
  const created = await createTestShop(name);
  await withSystemContext(db, { reason: 'test: fioreria reale' }, (tx) =>
    tx.tenant.update({ where: { id: created.tenant.tenantId }, data: { mode: 'LIVE' } }),
  );
  return {
    ...created,
    owner: await contextFor(created.tenant.owner.id, created.tenant.slug),
    manager: await contextFor(created.managerUser.id, created.tenant.slug),
    staff: await contextFor(created.staffUser.id, created.tenant.slug),
  };
}

/** Un preventivo in bozza con una riga del catalogo. */
async function draftQuote(ctx: TenantContext, customerId: string, item: CatalogItemDto) {
  const { id, number } = await createQuote(ctx, { customerId });
  await addCatalogItemToQuote(ctx, id, { catalogItemId: item.id, quantity: '3' });
  return { id, label: `COT-${String(number).padStart(4, '0')}` };
}

async function quoteRow(id: string) {
  return withSystemContext(db, { reason: 'test: preventivo' }, (tx) =>
    tx.quote.findUniqueOrThrow({
      where: { id },
      select: { status: true, emailCount: true, lastEmailedAt: true },
    }),
  );
}

async function setLastEmailedAt(id: string, at: Date, count?: number) {
  await withSystemContext(db, { reason: 'test: ultima email del preventivo' }, (tx) =>
    tx.quote.update({
      where: { id },
      data: { lastEmailedAt: at, ...(count !== undefined ? { emailCount: count } : {}) },
    }),
  );
}

async function emailedAudits(ctx: TenantContext, quoteId: string) {
  return withTenantContext(db, ctx, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: ctx.tenantId, action: 'quote.emailed', entityId: quoteId },
      select: { metadata: true },
    }),
  );
}

async function activeLinks(ctx: TenantContext, quoteId: string) {
  return withTenantContext(db, ctx, (tx) =>
    tx.publicLink.findMany({
      where: { tenantId: ctx.tenantId, quoteId, revokedAt: null },
      select: { id: true, expiresAt: true },
    }),
  );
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

/** Il token del link pubblico nell'email («/cotizacion/<token>»). */
function quoteToken(message: EmailMessage | undefined): string {
  const match = /\/cotizacion\/([A-Za-z0-9_-]+)/.exec(message?.text ?? '');
  if (!match?.[1]) throw new Error('link del preventivo mancante');
  return match[1];
}

/** Un giorno da domani in poi che non è domenica (la fioreria della richiesta chiude). */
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

beforeAll(async () => {
  shop = await liveShop('Florería Cotiza Correo');
  live = shop.owner;
  await updateTenantProfile(live, {
    displayName: 'Florería Cotiza Correo',
    contactEmail,
    contactPhone: '449 555 0100',
    timezone: TZ,
  });
  live = await contextFor(shop.tenant.owner.id, shop.tenant.slug);
  demo = await createTestShop('Florería Cotiza Demo');
  other = await liveShop('Florería Cotiza Ajena');
  rose = await createCatalogItem(live, itemInput({ name: 'Rosa roja', priceMinor: 3500 }));
  anaEmail = `ana-${STAMP}@cotiza-correo.example.test`;
  anaId = (await createCustomer(live, person('Ana Correo', anaEmail))).id;
  betoId = (await createCustomer(live, person('Beto Sin Correo', null))).id;
  demoCustomerId = (
    await createCustomer(demo.owner, person('Carla Demo', `carla-${STAMP}@example.test`))
  ).id;
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Segna come inviato» con la casella', () => {
  it('fioreria LIVE e cliente con l’email: l’email parte con il link, il contatore e il registro', async () => {
    const quote = await draftQuote(live, anaId, rose);
    const draft = await getQuote(live, quote.id);
    expect(draft.email).toMatchObject({ count: 0, lastAt: null, canSendOnMark: true });

    mailer.sent.length = 0;
    expect(await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps())).toEqual({
      customerNotified: true,
      emailProblem: null,
    });
    expect(mailer.sent).toHaveLength(1);
    const message = mailer.lastTo(anaEmail);
    expect(message).toMatchObject({
      category: 'quote_sent',
      subject: `Florería Cotiza Correo te envía la cotización ${quote.label}`,
      fromName: 'Florería Cotiza Correo',
      replyTo: contactEmail,
    });
    expect(message?.text).toContain('3 × Rosa roja · Freedom: $105.00');
    expect(message?.text).toContain('Total: $105.00');
    expect(message?.text).toContain('Ver y aceptar la cotización');

    // Il link dell'email apre il preventivo, ed è lo stesso di «Condividi il link».
    const token = quoteToken(message);
    expect(await getPublicQuote(SECRET, token)).toMatchObject({ numberLabel: quote.label });
    const shared = await sharePublicLink(live, SECRET, { kind: 'QUOTE', id: quote.id });
    expect(shared.token).toBe(token);
    expect(await activeLinks(live, quote.id)).toHaveLength(1);

    const row = await quoteRow(quote.id);
    expect(row).toMatchObject({ status: 'SENT', emailCount: 1 });
    expect(row.lastEmailedAt).not.toBeNull();
    // Il registro ricorda l'invio, senza l'indirizzo.
    const audits = await emailedAudits(live, quote.id);
    expect(audits).toEqual([{ metadata: { number: quote.label, count: 1 } }]);
    expect(JSON.stringify(audits)).not.toContain('@');

    // Subito dopo, «Manda per email» aspetta 10 minuti.
    const sent = await getQuote(live, quote.id);
    expect(sent.email).toMatchObject({ count: 1, problem: 'quote_email_too_soon' });
    expect(sent.email.nextAt?.getTime()).toBe((row.lastEmailedAt?.getTime() ?? 0) + 10 * 60_000);
  });

  it('senza la casella il preventivo è inviato e non parte niente', async () => {
    const quote = await draftQuote(live, anaId, rose);
    mailer.sent.length = 0;
    expect(await markQuoteSent(live, quote.id, {}, deps())).toEqual({
      customerNotified: false,
      emailProblem: null,
    });
    expect(mailer.sent).toHaveLength(0);
    expect(await quoteRow(quote.id)).toMatchObject({ status: 'SENT', emailCount: 0 });
  });

  it('cliente senza email o fioreria demo: inviato lo stesso, con il motivo', async () => {
    const noEmail = await draftQuote(live, betoId, rose);
    expect((await getQuote(live, noEmail.id)).email.canSendOnMark).toBe(false);
    mailer.sent.length = 0;
    expect(await markQuoteSent(live, noEmail.id, { notifyCustomer: 'on' }, deps())).toEqual({
      customerNotified: false,
      emailProblem: 'quote_email_no_address',
    });
    expect(await quoteRow(noEmail.id)).toMatchObject({ status: 'SENT', emailCount: 0 });
    expect(await conflictOf(emailQuoteToCustomer(live, noEmail.id, deps()))).toBe(
      'quote_email_no_address',
    );

    const demoRose = await createCatalogItem(demo.owner, itemInput({ name: 'Rosa roja' }));
    const demoQuote = await draftQuote(demo.owner, demoCustomerId, demoRose);
    expect((await getQuote(demo.owner, demoQuote.id)).email.canSendOnMark).toBe(false);
    expect(await markQuoteSent(demo.owner, demoQuote.id, { notifyCustomer: 'on' }, deps())).toEqual(
      { customerNotified: false, emailProblem: 'quote_email_unavailable' },
    );
    expect(await conflictOf(emailQuoteToCustomer(demo.owner, demoQuote.id, deps()))).toBe(
      'quote_email_unavailable',
    );
    expect(mailer.sent).toHaveLength(0);
  });

  it('il server di posta non la prende: inviato, ma il posto nel contatore torna libero', async () => {
    const quote = await draftQuote(live, anaId, rose);
    expect(
      await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps(new FailingMailer())),
    ).toEqual({ customerNotified: false, emailProblem: 'quote_email_failed' });
    expect(await quoteRow(quote.id)).toEqual({
      status: 'SENT',
      emailCount: 0,
      lastEmailedAt: null,
    });
    expect(await emailedAudits(live, quote.id)).toEqual([]);
    // Si può riprovare subito con «Manda per email».
    mailer.sent.length = 0;
    await emailQuoteToCustomer(live, quote.id, deps());
    expect(mailer.sent.map((message) => message.to)).toEqual([anaEmail]);
    expect(await quoteRow(quote.id)).toMatchObject({ emailCount: 1 });
  });
  it('una bozza con la validità già passata non si invia: niente email, niente posto preso', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await withSystemContext(db, { reason: 'test: validità passata' }, (tx) =>
      tx.quote.update({ where: { id: quote.id }, data: { validUntil: new Date('2020-01-01') } }),
    );
    mailer.sent.length = 0;
    expect(await conflictOf(markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps()))).toBe(
      'quote_valid_until_passed',
    );
    // Lo stesso con «Cambia stato» (prima diventava subito scaduto).
    expect(await conflictOf(changeQuoteStatus(live, quote.id, 'SENT'))).toBe(
      'quote_valid_until_passed',
    );
    expect(mailer.sent).toHaveLength(0);
    expect(await quoteRow(quote.id)).toEqual({
      status: 'DRAFT',
      emailCount: 0,
      lastEmailedAt: null,
    });
    expect(await activeLinks(live, quote.id)).toEqual([]);
  });

  it('il registro non si scrive dopo l’invio: l’email resta partita e la risposta lo dice', async () => {
    const quote = await draftQuote(live, anaId, rose);
    mailer.sent.length = 0;
    audit.failEmailed = true;
    try {
      expect(await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps())).toEqual({
        customerNotified: true,
        emailProblem: null,
      });
      await setLastEmailedAt(quote.id, new Date(Date.now() - 11 * 60_000));
      await expect(emailQuoteToCustomer(live, quote.id, deps())).resolves.toBeUndefined();
    } finally {
      audit.failEmailed = false;
    }
    expect(mailer.sent.map((message) => message.to)).toEqual([anaEmail, anaEmail]);
    expect(await quoteRow(quote.id)).toMatchObject({ status: 'SENT', emailCount: 2 });
    expect(await emailedAudits(live, quote.id)).toEqual([]);
  });
});

describe('«Manda per email» su un preventivo inviato', () => {
  it('di nuovo dopo 10 minuti, con lo stesso link; al massimo 5 volte', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps());
    const firstToken = quoteToken(mailer.lastTo(anaEmail));
    expect(await conflictOf(emailQuoteToCustomer(live, quote.id, deps()))).toBe(
      'quote_email_too_soon',
    );

    await setLastEmailedAt(quote.id, new Date(Date.now() - 11 * 60_000));
    mailer.sent.length = 0;
    await emailQuoteToCustomer(live, quote.id, deps());
    expect(mailer.sent).toHaveLength(1);
    expect(quoteToken(mailer.sent[0])).toBe(firstToken);
    expect(await activeLinks(live, quote.id)).toHaveLength(1);
    expect(await quoteRow(quote.id)).toMatchObject({ emailCount: 2 });
    expect(await emailedAudits(live, quote.id)).toHaveLength(2);

    // Al quinto: basta.
    await setLastEmailedAt(quote.id, new Date(Date.now() - 11 * 60_000), 5);
    expect(await conflictOf(emailQuoteToCustomer(live, quote.id, deps()))).toBe(
      'quote_email_limit',
    );
    expect((await getQuote(live, quote.id)).email.problem).toBe('quote_email_limit');

    // Un invio fallito restituisce il posto e lo dice.
    await setLastEmailedAt(quote.id, new Date(Date.now() - 11 * 60_000), 3);
    expect(await conflictOf(emailQuoteToCustomer(live, quote.id, deps(new FailingMailer())))).toBe(
      'quote_email_failed',
    );
    expect(await quoteRow(quote.id)).toMatchObject({ emailCount: 3 });
  });

  it('solo un preventivo inviato: una bozza o uno accettato no', async () => {
    const quote = await draftQuote(live, anaId, rose);
    expect(await conflictOf(emailQuoteToCustomer(live, quote.id, deps()))).toBe(
      'quote_email_unavailable',
    );
    expect((await getQuote(live, quote.id)).email.problem).toBe('quote_email_unavailable');
  });

  it('il link vale almeno fino alla fine della validità del preventivo', async () => {
    const quote = await draftQuote(live, anaId, rose);
    const validUntil = addDays(todayInTimeZone(TZ), 90);
    await updateQuoteDetails(live, quote.id, {
      title: '',
      notes: '',
      discount: '',
      validUntil: toIsoDate(validUntil),
    });
    await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps());
    const [link] = await activeLinks(live, quote.id);
    const lastDay = Date.UTC(validUntil.year, validUntil.month - 1, validUntil.day);
    // Fino alla fine del giorno di validità anche a Città del Messico (UTC-6).
    expect(link?.expiresAt.getTime()).toBeGreaterThan(lastDay + DAY + 6 * 60 * 60 * 1000);
    expect(mailer.lastTo(anaEmail)?.text).toContain('Válida hasta el');
  });

  it('un link condiviso tanto tempo fa vale ancora come uno nuovo da quando parte l’email', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await updateQuoteDetails(live, quote.id, {
      title: '',
      notes: '',
      discount: '',
      validUntil: '',
    });
    await markQuoteSent(live, quote.id, {}, deps());
    const shared = await sharePublicLink(live, SECRET, { kind: 'QUOTE', id: quote.id });
    // Il link condiviso 59 giorni fa scade domani.
    await withSystemContext(db, { reason: 'test: link quasi scaduto' }, (tx) =>
      tx.publicLink.updateMany({
        where: { quoteId: quote.id, revokedAt: null },
        data: { expiresAt: new Date(Date.now() + DAY) },
      }),
    );
    mailer.sent.length = 0;
    await emailQuoteToCustomer(live, quote.id, deps());
    expect(quoteToken(mailer.lastTo(anaEmail))).toBe(shared.token);
    const [link] = await activeLinks(live, quote.id);
    expect(link?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
  });

  it('lo staff non manda i preventivi', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await expect(
      markQuoteSent(shop.staff, quote.id, { notifyCustomer: 'on' }, deps()),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await markQuoteSent(live, quote.id, {}, deps());
    await expect(emailQuoteToCustomer(shop.staff, quote.id, deps())).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('isolamento: il preventivo di un’altra fioreria risponde 404 e lascia l’evento', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await markQuoteSent(live, quote.id, {}, deps());
    mailer.sent.length = 0;
    await expect(emailQuoteToCustomer(other.owner, quote.id, deps())).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      markQuoteSent(other.owner, quote.id, { notifyCustomer: 'on' }, deps()),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(mailer.sent).toHaveLength(0);
    expect(await quoteRow(quote.id)).toMatchObject({ emailCount: 0 });
    expect((await crossTenantEvents(quote.id)).length).toBeGreaterThanOrEqual(2);
  });
});

describe('il cliente accetta dal link', () => {
  it('proprietario e gerente ricevono un’email, una volta sola', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps());
    const token = quoteToken(mailer.lastTo(anaEmail));
    mailer.sent.length = 0;
    expect(await acceptPublicQuote(SECRET, token, {}, deps())).toBe('accepted');
    const recipients = mailer.sent.map((message) => message.to).sort();
    expect(recipients).toEqual([shop.tenant.owner.email, shop.managerUser.email].sort());
    const message = mailer.lastTo(shop.tenant.owner.email);
    expect(message?.subject).toBe(`Aceptaron la cotización ${quote.label}`);
    expect(message?.text).toContain('Ana Correo');
    expect(message?.text).toContain(`${APP}/app/${shop.tenant.slug}/quotes/${quote.id}`);
    expect(await quoteRow(quote.id)).toMatchObject({ status: 'ACCEPTED' });

    // Un secondo «Aceptar» non vale e non manda altro.
    mailer.sent.length = 0;
    expect(await acceptPublicQuote(SECRET, token, {}, deps())).toBe('unavailable');
    expect(mailer.sent).toHaveLength(0);
  });

  it('se l’email per la fioreria non si prepara, l’accettazione del cliente resta', async () => {
    const quote = await draftQuote(live, anaId, rose);
    await markQuoteSent(live, quote.id, { notifyCustomer: 'on' }, deps());
    const token = quoteToken(mailer.lastTo(anaEmail));
    const broken: OrderMailDeps = {
      ...deps(),
      links: {
        ...deps().links,
        quote: () => {
          throw new Error('link della fioreria non disponibile');
        },
      },
    };
    mailer.sent.length = 0;
    expect(await acceptPublicQuote(SECRET, token, {}, broken)).toBe('accepted');
    expect(await quoteRow(quote.id)).toMatchObject({ status: 'ACCEPTED' });
    expect(mailer.sent).toHaveLength(0);
  });

  it('da una fioreria demo nessuna email alla squadra', async () => {
    const demoRose = await createCatalogItem(demo.owner, itemInput({ name: 'Girasol' }));
    const quote = await draftQuote(demo.owner, demoCustomerId, demoRose);
    await markQuoteSent(demo.owner, quote.id, {}, deps());
    const shared = await sharePublicLink(demo.owner, SECRET, { kind: 'QUOTE', id: quote.id });
    mailer.sent.length = 0;
    expect(await acceptPublicQuote(SECRET, shared.token, {}, deps())).toBe('accepted');
    expect(mailer.sent).toHaveLength(0);
  });
});

describe('il preventivo di una richiesta della vetrina (M5-2)', () => {
  it('niente email nuova: chi compra riceve solo quella di sempre; accettato dal link, quella della richiesta', async () => {
    await updateDeliverySettings(live, { closedWeekdays: ['0'], defaultFee: '80' });
    await addDeliveryWindow(live, { start: '09:00', end: '12:00' });
    await updateOnlineStore(live, {
      description: '',
      paymentMethods: ['TRANSFER'],
      paymentInstructions: 'CLABE 0123',
    });
    await createCatalogItem(
      live,
      itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de la vetrina', isOnline: true }),
    );
    await setOnlineStorePublished(live, true);
    const service = (await saveStorefrontService(live, { kind: 'EVENT' }, {})).id;
    await setStorefrontServicePublished(live, { kind: 'EVENT' }, true);
    const who = await createTestUser(db, { name: 'Lucía Boda' });
    const sent = await submitServiceRequest(
      { userId: who.id, country: 'MX' },
      shop.tenant.slug,
      service,
      {
        date: toIsoDate(openDay(12)),
        eventType: 'WEDDING',
        guests: '80',
        place: 'Hacienda San Blas',
        budget: '18000',
        message: 'Flores blancas',
        contactPhone: '449 555 0199',
        submitKey: crypto.randomUUID(),
      },
      [],
      { fromSearch: false },
      deps(),
    );
    const { quoteId } = await quoteFromServiceRequest(live, sent.requestId);
    await addCustomLineToQuote(live, quoteId, {
      description: 'Centros de mesa',
      quantity: '10',
      unitPrice: '950',
    });
    expect((await getQuote(live, quoteId)).email.canSendOnMark).toBe(false);

    mailer.sent.length = 0;
    expect(await markQuoteSent(live, quoteId, { notifyCustomer: 'on' }, deps())).toEqual({
      customerNotified: false,
      emailProblem: 'quote_email_unavailable',
    });
    // Solo l'email della richiesta (M5-2) a chi l'ha fatta: una.
    expect(mailer.sent.map((message) => message.to)).toEqual([who.email]);
    expect(mailer.sent[0]?.category).not.toBe('quote_sent');
    expect(await conflictOf(emailQuoteToCustomer(live, quoteId, deps()))).toBe(
      'quote_email_unavailable',
    );

    const shared = await sharePublicLink(live, SECRET, { kind: 'QUOTE', id: quoteId });
    mailer.sent.length = 0;
    expect(await acceptPublicQuote(SECRET, shared.token, {}, deps())).toBe('accepted');
    const toShop = mailer.sent.filter((message) => message.to === shop.tenant.owner.email);
    expect(toShop).toHaveLength(1);
    expect(toShop[0]?.text).toContain(`${APP}/app/${shop.tenant.slug}/requests/${sent.requestId}`);
  });
});
