import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  BUYER_OCCASION_LIMITS,
  MARKETING_CONSENT_TEXT_VERSION,
  addDays,
  dayOfWeek,
  parseCsv,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  MemoryMailer,
  NotFoundError,
  ValidationError,
  addBuyerOccasion,
  addDeliveryWindow,
  createCatalogItem,
  createCustomer,
  createBuyerReminderOffToken,
  describeBuyerReminderOff,
  exportBuyerData,
  exportTenantData,
  getCustomer,
  listBuyerOccasions,
  listBuyerShopPromotions,
  openBuyerAccount,
  placeMarketplaceOrder,
  removeBuyerOccasion,
  runBuyerReminders,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  stopBuyerShopPromotions,
  submitServiceRequest,
  turnOffBuyerReminder,
  updateBuyerOccasion,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type EmailMessage,
  type Mailer,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * M8-1 «Clienti che tornano» (ADR-094), chi compra: il consenso alle promozioni dall'ordine e dalle
 * richieste (acceso, mai tolto, con la fonte e il registro), «Recordármela cada año» e la data
 * condivisa con la fioreria, «Mis fechas especiales», il promemoria di Gardelia (una volta, i
 * tentativi, il «no» con un clic), «Promociones de tus florerías» con «Ya no quiero», i dati da
 * scaricare, il nome dell'indirizzo, i telefoni di altri paesi e l'isolamento fra persone.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const TODAY = todayInTimeZone(TZ);
const DAY_MS = 24 * 60 * 60 * 1000;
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
let eventService: string;
const buyers: string[] = [];

function openDay(extra = 0): CalendarDate {
  let day = addDays(TODAY, 1);
  let left = extra;
  for (;;) {
    if (dayOfWeek(day) !== 0) {
      if (left === 0) return day;
      left -= 1;
    }
    day = addDays(day, 1);
  }
}

function orderForm(overrides: Record<string, unknown> = {}) {
  return {
    [`qty.${bouquet.id}`]: '1',
    fulfillmentMode: 'DELIVERY',
    scheduledDate: toIsoDate(openDay(2)),
    window: '09:00-12:00',
    buyerAddressId: '',
    addressLine1: 'Av. Madero 120',
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    recipientName: 'Lucía',
    recipientPhone: '449 555 0199',
    deliveryNotes: '',
    cardMessage: '',
    cardSignature: '',
    contactPhone: '449 555 0101',
    ...overrides,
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
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 012 180 0000 0000 0000',
  });
  await updateOnlineOrderSettings(target.owner, { ordersEnabled: 'on', minLeadDays: '1' });
}

async function buyer(name: string): Promise<BuyerContext & { email: string; name: string }> {
  const user = await createTestUser(db, { name });
  buyers.push(user.email);
  return { userId: user.id, country: 'MX', email: user.email, name };
}

async function place(who: BuyerContext, overrides: Record<string, unknown> = {}) {
  return placeMarketplaceOrder(
    who,
    shop.tenant.slug,
    orderForm(overrides),
    { fromSearch: false },
    deps,
  );
}

/** Il cliente del CRM della fioreria con l'email di chi compra. */
async function crmCustomer(target: TestShop, email: string) {
  return withTenantContext(db, target.owner, (tx) =>
    tx.customer.findFirst({
      where: { tenantId: target.owner.tenantId, email: { equals: email, mode: 'insensitive' } },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

async function auditOf(entityId: string, action: string) {
  return withSystemContext(db, { reason: 'test: registro del consenso' }, (tx) =>
    tx.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } }),
  );
}

/** Le email ai conti di questo file (il database dei test è condiviso fra le esecuzioni). */
function mine(box: MemoryMailer): EmailMessage[] {
  return box.sent.filter((message) => buyers.includes(message.to));
}

function rejection(error: unknown) {
  return error instanceof ValidationError ? error.fieldErrors : error;
}

beforeAll(async () => {
  shop = await createTestShop('Florería Regreso');
  other = await createTestShop('Florería Regreso Ajena');
  await openShop(shop, 'Florería Regreso');
  await openShop(other, 'Florería Regreso Ajena');
  bouquet = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'BOUQUET',
      saleUnit: 'PIECE',
      canonicalFlowerId: null,
      variety: null,
      isOnline: true,
      name: 'Ramo Regreso',
      priceMinor: 50000,
      costMinor: 20000,
    }),
  );
  await createCatalogItem(
    other.owner,
    itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo Ajeno', isOnline: true }),
  );
  eventService = (await saveStorefrontService(shop.owner, { kind: 'EVENT' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'EVENT' }, true);
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Quiero recibir promociones de {florería}»', () => {
  it('cliente nuovo: consenso acceso con la fonte e il registro (chi, da dove, quale testo)', async () => {
    const ana = await buyer('Ana Regreso');
    const placed = await place(ana, { marketingConsent: 'on' });
    const customer = await crmCustomer(shop, ana.email);
    expect(customer).toMatchObject({
      marketingConsent: true,
      marketingConsentSource: 'ONLINE',
      acquisitionChannel: 'online_store',
    });
    expect(customer?.marketingConsentAt).toBeInstanceOf(Date);
    const [given] = await auditOf(customer!.id, 'customer.consent_given');
    expect(given).toMatchObject({
      tenantId: shop.owner.tenantId,
      actorUserId: ana.userId,
      metadata: { via: 'online_order', textVersion: MARKETING_CONSENT_TEXT_VERSION },
    });
    expect(JSON.stringify(given?.metadata)).not.toContain(ana.email);
    // La scheda del cliente lo dice.
    expect(await getCustomer(shop.owner, customer!.id)).toMatchObject({
      marketingConsent: true,
      marketingConsentSource: 'ONLINE',
    });

    // Un ordine dopo, con la casella spenta, non lo toglie (e non scrive un altro registro).
    const since = customer!.marketingConsentAt;
    await place(ana);
    const again = await crmCustomer(shop, ana.email);
    expect(again).toMatchObject({ marketingConsent: true, marketingConsentAt: since });
    expect(await auditOf(customer!.id, 'customer.consent_given')).toHaveLength(1);
    expect(placed.numberLabel).toMatch(/^PED-/);
  });

  it('cliente della fioreria: senza consenso si accende; con quello della fioreria resta il suo', async () => {
    const beto = await buyer('Beto Regreso');
    const carla = await buyer('Carla Regreso');
    const base = {
      type: 'PERSON',
      legalName: null,
      taxId: null,
      phone: null,
      notes: null,
      preferences: null,
      restrictions: null,
      tags: [],
      acquisitionChannel: null,
    };
    const betoCustomer = await createCustomer(shop.owner, {
      ...base,
      displayName: 'Beto del mostrador',
      email: beto.email.toUpperCase(),
      marketingConsent: false,
    });
    const carlaCustomer = await createCustomer(shop.owner, {
      ...base,
      displayName: 'Carla del mostrador',
      email: carla.email,
      marketingConsent: true,
    });
    const carlaBefore = await crmCustomer(shop, carla.email);
    expect(carlaBefore?.marketingConsentSource).toBe('SHOP');

    await place(beto, { marketingConsent: 'on' });
    await place(carla, { marketingConsent: 'on' });
    expect(await crmCustomer(shop, beto.email)).toMatchObject({
      id: betoCustomer.id,
      marketingConsent: true,
      marketingConsentSource: 'ONLINE',
    });
    expect(await crmCustomer(shop, carla.email)).toMatchObject({
      id: carlaCustomer.id,
      marketingConsent: true,
      marketingConsentSource: 'SHOP',
      marketingConsentAt: carlaBefore?.marketingConsentAt,
    });
    expect(await auditOf(betoCustomer.id, 'customer.consent_given')).toHaveLength(1);
    expect(await auditOf(carlaCustomer.id, 'customer.consent_given')).toHaveLength(0);
  });

  it('anche da una richiesta di servizio, con la sua provenienza', async () => {
    const dario = await buyer('Dario Regreso');
    await submitServiceRequest(
      dario,
      shop.tenant.slug,
      eventService,
      {
        date: toIsoDate(openDay(10)),
        eventType: 'WEDDING',
        guests: '80',
        place: 'Jardín Las Palmas',
        budget: '',
        message: '',
        contactPhone: '449 555 0101',
        submitKey: crypto.randomUUID(),
        marketingConsent: 'on',
      },
      [],
      { fromSearch: false },
      deps,
    );
    const customer = await crmCustomer(shop, dario.email);
    expect(customer).toMatchObject({ marketingConsent: true, marketingConsentSource: 'ONLINE' });
    const [given] = await auditOf(customer!.id, 'customer.consent_given');
    expect(given?.metadata).toMatchObject({ via: 'service_request' });
  });
});

describe('la data dell’ordine', () => {
  it('«Recordármela» la mette in «Mis fechas especiales» con la fioreria; la stessa due volte no', async () => {
    const elena = await buyer('Elena Regreso');
    const date = {
      occasionType: 'BIRTHDAY',
      occasionPerson: 'Mamá',
      occasionMonth: '5',
      occasionDay: '14',
      occasionRemind: 'on',
    };
    await place(elena, date);
    expect(await listBuyerOccasions(elena)).toEqual([
      expect.objectContaining({
        type: 'BIRTHDAY',
        label: null,
        personName: 'Mamá',
        month: 5,
        day: 14,
        remind: true,
        remindDaysBefore: BUYER_OCCASION_LIMITS.remindDaysDefault,
        shop: { name: 'Florería Regreso', slug: shop.tenant.slug, ordersOpen: true },
      }),
    ]);
    // Senza il consenso la data non va alla fioreria.
    const customer = await crmCustomer(shop, elena.email);
    expect((await getCustomer(shop.owner, customer!.id)).occasions).toEqual([]);
    // La stessa data (accenti e maiuscole a parte): non si copia.
    await place(elena, { ...date, occasionPerson: ' mama ' });
    expect(await listBuyerOccasions(elena)).toHaveLength(1);
    // Una data a metà: errore accanto al campo, l'ordine non parte.
    expect(
      await place(elena, { occasionRemind: 'on', occasionType: 'BIRTHDAY' }).catch(rejection),
    ).toMatchObject({ occasionMonth: 'required', occasionDay: 'required' });
  });

  it('con il consenso e «compartirla», la data va nelle ricorrenze del cliente con il segno', async () => {
    const fede = await buyer('Fede Regreso');
    const placed = await place(fede, {
      marketingConsent: 'on',
      occasionType: 'CUSTOM',
      occasionLabel: 'Día de las madres',
      occasionPerson: 'Abuela Rosa',
      occasionMonth: '5',
      occasionDay: '10',
      occasionShare: 'on',
    });
    const customer = await crmCustomer(shop, fede.email);
    const card = await getCustomer(shop.owner, customer!.id);
    expect(card.occasions).toEqual([
      expect.objectContaining({
        type: 'CUSTOM',
        label: 'Día de las madres',
        personName: 'Abuela Rosa',
        month: 5,
        day: 10,
        fromBuyer: true,
      }),
    ]);
    // Senza «Recordármela» niente in «Mis fechas especiales».
    expect(await listBuyerOccasions(fede)).toEqual([]);
    const [audit] = await auditOf(placed.orderId, 'order.placed_online');
    expect(audit?.metadata).toMatchObject({ dateShared: true });
    expect(JSON.stringify(audit?.metadata)).not.toContain('Abuela');
    // Condivisa di nuovo: non si copia due volte.
    await place(fede, {
      marketingConsent: 'on',
      occasionType: 'CUSTOM',
      occasionLabel: 'dia de las madres',
      occasionPerson: 'abuela rosa',
      occasionMonth: '5',
      occasionDay: '10',
      occasionShare: 'on',
    });
    expect((await getCustomer(shop.owner, customer!.id)).occasions).toHaveLength(1);
    // Nella esportazione della fioreria: la fonte del consenso e la data del cliente.
    const files = unzipSync((await exportTenantData(shop.owner)).bytes);
    const clients = parseCsv(strFromU8(files['clientes.csv']!).replace(/^\uFEFF/, ''));
    const header = clients[0]!;
    const row = clients.find((cells) => cells.includes(customer!.id))!;
    expect(row[header.indexOf('Promociones: registrado por')]).toBe('El cliente en línea');
    const dates = parseCsv(strFromU8(files['fechas_especiales.csv']!).replace(/^\uFEFF/, ''));
    const shared = dates.find((cells) => cells.includes(customer!.id))!;
    expect(shared[dates[0]!.indexOf('Compartida por el cliente')]).toBe('sí');
  });

  it('il nome dell’indirizzo salvato e un telefono di un altro paese', async () => {
    const gina = await buyer('Gina Regreso');
    await place(gina, {
      saveAddress: 'on',
      addressLabel: 'Casa de mamá',
      contactPhone: '+1 (415) 555-0100',
    });
    const account = await openBuyerAccount(gina);
    expect(account.addresses).toEqual([
      expect.objectContaining({ label: 'Casa de mamá', addressLine1: 'Av. Madero 120' }),
    ]);
    expect(account.phone).toBe('+14155550100');
    expect((await crmCustomer(shop, gina.email))?.phone).toBe('+14155550100');
    // Un numero troppo corto con il «+» resta un errore.
    expect(await place(gina, { contactPhone: '+1 415' }).catch(rejection)).toMatchObject({
      contactPhone: 'invalid_phone',
    });
  });
});

describe('«Mis fechas especiales»', () => {
  it('aggiungi, cambia, togli; doppioni e limite; le date di un’altra persona no', async () => {
    const hugo = await buyer('Hugo Regreso');
    const irene = await buyer('Irene Regreso');
    const { id } = await addBuyerOccasion(hugo, {
      type: 'ANNIVERSARY',
      personName: '',
      month: '2',
      day: '29',
      year: '2010',
      remind: 'on',
      remindDaysBefore: '3',
    });
    expect(
      await addBuyerOccasion(hugo, { type: 'ANNIVERSARY', month: '2', day: '29' }).catch(rejection),
    ).toEqual({ _form: 'buyer_occasion_duplicate' });
    expect(
      await addBuyerOccasion(hugo, { type: 'BIRTHDAY', month: '4', day: '31' }).catch(rejection),
    ).toMatchObject({ day: 'invalid_date' });

    await updateBuyerOccasion(hugo, id, {
      type: 'ANNIVERSARY',
      personName: 'Papás',
      month: '2',
      day: '28',
      remindDaysBefore: '10',
    });
    expect(await listBuyerOccasions(hugo)).toEqual([
      expect.objectContaining({
        id,
        personName: 'Papás',
        day: 28,
        year: null,
        remind: false,
        remindDaysBefore: 10,
        shop: null,
      }),
    ]);
    // Un'altra persona non vede, non cambia e non toglie le date di Hugo.
    expect(await listBuyerOccasions(irene)).toEqual([]);
    await expect(
      updateBuyerOccasion(irene, id, { type: 'BIRTHDAY', month: '1', day: '1' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeBuyerOccasion(irene, id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await listBuyerOccasions(hugo)).toHaveLength(1);

    // Fino a 30 date.
    for (let index = 1; index < BUYER_OCCASION_LIMITS.perBuyer; index += 1) {
      await addBuyerOccasion(irene, {
        type: 'CUSTOM',
        label: `Fecha ${index}`,
        month: String((index % 12) + 1),
        day: '1',
      });
    }
    await addBuyerOccasion(irene, { type: 'BIRTHDAY', personName: 'Última', month: '3', day: '3' });
    expect(
      await addBuyerOccasion(irene, { type: 'BIRTHDAY', month: '3', day: '4' }).catch(rejection),
    ).toEqual({ _form: 'buyer_occasion_limit' });
    // «Recordármela» dall'ordine con la lista piena: l'ordine parte, la data no.
    const placed = await place(irene, {
      occasionType: 'BIRTHDAY',
      occasionPerson: 'Tía',
      occasionMonth: '7',
      occasionDay: '7',
      occasionRemind: 'on',
    });
    expect(placed.orderId).toBeTruthy();
    expect(await listBuyerOccasions(irene)).toHaveLength(BUYER_OCCASION_LIMITS.perBuyer);

    await removeBuyerOccasion(hugo, id);
    expect(await listBuyerOccasions(hugo)).toEqual([]);
    await expect(removeBuyerOccasion(hugo, id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('promemoria di Gardelia', () => {
  function failingFor(address: string): Mailer & { sent: EmailMessage[] } {
    const sent: EmailMessage[] = [];
    return {
      kind: 'memory',
      sent,
      async send(message) {
        if (message.to === address) throw new Error('smtp giù');
        sent.push(message);
      },
    } as Mailer & { sent: EmailMessage[] };
  }

  it('una volta per data; i tentativi; il «no» con un clic', async () => {
    const julia = await buyer('Julia Regreso');
    const karla = await buyer('Karla Regreso');
    const soon = addDays(TODAY, 3);
    // Dall'ordine: con la fioreria (ordini online accesi), preavviso 7.
    await place(julia, {
      occasionType: 'BIRTHDAY',
      occasionPerson: 'Mamá',
      occasionMonth: String(soon.month),
      occasionDay: String(soon.day),
      occasionRemind: 'on',
    });
    // A mano, senza fioreria e con un preavviso che non è ancora arrivato.
    const later = addDays(TODAY, 20);
    await addBuyerOccasion(karla, {
      type: 'ANNIVERSARY',
      month: String(later.month),
      day: String(later.day),
      remind: 'on',
      remindDaysBefore: '7',
    });
    const sameDay = await addBuyerOccasion(karla, {
      type: 'CUSTOM',
      label: 'Graduación',
      personName: 'Leo',
      month: String(TODAY.month),
      day: String(TODAY.day),
      remind: 'on',
      remindDaysBefore: '0',
    });

    // Primo giro: l'email di Karla non parte (proverà domani), quella di Julia sì.
    const first = failingFor(karla.email);
    await runBuyerReminders({ mailer: first, appUrl: APP, secret: SECRET });
    const toJulia = first.sent.filter((message) => message.to === julia.email);
    expect(toJulia).toHaveLength(1);
    expect(toJulia[0]).toMatchObject({
      subject: 'Se acerca el cumpleaños de Mamá: faltan 3 días',
      headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    });
    expect(toJulia[0]!.text).toContain(`Pedir en Florería Regreso: ${APP}/f/${shop.tenant.slug}`);
    expect(toJulia[0]!.text).toContain(`${APP}/cuenta/fechas`);

    const failedFirst = await withSystemContext(db, { reason: 'test: promemoria' }, (tx) =>
      tx.buyerOccasionReminder.findMany({ where: { occasionId: sameDay.id } }),
    );
    expect(failedFirst.map((row) => [row.status, row.attempts, row.lastError])).toEqual([
      ['FAILED', 1, 'send_failed'],
    ]);

    // Secondo giro: niente di nuovo per Julia; Karla riprova (secondo tentativo) e arriva.
    const second = new MemoryMailer();
    await runBuyerReminders({ mailer: second, appUrl: APP, secret: SECRET });
    expect(mine(second).map((message) => [message.to, message.subject])).toEqual([
      [karla.email, 'Hoy es «Graduación» de Leo'],
    ]);
    // Il giorno dopo: niente (la data di Karla è passata, quella di Julia è già avvisata, quella
    // fra 20 giorni non è ancora nel preavviso).
    const third = new MemoryMailer();
    await runBuyerReminders({
      mailer: third,
      appUrl: APP,
      secret: SECRET,
      now: new Date(Date.now() + DAY_MS),
    });
    expect(mine(third)).toEqual([]);
    const reminders = await withSystemContext(db, { reason: 'test: promemoria' }, (tx) =>
      tx.buyerOccasionReminder.findMany({ where: { occasionId: sameDay.id } }),
    );
    expect(reminders.map((row) => [row.status, row.attempts, row.lastError])).toEqual([
      ['SENT', 2, null],
    ]);

    // Il «no» con un clic: il link della persona e della data, solo quello.
    const token = createBuyerReminderOffToken(SECRET, {
      userId: julia.userId,
      occasionId: (await listBuyerOccasions(julia))[0]!.id,
    });
    expect(toJulia[0]!.text).toContain(`${APP}/recordatorios/${token}`);
    expect(await describeBuyerReminderOff(SECRET, token)).toMatchObject({
      remind: true,
      occasion: { type: 'BIRTHDAY', personName: 'Mamá' },
    });
    expect(await describeBuyerReminderOff('altro-segreto-abbastanza-lungo-0123456789', token)).toBe(
      null,
    );
    expect(await turnOffBuyerReminder(SECRET, token)).toMatchObject({ remind: false });
    expect(await turnOffBuyerReminder(SECRET, token)).toMatchObject({ remind: false });
    expect((await listBuyerOccasions(julia))[0]).toMatchObject({ remind: false });
    // Un link per un'altra persona con la data di Julia non vale.
    const forged = createBuyerReminderOffToken(SECRET, {
      userId: karla.userId,
      occasionId: (await listBuyerOccasions(julia))[0]!.id,
    });
    expect(await describeBuyerReminderOff(SECRET, forged)).toBe(null);
  });

  it('un’email non verificata non riceve promemoria', async () => {
    const leo = await buyer('Leo Regreso');
    await withSystemContext(db, { reason: 'test: email non verificata' }, (tx) =>
      tx.user.update({ where: { id: leo.userId }, data: { emailVerified: false } }),
    );
    await addBuyerOccasion(leo, {
      type: 'BIRTHDAY',
      personName: 'Ana',
      month: String(TODAY.month),
      day: String(TODAY.day),
      remind: 'on',
      remindDaysBefore: '0',
    });
    const box = new MemoryMailer();
    await runBuyerReminders({ mailer: box, appUrl: APP, secret: SECRET });
    expect(box.sent.filter((message) => message.to === leo.email)).toEqual([]);
  });
});

describe('la stessa email, senza badare alle maiuscole e solo quella', () => {
  it('un’email con «_» non trova il cliente che le somiglia (ordine, consenso e «Ya no quiero»)', async () => {
    const tag = Math.random().toString(36).slice(2, 10);
    // María del banco, con il consenso della fioreria: «mar1a-…».
    const maria = await createCustomer(shop.owner, {
      type: 'PERSON',
      displayName: 'María del mostrador',
      legalName: null,
      taxId: null,
      email: `mar1a-${tag}@example.com`,
      phone: null,
      notes: null,
      preferences: null,
      restrictions: null,
      tags: [],
      acquisitionChannel: null,
      marketingConsent: true,
    });
    // Chi compra con «mar_a-…»: in un ILIKE «_» vale qualunque carattere.
    const user = await createTestUser(db, {
      name: 'Mar Comodín',
      email: `mar_a-${tag}@example.com`,
    });
    buyers.push(user.email);
    const lookalike: BuyerContext = { userId: user.id, country: 'MX' };
    const placed = await place(lookalike, { marketingConsent: 'on' });
    const exact = await withTenantContext(db, shop.owner, (tx) =>
      tx.customer.findMany({
        where: { tenantId: shop.owner.tenantId, email: user.email },
        select: { id: true, marketingConsent: true },
      }),
    );
    // Un cliente nuovo, suo: l'ordine non va a María.
    expect(exact).toHaveLength(1);
    expect(exact[0]!.id).not.toBe(maria.id);
    const order = await withTenantContext(db, shop.owner, (tx) =>
      tx.order.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, id: placed.orderId },
        select: { customerId: true },
      }),
    );
    expect(order.customerId).toBe(exact[0]!.id);

    // «Ya no quiero» spegne il suo consenso, non quello di María.
    expect(await stopBuyerShopPromotions(lookalike, shop.tenant.slug)).toBe(true);
    const after = await withTenantContext(db, shop.owner, (tx) =>
      tx.customer.findMany({
        where: { tenantId: shop.owner.tenantId, id: { in: [maria.id, exact[0]!.id] } },
        select: { id: true, marketingConsent: true, marketingConsentSource: true },
      }),
    );
    expect(after.find((row) => row.id === maria.id)).toMatchObject({
      marketingConsent: true,
      marketingConsentSource: 'SHOP',
    });
    expect(after.find((row) => row.id === exact[0]!.id)).toMatchObject({
      marketingConsent: false,
    });
    expect(await auditOf(maria.id, 'customer.unsubscribed')).toHaveLength(0);
  });
});

describe('«Promociones de tus florerías»', () => {
  it('le fiorerie con il consenso; «Ya no quiero» lo spegne solo lì, con il registro', async () => {
    const mara = await buyer('Mara Regreso');
    await place(mara, { marketingConsent: 'on' });
    // Nell'altra fioreria un cliente con la stessa email e il consenso della fioreria.
    const elsewhere = await createCustomer(other.owner, {
      type: 'PERSON',
      displayName: 'Mara en otra',
      legalName: null,
      taxId: null,
      email: mara.email,
      phone: null,
      notes: null,
      preferences: null,
      restrictions: null,
      tags: [],
      acquisitionChannel: null,
      marketingConsent: true,
    });
    const shops = await listBuyerShopPromotions(mara);
    expect(shops.map((row) => row.shopSlug).sort()).toEqual(
      [shop.tenant.slug, other.tenant.slug].sort(),
    );
    expect(shops.find((row) => row.shopSlug === shop.tenant.slug)).toMatchObject({
      shopName: 'Florería Regreso',
    });
    // Un'altra persona non vede le fiorerie di Mara.
    const nobody = await buyer('Nadie Regreso');
    expect(await listBuyerShopPromotions(nobody)).toEqual([]);
    expect(await stopBuyerShopPromotions(nobody, shop.tenant.slug)).toBe(false);

    expect(await stopBuyerShopPromotions(mara, shop.tenant.slug)).toBe(true);
    const customer = await crmCustomer(shop, mara.email);
    expect(customer).toMatchObject({
      marketingConsent: false,
      marketingConsentAt: null,
      marketingConsentSource: null,
    });
    const [audit] = await auditOf(customer!.id, 'customer.unsubscribed');
    expect(audit).toMatchObject({ actorUserId: mara.userId, metadata: { via: 'buyer_account' } });
    // L'altra fioreria non cambia; un secondo clic non fa niente.
    expect(await crmCustomer(other, mara.email)).toMatchObject({
      id: elsewhere.id,
      marketingConsent: true,
    });
    expect(await stopBuyerShopPromotions(mara, shop.tenant.slug)).toBe(false);
    expect((await listBuyerShopPromotions(mara)).map((row) => row.shopSlug)).toEqual([
      other.tenant.slug,
    ]);

    // «Descargar mis datos» con le fiorerie e le date.
    await addBuyerOccasion(mara, { type: 'BIRTHDAY', personName: 'Hermana', month: '9', day: '9' });
    const data = await exportBuyerData(mara);
    expect(data.shopPromotions).toEqual([
      expect.objectContaining({ shop: 'Florería Regreso Ajena' }),
    ]);
    expect(data.specialDates).toEqual([
      expect.objectContaining({
        type: 'BIRTHDAY',
        personName: 'Hermana',
        month: 9,
        day: 9,
        remind: false,
        shop: null,
        reminders: [],
      }),
    ]);
  });
});
