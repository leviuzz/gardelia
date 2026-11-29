import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  addDays,
  addCarePeriods,
  carePeriodEnd,
  carePeriodOf,
  dayOfWeek,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  SimulatedPlantAssistant,
  ValidationError,
  addCarePlant,
  addCustomerAddress,
  confirmCareContract,
  createCareContract,
  createCareSlot,
  createCustomer,
  disableContractAssistant,
  enableContractAssistant,
  endCareContract,
  getAssistantCreditsPanel,
  getCareContractForm,
  getContractAssistantCredits,
  setPlantAssistant,
  updateCareAssistantOffer,
  updateCareSettings,
  updatePrimaryLocation,
  type TenantContext,
} from '../src/index';
import { runCareMaintenance } from '../src/jobs/care';
import { grantAiCredits } from '../src/platform';
import { jobWriteScope, loadJobScope } from '../src/scope';
import { grantMonthlyAssistantCreditsTx } from '../src/services/assistant-credits-internals';
import { issueNextCareChargeTx } from '../src/services/care-charges';
import { contextFor, createTestShop, type TestShop } from '../src/testing';

/**
 * Marketplace M6-3a «L'offerta, il contratto e il canone» (ADR-085, ADR-090): l'offerta
 * dell'assistente nelle Impostazioni (proprietario e gerente), il contratto che la sceglie e la
 * copia alla conferma, le domande del mese una volta sola dal saldo della fioreria (anche dal lavoro
 * di ogni giorno), il canone nell'addebito come riga legata una volta sola, «Attiva» e «Togli» con
 * l'avviso, niente domande senza saldo o con l'assistente spento, l'isolamento fra fiorerie.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const STAMP = Date.now().toString(36);
const today = (): CalendarDate => todayInTimeZone(TZ);
const iso = (date: CalendarDate) => toIsoDate(date);
const OFFER = {
  offered: 'on',
  monthlyCredits: '20',
  monthlyFee: '99',
  packCredits: '100',
  packPrice: '299',
};

let shop: TestShop;
let owner: TenantContext;
let other: TestShop;
let operatorEmail = '';
let slotCount = 0;

async function setUpCare(ctx: TenantContext): Promise<void> {
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_assistant_offer_${ctx.tenantSlug}`,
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

async function credits(ctx: TestShop, units: number): Promise<void> {
  await grantAiCredits({
    operatorEmail,
    tenantSlug: ctx.tenant.slug,
    units,
    feature: 'PLANT_ASSISTANT',
  });
}

/** Una fascia nuova del giorno della settimana di `date`. */
async function slotFor(ctx: TenantContext, date: CalendarDate) {
  slotCount += 1;
  const time = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  return createCareSlot(ctx, {
    weekday: String(dayOfWeek(date)),
    start: time(300 + slotCount * 15),
    end: time(300 + slotCount * 15 + 15),
    capacity: '3',
  });
}

/** Una bozza a date (una data fra 10 giorni) con una pianta, l'assistente se `assistant`. */
async function draft(ctx: TenantContext, name: string, assistant: boolean) {
  const customer = await createCustomer(ctx, {
    type: 'COMPANY',
    displayName: name,
    legalName: null,
    taxId: null,
    email: `asistente-${STAMP}-${name.replace(/\W/g, '').toLowerCase()}@offer.example.test`,
    phone: '+524495550190',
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
  const date = addDays(today(), 10);
  const slot = await slotFor(ctx, date);
  const contract = await createCareContract(ctx, customer.id, {
    customerAddressId: place.id,
    frequency: 'CUSTOM',
    customDates: [`${iso(date)}|${slot.id}`],
    seats: '',
    serviceIds: [],
    contactName: 'Recepción',
    contactPhone: '',
    accessNotes: '',
    notes: '',
    outOfRangeConfirmed: '',
    assistant: assistant ? 'on' : '',
  });
  await addCarePlant(ctx, contract.id, { name: 'Potos', quantity: '4', size: 'MEDIUM' });
  return { customerId: customer.id, subscriptionId: contract.id };
}

async function allocations(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: crediti del contratto' }, (tx) =>
    tx.assistantCreditAllocation.findMany({
      where: { subscriptionId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, kind: true, credits: true, period: true, priceMinor: true },
    }),
  );
}

async function contractRow(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: contratto' }, (tx) =>
    tx.customerSubscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        assistantEnabled: true,
        assistantMonthlyCredits: true,
        assistantMonthlyFeeMinor: true,
        assistantPackCredits: true,
        assistantPackPriceMinor: true,
      },
    }),
  );
}

/** Il cargo del mese `period` come lo emette il lavoro (con quel giorno come oggi). */
async function chargeFor(tenantId: string, subscriptionId: string, period: CalendarDate) {
  return withTenantContext(db, { tenantId, userId: null }, async (tx) => {
    const job = await loadJobScope(tx, tenantId, 'test.care.charges');
    return issueNextCareChargeTx(tx, jobWriteScope(job!), subscriptionId, { today: period });
  });
}

/** Le domande del mese `period` date dal lavoro di ogni giorno (con lo scope del lavoro). */
async function grantFor(tenantId: string, subscriptionId: string, period: CalendarDate) {
  return withTenantContext(db, { tenantId, userId: null }, async (tx) => {
    const job = await loadJobScope(tx, tenantId, 'test.care.assistant.monthly');
    return grantMonthlyAssistantCreditsTx(tx, jobWriteScope(job!), subscriptionId, period);
  });
}

/** Le date del contratto scritte a mano (un contratto che parte dopo o è finito prima). */
async function setContractDates(
  subscriptionId: string,
  dates: { startDate?: CalendarDate; endDate?: CalendarDate | null },
) {
  const toDb = (date: CalendarDate) => new Date(Date.UTC(date.year, date.month - 1, date.day));
  await withSystemContext(db, { reason: 'test: date del contratto' }, (tx) =>
    tx.customerSubscription.update({
      where: { id: subscriptionId },
      data: {
        ...(dates.startDate ? { startDate: toDb(dates.startDate) } : {}),
        ...(dates.endDate !== undefined
          ? { endDate: dates.endDate ? toDb(dates.endDate) : null }
          : {}),
      },
      select: { id: true },
    }),
  );
}

async function assistantLines(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: righe del canone' }, (tx) =>
    tx.careChargeLine.findMany({
      where: { subscriptionId, kind: 'ASSISTANT' },
      select: { assistantAllocationId: true, amountMinor: true, visitDate: true },
    }),
  );
}

beforeAll(async () => {
  setPlantAssistant(new SimulatedPlantAssistant());
  const operator = await createTestUser(db, { name: 'Operador Oferta Asistente' });
  await withSystemContext(db, { reason: 'test: admin di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: operator.id }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
  operatorEmail = operator.email;
  shop = await createTestShop('Florería Oferta Asistente');
  owner = await contextFor(shop.tenant.owner.id, shop.tenant.slug);
  await setUpCare(owner);
  other = await createTestShop('Florería Ajena Oferta');
  await setUpCare(other.owner);
});

afterAll(async () => {
  setPlantAssistant(undefined);
  await disconnectDb();
});

describe("l'offerta nelle Impostazioni", () => {
  it('proprietario e gerente la salvano; lo staff no; il pacchetto va scritto tutto', async () => {
    await expect(updateCareAssistantOffer(shop.staff, OFFER)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      updateCareAssistantOffer(owner, { ...OFFER, packPrice: '' }),
    ).rejects.toMatchObject({ fieldErrors: { packPrice: 'required' } });
    const saved = await updateCareAssistantOffer(shop.manager, OFFER);
    expect(saved).toEqual({
      monthlyCredits: 20,
      monthlyFeeMinor: 9_900,
      pack: { credits: 100, priceMinor: 29_900 },
    });
    const panel = await getAssistantCreditsPanel(owner);
    expect(panel.offer).toEqual(saved);
    expect(panel.canEditOffer).toBe(true);
    expect((await getAssistantCreditsPanel(shop.staff)).canEditOffer).toBe(false);
    // Il modulo del contratto la propone (l'assistente è acceso).
    const customer = await createCustomer(owner, {
      type: 'PERSON',
      displayName: `Cliente modulo ${STAMP}`,
      legalName: null,
      taxId: null,
      email: null,
      phone: null,
      notes: null,
      preferences: null,
      restrictions: null,
      tags: [],
      acquisitionChannel: null,
      marketingConsent: false,
    });
    expect((await getCareContractForm(owner, customer.id)).assistantOffer).toEqual(saved);
  });
});

describe("l'assistente nel contratto e le domande del mese", () => {
  it("la conferma copia l'offerta e dà le domande del mese una volta sola; il canone va nel cargo una volta", async () => {
    await updateCareAssistantOffer(owner, OFFER);
    await credits(shop, 100);
    const kit = await draft(owner, 'Hotel Asistente', true);
    expect(await contractRow(kit.subscriptionId)).toMatchObject({
      assistantEnabled: true,
      assistantMonthlyCredits: 20,
      assistantMonthlyFeeMinor: 9_900,
    });
    // L'offerta cambia prima della conferma: il contratto prende quella del giorno della conferma.
    await updateCareAssistantOffer(owner, { ...OFFER, monthlyCredits: '25', monthlyFee: '120' });
    await confirmCareContract(owner, kit.subscriptionId);
    expect(await contractRow(kit.subscriptionId)).toMatchObject({
      assistantMonthlyCredits: 25,
      assistantMonthlyFeeMinor: 12_000,
      assistantPackCredits: 100,
      assistantPackPriceMinor: 29_900,
    });
    const period = carePeriodOf(today());
    const given = await allocations(kit.subscriptionId);
    expect(given).toEqual([
      expect.objectContaining({ kind: 'MONTHLY', credits: 25, priceMinor: 12_000 }),
    ]);
    expect(given[0]!.period?.toISOString().slice(0, 10)).toBe(iso(period));

    // Il lavoro di ogni giorno non le dà una seconda volta.
    await runCareMaintenance(null);
    expect(await allocations(kit.subscriptionId)).toHaveLength(1);

    // La scheda del contratto: del mese 25, l'offerta copiata, le domande del mese arrivate.
    const card = await getContractAssistantCredits(owner, kit.subscriptionId);
    expect(card).toMatchObject({
      enabled: true,
      monthly: 25,
      gifts: 0,
      packs: 0,
      remaining: 25,
      monthlyMissing: false,
      offer: { monthlyCredits: 25, monthlyFeeMinor: 12_000 },
    });

    // Il cargo del mese dopo porta il canone di questo mese, una volta sola.
    const next = addCarePeriods(period, 1);
    await chargeFor(shop.tenant.tenantId, kit.subscriptionId, next);
    await chargeFor(shop.tenant.tenantId, kit.subscriptionId, addCarePeriods(period, 2));
    const lines = await assistantLines(kit.subscriptionId);
    expect(lines).toEqual([
      {
        assistantAllocationId: given[0]!.id,
        amountMinor: 12_000,
        visitDate: new Date(`${iso(period)}T00:00:00Z`),
      },
    ]);
  });

  it('senza offerta la casella non va; tolta prima della conferma, la conferma lo dice', async () => {
    await updateCareAssistantOffer(owner, { offered: '' });
    await expect(draft(owner, 'Sin oferta', true)).rejects.toMatchObject({
      fieldErrors: { assistant: 'assistant_not_offered' },
    });
    await updateCareAssistantOffer(owner, OFFER);
    const kit = await draft(owner, 'Oferta retirada', true);
    await updateCareAssistantOffer(owner, { offered: '' });
    const error = await confirmCareContract(owner, kit.subscriptionId).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).reason).toBe('assistant_not_offered');
    await updateCareAssistantOffer(owner, OFFER);
  });

  it('senza saldo niente domande né canone; con i crediti le dà il lavoro di ogni giorno', async () => {
    const poor = await createTestShop('Florería Sin Saldo');
    const poorOwner = await contextFor(poor.tenant.owner.id, poor.tenant.slug);
    await setUpCare(poorOwner);
    await updateCareAssistantOffer(poorOwner, OFFER);
    const kit = await draft(poorOwner, 'Cliente sin saldo', true);
    await confirmCareContract(poorOwner, kit.subscriptionId);
    expect(await allocations(kit.subscriptionId)).toEqual([]);
    const panel = await getAssistantCreditsPanel(poorOwner);
    expect(panel).toMatchObject({ contractsWithAssistant: 1, monthlyMissing: 1 });
    const card = await getContractAssistantCredits(poorOwner, kit.subscriptionId);
    expect(card.monthlyMissing).toBe(true);

    await credits(poor, 30);
    const result = await runCareMaintenance(null);
    expect(result.assistantMonthlyGiven).toBeGreaterThanOrEqual(1);
    expect(await allocations(kit.subscriptionId)).toEqual([
      expect.objectContaining({ kind: 'MONTHLY', credits: 20, priceMinor: 9_900 }),
    ]);
    expect((await getAssistantCreditsPanel(poorOwner)).monthlyMissing).toBe(0);
  });

  it('le domande del mese e il canone solo nei mesi del contratto (revisione di M6)', async () => {
    const dated = await createTestShop('Florería Fechas Asistente');
    const datedOwner = await contextFor(dated.tenant.owner.id, dated.tenant.slug);
    await setUpCare(datedOwner);
    await updateCareAssistantOffer(datedOwner, OFFER);
    const kit = await draft(datedOwner, 'Cliente empieza después', true);
    // Senza saldo alla conferma: niente domande; poi il contratto parte il mese dopo.
    await confirmCareContract(datedOwner, kit.subscriptionId);
    expect(await allocations(kit.subscriptionId)).toEqual([]);
    const period = carePeriodOf(today());
    const next = addCarePeriods(period, 1);
    await setContractDates(kit.subscriptionId, { startDate: next });
    // Questo mese non spetta: nessun avviso nella scheda né nelle Impostazioni.
    expect((await getContractAssistantCredits(datedOwner, kit.subscriptionId)).monthlyMissing).toBe(
      false,
    );
    expect((await getAssistantCreditsPanel(datedOwner)).monthlyMissing).toBe(0);
    // Con il saldo, il lavoro di oggi non le dà (né il canone di questo mese).
    await credits(dated, 30);
    await runCareMaintenance(null);
    expect(await allocations(kit.subscriptionId)).toEqual([]);
    expect(await grantFor(dated.tenant.tenantId, kit.subscriptionId, period)).toBe('skip');
    // Il mese in cui parte sì, una volta.
    expect(await grantFor(dated.tenant.tenantId, kit.subscriptionId, next)).toBe('given');
    expect(await grantFor(dated.tenant.tenantId, kit.subscriptionId, next)).toBe('skip');
    // Finisce l'ultimo giorno del mese dopo: il mese ancora dopo non arriva.
    await setContractDates(kit.subscriptionId, { endDate: carePeriodEnd(next) });
    expect(
      await grantFor(dated.tenant.tenantId, kit.subscriptionId, addCarePeriods(period, 2)),
    ).toBe('skip');
    expect(await allocations(kit.subscriptionId)).toEqual([
      expect.objectContaining({ kind: 'MONTHLY', credits: 20, priceMinor: 9_900 }),
    ]);
  });

  it("con l'assistente di Gardelia spento la conferma si ferma e il lavoro non dà domande", async () => {
    await credits(shop, 50);
    const kit = await draft(owner, 'Asistente apagado', true);
    setPlantAssistant(null);
    try {
      const error = await confirmCareContract(owner, kit.subscriptionId).catch((e: unknown) => e);
      expect((error as ConflictError).reason).toBe('assistant_not_offered');
    } finally {
      setPlantAssistant(new SimulatedPlantAssistant());
    }
    // Acceso di nuovo: si conferma e le domande arrivano; spento, il lavoro non ne dà altre.
    await confirmCareContract(owner, kit.subscriptionId);
    expect(await allocations(kit.subscriptionId)).toHaveLength(1);
    setPlantAssistant(null);
    try {
      const result = await runCareMaintenance(null);
      expect(result.assistantMonthlyGiven).toBe(0);
      expect(result.assistantMonthlyShort).toBe(0);
    } finally {
      setPlantAssistant(new SimulatedPlantAssistant());
    }
  });

  it("«Attiva» e «Togli» su un contratto confermato, con l'avviso; lo staff no", async () => {
    await credits(shop, 50);
    const kit = await draft(owner, 'Activar después', false);
    await confirmCareContract(owner, kit.subscriptionId);
    expect(await allocations(kit.subscriptionId)).toEqual([]);
    await expect(
      enableContractAssistant(shop.staff, kit.subscriptionId, { customerNotified: 'on' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(enableContractAssistant(owner, kit.subscriptionId, {})).rejects.toBeInstanceOf(
      ValidationError,
    );
    await enableContractAssistant(owner, kit.subscriptionId, { customerNotified: 'on' });
    // Doppio clic: niente di nuovo.
    await enableContractAssistant(owner, kit.subscriptionId, { customerNotified: 'on' });
    expect(await allocations(kit.subscriptionId)).toEqual([
      expect.objectContaining({ kind: 'MONTHLY', credits: 20 }),
    ]);
    await disableContractAssistant(owner, kit.subscriptionId, { customerNotified: 'on' });
    expect(await contractRow(kit.subscriptionId)).toEqual({
      assistantEnabled: false,
      assistantMonthlyCredits: 0,
      assistantMonthlyFeeMinor: 0,
      assistantPackCredits: null,
      assistantPackPriceMinor: null,
    });
    // I crediti rimasti restano fino alla fine; poi tornano alla fioreria.
    const card = await getContractAssistantCredits(owner, kit.subscriptionId);
    expect(card).toMatchObject({ enabled: false, remaining: 20 });
    // Cominciato da un mese, così finisce ieri e chiude subito.
    await withSystemContext(db, { reason: 'test: contratto cominciato' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: kit.subscriptionId },
        data: { startDate: new Date(Date.now() - 30 * 86_400_000) },
      }),
    );
    await endCareContract(owner, kit.subscriptionId, {
      endDate: iso(addDays(today(), -1)),
      customerNotified: 'on',
    });
    const after = await allocations(kit.subscriptionId);
    expect(after.map((row) => row.kind)).toEqual(['MONTHLY', 'RETURN_ENDED']);
    expect(after[1]!.credits).toBe(-20);
  });

  it("l'isolamento: il contratto di un'altra fioreria risponde 404 e lascia l'evento", async () => {
    await updateCareAssistantOffer(other.owner, OFFER);
    const foreign = await draft(other.owner, 'Contrato ajeno', false);
    await confirmCareContract(other.owner, foreign.subscriptionId);
    await expect(
      enableContractAssistant(owner, foreign.subscriptionId, { customerNotified: 'on' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      disableContractAssistant(owner, foreign.subscriptionId, { customerNotified: 'on' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getContractAssistantCredits(owner, foreign.subscriptionId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
      tx.auditLog.findMany({ where: { tenantId: null, entityId: foreign.subscriptionId } }),
    );
    expect(
      events.filter((event) => event.action === 'security.cross_tenant_access_attempt').length,
    ).toBeGreaterThanOrEqual(3);
    expect(await contractRow(foreign.subscriptionId)).toMatchObject({ assistantEnabled: false });
  });
});
