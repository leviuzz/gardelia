import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  addDeliveryClosure,
  addDeliveryWindow,
  createCatalogItem,
  getDeliverySettings,
  getOnlineStoreSettings,
  listDeliveryClosures,
  placeMarketplaceOrder,
  removeDeliveryClosure,
  setOnlineStorePublished,
  updateDeliverySettings,
  updateDeliveryWindowDays,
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

    await updateDeliveryWindowDays(shop.owner, id, { weekdays: ['5', '6', '6'] });
    expect((await window()).weekdays).toEqual([5, 6]);
    const updated = await auditOf(id, 'delivery_window.updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]!.metadata).toMatchObject({
      start: '16:00',
      end: '19:00',
      changes: { weekdays: { from: [6], to: [5, 6] } },
    });
    // Gli stessi giorni: niente da registrare.
    await updateDeliveryWindowDays(shop.owner, id, { weekdays: ['5', '6'] });
    expect(await auditOf(id, 'delivery_window.updated')).toHaveLength(1);
    // Un giorno sbagliato.
    await expect(
      updateDeliveryWindowDays(shop.owner, id, { weekdays: ['7'] }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      updateDeliveryWindowDays(shop.staff, id, { weekdays: ['1'] }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await window()).weekdays).toEqual([5, 6]);
  });

  it('la fascia di un’altra fioreria risponde 404 e lascia l’evento di sicurezza', async () => {
    const { id } = await addDeliveryWindow(other.owner, {
      start: '13:00',
      end: '15:00',
      weekdays: ['1'],
    });
    await expect(
      updateDeliveryWindowDays(shop.owner, id, { weekdays: ['2'] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await crossTenantEvents(id)).toHaveLength(1);
    const theirs = (await getDeliverySettings(other.owner)).windows.find((w) => w.id === id);
    expect(theirs!.weekdays).toEqual([1]);
    await expect(
      updateDeliveryWindowDays(shop.owner, 'non-un-id', { weekdays: ['2'] }),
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

  it('i giorni chiesti: solo le chiusure che li toccano, con la nota per la fioreria', async () => {
    const early = await addDeliveryClosure(shop.owner, {
      startDate: iso(40),
      endDate: iso(42),
      note: 'Puente',
    });
    const late = await addDeliveryClosure(shop.owner, {
      startDate: iso(50),
      endDate: iso(50),
      note: 'Boda familiar',
    });
    const range = (from: number, to: number) =>
      listDeliveryClosures(shop.staff, {
        from: addDays(today(), from),
        to: addDays(today(), to),
      });
    expect(await range(41, 45)).toEqual([{ startDate: iso(40), endDate: iso(42), note: 'Puente' }]);
    expect((await range(30, 60)).map((c) => c.note)).toEqual(['Puente', 'Boda familiar']);
    expect(await range(43, 49)).toEqual([]);
    expect(await range(60, 30)).toEqual([]);
    expect(
      await listDeliveryClosures(other.owner, {
        from: addDays(today(), 30),
        to: addDays(today(), 60),
      }),
    ).toEqual([]);
    for (const id of [early.id, late.id]) await removeDeliveryClosure(shop.owner, id);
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
