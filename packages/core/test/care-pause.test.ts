import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addCarePeriods,
  addDays,
  carePeriodOf,
  dayOfWeek,
  parseCsv,
  sameCarePeriod,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptCarePortalInvite,
  addCareContractDates,
  addCarePlant,
  addCustomerAddress,
  cancelCareVisit,
  changeCareSchedule,
  changeMyCareVisitDate,
  confirmCareContract,
  createCareBlock,
  createCareContract,
  createCareExtraVisit,
  createCareSlot,
  createCustomer,
  endCareContract,
  exportTenantData,
  getCareContract,
  getCareExtraVisitOptions,
  getCareSettings,
  getCareVisitMoveOptions,
  getCustomerTimeline,
  getMyCareContract,
  getMyCareVisitDateOptions,
  inviteCarePortal,
  listCareContracts,
  moveCareVisit,
  pauseCareContract,
  previewCareBlock,
  previewCareDateSlots,
  resumeCareContract,
  updateCareSettings,
  updateCareSlot,
  updatePrimaryLocation,
  type BuyerContext,
  type CarePortalDeps,
  type MyCareChangeDeps,
  type TenantContext,
} from '../src/index';
import { jobWriteScope, loadJobScope, memberScope } from '../src/scope';
import { issueNextCareChargeTx } from '../src/services/care-charges';
import { extendCareVisitsTx } from '../src/services/care-generation';
import { contextFor, createTestShop, type TestShop } from '../src/testing';

/**
 * La pausa dei contratti di Floral Care (ADR-097): «Metti in pausa» annulla le visite dei suoi
 * giorni (motivo `PAUSE`), la generazione e i posti li saltano, «Riprendi» (o «Annulla la pausa»)
 * rimette le visite con le regole del contratto (anche le date scelte a mano); l'addebito con il
 * credito, Mi Floral Care, la cronologia, l'esportazione, i permessi e l'isolamento fra fiorerie.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const STAMP = Date.now().toString(36);
const today = (): CalendarDate => todayInTimeZone(TZ);
const iso = (date: CalendarDate) => toIsoDate(date);
const asDb = (date: CalendarDate) => new Date(`${iso(date)}T00:00:00Z`);
const dayOf = (date: Date): CalendarDate => ({
  year: date.getUTCFullYear(),
  month: date.getUTCMonth() + 1,
  day: date.getUTCDate(),
});
const monthsAhead = (count: number) => addCarePeriods(carePeriodOf(today()), count);

const mailer = new MemoryMailer();
const portalDeps: CarePortalDeps = {
  mailer,
  appUrl: 'https://gardelia.example.test',
  secret: 'q'.repeat(48),
};
const changeDeps: MyCareChangeDeps = {
  mailer,
  visitUrl: (slug, visitId) => `https://gardelia.example.test/app/${slug}/agenda/visits/${visitId}`,
};

let shop: TestShop;
let owner: TenantContext;
let other: TestShop;
const slotsUsed = new Map<string, number>();

interface Kit {
  readonly subscriptionId: string;
  readonly customerId: string;
  readonly slotId: string;
  readonly number: string;
}

/** Una fascia nuova di 20 minuti in un giorno della settimana, diversa per ogni contratto. */
async function nextSlot(ctx: TenantContext, weekday: number, capacity = 2): Promise<string> {
  const index = (slotsUsed.get(ctx.tenantId) ?? 0) + 1;
  slotsUsed.set(ctx.tenantId, index);
  const time = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const slot = await createCareSlot(ctx, {
    weekday: String(weekday),
    start: time(300 + index * 20),
    end: time(300 + index * 20 + 20),
    capacity: String(capacity),
  });
  return slot.id;
}

async function setUpOffer(ctx: TenantContext): Promise<void> {
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_pause_${ctx.tenantSlug}`,
    latitude: '21.8818',
    longitude: '-102.2916',
  });
  await updateCareSettings(ctx, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['MONTHLY_1', 'WEEKLY', 'CUSTOM'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: '',
  });
}

/** Un cliente con la sede. */
async function customerWithSite(ctx: TenantContext, name: string) {
  const customer = await createCustomer(ctx, {
    type: 'COMPANY',
    displayName: name,
    legalName: null,
    taxId: null,
    email: null,
    phone: '+524495550177',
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
    addressLine1: 'Av. Universidad 400',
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

const baseForm = {
  seats: '',
  contactName: 'Recepción',
  contactPhone: '',
  accessNotes: '',
  notes: '',
  outOfRangeConfirmed: '',
};

/** Un contratto settimanale che parte oggi: le visite oggi, fra 7 giorni, fra 14… */
async function weeklyContract(
  ctx: TenantContext,
  name: string,
  options: { readonly confirm?: boolean; readonly slotId?: string } = {},
): Promise<Kit> {
  const slotId = options.slotId ?? (await nextSlot(ctx, dayOfWeek(today())));
  const site = await customerWithSite(ctx, name);
  const settings = await getCareSettings(ctx);
  const watering = settings.services
    .filter((service) => service.presetKey === 'watering')
    .map((service) => service.id);
  const contract = await createCareContract(ctx, site.customerId, {
    ...baseForm,
    customerAddressId: site.addressId,
    frequency: 'WEEKLY',
    slotIds: [slotId],
    startDate: iso(today()),
    serviceIds: watering,
  });
  await addCarePlant(ctx, contract.id, { name: 'Potos', quantity: '6', size: 'MEDIUM' });
  if (options.confirm !== false) await confirmCareContract(ctx, contract.id);
  const detail = await getCareContract(ctx, contract.id);
  return {
    subscriptionId: contract.id,
    customerId: site.customerId,
    slotId,
    number: detail.numberLabel,
  };
}

async function visitsOf(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: visite' }, (tx) =>
    tx.careVisit.findMany({
      where: { subscriptionId },
      orderBy: [{ originalDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        isExtra: true,
        scheduleVersion: true,
        originalDate: true,
        scheduledDate: true,
        slotId: true,
        status: true,
        cancelReason: true,
      },
    }),
  );
}

/** Le visite ancora da fare (in programma), come «AAAA-MM-GG». */
async function scheduledDays(subscriptionId: string): Promise<string[]> {
  return (await visitsOf(subscriptionId))
    .filter((visit) => visit.status === 'SCHEDULED' && visit.scheduledDate)
    .map((visit) => iso(dayOf(visit.scheduledDate!)));
}

function inRange(day: string, from: CalendarDate, until: CalendarDate): boolean {
  return day >= iso(from) && day <= iso(until);
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

async function auditOf(entityId: string, action: string) {
  return withSystemContext(db, { reason: 'test: registro' }, (tx) =>
    tx.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } }),
  );
}

async function expectField(promise: Promise<unknown>, field: string, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ValidationError);
  expect((error as ValidationError).fieldErrors[field]).toBe(code);
}

async function expectConflict(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ConflictError);
  expect((error as ConflictError).reason).toBe(code);
}

const pauseInput = (start: CalendarDate, until: CalendarDate | null, notified = true) => ({
  startDate: iso(start),
  untilDate: until ? iso(until) : '',
  ...(notified ? { customerNotified: 'on' } : {}),
});
const notice = { customerNotified: 'on' };

beforeAll(async () => {
  shop = await createTestShop(`Florería Pausa ${STAMP}`);
  // Una fioreria reale: gli inviti di Mi Floral Care partono.
  await withSystemContext(db, { reason: 'test: fioreria reale' }, (tx) =>
    tx.tenant.update({
      where: { id: shop.tenant.tenantId },
      data: { mode: 'LIVE', contactEmail: `contacto-${STAMP}@pausa.example.test` },
    }),
  );
  owner = await contextFor(shop.tenant.owner.id, shop.tenant.slug);
  other = await createTestShop(`Florería Pausa B ${STAMP}`);
  await setUpOffer(owner);
  await setUpOffer(other.owner);
});

afterAll(async () => {
  await disconnectDb();
});

describe('la pausa dei contratti di Floral Care (ADR-097)', () => {
  it('una pausa in programma annulla le visite dei suoi giorni; «Annulla la pausa» le rimette', async () => {
    const kit = await weeklyContract(owner, 'Hotel Pausa Programada');
    const start = addDays(today(), 1);
    const until = addDays(today(), 14);
    const paused = await pauseCareContract(owner, kit.subscriptionId, pauseInput(start, until));
    // Le visite di fra 7 e 14 giorni: annullate «In pausa», non si pagano.
    expect(paused).toEqual({ cancelled: 2 });
    const cancelled = (await visitsOf(kit.subscriptionId)).filter(
      (visit) => visit.status === 'CANCELLED',
    );
    expect(cancelled.map((visit) => [iso(dayOf(visit.originalDate)), visit.cancelReason])).toEqual([
      [iso(addDays(today(), 7)), 'PAUSE'],
      [iso(addDays(today(), 14)), 'PAUSE'],
    ]);
    expect(
      (await scheduledDays(kit.subscriptionId)).some((day) => inRange(day, start, until)),
    ).toBe(false);

    const contract = await getCareContract(owner, kit.subscriptionId);
    expect(contract.pause).toEqual({ startDate: iso(start), lastDay: iso(until), running: false });
    expect(contract.canResume).toBe(true);
    expect(contract.pauseForm).toBeNull();
    // Il contratto resta attivo e la sua fine non si sposta.
    expect(contract.status).toBe('ACTIVE');
    expect(contract.endDate).toBeNull();
    const list = await listCareContracts(owner, { q: kit.number });
    expect(list.items.find((item) => item.id === kit.subscriptionId)?.pause).toBe('SCHEDULED');

    // Il lavoro di ogni giorno non rimette niente nei giorni di pausa.
    const extended = await withTenantContext(db, owner, (tx) =>
      extendCareVisitsTx(tx, memberScope(owner), kit.subscriptionId),
    );
    expect(extended.scheduled).toBe(0);
    expect(
      (await scheduledDays(kit.subscriptionId)).some((day) => inRange(day, start, until)),
    ).toBe(false);

    // «Annulla la pausa» prima che cominci: la pausa diventa vuota e le visite tornano.
    const resumed = await resumeCareContract(owner, kit.subscriptionId, notice);
    expect(resumed).toEqual({
      cancelledBeforeStart: true,
      scheduled: 2,
      toReschedule: 0,
      cancelledByBlock: 0,
    });
    const days = await scheduledDays(kit.subscriptionId);
    expect(days).toContain(iso(addDays(today(), 7)));
    expect(days).toContain(iso(addDays(today(), 14)));
    // Le visite annullate dalla pausa restano com'erano (la storia), una visita per giorno.
    expect(new Set(days).size).toBe(days.length);
    const after = await getCareContract(owner, kit.subscriptionId);
    expect(after.pause).toBeNull();
    expect(after.canResume).toBe(false);
    expect(after.pauseForm).toMatchObject({ min: iso(today()) });
    expect(
      (await listCareContracts(owner, { q: kit.number })).items.find(
        (item) => item.id === kit.subscriptionId,
      )?.pause,
    ).toBeNull();
    const pauseAudit = await auditOf(kit.subscriptionId, 'customer_subscription.care_paused');
    expect(pauseAudit[0]?.metadata).toMatchObject({
      number: kit.number,
      startDate: iso(start),
      untilDate: iso(until),
      cancelled: 2,
      customerNotified: true,
    });
    const resumeAudit = await auditOf(kit.subscriptionId, 'customer_subscription.care_resumed');
    expect(resumeAudit[0]?.metadata).toMatchObject({
      cancelledBeforeStart: true,
      scheduled: 2,
      customerNotified: true,
    });
  });

  it('una pausa in corso senza fine: «Riprendi» rimette le visite da oggi', async () => {
    const kit = await weeklyContract(owner, 'Oficina Pausa en Curso');
    const before = await scheduledDays(kit.subscriptionId);
    const paused = await pauseCareContract(owner, kit.subscriptionId, pauseInput(today(), null));
    expect(paused.cancelled).toBe(before.length);
    expect(await scheduledDays(kit.subscriptionId)).toEqual([]);
    // La pausa è cominciata qualche giorno fa (il servizio la mette da oggi).
    await withSystemContext(db, { reason: 'test: pausa cominciata' }, (tx) =>
      tx.customerSubscriptionPause.updateMany({
        where: { subscriptionId: kit.subscriptionId },
        data: { startDate: asDb(addDays(today(), -3)) },
      }),
    );
    const contract = await getCareContract(owner, kit.subscriptionId);
    expect(contract.pause).toEqual({
      startDate: iso(addDays(today(), -3)),
      lastDay: null,
      running: true,
    });
    expect(
      (await listCareContracts(owner, { q: kit.number })).items.find(
        (item) => item.id === kit.subscriptionId,
      )?.pause,
    ).toBe('RUNNING');

    const resumed = await resumeCareContract(owner, kit.subscriptionId, notice);
    expect(resumed.cancelledBeforeStart).toBe(false);
    expect(resumed.scheduled).toBe(before.length);
    expect(await scheduledDays(kit.subscriptionId)).toEqual(before);
    const row = await withSystemContext(db, { reason: 'test: pausa' }, (tx) =>
      tx.customerSubscriptionPause.findFirstOrThrow({
        where: { subscriptionId: kit.subscriptionId },
      }),
    );
    expect(iso(dayOf(row.resumeDate!))).toBe(iso(today()));
    expect(row.endedAt).not.toBeNull();
    expect(row.endedByKind).toBe('SHOP');
  });

  it('le regole: da oggi, la fine dopo l’inizio, l’avviso, una pausa alla volta', async () => {
    const kit = await weeklyContract(owner, 'Oficina Reglas Pausa');
    await expectField(
      pauseCareContract(owner, kit.subscriptionId, pauseInput(addDays(today(), -1), null)),
      'startDate',
      'care_pause_past',
    );
    await expectField(
      pauseCareContract(
        owner,
        kit.subscriptionId,
        pauseInput(addDays(today(), 5), addDays(today(), 3)),
      ),
      'untilDate',
      'care_pause_until_before_start',
    );
    await expectField(
      pauseCareContract(owner, kit.subscriptionId, pauseInput(today(), null, false)),
      'customerNotified',
      'care_notice_required',
    );
    await expectConflict(resumeCareContract(owner, kit.subscriptionId, notice), 'care_pause_none');
    // La visita di oggi è fatta: la pausa comincia dal giorno dopo.
    await withSystemContext(db, { reason: 'test: visita fatta' }, (tx) =>
      tx.careVisit.updateMany({
        where: { subscriptionId: kit.subscriptionId, scheduledDate: asDb(today()) },
        data: { status: 'DONE', startedAt: new Date(), finishedAt: new Date() },
      }),
    );
    await expectField(
      pauseCareContract(owner, kit.subscriptionId, pauseInput(today(), null)),
      'startDate',
      'care_pause_after_visit',
    );
    expect((await getCareContract(owner, kit.subscriptionId)).pauseForm?.min).toBe(
      iso(addDays(today(), 1)),
    );
    await pauseCareContract(owner, kit.subscriptionId, pauseInput(addDays(today(), 1), null));
    await expectConflict(
      pauseCareContract(owner, kit.subscriptionId, pauseInput(addDays(today(), 30), null)),
      'care_pause_exists',
    );
    await expectField(
      resumeCareContract(owner, kit.subscriptionId, {}),
      'customerNotified',
      'care_notice_required',
    );
    await resumeCareContract(owner, kit.subscriptionId, notice);
    await expectConflict(resumeCareContract(owner, kit.subscriptionId, notice), 'care_pause_none');
    // Una bozza non si mette in pausa.
    const draft = await weeklyContract(owner, 'Oficina Borrador Pausa', { confirm: false });
    await expectConflict(
      pauseCareContract(owner, draft.subscriptionId, pauseInput(today(), null)),
      'care_contract_not_editable',
    );
  });

  it('nessuna visita nei giorni di pausa: spostare, visita extra e le loro proposte', async () => {
    const kit = await weeklyContract(owner, 'Hotel Sin Visitas en Pausa');
    const start = addDays(today(), 1);
    const until = addDays(today(), 10);
    await pauseCareContract(owner, kit.subscriptionId, pauseInput(start, until));
    const visitToday = (await visitsOf(kit.subscriptionId)).find(
      (visit) => visit.status === 'SCHEDULED' && iso(dayOf(visit.scheduledDate!)) === iso(today()),
    )!;

    const moves = await getCareVisitMoveOptions(owner, visitToday.id);
    expect(moves.options.some((option) => inRange(option.date, start, until))).toBe(false);
    await expectField(
      moveCareVisit(owner, visitToday.id, {
        date: iso(addDays(today(), 7)),
        slotId: kit.slotId,
        customerNotified: 'on',
      }),
      'date',
      'care_date_paused',
    );

    const extras = await getCareExtraVisitOptions(owner, kit.subscriptionId);
    expect(extras.options.length).toBeGreaterThan(0);
    expect(extras.options.some((option) => inRange(option.date, start, until))).toBe(false);
    const extra = (date: CalendarDate) =>
      createCareExtraVisit(owner, kit.subscriptionId, {
        kind: 'EXTRA',
        placement: 'TIME',
        date: iso(date),
        start: '10:00',
        end: '11:00',
        fee: 'FREE',
      });
    await expectField(extra(addDays(today(), 5)), 'date', 'care_date_paused');
    // Il giorno dopo la pausa va.
    await expect(extra(addDays(until, 1))).resolves.toMatchObject({ visitId: expect.any(String) });
  });

  it('un giorno chiuso con «Mover» non sposta le visite nei giorni di pausa', async () => {
    // Una fioreria a parte: il blocco di tutto il giorno tocca solo questo contratto.
    const alone = await createTestShop(`Florería Pausa Bloqueo ${STAMP}`);
    await setUpOffer(alone.owner);
    const kit = await weeklyContract(alone.owner, 'Hotel Bloqueo y Pausa');
    // L'unica altra fascia è il giorno dopo quello delle visite: senza la pausa, la visita
    // bloccata andrebbe lì (il giorno più vicino).
    await nextSlot(alone.owner, dayOfWeek(addDays(today(), 1)));
    const start = addDays(today(), 8);
    const until = addDays(today(), 13);
    await pauseCareContract(alone.owner, kit.subscriptionId, pauseInput(start, until));
    const blocked = addDays(today(), 7);
    const visit = (await visitsOf(kit.subscriptionId)).find(
      (row) => row.status === 'SCHEDULED' && iso(dayOf(row.scheduledDate!)) === iso(blocked),
    )!;
    const input = {
      startDate: iso(blocked),
      endDate: iso(blocked),
      slotId: '',
      label: 'Inventario',
      action: 'MOVE',
    };
    const preview = await previewCareBlock(alone.owner, input);
    await createCareBlock(
      alone.owner,
      { ...input, plan: preview.plan, customerNotified: 'on' },
      null,
    );
    const after = (await visitsOf(kit.subscriptionId)).find((row) => row.id === visit.id)!;
    expect(['SCHEDULED', 'TO_RESCHEDULE']).toContain(after.status);
    if (after.status === 'SCHEDULED') {
      const day = iso(dayOf(after.scheduledDate!));
      expect(day).not.toBe(iso(blocked));
      expect(inRange(day, start, until)).toBe(false);
    }
  });

  it('una fascia con meno posti non sposta le visite nei giorni di pausa', async () => {
    const alone = await createTestShop(`Florería Pausa Franja ${STAMP}`);
    await setUpOffer(alone.owner);
    const shared = await createCareSlot(alone.owner, {
      weekday: String(dayOfWeek(today())),
      start: '20:00',
      end: '20:20',
      capacity: '2',
    });
    const first = await weeklyContract(alone.owner, 'Oficina Primera Franja', {
      slotId: shared.id,
    });
    const paused = await weeklyContract(alone.owner, 'Oficina Franja y Pausa', {
      slotId: shared.id,
    });
    // L'unica altra fascia è il giorno dopo quello delle visite: senza la pausa, le visite che
    // non ci stanno più andrebbero lì (il giorno più vicino).
    await nextSlot(alone.owner, dayOfWeek(addDays(today(), 1)));
    const start = addDays(today(), 8);
    const until = addDays(today(), 13);
    await pauseCareContract(alone.owner, paused.subscriptionId, pauseInput(start, until));
    // Un posto solo: le visite del secondo contratto si spostano.
    const rebooked = await updateCareSlot(alone.owner, shared.id, {
      weekday: String(dayOfWeek(today())),
      start: '20:00',
      end: '20:20',
      capacity: '1',
      customerNotified: 'on',
    });
    expect(rebooked.moved + rebooked.toReschedule).toBeGreaterThan(0);
    const visits = (await visitsOf(paused.subscriptionId)).filter(
      (row) => row.status === 'SCHEDULED' && row.scheduledDate,
    );
    expect(visits.some((row) => inRange(iso(dayOf(row.scheduledDate!)), start, until))).toBe(false);
    // Il primo contratto tiene il suo posto.
    expect((await scheduledDays(first.subscriptionId)).length).toBeGreaterThan(0);
  });

  it('date scelte a mano: la pausa le annulla, «Riprendi» le rimette nella loro fascia', async () => {
    const d1 = addDays(today(), 2);
    const d2 = addDays(today(), 5);
    const d3 = addDays(today(), 9);
    const slots = new Map<string, string>();
    for (const date of [d1, d2, d3, addDays(today(), 6), addDays(today(), 20)]) {
      slots.set(iso(date), await nextSlot(owner, dayOfWeek(date), 3));
    }
    const pick = (date: CalendarDate) => `${iso(date)}|${slots.get(iso(date))}`;
    const site = await customerWithSite(owner, 'Hotel Fechas en Pausa');
    const contract = await createCareContract(owner, site.customerId, {
      ...baseForm,
      customerAddressId: site.addressId,
      frequency: 'CUSTOM',
      serviceIds: [],
      customDates: [pick(d1), pick(d2), pick(d3)],
    });
    await addCarePlant(owner, contract.id, { name: 'Potos', quantity: '3', size: 'SMALL' });
    await confirmCareContract(owner, contract.id);
    // La seconda data è rimasta senza posto: «Da riprogrammare».
    await withSystemContext(db, { reason: 'test: da riprogrammare' }, (tx) =>
      tx.careVisit.updateMany({
        where: { subscriptionId: contract.id, originalDate: asDb(d2) },
        data: {
          status: 'TO_RESCHEDULE',
          scheduledDate: null,
          slotId: null,
          startMinutes: null,
          endMinutes: null,
        },
      }),
    );

    const paused = await pauseCareContract(
      owner,
      contract.id,
      pauseInput(addDays(today(), 4), addDays(today(), 9)),
    );
    expect(paused).toEqual({ cancelled: 2 });
    expect(await scheduledDays(contract.id)).toEqual([iso(d1)]);
    expect(
      (await visitsOf(contract.id)).filter((visit) => visit.status === 'TO_RESCHEDULE'),
    ).toEqual([]);
    // «Aggiungi date» non va nei giorni di pausa (il calendario lo dice); dopo la pausa sì.
    const preview = await previewCareDateSlots(owner, {
      date: iso(addDays(today(), 6)),
      subscriptionId: contract.id,
    });
    expect(preview).toMatchObject({ paused: true });
    expect(
      await previewCareDateSlots(owner, {
        date: iso(addDays(today(), 20)),
        subscriptionId: contract.id,
      }),
    ).toMatchObject({ paused: false });
    await expectField(
      addCareContractDates(owner, contract.id, {
        customDates: [pick(addDays(today(), 6))],
        customerNotified: 'on',
      }),
      'customDates',
      'care_date_paused',
    );
    await addCareContractDates(owner, contract.id, {
      customDates: [pick(addDays(today(), 20))],
      customerNotified: 'on',
    });

    const resumed = await resumeCareContract(owner, contract.id, notice);
    // La data con il posto torna nella sua fascia; quella da riprogrammare torna da riprogrammare.
    expect(resumed).toEqual({
      cancelledBeforeStart: true,
      scheduled: 1,
      toReschedule: 1,
      cancelledByBlock: 0,
    });
    const visits = (await visitsOf(contract.id)).filter((visit) => visit.status === 'SCHEDULED');
    expect(visits.map((visit) => [iso(dayOf(visit.scheduledDate!)), visit.slotId])).toEqual([
      [iso(d1), slots.get(iso(d1))],
      [iso(d3), slots.get(iso(d3))],
      [iso(addDays(today(), 20)), slots.get(iso(addDays(today(), 20)))],
    ]);
    expect(
      (await visitsOf(contract.id))
        .filter((visit) => visit.status === 'TO_RESCHEDULE')
        .map((visit) => iso(dayOf(visit.originalDate))),
    ).toEqual([iso(d2)]);
    // Una seconda pausa e una seconda ripresa non rimettono due volte la stessa data.
    await pauseCareContract(owner, contract.id, pauseInput(addDays(today(), 8), null));
    await resumeCareContract(owner, contract.id, notice);
    expect(await scheduledDays(contract.id)).toEqual([iso(d1), iso(d3), iso(addDays(today(), 20))]);
  });

  it('date scelte a mano: una seconda pausa rimette solo le sue visite, nel giorno in cui sono', async () => {
    const d1 = addDays(today(), 10);
    const d2 = addDays(today(), 17);
    const moved = addDays(today(), 12);
    const slots = new Map<string, string>();
    for (const date of [d1, d2, moved]) {
      slots.set(iso(date), await nextSlot(owner, dayOfWeek(date), 3));
    }
    const pick = (date: CalendarDate) => `${iso(date)}|${slots.get(iso(date))}`;
    const site = await customerWithSite(owner, 'Hotel Dos Pausas');
    const contract = await createCareContract(owner, site.customerId, {
      ...baseForm,
      customerAddressId: site.addressId,
      frequency: 'CUSTOM',
      serviceIds: [],
      customDates: [pick(d1), pick(d2)],
    });
    await addCarePlant(owner, contract.id, { name: 'Potos', quantity: '2', size: 'SMALL' });
    await confirmCareContract(owner, contract.id);
    // Prima pausa, annullata prima che cominci: le due date tornano.
    await pauseCareContract(owner, contract.id, pauseInput(addDays(today(), 5), null));
    expect((await resumeCareContract(owner, contract.id, notice)).scheduled).toBe(2);
    // La fioreria sposta la prima visita e cancella la seconda.
    const live = (await visitsOf(contract.id)).filter((visit) => visit.status === 'SCHEDULED');
    const first = live.find((visit) => iso(dayOf(visit.originalDate)) === iso(d1))!;
    const second = live.find((visit) => iso(dayOf(visit.originalDate)) === iso(d2))!;
    await moveCareVisit(owner, first.id, {
      date: iso(moved),
      slotId: slots.get(iso(moved)),
      customerNotified: 'on',
    });
    await cancelCareVisit(owner, second.id, { reason: 'SHOP', customerNotified: 'on' });

    // La seconda pausa annulla solo la visita spostata; «Annulla la pausa» la rimette una volta,
    // nel giorno e nella fascia dove era: né la riga della prima pausa né la visita cancellata.
    expect(
      await pauseCareContract(owner, contract.id, pauseInput(addDays(today(), 5), null)),
    ).toEqual({ cancelled: 1 });
    expect(await resumeCareContract(owner, contract.id, notice)).toEqual({
      cancelledBeforeStart: true,
      scheduled: 1,
      toReschedule: 0,
      cancelledByBlock: 0,
    });
    const open = (await visitsOf(contract.id)).filter(
      (visit) => visit.status === 'SCHEDULED' || visit.status === 'TO_RESCHEDULE',
    );
    expect(
      open.map((visit) => [
        iso(dayOf(visit.originalDate)),
        visit.status,
        iso(dayOf(visit.scheduledDate!)),
        visit.slotId,
      ]),
    ).toEqual([[iso(d1), 'SCHEDULED', iso(moved), slots.get(iso(moved))]]);
  });

  it('una visita spostata nei giorni della pausa torna nel giorno in cui era', async () => {
    const kit = await weeklyContract(owner, 'Oficina Visita Movida');
    const nextDaySlot = await nextSlot(owner, dayOfWeek(addDays(today(), 1)));
    const week = addDays(today(), 7);
    const moved = addDays(today(), 8);
    const visit = (await visitsOf(kit.subscriptionId)).find(
      (row) => row.status === 'SCHEDULED' && iso(dayOf(row.scheduledDate!)) === iso(week),
    )!;
    await moveCareVisit(owner, visit.id, {
      date: iso(moved),
      slotId: nextDaySlot,
      customerNotified: 'on',
    });
    // La pausa comincia il giorno dove è stata spostata (la sua data del calendario è prima).
    expect(
      await pauseCareContract(owner, kit.subscriptionId, pauseInput(moved, addDays(moved, 2))),
    ).toEqual({ cancelled: 1 });
    expect(await resumeCareContract(owner, kit.subscriptionId, notice)).toEqual({
      cancelledBeforeStart: true,
      scheduled: 1,
      toReschedule: 0,
      cancelledByBlock: 0,
    });
    const back = (await visitsOf(kit.subscriptionId)).filter(
      (row) => row.status === 'SCHEDULED' && iso(dayOf(row.originalDate)) === iso(week),
    );
    expect(back.map((row) => [iso(dayOf(row.scheduledDate!)), row.slotId])).toEqual([
      [iso(moved), nextDaySlot],
    ]);
  });

  it('durante una pausa il calendario non cambia: prima si riprende o si annulla', async () => {
    const kit = await weeklyContract(owner, 'Oficina Calendario en Pausa');
    const otherDay = await nextSlot(owner, dayOfWeek(addDays(today(), 2)));
    const change = {
      frequency: 'WEEKLY',
      slotIds: [otherDay],
      startDate: iso(addDays(today(), 1)),
      seats: '',
      customerNotified: 'on',
    };
    await pauseCareContract(
      owner,
      kit.subscriptionId,
      pauseInput(addDays(today(), 3), addDays(today(), 10)),
    );
    await expectConflict(
      changeCareSchedule(owner, kit.subscriptionId, change),
      'care_pause_schedule',
    );
    expect((await getCareContract(owner, kit.subscriptionId)).scheduleVersion).toBe(1);
    await resumeCareContract(owner, kit.subscriptionId, notice);
    await expect(changeCareSchedule(owner, kit.subscriptionId, change)).resolves.toMatchObject({
      scheduled: expect.any(Number),
    });
    expect((await getCareContract(owner, kit.subscriptionId)).scheduleVersion).toBe(2);
  });

  it('una pausa dopo un cambio di calendario che parte più avanti: «Riprendi» non anticipa il calendario nuovo', async () => {
    const kit = await weeklyContract(owner, 'Oficina Cambio y Pausa');
    const newDay = await nextSlot(owner, dayOfWeek(addDays(today(), 2)));
    const effective = addDays(today(), 10);
    await changeCareSchedule(owner, kit.subscriptionId, {
      frequency: 'WEEKLY',
      slotIds: [newDay],
      startDate: iso(effective),
      seats: '',
      customerNotified: 'on',
    });
    const open = async () =>
      (await visitsOf(kit.subscriptionId))
        .filter((visit) => visit.status === 'SCHEDULED')
        .map((visit) => [iso(dayOf(visit.scheduledDate!)), visit.scheduleVersion] as const);
    const before = await open();
    // Le visite del calendario di prima fino al giorno scelto, quelle nuove da lì.
    expect(before.some(([, version]) => version === 1)).toBe(true);
    expect(before.some(([day, version]) => version === 2 && day < iso(effective))).toBe(false);

    await pauseCareContract(owner, kit.subscriptionId, pauseInput(addDays(today(), 1), null));
    const resumed = await resumeCareContract(owner, kit.subscriptionId, notice);
    expect(resumed.cancelledBeforeStart).toBe(true);
    // Tornano le stesse visite, ognuna con la sua versione; nessuna del calendario nuovo prima.
    expect(await open()).toEqual(before);
  });

  it('una visita extra nei giorni della pausa la ferma; il modulo la mostra', async () => {
    const kit = await weeklyContract(owner, 'Hotel Extra y Pausa');
    const extraDay = addDays(today(), 5);
    await createCareExtraVisit(owner, kit.subscriptionId, {
      kind: 'EXTRA',
      placement: 'TIME',
      date: iso(extraDay),
      start: '10:00',
      end: '11:00',
      fee: 'FREE',
    });
    const form = (await getCareContract(owner, kit.subscriptionId)).pauseForm;
    expect(form?.extraDates).toEqual([iso(extraDay)]);
    expect(form?.visitDates).not.toContain(iso(extraDay));
    await expectConflict(
      pauseCareContract(
        owner,
        kit.subscriptionId,
        pauseInput(addDays(today(), 3), addDays(today(), 6)),
      ),
      'care_pause_extra_visit',
    );
    expect((await getCareContract(owner, kit.subscriptionId)).pause).toBeNull();
    // Una pausa che comincia dopo va, e la visita extra resta.
    await pauseCareContract(
      owner,
      kit.subscriptionId,
      pauseInput(addDays(today(), 6), addDays(today(), 8)),
    );
    const extras = (await visitsOf(kit.subscriptionId)).filter((visit) => visit.isExtra);
    expect(extras.map((visit) => [visit.status, iso(dayOf(visit.scheduledDate!))])).toEqual([
      ['SCHEDULED', iso(extraDay)],
    ]);
  });

  it('una fine prima di una pausa in programma la toglie', async () => {
    const kit = await weeklyContract(owner, 'Oficina Fin antes de la Pausa');
    await pauseCareContract(owner, kit.subscriptionId, pauseInput(addDays(today(), 20), null));
    await endCareContract(owner, kit.subscriptionId, {
      endDate: iso(addDays(today(), 10)),
      customerNotified: 'on',
    });
    const contract = await getCareContract(owner, kit.subscriptionId);
    expect(contract.pause).toBeNull();
    expect(contract.canResume).toBe(false);
    expect(
      (await listCareContracts(owner, { q: kit.number })).items.find(
        (item) => item.id === kit.subscriptionId,
      )?.pause,
    ).toBeNull();
    const row = await withSystemContext(db, { reason: 'test: pausa' }, (tx) =>
      tx.customerSubscriptionPause.findFirstOrThrow({
        where: { subscriptionId: kit.subscriptionId },
      }),
    );
    expect(iso(dayOf(row.resumeDate!))).toBe(iso(addDays(today(), 20)));
    expect(iso(dayOf(row.startDate))).toBe(iso(addDays(today(), 20)));
    expect(row.endedAt).not.toBeNull();
    // Nella cronologia è una pausa annullata.
    const timeline = await getCustomerTimeline(owner, kit.customerId);
    expect(
      timeline.events.some(
        (event) => event.kind === 'care_contract' && event.event === 'PAUSE_CANCELLED',
      ),
    ).toBe(true);
  });

  it('«Riprendi»: una visita che torna in un giorno chiuso con «Cancelar» si conta a parte', async () => {
    const kit = await weeklyContract(owner, 'Hotel Bloqueo al Reanudar');
    const week = addDays(today(), 7);
    await pauseCareContract(
      owner,
      kit.subscriptionId,
      pauseInput(addDays(today(), 1), addDays(today(), 14)),
    );
    // Il giorno della prima visita della pausa si chiude (solo la fascia di questo contratto).
    const input = {
      startDate: iso(week),
      endDate: iso(week),
      slotId: kit.slotId,
      label: 'Mantenimiento',
      action: 'CANCEL',
    };
    const preview = await previewCareBlock(owner, input);
    await createCareBlock(owner, { ...input, plan: preview.plan, customerNotified: 'on' }, null);

    const resumed = await resumeCareContract(owner, kit.subscriptionId, notice);
    expect(resumed).toEqual({
      cancelledBeforeStart: true,
      scheduled: 1,
      toReschedule: 0,
      cancelledByBlock: 1,
    });
    const rows = (await visitsOf(kit.subscriptionId)).filter(
      (visit) => iso(dayOf(visit.originalDate)) === iso(week),
    );
    expect(rows.map((visit) => [visit.status, visit.cancelReason])).toEqual([
      ['CANCELLED', 'PAUSE'],
      ['CANCELLED', 'SHOP'],
    ]);
    const audit = await auditOf(kit.subscriptionId, 'customer_subscription.care_resumed');
    expect(audit[0]?.metadata).toMatchObject({ scheduled: 1, cancelledByBlock: 1 });
  });

  it('una pausa da oggi ripresa oggi è «ripresa» anche nella cronologia', async () => {
    const kit = await weeklyContract(owner, 'Oficina Pausa de Hoy');
    await pauseCareContract(owner, kit.subscriptionId, pauseInput(today(), null));
    const resumed = await resumeCareContract(owner, kit.subscriptionId, notice);
    expect(resumed.cancelledBeforeStart).toBe(false);
    const timeline = await getCustomerTimeline(owner, kit.customerId);
    const care = timeline.events
      .filter((event) => event.kind === 'care_contract')
      .map((event) => (event.kind === 'care_contract' ? [event.event, event.date] : null));
    expect(care).toEqual(
      expect.arrayContaining([
        ['PAUSED', iso(today())],
        ['RESUMED', iso(today())],
      ]),
    );
    expect(care.some((event) => event?.[0] === 'PAUSE_CANCELLED')).toBe(false);
  });

  it('l’addebito: una visita già contata e annullata dalla pausa è un credito il mese dopo', async () => {
    const kit = await weeklyContract(owner, 'Oficina Credito Pausa');
    const visitToday = (await visitsOf(kit.subscriptionId)).find(
      (visit) => visit.status === 'SCHEDULED' && iso(dayOf(visit.scheduledDate!)) === iso(today()),
    )!;
    // Solo oggi: la visita di oggi era nel cargo del mese (emesso alla conferma).
    expect(
      await pauseCareContract(owner, kit.subscriptionId, pauseInput(today(), today())),
    ).toEqual({ cancelled: 1 });
    const next = monthsAhead(1);
    await withTenantContext(db, { tenantId: owner.tenantId, userId: null }, async (tx) => {
      const job = await loadJobScope(tx, owner.tenantId, 'care.charges.issue');
      if (!job) throw new Error('fioreria non attiva');
      return issueNextCareChargeTx(tx, jobWriteScope(job), kit.subscriptionId, { today: next });
    });
    const charges = await withSystemContext(db, { reason: 'test: cargos' }, (tx) =>
      tx.careCharge.findMany({
        where: { subscriptionId: kit.subscriptionId },
        include: { lines: true },
      }),
    );
    const nextCharge = charges.find((charge) => sameCarePeriod(dayOf(charge.period), next));
    const credits = (nextCharge?.lines ?? []).filter((line) => line.kind === 'VISIT_CREDIT');
    expect(credits.map((line) => [line.visitId, line.creditReason])).toContainEqual([
      visitToday.id,
      'PAUSE',
    ]);
    expect(credits.every((line) => line.creditReason === 'PAUSE')).toBe(true);
  });

  it('Mi Floral Care: la persona vede la pausa e «Cambiar fecha» non va nei giorni di pausa', async () => {
    const kit = await weeklyContract(owner, 'Hotel Portal Pausa');
    // Un'altra fascia il giorno dopo quello delle visite, per «Cambiar fecha».
    const nextDaySlot = await nextSlot(owner, dayOfWeek(addDays(today(), 1)));
    // Una visita (fra 7, 14 o 21 giorni) con il giorno dopo nello stesso mese.
    const visitDay = [7, 14, 21]
      .map((days) => addDays(today(), days))
      .find((day) => sameCarePeriod(day, addDays(day, 1)))!;
    const target = addDays(visitDay, 1);
    const user = await createTestUser(db);
    const invite = await inviteCarePortal(
      owner,
      kit.subscriptionId,
      { email: user.email, scope: 'CONTRACT', canSeeMoney: 'on' },
      portalDeps,
    );
    const buyer: BuyerContext = { userId: user.id, country: 'MX' };
    await acceptCarePortalInvite({
      secret: portalDeps.secret,
      token: invite.url.split('/').pop() ?? '',
      buyer,
      userEmail: user.email,
    });
    expect((await getMyCareContract(buyer, kit.subscriptionId)).pause).toBeNull();

    await pauseCareContract(owner, kit.subscriptionId, pauseInput(target, target));
    const mine = await getMyCareContract(buyer, kit.subscriptionId);
    expect(mine.pause).toEqual({ startDate: iso(target), lastDay: iso(target), running: false });
    const visit = (await visitsOf(kit.subscriptionId)).find(
      (row) => row.status === 'SCHEDULED' && iso(dayOf(row.scheduledDate!)) === iso(visitDay),
    )!;
    const options = await getMyCareVisitDateOptions(buyer, kit.subscriptionId, visit.id);
    expect(options.problem).toBeNull();
    expect(options.options.some((option) => option.date === iso(target))).toBe(false);
    await expectField(
      changeMyCareVisitDate(
        buyer,
        kit.subscriptionId,
        visit.id,
        { date: iso(target), slotId: nextDaySlot },
        changeDeps,
      ),
      'date',
      'care_date_paused',
    );
  });

  it('il database: la pausa solo sulle visite che ha annullato, della stessa fioreria; la fioreria si cancella', async () => {
    const gone = await createTestShop(`Florería Pausa Se Va ${STAMP}`);
    await setUpOffer(gone.owner);
    const kit = await weeklyContract(gone.owner, 'Hotel Pausa que se Va');
    await pauseCareContract(gone.owner, kit.subscriptionId, pauseInput(addDays(today(), 1), null));
    const system = <T>(fn: Parameters<typeof withSystemContext<T>>[2]) =>
      withSystemContext(db, { reason: 'test: pausa nel database' }, fn);
    const paused = await system((tx) =>
      tx.careVisit.findMany({
        where: { subscriptionId: kit.subscriptionId, cancelReason: 'PAUSE' },
        select: { id: true, pauseId: true },
      }),
    );
    expect(paused.length).toBeGreaterThan(0);
    expect(paused.every((row) => row.pauseId !== null)).toBe(true);
    const pauseId = paused[0]!.pauseId!;
    // Una visita non annullata dalla pausa non la porta (CHECK).
    const live = (await visitsOf(kit.subscriptionId)).find((row) => row.status === 'SCHEDULED')!;
    await expect(
      system((tx) => tx.careVisit.updateMany({ where: { id: live.id }, data: { pauseId } })),
    ).rejects.toThrow();
    // La pausa di un'altra fioreria no (chiave composita).
    const theirs = await weeklyContract(other.owner, 'Hotel Otra Pausa');
    await pauseCareContract(
      other.owner,
      theirs.subscriptionId,
      pauseInput(addDays(today(), 1), null),
    );
    const theirPause = await system((tx) =>
      tx.customerSubscriptionPause.findFirstOrThrow({
        where: { subscriptionId: theirs.subscriptionId },
      }),
    );
    await expect(
      system((tx) =>
        tx.careVisit.updateMany({
          where: { id: paused[0]!.id },
          data: { pauseId: theirPause.id },
        }),
      ),
    ).rejects.toThrow();
    // La cancellazione della fioreria (il DELETE con le cascate della purga) non si blocca.
    await system(
      (tx) => tx.$executeRaw`DELETE FROM "Tenant" WHERE id = ${gone.owner.tenantId}::uuid`,
    );
    expect(
      await system((tx) => tx.careVisit.count({ where: { subscriptionId: kit.subscriptionId } })),
    ).toBe(0);
    expect(
      await system((tx) =>
        tx.customerSubscriptionPause.count({ where: { subscriptionId: kit.subscriptionId } }),
      ),
    ).toBe(0);
  });

  it('staff no; il contratto di un’altra fioreria risponde 404 e lascia l’evento', async () => {
    const kit = await weeklyContract(owner, 'Oficina Permisos Pausa');
    await expect(
      pauseCareContract(shop.staff, kit.subscriptionId, pauseInput(today(), null)),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resumeCareContract(shop.staff, kit.subscriptionId, notice)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    // Il gerente sì.
    await pauseCareContract(shop.manager, kit.subscriptionId, pauseInput(today(), null));

    await expect(
      pauseCareContract(other.owner, kit.subscriptionId, pauseInput(today(), null)),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      resumeCareContract(other.owner, kit.subscriptionId, notice),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await crossTenantEvents(kit.subscriptionId)).length).toBeGreaterThanOrEqual(2);
    // Niente cambiato: la pausa resta quella del gerente.
    expect((await getCareContract(owner, kit.subscriptionId)).pause?.startDate).toBe(iso(today()));
  });

  it('la cronologia del cliente e l’esportazione', async () => {
    const kit = await weeklyContract(owner, 'Hotel Historial Pausa');
    await pauseCareContract(
      owner,
      kit.subscriptionId,
      pauseInput(addDays(today(), 3), addDays(today(), 8)),
    );
    await resumeCareContract(owner, kit.subscriptionId, notice);
    await pauseCareContract(owner, kit.subscriptionId, pauseInput(addDays(today(), 12), null));

    const timeline = await getCustomerTimeline(owner, kit.customerId);
    const care = timeline.events.filter((event) => event.kind === 'care_contract');
    expect(
      care.map((event) => (event.kind === 'care_contract' ? [event.event, event.date] : null)),
    ).toEqual(
      expect.arrayContaining([
        ['STARTED', null],
        ['PAUSED', iso(addDays(today(), 3))],
        ['PAUSE_CANCELLED', null],
        ['PAUSED', iso(addDays(today(), 12))],
      ]),
    );
    expect(
      care.every((event) => event.kind === 'care_contract' && event.number === kit.number),
    ).toBe(true);
    // Lo staff vede i contratti: anche la loro cronologia.
    const staffTimeline = await getCustomerTimeline(shop.staff, kit.customerId);
    expect(staffTimeline.events.some((event) => event.kind === 'care_contract')).toBe(true);

    const file = await exportTenantData(owner);
    const entries = unzipSync(file.bytes);
    const table = (name: string) => {
      const [header, ...rows] = parseCsv(strFromU8(entries[name]!).replace(/^\uFEFF/, ''), ',');
      return rows.map((row) => Object.fromEntries(header!.map((k, i) => [k, row[i] ?? ''])));
    };
    const pauses = table('floral_care_pausas.csv').filter((row) => row.Contrato === kit.number);
    expect(pauses).toEqual([
      expect.objectContaining({
        'Primer día en pausa': iso(addDays(today(), 3)),
        'Vuelven las visitas el': iso(addDays(today(), 3)),
      }),
      expect.objectContaining({
        'Primer día en pausa': iso(addDays(today(), 12)),
        'Vuelven las visitas el': '',
      }),
    ]);
    // Le pause di Floral Care non vanno fra quelle degli abbonamenti di consegne.
    expect(table('suscripciones_pausas.csv').some((row) => row['Suscripción'] === kit.number)).toBe(
      false,
    );
  });
});
