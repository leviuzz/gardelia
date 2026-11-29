import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { addDays, dayOfWeek, todayInTimeZone, toIsoDate, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  addCareContractDates,
  addCarePlant,
  addCustomerAddress,
  changeCareSchedule,
  confirmCareContract,
  createCareContract,
  createCareSlot,
  createCustomer,
  getCareContract,
  getCareSettings,
  previewCareDateSlots,
  updateCareContractDraft,
  updateCareSettings,
  updateCareSlot,
  updatePrimaryLocation,
  type TenantContext,
} from '../src/index';
import { memberScope } from '../src/scope';
import { extendCareVisitsTx } from '../src/services/care-generation';
import { createTestShop, type TestShop } from '../src/testing';

/**
 * Marketplace M6-2b «Date scelte a mano» (ADR-090) nei contratti della fioreria: la bozza tiene le
 * date (senza posti), «Conferma contratto» crea una visita per data (fascia piena: un'altra dello
 * stesso giorno o «Da riprogrammare»; giorno chiuso con «Cancelar»: annullata dalla fioreria),
 * «Aggiungi date» con i controlli stretti, il cambio di calendario nei due versi, il lavoro di ogni
 * giorno che non genera niente, l'isolamento fra fiorerie.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const STAMP = Date.now().toString(36);
const today = (): CalendarDate => todayInTimeZone(TZ);
const iso = (date: CalendarDate) => toIsoDate(date);
const asDb = (date: CalendarDate) => new Date(`${iso(date)}T00:00:00Z`);

let shop: TestShop;
let owner: TenantContext;
let other: TestShop;
let slotCount = 0;

async function setUpOffer(ctx: TenantContext): Promise<void> {
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_dates_${ctx.tenantSlug}`,
    latitude: '21.8818',
    longitude: '-102.2916',
  });
  await updateCareSettings(ctx, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['MONTHLY_1', 'CUSTOM'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: '',
  });
}

/** Una fascia nuova del giorno della settimana di `date`, con `capacity` posti. */
async function slotFor(ctx: TenantContext, date: CalendarDate, capacity = 3) {
  slotCount += 1;
  const time = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  return createCareSlot(ctx, {
    weekday: String(dayOfWeek(date)),
    start: time(300 + slotCount * 15),
    end: time(300 + slotCount * 15 + 15),
    capacity: String(capacity),
  });
}

/** Un cliente con la sede, pronto per un contratto. */
async function customerWithSite(ctx: TenantContext, name: string) {
  const customer = await createCustomer(ctx, {
    type: 'COMPANY',
    displayName: name,
    legalName: null,
    taxId: null,
    email: `fechas-${STAMP}-${name.replace(/\W/g, '').toLowerCase()}@dates.example.test`,
    phone: '+524495550188',
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  });
  const place = await addCustomerAddress(ctx, customer.id, {
    label: name,
    recipientName: '',
    recipientPhone: '',
    addressLine1: 'Av. Universidad 300',
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryNotes: '',
    placeId: `ChIJ_${name.replace(/\W/g, '')}_${STAMP}`,
    latitude: '21.9',
    longitude: '-102.2916',
  });
  return { customerId: customer.id, addressId: place.id };
}

function contractForm(
  addressId: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    customerAddressId: addressId,
    frequency: 'CUSTOM',
    seats: '',
    serviceIds: [],
    contactName: 'Recepción',
    contactPhone: '',
    accessNotes: '',
    notes: '',
    outOfRangeConfirmed: '',
    ...extra,
  };
}

const pick = (date: CalendarDate, slotId: string) => `${iso(date)}|${slotId}`;

/** Una bozza a date con una pianta, confermata se `confirm`. */
async function datedContract(
  ctx: TenantContext,
  name: string,
  dates: readonly string[],
  confirm = true,
) {
  const site = await customerWithSite(ctx, name);
  const contract = await createCareContract(
    ctx,
    site.customerId,
    contractForm(site.addressId, { customDates: dates }),
  );
  await addCarePlant(ctx, contract.id, { name: 'Potos', quantity: '4', size: 'MEDIUM' });
  const generated = confirm ? await confirmCareContract(ctx, contract.id) : null;
  return { ...site, subscriptionId: contract.id, generated };
}

async function visitsOf(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: visite' }, (tx) =>
    tx.careVisit.findMany({
      where: { subscriptionId },
      orderBy: [{ originalDate: 'asc' }],
      select: {
        originalDate: true,
        scheduledDate: true,
        slotId: true,
        status: true,
        cancelReason: true,
        scheduleVersion: true,
      },
    }),
  );
}

/** Occupa tutti i posti di una fascia quel giorno con una visita di un altro contratto. */
async function fillSlot(slotId: string, date: CalendarDate, seats: number, subscriptionId: string) {
  await withSystemContext(db, { reason: 'test: fascia piena' }, (tx) =>
    tx.careVisit.create({
      data: {
        tenantId: owner.tenantId,
        subscriptionId,
        scheduleVersion: 99,
        originalDate: asDb(date),
        scheduledDate: asDb(date),
        slotId,
        startMinutes: 300,
        endMinutes: 315,
        seats,
        status: 'SCHEDULED',
      },
    }),
  );
}

async function blockDay(date: CalendarDate, action: 'CANCEL' | 'MOVE', slotId: string | null) {
  await withSystemContext(db, { reason: 'test: giorno chiuso' }, (tx) =>
    tx.careBlock.create({
      data: {
        tenantId: owner.tenantId,
        startDate: asDb(date),
        endDate: asDb(date),
        slotId,
        label: 'Inventario',
        action,
      },
    }),
  );
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

async function expectField(promise: Promise<unknown>, field: string, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ValidationError);
  expect((error as ValidationError).fieldErrors[field]).toBe(code);
}

beforeAll(async () => {
  shop = await createTestShop(`Florería Fechas ${STAMP}`);
  owner = shop.owner;
  other = await createTestShop(`Florería Fechas B ${STAMP}`);
  await setUpOffer(owner);
  await setUpOffer(other.owner);
});

afterAll(async () => {
  await disconnectDb();
});

describe('date scelte a mano nei contratti della fioreria (M6-2b)', () => {
  it('la bozza tiene le date senza posti; la conferma crea una visita per data', async () => {
    const d1 = addDays(today(), 3);
    const d2 = addDays(today(), 10);
    const d3 = addDays(today(), 40);
    const weekly = await slotFor(owner, d1);
    const later = await slotFor(owner, d3);
    const kit = await datedContract(
      owner,
      'Hotel Fechas',
      [pick(d3, later.id), pick(d1, weekly.id), pick(d2, weekly.id)],
      false,
    );
    // Nella bozza: le date in ordine con la loro fascia, il mese con il prezzo di adesso.
    const draft = await getCareContract(owner, kit.subscriptionId);
    expect(draft.frequency).toBe('CUSTOM');
    expect(draft.customDates.map((item) => item.date)).toEqual([iso(d1), iso(d2), iso(d3)]);
    expect(draft.customDates[0]).toMatchObject({ slotId: weekly.id, weekday: dayOfWeek(d1) });
    expect(draft.slots).toEqual([]);
    expect(draft.current?.monthly).toBeNull();
    expect(draft.dateMonths.reduce((total, month) => total + month.visits, 0)).toBe(3);
    expect(await visitsOf(kit.subscriptionId)).toHaveLength(0);

    const result = await confirmCareContract(owner, kit.subscriptionId);
    expect(result).toEqual({ scheduled: 3, toReschedule: 0, cancelledByBlock: 0 });
    const visits = await visitsOf(kit.subscriptionId);
    expect(visits.map((visit) => [toIsoDate(dateOf(visit.scheduledDate)), visit.slotId])).toEqual([
      [iso(d1), weekly.id],
      [iso(d2), weekly.id],
      [iso(d3), later.id],
    ]);
    const contract = await getCareContract(owner, kit.subscriptionId);
    // Parte dal giorno della conferma; al mese contano le visite del mese.
    expect(contract.startDate).toBe(iso(today()));
    expect(contract.saved?.monthly).toBeNull();
    expect(contract.customDates).toEqual([]);
    expect(contract.dateMonths.reduce((total, month) => total + month.visits, 0)).toBe(3);
    expect(contract.canAddDates).toBe(true);
    // Il lavoro di ogni giorno non genera niente per un contratto a date.
    const extended = await withTenantContext(db, owner, (tx) =>
      extendCareVisitsTx(tx, memberScope(owner), kit.subscriptionId),
    );
    expect(extended).toEqual({ scheduled: 0, toReschedule: 0, cancelledByBlock: 0 });
    expect(await visitsOf(kit.subscriptionId)).toHaveLength(3);
  });

  it('le date si controllano: passate, oltre 12 mesi, fascia di un altro giorno, frequenza', async () => {
    const date = addDays(today(), 5);
    const slot = await slotFor(owner, date);
    const wrongDay = await slotFor(owner, addDays(date, 1));
    const site = await customerWithSite(owner, 'Oficina Controles');
    const create = (dates: readonly string[]) =>
      createCareContract(
        owner,
        site.customerId,
        contractForm(site.addressId, { customDates: dates }),
      );
    await expectField(create([]), 'customDates', 'care_dates_required');
    await expectField(
      create([pick(addDays(today(), -1), slot.id)]),
      'customDates',
      'care_date_past',
    );
    await expectField(
      create([pick(addDays(today(), 400), slot.id)]),
      'customDates',
      'care_date_too_far',
    );
    await expectField(create([pick(date, wrongDay.id)]), 'customDates', 'care_slot_weekday');
    await expectField(
      create([pick(date, slot.id), `${iso(date)}|${wrongDay.id}`]),
      'customDates',
      'care_date_repeated',
    );
    // La fascia di un'altra fioreria non si trova.
    const foreign = await slotFor(other.owner, date);
    await expectField(create([pick(date, foreign.id)]), 'customDates', 'care_date_slot');
    // Senza la frequenza nell'offerta non si crea.
    await updateCareSettings(other.owner, {
      visitFee: '450',
      careFeeSmall: '10',
      careFeeMedium: '20',
      careFeeLarge: '40',
      frequencies: ['MONTHLY_1'],
      maxDistanceKm: '',
      minNoticeHours: '24',
      missedVisitPolicy: 'COUNTS',
      deadPlantPolicy: 'QUOTE',
      paymentDueDays: '10',
      termsText: '',
    });
    const theirs = await customerWithSite(other.owner, 'Cliente sin fechas');
    await expectField(
      createCareContract(
        other.owner,
        theirs.customerId,
        contractForm(theirs.addressId, { customDates: [pick(date, foreign.id)] }),
      ),
      'frequency',
      'care_frequency_unavailable',
    );
    await setUpOffer(other.owner);
  });

  it('alla conferma: fascia piena → un’altra dello stesso giorno o «Da riprogrammare»; giorno chiuso', async () => {
    const busyDay = addDays(today(), 6);
    const fullDay = addDays(today(), 7);
    const closedDay = addDays(today(), 8);
    const small = await slotFor(owner, busyDay, 1);
    const spare = await slotFor(owner, busyDay, 2);
    const only = await slotFor(owner, fullDay, 1);
    const closed = await slotFor(owner, closedDay, 2);
    const filler = await datedContract(owner, 'Cliente que ocupa', [
      pick(addDays(busyDay, 28), spare.id),
    ]);
    await fillSlot(small.id, busyDay, 1, filler.subscriptionId);
    await fillSlot(only.id, fullDay, 1, filler.subscriptionId);
    await blockDay(closedDay, 'CANCEL', null);

    const kit = await datedContract(owner, 'Restaurante Lleno', [
      pick(busyDay, small.id),
      pick(fullDay, only.id),
      pick(closedDay, closed.id),
    ]);
    expect(kit.generated).toEqual({ scheduled: 1, toReschedule: 1, cancelledByBlock: 1 });
    const visits = await visitsOf(kit.subscriptionId);
    expect(visits.map((visit) => [visit.status, visit.cancelReason])).toEqual([
      ['SCHEDULED', null],
      ['TO_RESCHEDULE', null],
      ['CANCELLED', 'SHOP'],
    ]);
    // La fascia piena lascia il posto a un'altra fascia libera dello stesso giorno.
    const moved = visits[0]!;
    expect(iso(dateOf(moved.scheduledDate))).toBe(iso(busyDay));
    expect(moved.slotId).not.toBe(small.id);
    const movedSlot = await withSystemContext(db, { reason: 'test: fascia' }, (tx) =>
      tx.careSlot.findUniqueOrThrow({ where: { id: moved.slotId! }, select: { weekday: true } }),
    );
    expect(movedSlot.weekday).toBe(dayOfWeek(busyDay));
    expect(visits[2]!.slotId).toBe(closed.id);
  });

  it('una data della bozza passata ferma la conferma; si sistema cambiando la bozza', async () => {
    const date = addDays(today(), 4);
    const slot = await slotFor(owner, date);
    const kit = await datedContract(owner, 'Cliente Atrasado', [pick(date, slot.id)], false);
    // La settimana prima (stesso giorno della fascia): ormai passata.
    await withSystemContext(db, { reason: 'test: data passata' }, (tx) =>
      tx.careContractDate.updateMany({
        where: { subscriptionId: kit.subscriptionId },
        data: { date: asDb(addDays(date, -7)) },
      }),
    );
    await expect(confirmCareContract(owner, kit.subscriptionId)).rejects.toMatchObject({
      reason: 'care_draft_date_past',
    });
    await updateCareContractDraft(
      owner,
      kit.subscriptionId,
      contractForm(kit.addressId, { customDates: [pick(date, slot.id)] }),
    );
    await expect(confirmCareContract(owner, kit.subscriptionId)).resolves.toMatchObject({
      scheduled: 1,
    });
  });

  it('«Aggiungi date»: con l’avviso, controlli stretti, le visite subito', async () => {
    const first = addDays(today(), 12);
    const slot = await slotFor(owner, first, 1);
    const kit = await datedContract(owner, 'Oficina Agrega', [pick(first, slot.id)]);
    const added = addDays(first, 7);
    const form = (dates: readonly string[], notified = true) => ({
      customDates: dates,
      ...(notified ? { customerNotified: 'on' } : {}),
    });
    await expectField(
      addCareContractDates(owner, kit.subscriptionId, form([pick(added, slot.id)], false)),
      'customerNotified',
      'care_notice_required',
    );
    // La data già in programma non si rimette.
    await expectField(
      addCareContractDates(owner, kit.subscriptionId, form([pick(first, slot.id)])),
      'customDates',
      'care_date_used',
    );
    // Fascia piena (presa da un altro contratto) o giorno chiuso: niente ripieghi, un errore.
    const full = addDays(first, 14);
    const neighbour = await datedContract(owner, 'Vecino Agrega', [
      pick(addDays(first, 28), slot.id),
    ]);
    await fillSlot(slot.id, full, 1, neighbour.subscriptionId);
    await expectField(
      addCareContractDates(owner, kit.subscriptionId, form([pick(full, slot.id)])),
      'customDates',
      'care_date_slot_full',
    );
    const closed = addDays(first, 21);
    await blockDay(closed, 'MOVE', slot.id);
    await expectField(
      addCareContractDates(owner, kit.subscriptionId, form([pick(closed, slot.id)])),
      'customDates',
      'care_date_blocked',
    );
    // Lo staff non aggiunge date.
    await expect(
      addCareContractDates(shop.staff, kit.subscriptionId, form([pick(added, slot.id)])),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const result = await addCareContractDates(
      owner,
      kit.subscriptionId,
      form([pick(added, slot.id)]),
    );
    expect(result).toEqual({ scheduled: 1, toReschedule: 0, cancelledByBlock: 0 });
    const visits = await visitsOf(kit.subscriptionId);
    expect(
      visits
        .filter((visit) => visit.scheduleVersion !== 99)
        .map((visit) => iso(dateOf(visit.scheduledDate))),
    ).toEqual([iso(first), iso(added)]);
    // Il registro: quante date e i giorni, mai testi né persone.
    const audit = await withSystemContext(db, { reason: 'test: registro' }, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: kit.subscriptionId, action: 'customer_subscription.dates_added' },
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(audit.metadata).toMatchObject({ dates: 1, scheduled: 1, customerNotified: true });
    expect(JSON.stringify(audit.metadata)).not.toMatch(/@|Oficina/);
  });

  it('il calendario delle date: fasce del giorno con il posto, giorno chiuso, data già usata', async () => {
    const date = addDays(today(), 15);
    const free = await slotFor(owner, date, 2);
    const taken = await slotFor(owner, date, 1);
    const kit = await datedContract(owner, 'Cliente Calendario', [pick(date, free.id)]);
    await fillSlot(taken.id, date, 1, kit.subscriptionId);
    const preview = await previewCareDateSlots(owner, {
      date: iso(date),
      subscriptionId: kit.subscriptionId,
    });
    expect(preview?.used).toBe(true);
    const byId = new Map(preview?.slots.map((slot) => [slot.id, slot.available]));
    expect(byId.get(free.id)).toBe(true);
    expect(byId.get(taken.id)).toBe(false);
    // Con due posti per visita la fascia con un posto solo non basta.
    const two = await previewCareDateSlots(owner, { date: iso(addDays(date, 7)), seats: '2' });
    expect(new Map(two?.slots.map((slot) => [slot.id, slot.available])).get(taken.id)).toBe(false);
    const closedDay = addDays(date, 14);
    await blockDay(closedDay, 'CANCEL', null);
    const closed = await previewCareDateSlots(owner, { date: iso(closedDay) });
    expect(closed?.closed).toBe(true);
    expect(closed?.slots.every((slot) => !slot.available)).toBe(true);
    // Fuori dai 12 mesi o una data sbagliata: niente.
    expect(await previewCareDateSlots(owner, { date: iso(addDays(today(), 400)) })).toBeNull();
    expect(await previewCareDateSlots(owner, { date: 'domani' })).toBeNull();
  });

  it('cambio di calendario: verso le date le visite restano; dalle date a una frequenza da un giorno', async () => {
    const start = addDays(today(), 2);
    const monthlySlot = await slotFor(owner, start);
    const site = await customerWithSite(owner, 'Cliente Cambia');
    const contract = await createCareContract(owner, site.customerId, {
      ...contractForm(site.addressId),
      frequency: 'MONTHLY_1',
      slotIds: [monthlySlot.id],
      startDate: iso(start),
    });
    await addCarePlant(owner, contract.id, { name: 'Potos', quantity: '4', size: 'MEDIUM' });
    await confirmCareContract(owner, contract.id);
    const before = await visitsOf(contract.id);
    expect(before.length).toBeGreaterThan(0);

    // Verso le date scelte a mano: nessuna visita toccata né creata, nessun avviso.
    const toDates = await changeCareSchedule(owner, contract.id, {
      frequency: 'CUSTOM',
      seats: '',
    });
    expect(toDates).toEqual({ cancelled: 0, scheduled: 0, toReschedule: 0, cancelledByBlock: 0 });
    const dated = await getCareContract(owner, contract.id);
    expect(dated.frequency).toBe('CUSTOM');
    expect(dated.slots).toEqual([]);
    expect(dated.scheduleVersion).toBe(2);
    expect(await visitsOf(contract.id)).toEqual(before);

    // Poi «Aggiungi date» su un giorno libero (la versione nuova non si scontra con le vecchie).
    const extra = addDays(start, 3);
    const extraSlot = await slotFor(owner, extra);
    await addCareContractDates(owner, contract.id, {
      customDates: [pick(extra, extraSlot.id)],
      customerNotified: 'on',
    });

    // Dalle date di nuovo al mensile: dal giorno scelto le visite di prima si annullano (avviso).
    await expectField(
      changeCareSchedule(owner, contract.id, {
        frequency: 'MONTHLY_1',
        slotIds: [monthlySlot.id],
        startDate: iso(addDays(today(), 1)),
        seats: '',
      }),
      'customerNotified',
      'care_notice_required',
    );
    const back = await changeCareSchedule(owner, contract.id, {
      frequency: 'MONTHLY_1',
      slotIds: [monthlySlot.id],
      startDate: iso(addDays(today(), 1)),
      seats: '',
      customerNotified: 'on',
    });
    expect(back.cancelled).toBeGreaterThan(0);
    expect(back.scheduled).toBeGreaterThan(0);
    const after = await visitsOf(contract.id);
    expect(after.filter((visit) => visit.scheduleVersion === 3).length).toBe(back.scheduled);
    expect(
      after.filter(
        (visit) => visit.status === 'CANCELLED' && visit.cancelReason === 'SCHEDULE_CHANGE',
      ).length,
    ).toBe(back.cancelled);
    // «Aggiungi date» vale solo per i contratti a date.
    await expect(
      addCareContractDates(owner, contract.id, {
        customDates: [pick(addDays(extra, 7), extraSlot.id)],
        customerNotified: 'on',
      }),
    ).rejects.toMatchObject({ reason: 'care_contract_not_custom' });
  });

  it('isolamento: il contratto di un’altra fioreria risponde 404 e lascia l’evento', async () => {
    const date = addDays(today(), 20);
    const slot = await slotFor(owner, date);
    const kit = await datedContract(owner, 'Cliente Aislado', [pick(date, slot.id)]);
    const theirSlot = await slotFor(other.owner, addDays(date, 7));
    await expect(
      addCareContractDates(other.owner, kit.subscriptionId, {
        customDates: [pick(addDays(date, 7), theirSlot.id)],
        customerNotified: 'on',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      previewCareDateSlots(other.owner, { date: iso(date), subscriptionId: kit.subscriptionId }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await crossTenantEvents(kit.subscriptionId)).length).toBeGreaterThanOrEqual(2);
    // Le fasce dell'altra fioreria non entrano nel calendario di questa.
    const mine = await previewCareDateSlots(owner, { date: iso(addDays(date, 7)) });
    expect(mine?.slots.some((item) => item.id === theirSlot.id)).toBe(false);
    // Le Impostazioni contano la bozza a date fra i contratti della fascia.
    const draftDay = addDays(today(), 25);
    const draftSlot = await slotFor(owner, draftDay);
    await datedContract(owner, 'Cliente Borrador', [pick(draftDay, draftSlot.id)], false);
    const settings = await getCareSettings(owner);
    expect(settings.slots.find((item) => item.id === draftSlot.id)?.contracts).toBe(1);
    // ...e il giorno della fascia non cambia finché la bozza la usa.
    const row = settings.slots.find((item) => item.id === draftSlot.id)!;
    await expect(
      updateCareSlot(owner, draftSlot.id, {
        weekday: String((row.weekday + 1) % 7),
        start: row.start,
        end: row.end,
        capacity: String(row.capacity),
      }),
    ).rejects.toMatchObject({ reason: 'care_slot_in_use' });
    expect(new ConflictError('care_slot_in_use')).toBeInstanceOf(ConflictError);
  });
});

function dateOf(value: Date | null): CalendarDate {
  if (!value) throw new Error('visita senza giorno');
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}
