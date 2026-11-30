import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  addDeliveryWindow,
  cancelOrder,
  createCatalogItem,
  getCheckoutForm,
  getDeliveryLoad,
  getDeliverySettings,
  getOrdersDay,
  getOrdersMonth,
  getPublicStore,
  placeMarketplaceOrder,
  removeDeliveryDayPlan,
  saveDeliveryDayPlan,
  searchPublicStores,
  setOnlineStorePublished,
  updateDeliverySettings,
  updateDeliveryWindow,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updatePrimaryLocation,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Capienza degli ordini (marketplace M4-2, ADR-093): ordini al massimo per fascia e per giorno, i
 * giorni preparati, gli avvisi del banco, la zona di consegna unica.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const deps: OrderMailDeps = {
  mailer: new MemoryMailer(),
  appUrl: 'http://localhost:3000',
  secret: 'segreto-di-prova-per-i-link-pubblici-0123456789',
  links: {
    order: (slug, id) => `http://localhost:3000/app/${slug}/orders/${id}`,
    account: 'http://localhost:3000/cuenta',
    search: 'http://localhost:3000/',
  },
};
const STORE = { latitude: 21.8818, longitude: -102.2916 };
/** Un punto a `km` a nord della tienda (~0.008993 gradi di latitudine per km). */
const north = (km: number) => ({
  latitude: STORE.latitude + km * 0.008993,
  longitude: STORE.longitude,
});

let shop: TestShop;
let other: TestShop;
let itemId: string;
let morningId: string;

const today = () => todayInTimeZone(TZ);

/** Il giorno `n` aperto da dopodomani (la fioreria non chiude mai: tutti i giorni valgono). */
function day(n: number): CalendarDate {
  return addDays(today(), 2 + n);
}

async function buyer(name = 'Cliente Capienza'): Promise<BuyerContext> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX' };
}

function orderOn(date: CalendarDate, window: string, extra: Record<string, string> = {}) {
  return {
    [`qty.${itemId}`]: '1',
    fulfillmentMode: 'PICKUP',
    scheduledDate: toIsoDate(date),
    window,
    buyerAddressId: '',
    contactPhone: '449 555 0101',
    ...extra,
  };
}

async function place(
  date: CalendarDate,
  window = '',
  who?: BuyerContext,
): Promise<{ orderId: string }> {
  return placeMarketplaceOrder(
    who ?? (await buyer()),
    shop.tenant.slug,
    orderOn(date, window),
    { fromSearch: false },
    deps,
  );
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

async function auditOf(entityId: string, action: string) {
  return withSystemContext(db, { reason: 'test: registro della capienza' }, (tx) =>
    tx.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } }),
  );
}

beforeAll(async () => {
  shop = await createTestShop('Florería Capienza');
  other = await createTestShop('Florería Capienza Ajena');
  for (const target of [shop, other]) {
    await updateTenantProfile(target.owner, {
      displayName: target === shop ? 'Florería Capienza' : 'Florería Capienza Ajena',
      contactEmail: '',
      contactPhone: '449 555 0100',
      timezone: TZ,
    });
  }
  await updatePrimaryLocation(shop.owner, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '5',
    placeId: 'ChIJ_tienda_capienza',
    latitude: String(STORE.latitude),
    longitude: String(STORE.longitude),
  });
  await updateDeliverySettings(shop.owner, { closedWeekdays: [], defaultFee: '50' });
  morningId = (await addDeliveryWindow(shop.owner, { start: '09:00', end: '12:00' })).id;
  await addDeliveryWindow(shop.owner, { start: '15:00', end: '18:00' });
  itemId = (
    await createCatalogItem(
      shop.owner,
      itemInput({
        type: 'BOUQUET',
        name: 'Ramo Capienza',
        saleUnit: 'PIECE',
        canonicalFlowerId: null,
        variety: null,
        priceMinor: 50000,
        isOnline: true,
      }),
    )
  ).id;
  await updateOnlineStore(shop.owner, {
    description: '',
    paymentMethods: ['CASH'],
    paymentInstructions: '',
  });
  await updateOnlineOrderSettings(shop.owner, { ordersEnabled: 'on', minLeadDays: '1' });
  await setOnlineStorePublished(shop.owner, true);
});

afterAll(async () => {
  await disconnectDb();
});

describe('i limiti nelle Impostazioni', () => {
  it('fascia e giorno, con il registro; lo staff li legge ma non li cambia', async () => {
    await updateDeliveryWindow(shop.owner, morningId, { capacity: '2' });
    await updateDeliverySettings(shop.manager, {
      closedWeekdays: [],
      defaultFee: '50',
      dailyCapacity: '20',
    });
    const settings = await getDeliverySettings(shop.staff);
    expect(settings.windows.find((window) => window.id === morningId)?.capacity).toBe(2);
    expect(settings.dailyCapacity).toBe(20);
    const [windowAudit] = await auditOf(morningId, 'delivery_window.updated');
    expect(windowAudit?.metadata).toMatchObject({ changes: { capacity: { from: null, to: 2 } } });
    const [dayAudit] = (await auditOf(shop.tenant.tenantId, 'delivery_settings.updated')).slice(-1);
    expect(dayAudit?.metadata).toMatchObject({
      changes: { deliveryDailyCapacity: { from: null, to: 20 } },
    });

    await expect(
      updateDeliveryWindow(shop.staff, morningId, { capacity: '3' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      updateDeliveryWindow(shop.owner, morningId, { capacity: '0' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      updateDeliverySettings(shop.owner, {
        closedWeekdays: [],
        defaultFee: '50',
        dailyCapacity: '1001',
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    // La fascia nuova con il suo limite.
    const { id } = await addDeliveryWindow(shop.owner, {
      start: '19:00',
      end: '20:00',
      capacity: '4',
    });
    expect((await getDeliverySettings(shop.owner)).windows.find((w) => w.id === id)?.capacity).toBe(
      4,
    );
  });

  it('un’altra fioreria non cambia la fascia di questa: 404 con l’evento', async () => {
    await expect(
      updateDeliveryWindow(other.owner, morningId, { capacity: '9' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await crossTenantEvents(morningId)).length).toBeGreaterThan(0);
    expect(
      (await getDeliverySettings(shop.owner)).windows.find((w) => w.id === morningId)?.capacity,
    ).toBe(2);
  });
});

describe('il calendario e l’invio con la capienza', () => {
  it('una fascia piena resta con «full» e l’invio la rifiuta; un annullato libera il posto', async () => {
    const date = day(1);
    const first = await place(date, '09:00-12:00');
    await place(date, '09:00-12:00');
    const form = await getCheckoutForm(await buyer(), shop.tenant.slug);
    const calendarDay = form!.delivery.calendar.find((entry) => entry.date === toIsoDate(date));
    expect(calendarDay?.status).toBe('open');
    expect(calendarDay?.windows).toEqual([
      { start: '09:00', end: '12:00', full: true },
      { start: '15:00', end: '18:00', full: false },
      { start: '19:00', end: '20:00', full: false },
    ]);
    await expect(place(date, '09:00-12:00')).rejects.toMatchObject({
      fieldErrors: { window: 'checkout_window_full' },
    });
    // Le altre fasce e «A qualsiasi ora» vanno.
    await expect(place(date, '15:00-18:00')).resolves.toBeTruthy();
    await expect(place(date, '')).resolves.toBeTruthy();
    // Annullato, il posto torna libero.
    await cancelOrder(shop.owner, first.orderId, { reason: 'Prueba de capienza' }, deps);
    await expect(place(date, '09:00-12:00')).resolves.toBeTruthy();
  });

  it('il giorno pieno è spento nel calendario e salta nel «desde»; l’invio lo rifiuta', async () => {
    await updateDeliverySettings(shop.owner, {
      closedWeekdays: [],
      defaultFee: '50',
      dailyCapacity: '1',
    });
    // Domani (il primo giorno possibile) si riempie: la vetrina parte dal giorno dopo.
    const tomorrow = addDays(today(), 1);
    const before = await getPublicStore(shop.tenant.slug);
    expect(before!.delivery.firstDate).toBe(toIsoDate(tomorrow));
    await place(tomorrow);
    const after = await getPublicStore(shop.tenant.slug);
    expect(after!.delivery.firstDate).toBe(toIsoDate(addDays(tomorrow, 1)));
    const form = await getCheckoutForm(await buyer(), shop.tenant.slug);
    expect(form!.delivery.calendar.find((d) => d.date === toIsoDate(tomorrow))).toMatchObject({
      status: 'full',
      windows: [],
    });
    await expect(place(tomorrow, '15:00-18:00')).rejects.toMatchObject({
      fieldErrors: { scheduledDate: 'checkout_day_full' },
    });
    await updateDeliverySettings(shop.owner, {
      closedWeekdays: [],
      defaultFee: '50',
      dailyCapacity: '',
    });
  });

  it('due invii insieme sull’ultimo posto: ne passa uno solo', async () => {
    const date = day(5);
    await saveDeliveryDayPlan(shop.owner, { date: toIsoDate(date), dailyCapacity: '1' });
    const [a, b] = await Promise.all([buyer('Ana Concurrente'), buyer('Beto Concurrente')]);
    const results = await Promise.allSettled([place(date, '', a), place(date, '', b)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({
      fieldErrors: { scheduledDate: 'checkout_day_full' },
    });
  });
});

describe('«Prepara il giorno»', () => {
  it('i limiti di quel giorno sostituiscono quelli di sempre; si aggiorna e si toglie', async () => {
    const date = day(8);
    // Di sempre: 2 ordini nella fascia del mattino. Quel giorno: 3 nel mattino, 3 in tutto.
    const saved = await saveDeliveryDayPlan(shop.manager, {
      date: toIsoDate(date),
      dailyCapacity: '3',
      windows: [{ windowId: morningId, capacity: '3' }],
    });
    expect(saved.created).toBe(true);
    for (let index = 0; index < 3; index += 1) await place(date, '09:00-12:00');
    await expect(place(date, '15:00-18:00')).rejects.toMatchObject({
      fieldErrors: { scheduledDate: 'checkout_day_full' },
    });
    const settings = await getDeliverySettings(shop.owner);
    expect(settings.dayPlans.find((plan) => plan.date === toIsoDate(date))).toMatchObject({
      id: saved.id,
      dailyCapacity: 3,
      windows: [{ windowId: morningId, capacity: 3 }],
      orders: 3,
    });
    // La stessa data si aggiorna (non se ne crea un'altra): senza limiti quel giorno.
    const again = await saveDeliveryDayPlan(shop.owner, {
      date: toIsoDate(date),
      dailyCapacity: '',
    });
    expect(again).toEqual({ id: saved.id, created: false });
    await expect(place(date, '09:00-12:00')).resolves.toBeTruthy();
    const [audit] = (await auditOf(saved.id, 'delivery_day_plan.saved')).slice(-1);
    expect(audit?.metadata).toMatchObject({ date: toIsoDate(date), created: false, windows: 0 });

    // Tolto, tornano quelli di sempre: il mattino ha già più di 2 ordini.
    await removeDeliveryDayPlan(shop.owner, saved.id);
    await expect(place(date, '09:00-12:00')).rejects.toMatchObject({
      fieldErrors: { window: 'checkout_window_full' },
    });
    await expect(removeDeliveryDayPlan(shop.owner, saved.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('date passate o oltre un anno no; lo staff no; i giorni di punta proposti', async () => {
    await expect(
      saveDeliveryDayPlan(shop.owner, { date: toIsoDate(addDays(today(), -1)) }),
    ).rejects.toMatchObject({ fieldErrors: { date: 'delivery_day_plan_past' } });
    await expect(
      saveDeliveryDayPlan(shop.owner, { date: toIsoDate(addDays(today(), 366)) }),
    ).rejects.toMatchObject({ fieldErrors: { date: 'delivery_day_plan_too_far' } });
    await expect(
      saveDeliveryDayPlan(shop.staff, { date: toIsoDate(day(9)) }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Il prossimo San Valentino è proposto finché non si prepara.
    const settings = await getDeliverySettings(shop.owner);
    const valentine = settings.peakDays.find((peak) => peak.key === 'valentine');
    expect(valentine?.date).toMatch(/-02-14$/);
    const plan = await saveDeliveryDayPlan(shop.owner, {
      date: valentine!.date,
      dailyCapacity: '80',
    });
    const after = await getDeliverySettings(shop.owner);
    expect(after.peakDays.some((peak) => peak.date === valentine!.date)).toBe(false);
    expect(after.dayPlans.find((entry) => entry.id === plan.id)?.peak).toBe('valentine');
  });

  it('fino a 30 giorni in programma', async () => {
    const fresh = await createTestShop('Florería Muchos Días');
    for (let index = 0; index < 30; index += 1) {
      await saveDeliveryDayPlan(fresh.owner, { date: toIsoDate(addDays(today(), 10 + index)) });
    }
    await expect(
      saveDeliveryDayPlan(fresh.owner, { date: toIsoDate(addDays(today(), 50)) }),
    ).rejects.toBeInstanceOf(ConflictError);
    // Aggiornarne uno già preparato si può sempre.
    await expect(
      saveDeliveryDayPlan(fresh.owner, {
        date: toIsoDate(addDays(today(), 10)),
        dailyCapacity: '5',
      }),
    ).resolves.toMatchObject({ created: false });
  });

  it('isolamento: la fascia o il giorno di un’altra fioreria rispondono 404 con l’evento', async () => {
    const foreignWindow = (await addDeliveryWindow(other.owner, { start: '10:00', end: '11:00' }))
      .id;
    await expect(
      saveDeliveryDayPlan(shop.owner, {
        date: toIsoDate(day(12)),
        windows: [{ windowId: foreignWindow, capacity: '5' }],
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await crossTenantEvents(foreignWindow)).length).toBeGreaterThan(0);
    // Niente si è salvato.
    expect(
      (await getDeliverySettings(shop.owner)).dayPlans.some(
        (plan) => plan.date === toIsoDate(day(12)),
      ),
    ).toBe(false);
    const ownPlan = await saveDeliveryDayPlan(shop.owner, { date: toIsoDate(day(13)) });
    await expect(removeDeliveryDayPlan(other.owner, ownPlan.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await crossTenantEvents(ownPlan.id)).length).toBeGreaterThan(0);
    expect((await getDeliverySettings(other.owner)).dayPlans).toEqual([]);
  });
});

describe('Ordini → Giorno e Calendario, avvisi del banco', () => {
  it('limiti e conti del giorno, i giorni pieni e preparati del mese', async () => {
    const date = day(15);
    await saveDeliveryDayPlan(shop.owner, {
      date: toIsoDate(date),
      dailyCapacity: '2',
      windows: [{ windowId: morningId, capacity: '1' }],
    });
    await place(date, '09:00-12:00');
    await place(date, '');
    const view = await getOrdersDay(shop.staff, toIsoDate(date));
    expect(view.capacity).toEqual({ daily: 2, planned: true });
    expect(view.counts.total).toBe(2);
    expect(view.groups.map((group) => [group.start, group.capacity, group.orders.length])).toEqual([
      [null, null, 1],
      ['09:00', 1, 1],
    ]);
    const month = await getOrdersMonth(shop.staff, toIsoDate(date).slice(0, 7));
    expect(month.fullDays).toContain(toIsoDate(date));
    expect(month.plannedDays).toContain(toIsoDate(date));
  });

  it('i conti per gli avvisi del banco, senza l’ordine che si cambia', async () => {
    const date = day(17);
    const placed = await place(date, '09:00-12:00');
    const load = await getDeliveryLoad(shop.staff);
    const of = (state: typeof load) =>
      state.loads.find((entry) => toIsoDate(entry.date) === toIsoDate(date));
    expect(of(load)).toMatchObject({ total: 1 });
    expect(of(load)?.windows).toEqual([{ startMinutes: 540, endMinutes: 720, count: 1 }]);
    expect(load.rules.windows.find((window) => window.id === morningId)?.capacity).toBe(2);
    const without = await getDeliveryLoad(shop.staff, { excludeOrderId: placed.orderId });
    expect(of(without)).toBeUndefined();
    // Un'altra fioreria non vede gli ordini di questa.
    const foreign = await getDeliveryLoad(other.owner);
    expect(foreign.loads).toEqual([]);
  });
});

describe('una zona di consegna sola', () => {
  /** Un indirizzo nuovo scelto da Google, a domicilio. */
  const deliveryTo = (point: { latitude: number; longitude: number }) =>
    orderOn(day(20), '', {
      fulfillmentMode: 'DELIVERY',
      addressLine1: 'Calle Prueba 1',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      placeId: `ChIJ_zona_${Math.round(point.latitude * 10000)}`,
      latitude: String(point.latitude),
      longitude: String(point.longitude),
    });

  it('senza fasce vale il raggio: in vetrina, nella ricerca e all’invio', async () => {
    const store = await getPublicStore(shop.tenant.slug);
    expect(store!.delivery.zoneKm).toBe(5);
    const near = await searchPublicStores({
      latitude: north(4).latitude,
      longitude: STORE.longitude,
    });
    expect(near.nearby.map((entry) => entry.slug)).toContain(shop.tenant.slug);
    const far = await searchPublicStores({
      latitude: north(7).latitude,
      longitude: STORE.longitude,
    });
    expect(far.nearby.map((entry) => entry.slug)).not.toContain(shop.tenant.slug);

    await expect(
      placeMarketplaceOrder(
        await buyer(),
        shop.tenant.slug,
        deliveryTo(north(7)),
        {
          fromSearch: false,
        },
        deps,
      ),
    ).rejects.toMatchObject({ fieldErrors: { addressLine1: 'checkout_out_of_zone' } });
    // Chi consegna soltanto non può proporre il ritiro: il messaggio non lo dice (M4-1).
    await updateOnlineOrderSettings(shop.owner, {
      ordersEnabled: 'on',
      minLeadDays: '1',
      fulfillment: 'delivery',
    });
    await expect(
      placeMarketplaceOrder(
        await buyer(),
        shop.tenant.slug,
        deliveryTo(north(7)),
        { fromSearch: false },
        deps,
      ),
    ).rejects.toMatchObject({
      fieldErrors: { addressLine1: 'checkout_out_of_zone_delivery_only' },
    });
    await updateOnlineOrderSettings(shop.owner, {
      ordersEnabled: 'on',
      minLeadDays: '1',
      fulfillment: 'both',
    });
    await expect(
      placeMarketplaceOrder(
        await buyer(),
        shop.tenant.slug,
        deliveryTo(north(3)),
        {
          fromSearch: false,
        },
        deps,
      ),
    ).resolves.toBeTruthy();
    // Il modulo d'ordine ha il raggio per lo stesso conto nel browser.
    const form = await getCheckoutForm(await buyer(), shop.tenant.slug);
    expect(form!.delivery).toMatchObject({ radiusKm: 5, feeTiers: [] });
  });

  it('il raggio 0 vale «non impostato»: niente zona, la ricerca usa i 10 km', async () => {
    await updatePrimaryLocation(shop.owner, {
      addressLine1: 'Av. Madero 1',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      deliveryRadiusKm: '0',
      placeId: 'ChIJ_tienda_capienza',
      latitude: String(STORE.latitude),
      longitude: String(STORE.longitude),
    });
    expect((await getPublicStore(shop.tenant.slug))!.delivery.zoneKm).toBeNull();
    const search = await searchPublicStores({
      latitude: north(8).latitude,
      longitude: STORE.longitude,
    });
    expect(search.nearby.map((entry) => entry.slug)).toContain(shop.tenant.slug);
    await expect(
      placeMarketplaceOrder(
        await buyer(),
        shop.tenant.slug,
        deliveryTo(north(40)),
        {
          fromSearch: false,
        },
        deps,
      ),
    ).resolves.toBeTruthy();
  });
});
