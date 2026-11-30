import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { disconnectDb, getDb, withSystemContext, type TransactionClient } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  compareDates,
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
  acceptBuyerServiceQuote,
  acceptBuyerSubscriptionChange,
  addCustomLineToQuote,
  addDeliveryWindow,
  cancelBuyerDeliverySubscription,
  changeQuoteStatus,
  createCatalogItem,
  createCustomer,
  createDeliverySubscription,
  createQuote,
  declineBuyerSubscriptionChange,
  endDeliverySubscription,
  exportBuyerData,
  exportTenantData,
  getBuyerServiceRequest,
  getCustomerTimeline,
  getDeliverySubscription,
  getDeliverySubscriptionChangeForm,
  getSubscriptionReport,
  listBuyerDeliverySubscriptions,
  proposeDeliverySubscriptionChange,
  quoteFromServiceRequest,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  submitServiceRequest,
  updateDeliverySettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M7-2 «Fiori ogni settimana», i numeri (ADR-095):
 *  - Report → «Abbonamenti»: adesso (attivi, in pausa, che finiscono), nel periodo (nuovi, finiti per
 *    motivo, cambi), le consegne per esito, le vendite, la stima dei prossimi 30 giorni;
 *  - «Mi cuenta → Flores cada semana» di chi compra (gli aperti prima, il cambio da guardare);
 *  - la cronologia del cliente; le esportazioni della fioreria e «Descargar mis datos»;
 *  - un'altra fioreria non conta e non vede; lo staff non legge i Report.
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
  placeId: 'ChIJ_numeros_semanal',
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
const SHOP_MESSAGE = 'Cambiamos el proveedor de rosas';
const DECLINE_REASON = 'Prefiero el ramo de antes';

let shop: TestShop;
let other: TestShop;
let weeklyService = '';

const today = () => todayInTimeZone(TZ);
const openFrom = (from: CalendarDate) => (dayOfWeek(from) === 0 ? addDays(from, 1) : from);
const iso = toIsoDate;
const drain = () => mailer.sent.splice(0);
const dbDate = (date: CalendarDate) => new Date(`${iso(date)}T00:00:00Z`);
const system = <T>(fn: (tx: TransactionClient) => Promise<T>) =>
  withSystemContext(db, { reason: 'test: subscription numbers' }, fn);

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

function plan(start: CalendarDate) {
  return {
    weekday: String(dayOfWeek(start)),
    window: '09:00-12:00',
    startDate: iso(start),
    duration: 'THREE_MONTHS',
    mode: 'PICKUP',
    deliveryFee: '',
  };
}

/** Un abbonamento del banco (ritiro, 1 × $500), avvisato a voce. */
async function counterSubscription(name: string, start: CalendarDate, target: TestShop = shop) {
  const customer = await createCustomer(target.owner, { ...CUSTOMER, displayName: name });
  const quote = await createQuote(target.owner, { customerId: customer.id });
  await addCustomLineToQuote(target.owner, quote.id, {
    description: 'Ramo de recepción',
    quantity: '1',
    unitPrice: '500',
  });
  await saveQuoteWeeklyPlan(target.owner, quote.id, plan(start));
  await changeQuoteStatus(target.owner, quote.id, 'SENT');
  await changeQuoteStatus(target.owner, quote.id, 'ACCEPTED');
  const created = await createDeliverySubscription(
    target.owner,
    quote.id,
    { customerNotified: 'on' },
    deps,
  );
  return { id: created.id, customerId: customer.id };
}

/** Un abbonamento di chi compra dalla vetrina (ritiro, 1 × $650). */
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

/** Il modulo del cambio con il prezzo della prima voce cambiato. */
async function priceChange(
  subscriptionId: string,
  price: string,
  extra: Record<string, string> = {},
) {
  const form = await getDeliverySubscriptionChangeForm(shop.owner, subscriptionId);
  const values: Record<string, string> = {
    mode: form.terms.mode,
    window: form.windows[0]?.value ?? '',
    discount: '0',
    deliveryFee: '0',
    ...extra,
  };
  form.terms.lines.forEach((line, index) => {
    values[`qty.${line.ref}`] = String(line.quantity);
    values[`price.${line.ref}`] = index === 0 ? price : String(line.unitPriceMinor / 100);
  });
  return values;
}

/** Le consegne di un giorno della settimana da `from` all'ultimo del mese di `from`. */
function weeklyLeftInMonth(from: CalendarDate): number {
  let count = 0;
  for (let day = from; day.month === from.month; day = addDays(day, 7)) count += 1;
  return count;
}

beforeAll(async () => {
  shop = await createTestShop('Florería Números');
  other = await createTestShop('Florería Números Ajena');
  for (const target of [shop, other]) {
    await updateTenantProfile(target.owner, {
      displayName: target === shop ? 'Florería Números' : 'Florería Números Ajena',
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

describe('Report → «Abbonamenti», «Mi cuenta», la cronologia e le esportazioni', () => {
  it('conta adesso, nel periodo, per esito e i prossimi 30 giorni', async () => {
    const empty = await getSubscriptionReport(shop.owner);
    expect(empty).toMatchObject({
      now: { active: 0, paused: 0, endingSoon: 0 },
      started: 0,
      changes: { sent: 0, accepted: 0, declined: 0, applied: 0 },
      deliveries: { delivered: 0, cancelled: 0, paused: 0 },
      salesMinor: 0,
      forecast: { deliveries: 0, valueMinor: 0 },
    });
    const later = openFrom(addDays(today(), 10));

    // A (banco): una pausa in corso fino alla sua prima consegna, finisce fra 20 giorni, un cambio
    // applicato al banco ($520).
    const a = await counterSubscription('Notaría Números', later);
    await system((tx) =>
      tx.customerSubscriptionPause.create({
        data: {
          tenantId: shop.owner.tenantId,
          subscriptionId: a.id,
          startDate: dbDate(addDays(today(), -7)),
          resumeDate: dbDate(later),
          createdByKind: 'SHOP',
        },
      }),
    );
    await system((tx) =>
      tx.customerSubscription.update({
        where: { id: a.id },
        data: { endDate: dbDate(addDays(today(), 20)) },
      }),
    );
    await proposeDeliverySubscriptionChange(
      shop.owner,
      a.id,
      await priceChange(a.id, '520', { customerNotified: 'on' }),
    );

    // B (banco): terminato dalla fioreria.
    const b = await counterSubscription('Hotel Números', later);
    await endDeliverySubscription(shop.owner, b.id, { customerNotified: 'on' });

    // C (chi compra): un «no» e poi un sì ($700); un suo salto oggi.
    const who = await buyer('Paula Números');
    const c = await onlineSubscription(who, later);
    await proposeDeliverySubscriptionChange(
      shop.owner,
      c.subscriptionId,
      await priceChange(c.subscriptionId, '720', { message: SHOP_MESSAGE }),
      deps,
    );
    const first = (await getBuyerServiceRequest(who, c.requestId)).subscription!.change!;
    await declineBuyerSubscriptionChange(
      who,
      c.requestId,
      { changeId: first.id, reason: DECLINE_REASON },
      deps,
    );
    await proposeDeliverySubscriptionChange(
      shop.owner,
      c.subscriptionId,
      await priceChange(c.subscriptionId, '700'),
      deps,
    );
    const second = (await getBuyerServiceRequest(who, c.requestId)).subscription!.change!;
    await acceptBuyerSubscriptionChange(who, c.requestId, { changeId: second.id }, deps);
    await system((tx) =>
      tx.customerSubscriptionSkip.create({
        data: {
          tenantId: shop.owner.tenantId,
          subscriptionId: c.subscriptionId,
          date: dbDate(today()),
          reason: 'BUYER',
          createdById: who.userId,
        },
      }),
    );

    // D (banco): il suo ordine nasce subito; terminato, poi ritirato oggi (fixture del giorno).
    const d = await counterSubscription('Consultorio Números', openFrom(addDays(today(), 1)));
    await endDeliverySubscription(shop.owner, d.id, { customerNotified: 'on' });
    await system((tx) =>
      tx.order.updateMany({
        where: { subscriptionId: d.id },
        data: {
          status: 'PICKED_UP',
          subscriptionDate: dbDate(today()),
          scheduledDate: dbDate(today()),
        },
      }),
    );

    // E (banco): in pausa da oggi, una consegna ogni settimana da oggi (prima la pausa, poi il
    // calendario: il lavoro di ogni giorno degli altri file non crea l'ordine di oggi).
    const e = await counterSubscription('Despacho Números', later);
    await system(async (tx) => {
      await tx.customerSubscriptionPause.create({
        data: {
          tenantId: shop.owner.tenantId,
          subscriptionId: e.id,
          startDate: dbDate(today()),
          createdByKind: 'BUYER',
        },
      });
      await tx.customerSubscription.update({
        where: { id: e.id },
        data: { weekday: dayOfWeek(today()), startDate: dbDate(today()) },
      });
    });
    drain();

    const report = await getSubscriptionReport(shop.owner);
    expect(report.currency).toBe('MXN');
    expect(report.now).toEqual({ active: 3, paused: 2, endingSoon: 1 });
    expect(report.started).toBe(5);
    expect(report.ended).toEqual({ TERM: 0, BUYER: 0, SHOP: 2, ACCOUNT_DELETED: 0 });
    expect(report.changes).toEqual({ sent: 2, accepted: 1, declined: 1, applied: 1 });
    expect(report.deliveries).toEqual({
      delivered: 1,
      cancelled: 0,
      skipped: { BUYER: 1, SHOP: 0, CLOSED: 0 },
      paused: weeklyLeftInMonth(today()),
    });
    expect(report.salesMinor).toBe(50000);
    // I prossimi 30 giorni: A due consegne (finisce fra 20 giorni) e C tre, ai prezzi di oggi;
    // E è in pausa, B e D sono finiti.
    const horizon = addDays(today(), 29);
    const inHorizon = (start: CalendarDate, end: CalendarDate | null) => {
      let count = 0;
      for (let day = start; compareDates(day, horizon) <= 0; day = addDays(day, 7)) {
        if (end && compareDates(day, end) > 0) break;
        count += 1;
      }
      return count;
    };
    const aCount = inHorizon(later, addDays(today(), 20));
    const cCount = inHorizon(later, null);
    expect(report.forecast).toEqual({
      deliveries: aCount + cCount,
      valueMinor: aCount * 52000 + cCount * 70000,
    });

    // Un'altra fioreria non conta niente di questi; lo staff non legge i Report.
    expect((await getSubscriptionReport(other.owner)).now.active).toBe(0);
    await expect(getSubscriptionReport(shop.staff)).rejects.toBeInstanceOf(ForbiddenError);

    // La cronologia del cliente (non i salti).
    const timeline = await getCustomerTimeline(shop.owner, a.customerId);
    const events = timeline.events
      .filter((event) => event.kind === 'delivery_subscription')
      .map((event) => (event.kind === 'delivery_subscription' ? event.event : null));
    expect(events.sort()).toEqual(['CHANGE_APPLIED', 'PAUSED', 'STARTED']);
    const ended = await getCustomerTimeline(shop.owner, b.customerId);
    expect(ended.events).toContainEqual(
      expect.objectContaining({ kind: 'delivery_subscription', event: 'ENDED', endReason: 'SHOP' }),
    );
    const online = (await getDeliverySubscription(shop.owner, c.subscriptionId)).customer.id;
    const onlineEvents = (await getCustomerTimeline(shop.staff, online)).events.flatMap((event) =>
      event.kind === 'delivery_subscription' ? [event.event] : [],
    );
    expect(onlineEvents.sort()).toEqual([
      'CHANGE_ACCEPTED',
      'CHANGE_DECLINED',
      'CHANGE_SENT',
      'CHANGE_SENT',
      'STARTED',
    ]);
    await expect(getCustomerTimeline(other.owner, a.customerId)).rejects.toBeInstanceOf(
      NotFoundError,
    );

    // «Mi cuenta → Flores cada semana»: gli aperti prima, poi i finiti; un cambio da guardare.
    const ended2 = await onlineSubscription(who, openFrom(addDays(today(), 12)));
    await cancelBuyerDeliverySubscription(who, ended2.requestId, deps);
    await proposeDeliverySubscriptionChange(
      shop.owner,
      c.subscriptionId,
      await priceChange(c.subscriptionId, '710'),
      deps,
    );
    drain();
    const mine = await listBuyerDeliverySubscriptions(who);
    expect(mine.map((row) => [row.requestId, row.status])).toEqual([
      [c.requestId, 'ACTIVE'],
      [ended2.requestId, 'ENDED'],
    ]);
    expect(mine[0]).toMatchObject({
      shopName: 'Florería Números',
      perDeliveryTotalMinor: 70000,
      nextDelivery: iso(later),
      paused: false,
      changePending: true,
      windowStart: '09:00',
    });
    expect(await listBuyerDeliverySubscriptions(await buyer('Nadie Números'))).toEqual([]);

    // La fioreria: pause e cambi nello ZIP, mai il messaggio né il motivo del «no».
    const file = await exportTenantData(shop.owner);
    const entries = unzipSync(file.bytes);
    const table = (name: string) => {
      const [header, ...rows] = parseCsv(strFromU8(entries[name]!).replace(/^\uFEFF/, ''), ',');
      return rows.map((row) => Object.fromEntries(header!.map((k, i) => [k, row[i] ?? ''])));
    };
    const aNumber = (await getDeliverySubscription(shop.owner, a.id)).numberLabel;
    const cNumber = (await getDeliverySubscription(shop.owner, c.subscriptionId)).numberLabel;
    expect(table('suscripciones_pausas.csv')).toContainEqual(
      expect.objectContaining({
        Suscripción: aNumber,
        'Desde la entrega del': iso(addDays(today(), -7)),
        'Vuelve el': iso(later),
        'La pausó': 'La florería',
      }),
    );
    const changes = table('suscripciones_cambios.csv');
    expect(
      changes.filter((row) => row['Suscripción'] === cNumber).map((row) => row.Estado),
    ).toEqual([
      'El cliente dijo que no',
      'Aceptado por el cliente',
      'Espera la respuesta del cliente',
    ]);
    expect(changes.find((row) => row['Suscripción'] === aNumber)).toMatchObject({
      Estado: 'Aplicado (cliente avisado por la florería)',
      'Total por entrega antes': '500.00',
      'Total por entrega después': '520.00',
    });
    const zipText = Object.values(entries)
      .map((bytes) => strFromU8(bytes))
      .join('\n');
    expect(zipText).not.toContain(SHOP_MESSAGE);
    expect(zipText).not.toContain(DECLINE_REASON);

    // «Descargar mis datos»: i propri cambi con il proprio motivo.
    const data = await exportBuyerData(who);
    expect(data.deliverySubscriptionChanges.map((row) => row.status).sort()).toEqual([
      'APPLIED',
      'DECLINED',
      'PENDING',
    ]);
    expect(data.deliverySubscriptionChanges).toContainEqual(
      expect.objectContaining({
        number: cNumber,
        status: 'DECLINED',
        reason: DECLINE_REASON,
        totalBeforeMinor: 65000,
        totalAfterMinor: 72000,
      }),
    );
    expect(data.deliverySubscriptionPauses).toEqual([]);
  });

  it('una pausa senza ritorno di un abbonamento finito conta solo fino al giorno della fine', async () => {
    // Revisione di M7: prima contava «En pausa» ogni settimana anche dopo la fine, per sempre.
    const sub = await counterSubscription('Oficina Pausada', openFrom(addDays(today(), 10)), other);
    const pausedFrom = addDays(today(), -21);
    const endedOn = addDays(today(), -14);
    await system(async (tx) => {
      await tx.customerSubscription.update({
        where: { id: sub.id },
        data: { weekday: dayOfWeek(today()), startDate: dbDate(addDays(today(), -28)) },
      });
      await tx.customerSubscriptionPause.create({
        data: {
          tenantId: other.owner.tenantId,
          subscriptionId: sub.id,
          startDate: dbDate(pausedFrom),
          createdByKind: 'SHOP',
        },
      });
    });
    await endDeliverySubscription(other.owner, sub.id, { customerNotified: 'on' });
    // Finito a mezzogiorno di quel giorno (ora del Messico: UTC−6).
    await system((tx) =>
      tx.customerSubscription.update({
        where: { id: sub.id },
        data: { endedAt: new Date(dbDate(endedOn).getTime() + 18 * 3_600_000) },
      }),
    );
    const year = today().year;
    let expected = 0;
    for (let day = pausedFrom; compareDates(day, endedOn) <= 0; day = addDays(day, 7)) {
      if (day.year === year) expected += 1;
    }
    const report = await getSubscriptionReport(other.owner, { ano: String(year) });
    expect(report.deliveries.paused).toBe(expected);
    expect(report.now.paused).toBe(0);
  });
});
