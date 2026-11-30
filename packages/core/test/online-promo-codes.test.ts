import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  PROMO_CODE_ALPHABET,
  addDays,
  dayOfWeek,
  formatPromoCode,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptOnlineOrder,
  addCustomerOccasion,
  addDeliveryWindow,
  askOrderChange,
  cancelMarketplaceOrder,
  cancelOrder,
  confirmBuyerOrderChange,
  createCatalogItem,
  createCustomer,
  getBuyerOrder,
  getOrder,
  listCalendarOccasions,
  listCustomerPromoDiscounts,
  listPromoDiscounts,
  placeMarketplaceOrder,
  previewCheckoutPromoCode,
  redeemPromoDiscount,
  removeCustomerOccasion,
  removeOrderPromoCode,
  setOnlineStorePublished,
  updateDeliverySettings,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateOrderDiscount,
  updateOrderLineQuantity,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * M8-1 «Clienti che tornano» (ADR-094): il codice personale di una promo usato nel negozio online.
 * Vale solo per il conto con l'email del cliente a cui è arrivato; scaduto, usato al banco o in un
 * altro ordine si dice; lo sconto lo calcola il server; il codice si lega all'ordine e il suo stato si
 * deduce dall'ordine (da accettare = nell'ordine, accettato = usato, annullato = di nuovo libero,
 * anche quando annulla chi compra); i ricalcoli con i prodotti cambiati, «Togli il codice», la
 * ricorrenza eliminata e l'isolamento fra fiorerie.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const SECRET = 'segreto-di-prova-per-i-link-pubblici-0123456789';
const TODAY = todayInTimeZone(TZ);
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

/** Il primo giorno ordinabile (anticipo 1) che non è domenica, più `extra` giorni aperti. */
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

/** Due ramos da $690 a domicilio ($80 di consegna): $1,380 di prodotti. */
function orderForm(item: CatalogItemDto, overrides: Record<string, unknown> = {}) {
  return {
    [`qty.${item.id}`]: '2',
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

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

function randomCode(): string {
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    code += PROMO_CODE_ALPHABET[Math.floor(Math.random() * PROMO_CODE_ALPHABET.length)];
  }
  return code;
}

function dbDate(date: CalendarDate): Date {
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

interface SentCode {
  readonly id: string;
  readonly code: string;
  readonly customerId: string;
  readonly occasionId: string;
}

/** Il cliente del CRM con quell'email, uno per fioreria (lo stesso che l'ordine troverà). */
const customers = new Map<string, string>();

async function customerFor(target: TestShop, email: string): Promise<string> {
  const key = `${target.tenant.tenantId}:${email}`;
  const known = customers.get(key);
  if (known) return known;
  const created = await createCustomer(target.owner, {
    type: 'PERSON',
    displayName: 'Cliente de la promo',
    legalName: null,
    taxId: null,
    email,
    phone: null,
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: true,
  });
  customers.set(key, created.id);
  return created.id;
}

/**
 * Una promo partita (come dal lavoro di ogni giorno) per il cliente con quell'email: una ricorrenza
 * sua e il codice, valido fino al giorno della data.
 */
async function sentCode(
  target: TestShop,
  email: string,
  options: {
    readonly kind?: 'PERCENT' | 'AMOUNT';
    readonly value?: number;
    readonly validUntil?: CalendarDate;
    readonly redeemed?: boolean;
    readonly status?: 'SENT' | 'FAILED';
    readonly currency?: string;
  } = {},
): Promise<SentCode> {
  const customerId = await customerFor(target, email);
  const validUntil = options.validUntil ?? addDays(TODAY, 10);
  const occasion = await addCustomerOccasion(target.owner, customerId, {
    type: 'CUSTOM',
    label: `Promo ${randomCode()}`,
    month: String(validUntil.month),
    day: String(validUntil.day),
  });
  const code = randomCode();
  const status = options.status ?? 'SENT';
  const row = await withTenantContext(db, target.owner, (tx) =>
    tx.occasionPromoEmail.create({
      data: {
        tenantId: target.owner.tenantId,
        occasionId: occasion.id,
        customerId,
        occurrenceDate: dbDate(validUntil),
        status,
        sentAt: status === 'SENT' ? new Date() : null,
        discountKind: options.kind ?? 'PERCENT',
        discountValue: options.value ?? 15,
        currency: options.currency ?? 'MXN',
        code,
        ...(options.redeemed ? { redeemedAt: new Date(), redeemedById: target.owner.userId } : {}),
      },
      select: { id: true },
    }),
  );
  return { id: row.id, code, customerId, occasionId: occasion.id };
}

async function place(
  who: BuyerContext,
  promoCode: string | null,
  overrides: Record<string, unknown> = {},
  target: TestShop = shop,
  item: CatalogItemDto = bouquet,
): Promise<string> {
  const placed = await placeMarketplaceOrder(
    who,
    target.tenant.slug,
    orderForm(item, { ...(promoCode ? { promoCode } : {}), ...overrides }),
    { fromSearch: false },
    deps,
  );
  return placed.orderId;
}

async function statusOf(code: SentCode) {
  const { items } = await listPromoDiscounts(shop.owner, { q: code.code });
  expect(items).toHaveLength(1);
  return items[0]!;
}

/** La riga della promo nel Calendario delle date, per la data del codice. */
async function calendarPromoOf(code: SentCode) {
  const events = await listCalendarOccasions(shop.owner, { from: TODAY, to: addDays(TODAY, 30) });
  return events.find((event) => event.occasionId === code.occasionId)?.promo ?? null;
}

async function auditOf(entityId: string, action: string) {
  return withSystemContext(db, { reason: 'test: registro dei codici' }, (tx) =>
    tx.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } }),
  );
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

function rejection(error: unknown) {
  return error instanceof ValidationError ? error.fieldErrors : error;
}

beforeAll(async () => {
  shop = await createTestShop('Florería Códigos');
  other = await createTestShop('Florería Códigos Ajena');
  await openShop(shop, 'Florería Códigos');
  await openShop(other, 'Florería Códigos Ajena');
  const bouquetInput = {
    type: 'BOUQUET',
    saleUnit: 'PIECE',
    canonicalFlowerId: null,
    variety: null,
    isOnline: true,
  };
  bouquet = await createCatalogItem(
    shop.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Primavera', priceMinor: 69000, costMinor: 30000 }),
  );
  foreignBouquet = await createCatalogItem(
    other.owner,
    itemInput({ ...bouquetInput, name: 'Ramo Ajeno', priceMinor: 50000, costMinor: 20000 }),
  );
  await setOnlineStorePublished(shop.owner, true);
  await setOnlineStorePublished(other.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('«Aplicar» e invio con il codice', () => {
  it('vale solo per il conto con l’email del cliente; lo sconto lo calcola il server', async () => {
    const ana = await buyer('Ana Código');
    const beto = await buyer('Beto Código');
    const code = await sentCode(shop, ana.email, { kind: 'PERCENT', value: 15 });
    const typed = `${code.code.slice(0, 3).toLowerCase()} ${code.code.slice(3).toLowerCase()}`;

    expect(await previewCheckoutPromoCode(ana, shop.tenant.slug, typed)).toEqual({
      code: formatPromoCode(code.code),
      discount: { kind: 'PERCENT', value: 15 },
    });
    // Il codice di un'altra persona, uno che non esiste e uno storto rispondono uguale.
    for (const [who, raw] of [
      [beto, code.code],
      [ana, randomCode()],
      [ana, 'ABC'],
    ] as const) {
      const failure = await previewCheckoutPromoCode(who, shop.tenant.slug, raw).catch(rejection);
      expect(failure).toEqual({ promoCode: 'checkout_promo_invalid' });
    }
    // Il codice della stessa persona in un'altra fioreria non vale qui.
    const foreign = await sentCode(other, ana.email);
    expect(
      await previewCheckoutPromoCode(ana, shop.tenant.slug, foreign.code).catch(rejection),
    ).toEqual({ promoCode: 'checkout_promo_invalid' });
    // L'invio con il codice di un altro non parte.
    expect(await place(beto, code.code).catch(rejection)).toEqual({
      promoCode: 'checkout_promo_invalid',
    });

    mailer.sent.splice(0);
    // Uno sconto scritto nel modulo non conta: lo calcola il server sui prodotti.
    const orderId = await place(ana, typed, { discountMinor: '99999', discount: '999' });
    const order = await getOrder(shop.owner, orderId);
    expect(order).toMatchObject({
      subtotalMinor: 138000,
      discountMinor: 20700,
      deliveryFeeMinor: 8000,
      totalMinor: 125300,
      promo: { code: formatPromoCode(code.code), discount: { kind: 'PERCENT', value: 15 } },
    });
    // Chi compra lo vede nella sua pagina e nell'email; il registro lo dice senza il codice.
    const detail = await getBuyerOrder(ana, orderId, { secret: SECRET });
    expect(detail.order.promo).toEqual({
      code: formatPromoCode(code.code),
      discount: { kind: 'PERCENT', value: 15 },
    });
    const received = mailer.sent.find((message) => message.to === ana.email);
    expect(received?.text).toContain(`con el código ${formatPromoCode(code.code)}`);
    const [placedAudit] = await auditOf(orderId, 'order.placed_online');
    expect(placedAudit?.metadata).toMatchObject({ promoCode: true });
    expect(JSON.stringify(placedAudit?.metadata)).not.toContain(code.code);

    // In «Sconti» è nell'ordine, da accettare.
    expect(await statusOf(code)).toMatchObject({
      status: 'IN_ORDER',
      order: { id: orderId, numberLabel: order.numberLabel, pending: true },
    });
    const counts = (await listPromoDiscounts(shop.owner, {})).counts;
    expect(counts.IN_ORDER).toBeGreaterThanOrEqual(1);
    expect((await listPromoDiscounts(shop.owner, { status: 'IN_ORDER' })).items).toContainEqual(
      expect.objectContaining({ id: code.id }),
    );
    // Lo stesso nella scheda del cliente.
    expect(await listCustomerPromoDiscounts(shop.owner, code.customerId)).toContainEqual(
      expect.objectContaining({ id: code.id, status: 'IN_ORDER' }),
    );
    // Un secondo ordine con lo stesso codice no.
    expect(await place(ana, code.code).catch(rejection)).toEqual({
      promoCode: 'checkout_promo_in_order',
    });
  });

  it('scaduto, usato al banco, mai arrivato o di un’altra valuta', async () => {
    const carla = await buyer('Carla Código');
    const expired = await sentCode(shop, carla.email, {
      validUntil: addDays(TODAY, -1),
    });
    const redeemed = await sentCode(shop, carla.email, { redeemed: true });
    const failed = await sentCode(shop, carla.email, { status: 'FAILED' });
    const dollars = await sentCode(shop, carla.email, { currency: 'USD' });
    const preview = (code: SentCode) =>
      previewCheckoutPromoCode(carla, shop.tenant.slug, code.code).catch(rejection);
    expect(await preview(expired)).toEqual({ promoCode: 'checkout_promo_expired' });
    expect(await preview(redeemed)).toEqual({ promoCode: 'checkout_promo_used' });
    expect(await preview(failed)).toEqual({ promoCode: 'checkout_promo_invalid' });
    expect(await preview(dollars)).toEqual({ promoCode: 'checkout_promo_invalid' });
    // Valido fino al giorno della data compreso.
    const lastDay = await sentCode(shop, carla.email, { validUntil: TODAY });
    expect(await preview(lastDay)).toMatchObject({ code: formatPromoCode(lastDay.code) });
    // L'invio ricontrolla: lo stesso motivo accanto al campo.
    expect(await place(carla, expired.code).catch(rejection)).toEqual({
      promoCode: 'checkout_promo_expired',
    });
    // Negozio senza ordini online: «Aplicar» non serve.
    await updateOnlineOrderSettings(other.owner, { ordersEnabled: '', minLeadDays: '1' });
    try {
      await expect(
        previewCheckoutPromoCode(carla, other.tenant.slug, lastDay.code),
      ).rejects.toMatchObject({ reason: 'checkout_closed' });
    } finally {
      await updateOnlineOrderSettings(other.owner, { ordersEnabled: 'on', minLeadDays: '1' });
    }
  });

  it('due invii insieme con lo stesso codice: ne passa uno solo', async () => {
    const dario = await buyer('Dario Código');
    const code = await sentCode(shop, dario.email, { kind: 'AMOUNT', value: 10000 });
    const results = await Promise.allSettled([
      place(dario, code.code, { submitKey: crypto.randomUUID() }),
      place(dario, code.code, { submitKey: crypto.randomUUID() }),
    ]);
    const passed = results.filter((result) => result.status === 'fulfilled');
    const failed = results.filter((result) => result.status === 'rejected');
    expect(passed).toHaveLength(1);
    expect(failed.map((result) => rejection(result.reason))).toEqual([
      { promoCode: 'checkout_promo_in_order' },
    ]);
    const live = await withTenantContext(db, shop.owner, (tx) =>
      tx.order.count({
        where: {
          tenantId: shop.owner.tenantId,
          promoEmailId: code.id,
          status: { not: 'CANCELLED' },
        },
      }),
    );
    expect(live).toBe(1);
  });
});

describe('lo stato del codice segue l’ordine', () => {
  it('annullato è di nuovo libero, da chi compra e dalla fioreria; l’ordine tiene la fotografia', async () => {
    const elena = await buyer('Elena Código');
    const code = await sentCode(shop, elena.email, { kind: 'AMOUNT', value: 10000 });
    const first = await place(elena, code.code);
    expect((await getOrder(shop.owner, first)).discountMinor).toBe(10000);

    await cancelMarketplaceOrder(elena, first, deps);
    expect(await statusOf(code)).toMatchObject({ status: 'VALID', order: null });
    // L'ordine annullato tiene il codice che aveva (si legge com'era).
    expect((await getOrder(shop.owner, first)).promo).toMatchObject({
      code: formatPromoCode(code.code),
    });

    const second = await place(elena, code.code);
    expect(await statusOf(code)).toMatchObject({ status: 'IN_ORDER', order: { id: second } });
    await cancelOrder(shop.owner, second, { reason: 'No tenemos girasoles' }, deps);
    expect(await statusOf(code)).toMatchObject({ status: 'VALID', order: null });
    expect(await previewCheckoutPromoCode(elena, shop.tenant.slug, code.code)).toMatchObject({
      code: formatPromoCode(code.code),
    });
  });

  it('accettato è usato: al banco non si segna, online non si riusa', async () => {
    const fede = await buyer('Fede Código');
    const code = await sentCode(shop, fede.email, { kind: 'PERCENT', value: 10 });
    const orderId = await place(fede, code.code);
    // Nell'ordine da accettare: «Segna come usato» al banco no.
    await expect(redeemPromoDiscount(shop.owner, code.id, {})).rejects.toMatchObject({
      reason: 'promo_in_order',
    });
    // Il Calendario delle date lo dice come «Sconti»: nell'ordine, poi usato.
    const number = (await getOrder(shop.owner, orderId)).numberLabel;
    expect(await calendarPromoOf(code)).toMatchObject({
      status: 'SENT',
      redeemedAt: null,
      order: { numberLabel: number, pending: true },
    });
    await acceptOnlineOrder(shop.owner, orderId, deps);
    expect(await statusOf(code)).toMatchObject({
      status: 'USED',
      order: { id: orderId, pending: false },
    });
    expect(await calendarPromoOf(code)).toMatchObject({
      order: { numberLabel: number, pending: false },
    });
    expect((await listPromoDiscounts(shop.owner, { status: 'USED' })).items).toContainEqual(
      expect.objectContaining({ id: code.id }),
    );
    expect((await listPromoDiscounts(shop.owner, { status: 'VALID' })).items).not.toContainEqual(
      expect.objectContaining({ id: code.id }),
    );
    await expect(redeemPromoDiscount(shop.owner, code.id, {})).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(
      await previewCheckoutPromoCode(fede, shop.tenant.slug, code.code).catch(rejection),
    ).toEqual({ promoCode: 'checkout_promo_used' });
  });

  it('usato al banco prima: online non vale; e «Segna come usato» blocca il codice', async () => {
    const gina = await buyer('Gina Código');
    const code = await sentCode(shop, gina.email);
    await redeemPromoDiscount(shop.manager, code.id, { note: 'Al mostrador' });
    expect(await place(gina, code.code).catch(rejection)).toEqual({
      promoCode: 'checkout_promo_used',
    });
  });
});

describe('ricalcoli, cambi e «Togli il codice»', () => {
  it('una percentuale segue i prodotti; la conferma dei cambi di chi compra lo usa', async () => {
    const hugo = await buyer('Hugo Código');
    const code = await sentCode(shop, hugo.email, { kind: 'PERCENT', value: 10 });
    const orderId = await place(hugo, code.code);
    expect((await getOrder(shop.owner, orderId)).discountMinor).toBe(13800);

    const order = await getOrder(shop.owner, orderId);
    await updateOrderLineQuantity(shop.owner, orderId, order.lines[0]!.id, '3');
    expect(await getOrder(shop.owner, orderId)).toMatchObject({
      subtotalMinor: 207000,
      discountMinor: 20700,
      totalMinor: 194300,
      change: { hasChanges: true },
    });
    // Lo sconto a mano non vale finché c'è il codice.
    await expect(
      updateOrderDiscount(shop.owner, orderId, { discount: '50' }),
    ).rejects.toMatchObject({ reason: 'order_has_promo_code' });

    await askOrderChange(shop.owner, orderId, {}, deps);
    await confirmBuyerOrderChange(hugo, orderId, { round: '1' }, deps);
    expect((await getOrder(shop.owner, orderId)).status).toBe('CONFIRMED');
    expect(await statusOf(code)).toMatchObject({ status: 'USED', order: { pending: false } });
  });

  it('«Togli il codice»: lo sconto va a 0, il codice torna libero, chi compra lo conferma', async () => {
    const irene = await buyer('Irene Código');
    const code = await sentCode(shop, irene.email, { kind: 'PERCENT', value: 20 });
    const orderId = await place(irene, code.code);
    expect((await getOrder(shop.owner, orderId)).discountMinor).toBe(27600);

    await removeOrderPromoCode(shop.owner, orderId);
    expect(await getOrder(shop.owner, orderId)).toMatchObject({
      promo: null,
      discountMinor: 0,
      totalMinor: 146000,
      change: { hasChanges: true },
    });
    expect(await statusOf(code)).toMatchObject({ status: 'VALID', order: null });
    // Senza codice si torna allo sconto a mano; un secondo «Togli» non cambia niente.
    await removeOrderPromoCode(shop.owner, orderId);
    await updateOrderDiscount(shop.owner, orderId, { discount: '50' });
    expect((await getOrder(shop.owner, orderId)).discountMinor).toBe(5000);
    // «Accetta» vuole la conferma di chi compra (il totale è cambiato).
    await expect(acceptOnlineOrder(shop.owner, orderId, deps)).rejects.toMatchObject({
      reason: 'order_change_needs_confirmation',
    });
    const [removed] = await auditOf(orderId, 'order.promo_code_removed');
    expect(removed?.metadata).toMatchObject({
      changes: { discountMinor: { from: 27600, to: 0 } },
    });
    expect(JSON.stringify(removed?.metadata)).not.toContain(code.code);
  });

  it('eliminare la data del cliente stacca il codice: l’ordine tiene codice e sconto', async () => {
    const julia = await buyer('Julia Código');
    const code = await sentCode(shop, julia.email, { kind: 'PERCENT', value: 15 });
    const orderId = await place(julia, code.code);
    await removeCustomerOccasion(shop.owner, code.customerId, code.occasionId);

    const order = await getOrder(shop.owner, orderId);
    expect(order).toMatchObject({
      discountMinor: 20700,
      promo: { code: formatPromoCode(code.code), discount: { kind: 'PERCENT', value: 15 } },
    });
    const row = await withTenantContext(db, shop.owner, async (tx) => ({
      order: await tx.order.findFirstOrThrow({
        where: { tenantId: shop.owner.tenantId, id: orderId },
        select: { promoEmailId: true },
      }),
      promo: await tx.occasionPromoEmail.findFirst({ where: { id: code.id } }),
    }));
    expect(row).toEqual({ order: { promoEmailId: null }, promo: null });
    // Il ricalcolo usa la fotografia dell'ordine.
    await updateOrderLineQuantity(shop.owner, orderId, order.lines[0]!.id, '1');
    expect((await getOrder(shop.owner, orderId)).discountMinor).toBe(10350);
  });
});

describe('isolamento fra fiorerie', () => {
  it('il codice di una fioreria non vale nell’altra; ID dell’altra = 404 con l’evento', async () => {
    const karla = await buyer('Karla Código');
    const code = await sentCode(shop, karla.email);
    expect(await place(karla, code.code, {}, other, foreignBouquet).catch(rejection)).toEqual({
      promoCode: 'checkout_promo_invalid',
    });

    const orderId = await place(karla, code.code);
    await expect(removeOrderPromoCode(other.owner, orderId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await crossTenantEvents(orderId)).not.toHaveLength(0);
    await expect(redeemPromoDiscount(other.owner, code.id, {})).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await crossTenantEvents(code.id)).not.toHaveLength(0);
    expect((await listPromoDiscounts(other.owner, { q: code.code })).total).toBe(0);
    // Niente è cambiato nella fioreria del codice.
    expect((await getOrder(shop.owner, orderId)).promo).toMatchObject({
      code: formatPromoCode(code.code),
    });
  });
});
