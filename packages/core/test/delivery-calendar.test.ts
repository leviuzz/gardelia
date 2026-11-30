import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  MARKETPLACE_EXPIRED_REASON,
  MARKETPLACE_UNCONFIRMED_REASON,
  addDays,
  compareDates,
  dayOfWeek,
  firstOrderableDate,
  pendingOrderDeadline,
  toIsoDate,
  todayInTimeZone,
  zonedClock,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptOnlineOrder,
  addDeliveryClosure,
  addDeliveryWindow,
  askOrderChange,
  confirmBuyerOrderChange,
  createCatalogItem,
  getBuyerOrder,
  getOrder,
  getOrderInbox,
  getOrdersDay,
  getOrdersMonth,
  updateOrderLineQuantity,
  getCheckoutForm,
  getDeliverySettings,
  getOnlineStoreSettings,
  getPublicStore,
  placeMarketplaceOrder,
  removeDeliveryClosure,
  searchPublicStores,
  setOnlineStorePublished,
  updateDeliverySettings,
  updateDeliveryWindow,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateTenantProfile,
  type BuyerContext,
  type CatalogItemDto,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Il calendario delle consegne (marketplace M4-1, ADR-093): le fasce con i loro giorni, le chiusure
 * per data, come consegna la fioreria, l'ora limite per gli ordini di oggi e i giorni per accettare.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const mailer = new MemoryMailer();
const deps: OrderMailDeps = {
  mailer,
  appUrl: 'http://localhost:3000',
  secret: 'segreto-di-prova-per-i-link-pubblici-0123456789',
  links: {
    order: (slug, id) => `http://localhost:3000/app/${slug}/orders/${id}`,
    account: 'http://localhost:3000/cuenta',
    search: 'http://localhost:3000/',
  },
};

let shop: TestShop;
let other: TestShop;
let bouquet: CatalogItemDto;

const today = () => todayInTimeZone(TZ);
const iso = (offset: number) => toIsoDate(addDays(today(), offset));

/** Il primo giorno da domani in poi che non è domenica (la fioreria chiude la domenica). */
function openDay(from = 1): CalendarDate {
  let day = addDays(today(), from);
  while (dayOfWeek(day) === 0) day = addDays(day, 1);
  return day;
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

async function buyer(name = 'Cliente Calendario'): Promise<BuyerContext> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX' };
}

async function place(day: CalendarDate): Promise<string> {
  const placed = await placeMarketplaceOrder(
    await buyer(),
    shop.tenant.slug,
    {
      [`qty.${bouquet.id}`]: '1',
      fulfillmentMode: 'PICKUP',
      scheduledDate: toIsoDate(day),
      window: '09:00-12:00',
      buyerAddressId: '',
      contactPhone: '449 555 0101',
    },
    { fromSearch: false },
    deps,
  );
  return placed.orderId;
}

async function auditOf(entityId: string, action: string) {
  return withSystemContext(db, { reason: 'test: registro del calendario' }, (tx) =>
    tx.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } }),
  );
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

beforeAll(async () => {
  shop = await createTestShop('Florería Calendario');
  other = await createTestShop('Florería Calendario Ajena');
  await openShop(shop, 'Florería Calendario');
  await openShop(other, 'Florería Calendario Ajena');
  bouquet = await createCatalogItem(
    shop.owner,
    itemInput({
      name: 'Ramo Calendario',
      type: 'BOUQUET',
      saleUnit: 'PIECE',
      canonicalFlowerId: null,
      variety: null,
      priceMinor: 50000,
      isOnline: true,
    }),
  );
  await setOnlineStorePublished(shop.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('fasce per giorno della settimana', () => {
  it('una fascia vale nei giorni scelti; «Cambia giorni» scrive il registro; lo staff no', async () => {
    const { id } = await addDeliveryWindow(shop.owner, {
      start: '16:00',
      end: '19:00',
      weekdays: ['6'],
    });
    const window = () =>
      getDeliverySettings(shop.owner).then((s) => s.windows.find((w) => w.id === id)!);
    expect(await window()).toMatchObject({ start: '16:00', end: '19:00', weekdays: [6] });
    // Le fasce di prima (senza giorni) valgono tutti i giorni.
    const first = (await getDeliverySettings(shop.owner)).windows.find((w) => w.start === '09:00');
    expect(first!.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect((await auditOf(id, 'delivery_window.added'))[0]!.metadata).toMatchObject({
      weekdays: [6],
    });

    await updateDeliveryWindow(shop.owner, id, { weekdays: ['5', '6', '6'] });
    expect((await window()).weekdays).toEqual([5, 6]);
    const updated = await auditOf(id, 'delivery_window.updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]!.metadata).toMatchObject({
      start: '16:00',
      end: '19:00',
      changes: { weekdays: { from: [6], to: [5, 6] } },
    });
    // Gli stessi giorni: niente da registrare.
    await updateDeliveryWindow(shop.owner, id, { weekdays: ['5', '6'] });
    expect(await auditOf(id, 'delivery_window.updated')).toHaveLength(1);
    // Un giorno sbagliato.
    await expect(updateDeliveryWindow(shop.owner, id, { weekdays: ['7'] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    // Tutti i giorni tolti: un errore, non «tutti i giorni» (così si spegnerebbe al contrario).
    await expect(updateDeliveryWindow(shop.owner, id, { weekdays: [] })).rejects.toSatisfy(
      (error) =>
        error instanceof ValidationError &&
        error.fieldErrors.weekdays === 'delivery_window_no_days',
    );
    expect((await window()).weekdays).toEqual([5, 6]);

    await expect(updateDeliveryWindow(shop.staff, id, { weekdays: ['1'] })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await window()).weekdays).toEqual([5, 6]);
  });

  it('la fascia di un’altra fioreria risponde 404 e lascia l’evento di sicurezza', async () => {
    const { id } = await addDeliveryWindow(other.owner, {
      start: '13:00',
      end: '15:00',
      weekdays: ['1'],
    });
    await expect(updateDeliveryWindow(shop.owner, id, { weekdays: ['2'] })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await crossTenantEvents(id)).toHaveLength(1);
    const theirs = (await getDeliverySettings(other.owner)).windows.find((w) => w.id === id);
    expect(theirs!.weekdays).toEqual([1]);
    await expect(
      updateDeliveryWindow(shop.owner, 'non-un-id', { weekdays: ['2'] }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('chiusure per data', () => {
  it('si aggiunge e si toglie; dice gli ordini di quei giorni; il registro senza la nota', async () => {
    const day = openDay(8);
    const orderId = await place(day);
    const added = await addDeliveryClosure(shop.owner, {
      startDate: toIsoDate(addDays(day, -1)),
      endDate: toIsoDate(addDays(day, 1)),
      note: '  Vacaciones de la dueña  ',
    });
    expect(added.openOrders).toBe(1);
    const closures = (await getDeliverySettings(shop.owner)).closures;
    expect(closures).toContainEqual({
      id: added.id,
      startDate: toIsoDate(addDays(day, -1)),
      endDate: toIsoDate(addDays(day, 1)),
      note: 'Vacaciones de la dueña',
      openOrders: 1,
      subscriptionDeliveries: 0,
    });
    const [audit] = await auditOf(added.id, 'delivery_closure.added');
    expect(audit!.metadata).toEqual({
      startDate: toIsoDate(addDays(day, -1)),
      endDate: toIsoDate(addDays(day, 1)),
      openOrders: 1,
    });
    expect(JSON.stringify(audit!.metadata)).not.toContain('Vacaciones');
    // L'ordine già preso non cambia.
    const order = await withTenantContext(db, shop.owner, (tx) =>
      tx.order.findFirst({ where: { tenantId: shop.owner.tenantId, id: orderId } }),
    );
    expect(order!.status).toBe('PENDING_ACCEPTANCE');

    await removeDeliveryClosure(shop.owner, added.id);
    expect((await getDeliverySettings(shop.owner)).closures.map((c) => c.id)).not.toContain(
      added.id,
    );
    expect((await auditOf(added.id, 'delivery_closure.removed'))[0]!.metadata).toEqual({
      startDate: toIsoDate(addDays(day, -1)),
      endDate: toIsoDate(addDays(day, 1)),
    });
    await expect(removeDeliveryClosure(shop.owner, added.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('le date: in ordine, da oggi, entro un anno, al massimo 92 giorni', async () => {
    const add = (startDate: string, endDate: string, note = 'Cierre') =>
      addDeliveryClosure(shop.owner, { startDate, endDate, note });
    const fieldOf = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ValidationError);
      return (error as ValidationError).fieldErrors;
    };
    expect(await fieldOf(add(iso(5), iso(4)))).toEqual({ endDate: 'delivery_closure_range' });
    expect(await fieldOf(add(iso(1), iso(93)))).toEqual({ endDate: 'delivery_closure_too_long' });
    expect(await fieldOf(add(iso(-1), iso(2)))).toEqual({ startDate: 'delivery_closure_past' });
    expect(await fieldOf(add(iso(360), iso(366)))).toEqual({
      endDate: 'delivery_closure_too_far',
    });
    expect(await fieldOf(add(iso(1), iso(2), ' '))).toEqual({ note: 'required' });
    expect(await fieldOf(add('mañana', iso(2)))).toEqual({ startDate: 'invalid_date' });
    // Un giorno solo e 92 giorni vanno bene; anche oggi.
    const single = await add(iso(0), iso(0), 'Inventario');
    const long = await add(iso(100), iso(191), 'Remodelación');
    for (const id of [single.id, long.id]) await removeDeliveryClosure(shop.owner, id);
  });

  it('al massimo 30 chiusure in programma', async () => {
    const busy = await createTestShop('Florería Muchos Cierres');
    await updateTenantProfile(busy.owner, {
      displayName: 'Florería Muchos Cierres',
      contactEmail: `contacto-${busy.tenant.slug}@example.com`,
      contactPhone: '449 555 0100',
      timezone: TZ,
    });
    for (let index = 0; index < 30; index += 1) {
      await addDeliveryClosure(busy.owner, {
        startDate: iso(2 * index + 1),
        endDate: iso(2 * index + 1),
        note: `Cierre ${index + 1}`,
      });
    }
    await expect(
      addDeliveryClosure(busy.owner, { startDate: iso(90), endDate: iso(90), note: 'Uno más' }),
    ).rejects.toSatisfy(
      (error) => error instanceof ConflictError && error.reason === 'delivery_closure_limit',
    );
    // Quelle passate non contano: le chiusure si leggono dal giorno di oggi.
    expect((await getDeliverySettings(busy.owner)).closures).toHaveLength(30);
  });

  it('lo staff le vede ma non le cambia; dall’altra fioreria 404 con l’evento', async () => {
    const own = await addDeliveryClosure(shop.owner, {
      startDate: iso(20),
      endDate: iso(22),
      note: 'Congreso',
    });
    expect((await getDeliverySettings(shop.staff)).closures.map((c) => c.id)).toContain(own.id);
    // Le stesse date di nuovo (doppio clic): la stessa chiusura, niente doppioni né registro.
    const again = await addDeliveryClosure(shop.owner, {
      startDate: iso(20),
      endDate: iso(22),
      note: 'Congreso',
    });
    expect(again.id).toBe(own.id);
    expect(
      (await getDeliverySettings(shop.owner)).closures.filter((c) => c.startDate === iso(20)),
    ).toHaveLength(1);
    expect(await auditOf(own.id, 'delivery_closure.added')).toHaveLength(1);
    await expect(
      addDeliveryClosure(shop.staff, { startDate: iso(30), endDate: iso(30), note: 'No' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeDeliveryClosure(shop.staff, own.id)).rejects.toBeInstanceOf(ForbiddenError);

    await expect(removeDeliveryClosure(other.owner, own.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await crossTenantEvents(own.id)).toHaveLength(1);
    expect((await getDeliverySettings(other.owner)).closures).toEqual([]);
    expect((await getDeliverySettings(shop.owner)).closures.map((c) => c.id)).toContain(own.id);
    await removeDeliveryClosure(shop.owner, own.id);
  });

  it('lo staff le legge con la nota, in ordine; un’altra fioreria non le vede', async () => {
    const late = await addDeliveryClosure(shop.owner, {
      startDate: iso(50),
      endDate: iso(50),
      note: 'Boda familiar',
    });
    const early = await addDeliveryClosure(shop.owner, {
      startDate: iso(40),
      endDate: iso(42),
      note: 'Puente',
    });
    const ids = [early.id, late.id];
    const mine = (await getDeliverySettings(shop.staff)).closures.filter((c) => ids.includes(c.id));
    expect(mine.map((c) => [c.startDate, c.endDate, c.note])).toEqual([
      [iso(40), iso(42), 'Puente'],
      [iso(50), iso(50), 'Boda familiar'],
    ]);
    const theirs = (await getDeliverySettings(other.owner)).closures.map((c) => c.id);
    expect(theirs.filter((id) => ids.includes(id))).toEqual([]);
    for (const id of ids) await removeDeliveryClosure(shop.owner, id);
  });
});

describe('ordini online: modi, ora limite e giorni per accettare', () => {
  it('salva come consegna, fino a che ora e in quanti giorni accetta, con il registro', async () => {
    const fresh = await createTestShop('Florería Ajustes Pedidos');
    await openShop(fresh, 'Florería Ajustes Pedidos');
    expect(await getOnlineStoreSettings(fresh.owner)).toMatchObject({
      fulfillment: 'both',
      sameDayCutoff: null,
      acceptDays: 3,
    });
    await updateOnlineOrderSettings(fresh.owner, {
      ordersEnabled: 'on',
      minLeadDays: '0',
      fulfillment: 'pickup',
      sameDayCutoff: '13:30',
      acceptDays: '1',
    });
    expect(await getOnlineStoreSettings(fresh.owner)).toMatchObject({
      minLeadDays: 0,
      fulfillment: 'pickup',
      sameDayCutoff: '13:30',
      acceptDays: 1,
    });
    const audits = await auditOf(fresh.owner.tenantId, 'store.orders_updated');
    expect(audits.at(-1)!.metadata).toEqual({
      changes: {
        minLeadDays: { from: 1, to: 0 },
        offersDelivery: { from: true, to: false },
        sameDayCutoffMinutes: { from: null, to: 810 },
        acceptDays: { from: 3, to: 1 },
      },
    });
    // Assenti = come sono.
    await updateOnlineOrderSettings(fresh.owner, { ordersEnabled: 'on', minLeadDays: '0' });
    expect(await getOnlineStoreSettings(fresh.owner)).toMatchObject({
      fulfillment: 'pickup',
      sameDayCutoff: '13:30',
      acceptDays: 1,
    });
    expect(await auditOf(fresh.owner.tenantId, 'store.orders_updated')).toHaveLength(audits.length);
    await updateOnlineOrderSettings(fresh.owner, {
      ordersEnabled: 'on',
      minLeadDays: '2',
      fulfillment: 'delivery',
    });
    expect(await getOnlineStoreSettings(fresh.owner)).toMatchObject({
      minLeadDays: 2,
      fulfillment: 'delivery',
      // Con un anticipo l'ora limite resta salvata, ma non conta.
      sameDayCutoff: '13:30',
    });
  });

  it('anticipo 0: l’ora limite proposta se manca, vuota è un errore; i valori sbagliati no', async () => {
    const fresh = await createTestShop('Florería Mismo Día');
    await openShop(fresh, 'Florería Mismo Día');
    await updateOnlineOrderSettings(fresh.owner, { ordersEnabled: 'on', minLeadDays: '0' });
    expect((await getOnlineStoreSettings(fresh.owner)).sameDayCutoff).toBe('14:00');
    const fieldOf = async (input: Record<string, string>) => {
      const error = await updateOnlineOrderSettings(fresh.owner, input).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ValidationError);
      return (error as ValidationError).fieldErrors;
    };
    expect(await fieldOf({ ordersEnabled: 'on', minLeadDays: '0', sameDayCutoff: '' })).toEqual({
      sameDayCutoff: 'required',
    });
    expect(
      await fieldOf({ ordersEnabled: 'on', minLeadDays: '0', sameDayCutoff: '25:00' }),
    ).toEqual({ sameDayCutoff: 'invalid_time' });
    expect(await fieldOf({ ordersEnabled: 'on', minLeadDays: '1', acceptDays: '4' })).toEqual({
      acceptDays: expect.any(String),
    });
    expect(await fieldOf({ ordersEnabled: 'on', minLeadDays: '1', fulfillment: 'none' })).toEqual({
      fulfillment: 'invalid_option',
    });
    expect((await getOnlineStoreSettings(fresh.owner)).sameDayCutoff).toBe('14:00');
    await expect(
      updateOnlineOrderSettings(fresh.staff, { ordersEnabled: 'on', minLeadDays: '1' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('il ritiro in negozio vuole l’indirizzo della sede principale', async () => {
    const fresh = await createTestShop('Florería Sin Dirección');
    await openShop(fresh, 'Florería Sin Dirección');
    await withTenantContext(db, fresh.owner, (tx) =>
      tx.location.updateMany({
        where: { tenantId: fresh.owner.tenantId, isPrimary: true },
        data: { addressLine1: '' },
      }),
    );
    const save = (fulfillment: string) =>
      updateOnlineOrderSettings(fresh.owner, {
        ordersEnabled: 'on',
        minLeadDays: '1',
        fulfillment,
      });
    for (const fulfillment of ['both', 'pickup']) {
      const error = await save(fulfillment).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors).toEqual({
        fulfillment: 'store_pickup_needs_address',
      });
    }
    await save('delivery');
    expect((await getOnlineStoreSettings(fresh.owner)).fulfillment).toBe('delivery');
  });
});

describe('chi compra: il calendario del modulo d’ordine e l’invio', () => {
  let cal: TestShop;
  let item: CatalogItemDto;
  /** Due giorni di fila fra lunedì e venerdì da dopodomani: la chiusura di prova. */
  let closedFrom: CalendarDate;
  let closedTo: CalendarDate;
  let saturday: CalendarDate;
  let weekday: CalendarDate;

  const orderOn = (day: CalendarDate, extra: Record<string, string> = {}) => ({
    [`qty.${item.id}`]: '1',
    fulfillmentMode: 'PICKUP',
    scheduledDate: toIsoDate(day),
    window: '09:00-12:00',
    buyerAddressId: '',
    contactPhone: '449 555 0101',
    ...extra,
  });
  const send = async (slug: string, form: Record<string, string>) =>
    placeMarketplaceOrder(await buyer(), slug, form, { fromSearch: false }, deps);
  const fieldsOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ValidationError);
    return (error as ValidationError).fieldErrors;
  };
  const ramo = (name: string) =>
    itemInput({
      name,
      type: 'BOUQUET',
      saleUnit: 'PIECE',
      canonicalFlowerId: null,
      variety: null,
      priceMinor: 45000,
      isOnline: true,
    });

  beforeAll(async () => {
    cal = await createTestShop('Florería Calendario Cliente');
    await openShop(cal, 'Florería Calendario Cliente');
    await addDeliveryWindow(cal.owner, { start: '16:00', end: '19:00', weekdays: ['6'] });
    item = await createCatalogItem(cal.owner, ramo('Ramo Sábado'));
    await setOnlineStorePublished(cal.owner, true);
    let day = addDays(today(), 2);
    while (dayOfWeek(day) < 1 || dayOfWeek(day) > 4) day = addDays(day, 1);
    closedFrom = day;
    closedTo = addDays(day, 1);
    await addDeliveryClosure(cal.owner, {
      startDate: toIsoDate(closedFrom),
      endDate: toIsoDate(closedTo),
      note: 'Inventario anual',
    });
    saturday = addDays(today(), 1);
    while (dayOfWeek(saturday) !== 6) saturday = addDays(saturday, 1);
    weekday = addDays(closedTo, 1);
    while (dayOfWeek(weekday) < 1 || dayOfWeek(weekday) > 5) weekday = addDays(weekday, 1);
  });

  it('il calendario: troppo presto, domeniche e chiusure chiuse, le fasce del sabato il sabato', async () => {
    const form = (await getCheckoutForm(await buyer(), cal.tenant.slug))!;
    const { calendar } = form.delivery;
    expect(calendar).toHaveLength(61);
    expect(calendar[0]).toEqual({ date: iso(0), status: 'too_soon', windows: [] });
    const dayOf = (date: CalendarDate) => calendar.find((entry) => entry.date === toIsoDate(date))!;
    expect(dayOf(closedFrom)).toMatchObject({ status: 'closed', windows: [] });
    expect(dayOf(closedTo)).toMatchObject({ status: 'closed', windows: [] });
    let sunday = addDays(today(), 1);
    while (dayOfWeek(sunday) !== 0) sunday = addDays(sunday, 1);
    expect(dayOf(sunday).status).toBe('closed');
    expect(dayOf(saturday)).toEqual({
      date: toIsoDate(saturday),
      status: 'open',
      // M4-2: nessun limite, nessuna fascia piena.
      windows: [
        { start: '09:00', end: '12:00', full: false },
        { start: '16:00', end: '19:00', full: false },
      ],
    });
    expect(dayOf(weekday).windows).toEqual([{ start: '09:00', end: '12:00', full: false }]);
    expect(form.delivery).toMatchObject({
      offersDelivery: true,
      offersPickup: true,
      sameDayCutoff: null,
      acceptDays: 3,
    });
    expect(form.delivery.windows).toContainEqual({ start: '16:00', end: '19:00', weekdays: [6] });
  });

  it('l’invio ricontrolla la chiusura, la fascia del giorno e il modo', async () => {
    expect(await fieldsOf(send(cal.tenant.slug, orderOn(closedFrom)))).toEqual({
      scheduledDate: 'checkout_closed_date',
    });
    expect(
      await fieldsOf(send(cal.tenant.slug, orderOn(weekday, { window: '16:00-19:00' }))),
    ).toEqual({ window: 'checkout_window_not_that_day' });
    // Il sabato la fascia del sabato va bene.
    const placed = await send(cal.tenant.slug, orderOn(saturday, { window: '16:00-19:00' }));
    const order = await withTenantContext(db, cal.owner, (tx) =>
      tx.order.findFirst({
        where: { tenantId: cal.owner.tenantId, id: placed.orderId },
        select: { windowStartMinutes: true, windowEndMinutes: true },
      }),
    );
    expect(order).toEqual({ windowStartMinutes: 960, windowEndMinutes: 1140 });

    // Solo consegna: il ritiro non si sceglie più.
    await updateOnlineOrderSettings(cal.owner, {
      ordersEnabled: 'on',
      minLeadDays: '1',
      fulfillment: 'delivery',
    });
    try {
      expect((await getCheckoutForm(await buyer(), cal.tenant.slug))!.delivery).toMatchObject({
        offersDelivery: true,
        offersPickup: false,
      });
      expect(await fieldsOf(send(cal.tenant.slug, orderOn(weekday)))).toEqual({
        fulfillmentMode: 'checkout_mode_unavailable',
      });
    } finally {
      await updateOnlineOrderSettings(cal.owner, {
        ordersEnabled: 'on',
        minLeadDays: '1',
        fulfillment: 'both',
      });
    }
  });

  it('per lo stesso giorno: dopo l’ora limite oggi non si sceglie, né una fascia già iniziata', async () => {
    const same = await createTestShop('Florería Mismo Día Cliente');
    await openShop(same, 'Florería Mismo Día Cliente');
    // Aperta tutti i giorni: oggi conta solo l'ora limite.
    await updateDeliverySettings(same.owner, { closedWeekdays: [], defaultFee: '80' });
    await addDeliveryWindow(same.owner, { start: '00:00', end: '00:30' });
    const sameItem = await createCatalogItem(same.owner, ramo('Ramo Express'));
    await setOnlineStorePublished(same.owner, true);
    const todayOrder = (window: string) => ({
      [`qty.${sameItem.id}`]: '1',
      fulfillmentMode: 'PICKUP',
      scheduledDate: iso(0),
      window,
      buyerAddressId: '',
      contactPhone: '449 555 0101',
    });
    // Ora limite a mezzanotte: oggi è sempre «dopo l'ora limite».
    await updateOnlineOrderSettings(same.owner, {
      ordersEnabled: 'on',
      minLeadDays: '0',
      sameDayCutoff: '00:00',
    });
    const closedToday = (await getCheckoutForm(await buyer(), same.tenant.slug))!;
    expect(closedToday.delivery.calendar[0]).toMatchObject({ date: iso(0), status: 'past_cutoff' });
    expect(closedToday.delivery.sameDayCutoff).toBe('00:00');
    expect(await fieldsOf(send(same.tenant.slug, todayOrder('')))).toEqual({
      scheduledDate: 'checkout_past_cutoff',
    });
    // Fino alle 23:59: oggi si sceglie, ma la fascia da mezzanotte è già iniziata.
    await updateOnlineOrderSettings(same.owner, {
      ordersEnabled: 'on',
      minLeadDays: '0',
      sameDayCutoff: '23:59',
    });
    if (zonedClock(new Date(), TZ).minutes < 23 * 60 + 59) {
      const openToday = (await getCheckoutForm(await buyer(), same.tenant.slug))!;
      expect(openToday.delivery.calendar[0]!.status).toBe('open');
      expect(openToday.delivery.calendar[0]!.windows.map((w) => w.start)).not.toContain('00:00');
      expect(await fieldsOf(send(same.tenant.slug, todayOrder('00:00-00:30')))).toEqual({
        window: 'checkout_window_started',
      });
    }
  });

  it('la vetrina e la ricerca: il primo giorno salta le chiusure; i modi e la prossima chiusura', async () => {
    const near = await createTestShop('Florería Cierre Mañana');
    await openShop(near, 'Florería Cierre Mañana');
    await createCatalogItem(near.owner, ramo('Ramo Cierre'));
    await setOnlineStorePublished(near.owner, true);
    await addDeliveryClosure(near.owner, { startDate: iso(1), endDate: iso(3), note: 'Viaje' });
    await updateOnlineOrderSettings(near.owner, {
      ordersEnabled: 'on',
      minLeadDays: '1',
      fulfillment: 'pickup',
    });
    const expected = firstOrderableDate(today(), {
      minLeadDays: 1,
      closedWeekdays: [0],
      closures: [{ startDate: addDays(today(), 1), endDate: addDays(today(), 3) }],
    })!;
    expect(compareDates(expected, addDays(today(), 3))).toBeGreaterThan(0);

    const store = (await getPublicStore(near.tenant.slug))!;
    expect(store.delivery).toMatchObject({
      firstDate: toIsoDate(expected),
      offersDelivery: false,
      offersPickup: true,
      nextClosure: { startDate: iso(1), endDate: iso(3) },
    });
    expect(JSON.stringify(store)).not.toContain('Viaje');

    const found = await searchPublicStores({ city: 'Aguascalientes' });
    const card = [...found.nearby, ...found.sameCity].find(
      (entry) => entry.slug === near.tenant.slug,
    );
    expect(card).toMatchObject({
      firstDate: toIsoDate(expected),
      offersDelivery: false,
      offersPickup: true,
      ordersOnline: true,
    });
  });
});

describe('i giorni per accettare della fioreria', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  let quick: TestShop;
  let quickItem: CatalogItemDto;
  const far = () => openDay(20);

  async function buyerWithEmail(name: string) {
    const user = await createTestUser(db, { name });
    return { userId: user.id, country: 'MX' as const, email: user.email };
  }
  async function placeAt(who: BuyerContext, day: CalendarDate = far()): Promise<string> {
    const placed = await placeMarketplaceOrder(
      who,
      quick.tenant.slug,
      {
        [`qty.${quickItem.id}`]: '2',
        fulfillmentMode: 'PICKUP',
        scheduledDate: toIsoDate(day),
        window: '09:00-12:00',
        buyerAddressId: '',
        contactPhone: '449 555 0101',
      },
      { fromSearch: false },
      deps,
    );
    return placed.orderId;
  }
  async function backdate(orderId: string, createdAt: Date): Promise<void> {
    await withTenantContext(db, quick.owner, (tx) =>
      tx.order.updateMany({
        where: { tenantId: quick.owner.tenantId, id: orderId },
        data: { createdAt },
      }),
    );
  }
  async function orderRow(orderId: string) {
    return withTenantContext(db, quick.owner, (tx) =>
      tx.order.findFirst({
        where: { tenantId: quick.owner.tenantId, id: orderId },
        select: { status: true, cancelReason: true, createdAt: true, acceptDays: true },
      }),
    );
  }

  beforeAll(async () => {
    quick = await createTestShop('Florería Responde Rápido');
    await openShop(quick, 'Florería Responde Rápido');
    quickItem = await createCatalogItem(
      quick.owner,
      itemInput({
        name: 'Ramo Rápido',
        type: 'BOUQUET',
        saleUnit: 'PIECE',
        canonicalFlowerId: null,
        variety: null,
        priceMinor: 40000,
        isOnline: true,
      }),
    );
    await setOnlineStorePublished(quick.owner, true);
    await updateOnlineOrderSettings(quick.owner, {
      ordersEnabled: 'on',
      minLeadDays: '1',
      acceptDays: '1',
    });
  });

  it('la scadenza con un giorno: email a chi compra, pagina del cliente, ordine e «Da gestire»', async () => {
    const who = await buyerWithEmail('Cliente Un Día');
    mailer.sent.splice(0);
    const orderId = await placeAt(who);
    const received = mailer.sent.find(
      (mail) => mail.category === 'online_order_received' && mail.to === who.email,
    );
    expect(received?.text).toContain('no responde en 1 día,');
    const row = (await orderRow(orderId))!;
    const expected = pendingOrderDeadline(
      { createdAt: row.createdAt, scheduledDate: far() },
      TZ,
      1,
    );
    expect(expected.getTime() - row.createdAt.getTime()).toBe(DAY);
    expect((await getOrder(quick.owner, orderId)).onlineDeadline).toEqual(expected);
    expect((await getBuyerOrder(who, orderId, { secret: deps.secret })).deadline).toEqual(expected);
    const inbox = await getOrderInbox(quick.owner);
    expect(inbox.firstDeadline!.getTime()).toBeLessThanOrEqual(expected.getTime());
  });

  it('i giorni restano quelli dell’invio: cambiarli dopo non sposta gli ordini in attesa', async () => {
    const who = await buyerWithEmail('Cliente Días Fijos');
    const orderId = await placeAt(who);
    const row = (await orderRow(orderId))!;
    expect(row.acceptDays).toBe(1);
    const oneDay = pendingOrderDeadline({ createdAt: row.createdAt, scheduledDate: far() }, TZ, 1);
    await updateOnlineOrderSettings(quick.owner, {
      ordersEnabled: 'on',
      minLeadDays: '1',
      acceptDays: '3',
    });
    try {
      expect((await getOrder(quick.owner, orderId)).onlineDeadline).toEqual(oneDay);
      expect((await getBuyerOrder(who, orderId, { secret: deps.secret })).deadline).toEqual(oneDay);
      // Oltre il suo giorno l'ordine scade lo stesso, anche se ora la fioreria ne dà tre.
      await backdate(orderId, new Date(Date.now() - 1.5 * DAY));
      await expect(acceptOnlineOrder(quick.owner, orderId, deps)).rejects.toSatisfy(
        (error) => error instanceof ConflictError && error.reason === 'order_expired',
      );
      // Un ordine nuovo prende i tre giorni di adesso.
      const later = await placeAt(await buyerWithEmail('Cliente Días Nuevos'));
      expect((await orderRow(later))!.acceptDays).toBe(3);
    } finally {
      await updateOnlineOrderSettings(quick.owner, {
        ordersEnabled: 'on',
        minLeadDays: '1',
        acceptDays: '1',
      });
    }
  });

  it('«Accetta l’ordine» dopo la scadenza: l’ordine si annulla adesso, con le email del lavoro', async () => {
    const who = await buyerWithEmail('Cliente Tarde');
    const late = await placeAt(who);
    await backdate(late, new Date(Date.now() - 1.5 * DAY));
    mailer.sent.splice(0);
    await expect(acceptOnlineOrder(quick.owner, late, deps)).rejects.toSatisfy(
      (error) => error instanceof ConflictError && error.reason === 'order_expired',
    );
    expect(await orderRow(late)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: MARKETPLACE_EXPIRED_REASON,
    });
    expect(mailer.sent.some((mail) => mail.to === who.email)).toBe(true);
    expect(mailer.sent.some((mail) => mail.category === 'online_order_expired_shop')).toBe(true);
    const [expiry] = await auditOf(late, 'order.expired');
    expect(expiry!.actorUserId).toBeNull();
    expect(expiry!.metadata).toMatchObject({ foundOn: 'accept' });
    // Di nuovo: non c'è più niente da accettare.
    await expect(acceptOnlineOrder(quick.owner, late, deps)).rejects.toSatisfy(
      (error) => error instanceof ConflictError && error.reason === 'order_not_pending',
    );

    // Anche senza email da mandare (nessun mailer) la risposta è «scaduto», mai «accettato».
    const quiet = await placeAt(await buyerWithEmail('Cliente Sin Correo'));
    await backdate(quiet, new Date(Date.now() - 1.5 * DAY));
    await expect(acceptOnlineOrder(quick.owner, quiet)).rejects.toSatisfy(
      (error) => error instanceof ConflictError && error.reason === 'order_expired',
    );
    expect((await orderRow(quiet))!.status).toBe('CANCELLED');

    // Dentro il giorno della fioreria si accetta come sempre.
    const fresh = await placeAt(await buyerWithEmail('Cliente A Tiempo'));
    await backdate(fresh, new Date(Date.now() - 0.5 * DAY));
    await acceptOnlineOrder(quick.owner, fresh, deps);
    expect((await orderRow(fresh))!.status).toBe('CONFIRMED');
  });

  it('chi compra conferma i cambi dopo la scadenza: l’ordine si annulla («No confirmaste»)', async () => {
    const who = await buyerWithEmail('Cliente Confirma Tarde');
    const orderId = await placeAt(who);
    const order = await getOrder(quick.owner, orderId);
    await updateOrderLineQuantity(quick.owner, orderId, order.lines[0]!.id, '3');
    await askOrderChange(quick.owner, orderId, {}, deps);
    // Il conto parte dalla più recente fra l'invio e la richiesta: tutte e due prima di ieri.
    await backdate(orderId, new Date(Date.now() - 2 * DAY));
    await withTenantContext(db, quick.owner, (tx) =>
      tx.orderChangeRequest.updateMany({
        where: { tenantId: quick.owner.tenantId, orderId },
        data: { askedAt: new Date(Date.now() - 1.5 * DAY) },
      }),
    );
    mailer.sent.splice(0);
    await expect(confirmBuyerOrderChange(who, orderId, { round: '1' }, deps)).rejects.toSatisfy(
      (error) => error instanceof ConflictError && error.reason === 'order_expired',
    );
    expect(await orderRow(orderId)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: MARKETPLACE_UNCONFIRMED_REASON,
    });
    expect(mailer.sent.some((mail) => mail.to === who.email)).toBe(true);
    expect((await auditOf(orderId, 'order.expired'))[0]!.metadata).toMatchObject({
      unconfirmed: true,
      foundOn: 'buyer_answer',
    });
  });
});

describe('Ordini → Giorno e Calendario con le chiusure', () => {
  it('il giorno chiuso dice la chiusura con la nota; il mese le elenca; mai quelle di altri', async () => {
    const day = openDay(30);
    const closure = await addDeliveryClosure(shop.owner, {
      startDate: toIsoDate(day),
      endDate: toIsoDate(addDays(day, 1)),
      note: 'Boda de mi hija',
    });
    try {
      expect((await getOrdersDay(shop.staff, toIsoDate(day))).closure).toEqual({
        startDate: toIsoDate(day),
        endDate: toIsoDate(addDays(day, 1)),
        note: 'Boda de mi hija',
      });
      expect((await getOrdersDay(shop.staff, toIsoDate(addDays(day, 1)))).closure).not.toBeNull();
      expect((await getOrdersDay(shop.staff, toIsoDate(addDays(day, 2)))).closure).toBeNull();
      const month = `${day.year}-${String(day.month).padStart(2, '0')}`;
      expect((await getOrdersMonth(shop.staff, month)).closures).toContainEqual({
        startDate: toIsoDate(day),
        endDate: toIsoDate(addDays(day, 1)),
        note: 'Boda de mi hija',
      });
      expect((await getOrdersDay(other.staff, toIsoDate(day))).closure).toBeNull();
      expect((await getOrdersMonth(other.staff, month)).closures).toEqual([]);
    } finally {
      await removeDeliveryClosure(shop.owner, closure.id);
    }
  });
});
