import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import {
  addCarePeriods,
  addDays,
  carePeriodOf,
  dayOfWeek,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
} from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  SimulatedPlantAssistant,
  ValidationError,
  acceptCarePortalInvite,
  addCarePlant,
  addCustomerAddress,
  approveAssistantPack,
  confirmCareContract,
  countPendingAssistantPacks,
  createCareContract,
  createCareSlot,
  createCustomer,
  declineAssistantPack,
  disableContractAssistant,
  endCareContract,
  exportBuyerData,
  getContractAssistantCredits,
  getMyAssistant,
  getMyCareCharge,
  inviteCarePortal,
  listCareContracts,
  requestMyAssistantPack,
  setPlantAssistant,
  updateCareAssistantOffer,
  updateCareSettings,
  updatePrimaryLocation,
  type AssistantPackMailDeps,
  type BuyerContext,
  type CarePortalDeps,
  type MyCarePriceDeps,
  type TenantContext,
} from '../src/index';
import { grantAiCredits } from '../src/platform';
import { jobWriteScope, loadJobScope } from '../src/scope';
import { issueNextCareChargeTx } from '../src/services/care-charges';
import { contextFor, createTestShop, type TestShop } from '../src/testing';

/**
 * Marketplace M6-3b «Pacchetti chiesti dal cliente» (ADR-085, ADR-090): chi vede i prezzi in Mi
 * Floral Care chiede il pacchetto del contratto (solo con la funzione del database, una volta con la
 * stessa chiave, una in attesa); la fioreria lo approva (crediti dal saldo, la riga nel prossimo
 * addebito, mai con il saldo che non basta) o lo rifiuta con un motivo; «Togli l'assistente» e la
 * fine del contratto annullano la richiesta in attesa; email dopo il commit; «Da gestire», filtro
 * dell'elenco, dati della persona; isolamento fra fiorerie e fra persone.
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

const mailer = new MemoryMailer();
const portalDeps: CarePortalDeps = {
  mailer,
  appUrl: 'https://gardelia.example.test',
  secret: 'p'.repeat(48),
};
const shopMail: MyCarePriceDeps = {
  mailer,
  contractUrl: (slug, id) => `https://gardelia.example.test/app/${slug}/subscriptions/${id}`,
};
const packDeps: AssistantPackMailDeps = { mailer, appUrl: 'https://gardelia.example.test' };

let shop: TestShop;
let owner: TenantContext;
let other: TestShop;
let operatorEmail = '';
let slotCount = 0;

interface Kit {
  readonly customerId: string;
  readonly subscriptionId: string;
}

async function setUpCare(ctx: TenantContext): Promise<void> {
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_assistant_packs_${ctx.tenantSlug}`,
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

async function credits(target: TestShop, units: number): Promise<void> {
  await grantAiCredits({
    operatorEmail,
    tenantSlug: target.tenant.slug,
    units,
    feature: 'PLANT_ASSISTANT',
  });
}

/** Un contratto confermato a date (una data fra 10 giorni) con l'assistente dell'offerta. */
async function confirmed(ctx: TenantContext, name: string): Promise<Kit> {
  slotCount += 1;
  const customer = await createCustomer(ctx, {
    type: 'COMPANY',
    displayName: name,
    legalName: null,
    taxId: null,
    email: null,
    phone: '+524495550191',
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
    placeId: `ChIJ_packs_${slotCount}_${STAMP}`,
    latitude: '21.9',
    longitude: '-102.2916',
  });
  const date = addDays(today(), 10);
  const time = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const slot = await createCareSlot(ctx, {
    weekday: String(dayOfWeek(date)),
    start: time(300 + slotCount * 15),
    end: time(300 + slotCount * 15 + 15),
    capacity: '3',
  });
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
    assistant: 'on',
  });
  await addCarePlant(ctx, contract.id, { name: 'Potos', quantity: '4', size: 'MEDIUM' });
  await confirmCareContract(ctx, contract.id);
  return { customerId: customer.id, subscriptionId: contract.id };
}

/** Una persona con il suo conto e l'accesso al contratto (con i soldi visibili, se non detto). */
async function person(
  ctx: TenantContext,
  kit: Kit,
  money = true,
): Promise<{ user: TestUser; buyer: BuyerContext }> {
  const user = await createTestUser(db);
  const invite = await inviteCarePortal(
    ctx,
    kit.subscriptionId,
    { email: user.email, scope: 'CONTRACT', ...(money ? { canSeeMoney: 'on' } : {}) },
    portalDeps,
  );
  const buyer: BuyerContext = { userId: user.id, country: 'MX' };
  await acceptCarePortalInvite({
    secret: portalDeps.secret,
    token: invite.url.split('/').pop() ?? '',
    buyer,
    userEmail: user.email,
  });
  return { user, buyer };
}

async function conflictOf(promise: Promise<unknown>): Promise<string | null> {
  return promise.then(
    () => null,
    (caught: unknown) => (caught instanceof ConflictError ? caught.reason : null),
  );
}

async function requestRow(id: string) {
  return withSystemContext(db, { reason: 'test: richiesta di pacchetto' }, (tx) =>
    tx.assistantCreditRequest.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        credits: true,
        priceMinor: true,
        declineReason: true,
        allocationId: true,
        decidedAt: true,
      },
    }),
  );
}

async function audits(entityId: string) {
  return withSystemContext(db, { reason: 'test: registro' }, (tx) =>
    tx.auditLog.findMany({
      where: { entityId },
      orderBy: { createdAt: 'asc' },
      select: { action: true, metadata: true },
    }),
  );
}

beforeAll(async () => {
  setPlantAssistant(new SimulatedPlantAssistant());
  const operator = await createTestUser(db, { name: 'Operador Paquetes Asistente' });
  await withSystemContext(db, { reason: 'test: admin di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: operator.id }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
  operatorEmail = operator.email;
  shop = await createTestShop('Florería Paquetes Asistente');
  owner = await contextFor(shop.tenant.owner.id, shop.tenant.slug);
  // Le email partono solo dalle fiorerie LIVE.
  await withSystemContext(db, { reason: 'test: fioreria LIVE' }, (tx) =>
    tx.tenant.update({
      where: { id: shop.tenant.tenantId },
      data: { mode: 'LIVE', contactEmail: `contacto-${STAMP}@packs.example.test` },
    }),
  );
  await setUpCare(owner);
  await updateCareAssistantOffer(owner, OFFER);
  await credits(shop, 250);
  other = await createTestShop('Florería Ajena Paquetes');
  await setUpCare(other.owner);
});

afterAll(async () => {
  setPlantAssistant(undefined);
  await disconnectDb();
});

describe('la richiesta dal cliente', () => {
  it('chi vede i prezzi chiede il pacchetto del contratto; doppio clic; una sola in attesa', async () => {
    const kit = await confirmed(owner, `Oficinas Paquete ${STAMP}`);
    const withMoney = await person(owner, kit);
    const noMoney = await person(owner, kit, false);

    // Senza i prezzi il pacchetto non c'è.
    const hidden = await getMyAssistant(noMoney.buyer, kit.subscriptionId, 'es-MX');
    expect(hidden).toMatchObject({ pack: null, packRequest: null });
    expect(
      await conflictOf(
        requestMyAssistantPack(
          noMoney.buyer,
          kit.subscriptionId,
          { submitKey: randomUUID() },
          null,
        ),
      ),
    ).toBe('assistant_pack_unavailable');

    const mine = await getMyAssistant(withMoney.buyer, kit.subscriptionId, 'es-MX');
    expect(mine).toMatchObject({ pack: { credits: 100, priceMinor: 29_900 }, packRequest: null });

    const key = randomUUID();
    const before = mailer.sent.length;
    const first = await requestMyAssistantPack(
      withMoney.buyer,
      kit.subscriptionId,
      { submitKey: key },
      shopMail,
    );
    expect(first.created).toBe(true);
    // Email ai gestori dopo il commit, senza dati della persona.
    const mails = mailer.sent.slice(before);
    expect(mails.length).toBeGreaterThan(0);
    expect(mails.every((mail) => mail.category === 'care_assistant_pack_requested')).toBe(true);
    expect(mails[0]!.text).toContain('100');
    expect(mails[0]!.text).not.toContain(withMoney.user.email);

    // Doppio clic: la stessa richiesta, niente registro né email una seconda volta.
    const again = await requestMyAssistantPack(
      withMoney.buyer,
      kit.subscriptionId,
      { submitKey: key },
      shopMail,
    );
    expect(again).toEqual({ requestId: first.requestId, created: false });
    expect(mailer.sent.length).toBe(before + mails.length);
    expect(
      (await audits(first.requestId)).filter((a) => a.action === 'care.assistant_pack_requested'),
    ).toHaveLength(1);
    expect(
      await conflictOf(
        requestMyAssistantPack(
          withMoney.buyer,
          kit.subscriptionId,
          { submitKey: randomUUID() },
          shopMail,
        ),
      ),
    ).toBe('assistant_pack_pending');
    await expect(
      requestMyAssistantPack(withMoney.buyer, kit.subscriptionId, {}, shopMail),
    ).rejects.toBeInstanceOf(ValidationError);

    // Domande e prezzo dal contratto.
    expect(await requestRow(first.requestId)).toMatchObject({
      status: 'PENDING',
      credits: 100,
      priceMinor: 29_900,
      allocationId: null,
    });
    const shown = await getMyAssistant(withMoney.buyer, kit.subscriptionId, 'es-MX');
    expect(shown.packRequest).toMatchObject({ id: first.requestId, status: 'PENDING' });

    // La fioreria la vede nella card, in «Da gestire» e nel filtro dell'elenco.
    const card = await getContractAssistantCredits(owner, kit.subscriptionId);
    expect(card.pendingPack).toMatchObject({ id: first.requestId, credits: 100 });
    expect(card.canDecidePacks).toBe(true);
    expect((await getContractAssistantCredits(shop.staff, kit.subscriptionId)).canDecidePacks).toBe(
      false,
    );
    expect(await countPendingAssistantPacks(owner)).toBeGreaterThanOrEqual(1);
    expect(await countPendingAssistantPacks(shop.staff)).toBeNull();
    const list = await listCareContracts(owner, { view: 'active', assistant: 'requested' });
    expect(list.assistant).toBe('requested');
    expect(list.items.find((item) => item.id === kit.subscriptionId)?.packRequested).toBe(true);
    expect(list.items.every((item) => item.packRequested)).toBe(true);
  });
});

describe('la decisione della fioreria', () => {
  it('«Approva»: crediti dal saldo, la riga nel prossimo addebito; staff no; due volte no', async () => {
    const kit = await confirmed(owner, `Hotel Paquete ${STAMP}`);
    const { buyer, user } = await person(owner, kit);
    const { requestId } = await requestMyAssistantPack(
      buyer,
      kit.subscriptionId,
      { submitKey: randomUUID() },
      shopMail,
    );
    await expect(approveAssistantPack(shop.staff, requestId, packDeps)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const before = mailer.sent.length;
    expect(await approveAssistantPack(shop.manager, requestId, packDeps)).toEqual({ credits: 100 });
    const row = await requestRow(requestId);
    expect(row.status).toBe('APPROVED');
    expect(row.allocationId).not.toBeNull();
    expect(await conflictOf(approveAssistantPack(owner, requestId, packDeps))).toBe(
      'assistant_pack_not_pending',
    );
    // A chi l'ha chiesto, nella lingua del mercato.
    const mails = mailer.sent.slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: user.email, category: 'care_assistant_pack_answered' });

    // I crediti: le 20 del mese più il pacchetto; e il cliente le vede.
    const card = await getContractAssistantCredits(owner, kit.subscriptionId);
    expect(card).toMatchObject({ monthly: 20, packs: 100, given: 120, pendingPack: null });
    const mine = await getMyAssistant(buyer, kit.subscriptionId, 'es-MX');
    expect(mine.credits.remaining).toBe(120);
    expect(mine.packRequest).toMatchObject({ status: 'APPROVED' });

    // Il prezzo nel prossimo addebito, una riga legata una volta sola; il cliente legge le domande.
    const next = addCarePeriods(carePeriodOf(today()), 1);
    const charge = await withTenantContext(
      db,
      { tenantId: shop.tenant.tenantId, userId: null },
      async (tx) => {
        const job = await loadJobScope(tx, shop.tenant.tenantId, 'test.care.charges');
        return issueNextCareChargeTx(tx, jobWriteScope(job!), kit.subscriptionId, { today: next });
      },
    );
    expect(charge.kind).toBe('issued');
    const lines = await withSystemContext(db, { reason: 'test: righe' }, (tx) =>
      tx.careChargeLine.findMany({
        where: { subscriptionId: kit.subscriptionId, assistantAllocationId: row.allocationId },
        select: { chargeId: true, amountMinor: true },
      }),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.amountMinor).toBe(29_900);
    const shown = await getMyCareCharge(buyer, kit.subscriptionId, lines[0]!.chargeId);
    expect(
      shown.lines.find((line) => line.kind === 'ASSISTANT' && line.assistantPackCredits !== null),
    ).toMatchObject({ assistantPackCredits: 100, amountMinor: 29_900 });

    // «Descargar mis datos».
    const data = await exportBuyerData(buyer);
    expect(data.floralCare.assistantPacks).toEqual([
      expect.objectContaining({ credits: 100, priceMinor: 29_900, status: 'APPROVED' }),
    ]);
  });

  it('con il saldo che non basta niente cambia; «Rifiuta» con il motivo, che non va nell’email', async () => {
    const kit = await confirmed(owner, `Clínica Paquete ${STAMP}`);
    const { buyer } = await person(owner, kit);
    // Un pacchetto più grande del saldo rimasto della fioreria.
    await withSystemContext(db, { reason: 'test: pacchetto grande' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: kit.subscriptionId },
        data: { assistantPackCredits: 500, assistantPackPriceMinor: 99_900 },
      }),
    );
    const { requestId } = await requestMyAssistantPack(
      buyer,
      kit.subscriptionId,
      { submitKey: randomUUID() },
      shopMail,
    );
    expect(await conflictOf(approveAssistantPack(owner, requestId, packDeps))).toBe(
      'assistant_shop_credits',
    );
    expect(await requestRow(requestId)).toMatchObject({ status: 'PENDING', allocationId: null });

    await expect(
      declineAssistantPack(owner, requestId, { reason: 'x'.repeat(301) }, packDeps),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(declineAssistantPack(shop.staff, requestId, {}, packDeps)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const before = mailer.sent.length;
    await declineAssistantPack(owner, requestId, { reason: 'Ya tienes muchas' }, packDeps);
    expect(await requestRow(requestId)).toMatchObject({
      status: 'DECLINED',
      declineReason: 'Ya tienes muchas',
    });
    const mails = mailer.sent.slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).not.toContain('Ya tienes muchas');
    const mine = await getMyAssistant(buyer, kit.subscriptionId, 'es-MX');
    expect(mine.packRequest).toMatchObject({
      status: 'DECLINED',
      declineReason: 'Ya tienes muchas',
    });
    // Il registro senza il motivo.
    const declined = (await audits(requestId)).find(
      (a) => a.action === 'care.assistant_pack_declined',
    );
    expect(declined?.metadata).toMatchObject({ withReason: true });
    expect(JSON.stringify(declined?.metadata)).not.toContain('Ya tienes muchas');
    // Dopo un «no» si può chiedere di nuovo.
    expect(
      (await requestMyAssistantPack(buyer, kit.subscriptionId, { submitKey: randomUUID() }, null))
        .created,
    ).toBe(true);
  });

  it("«Togli l'assistente» e la fine del contratto annullano la richiesta in attesa", async () => {
    const first = await confirmed(owner, `Despacho Paquete ${STAMP}`);
    const a = await person(owner, first);
    const pending = await requestMyAssistantPack(
      a.buyer,
      first.subscriptionId,
      { submitKey: randomUUID() },
      null,
    );
    await disableContractAssistant(owner, first.subscriptionId, { customerNotified: 'on' });
    expect((await requestRow(pending.requestId)).status).toBe('CANCELLED');
    expect(
      await conflictOf(
        requestMyAssistantPack(a.buyer, first.subscriptionId, { submitKey: randomUUID() }, null),
      ),
    ).toBe('assistant_pack_unavailable');

    const second = await confirmed(owner, `Galería Paquete ${STAMP}`);
    const b = await person(owner, second);
    const open = await requestMyAssistantPack(
      b.buyer,
      second.subscriptionId,
      { submitKey: randomUUID() },
      null,
    );
    // Cominciato da un mese, così finisce ieri e chiude subito.
    await withSystemContext(db, { reason: 'test: contratto cominciato' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: second.subscriptionId },
        data: { startDate: new Date(Date.now() - 30 * 86_400_000) },
      }),
    );
    await endCareContract(owner, second.subscriptionId, {
      endDate: iso(addDays(today(), -1)),
      customerNotified: 'on',
    });
    expect((await requestRow(open.requestId)).status).toBe('CANCELLED');
    expect(
      (await audits(open.requestId)).some((x) => x.action === 'care.assistant_pack_cancelled'),
    ).toBe(true);
    // Il contratto finito non accetta richieste nuove.
    expect(
      await conflictOf(
        requestMyAssistantPack(b.buyer, second.subscriptionId, { submitKey: randomUUID() }, null),
      ),
    ).toBe('assistant_contract_closed');
  });
});

describe('isolamento', () => {
  it("la richiesta di un'altra fioreria risponde 404 con l'evento; la persona di un altro contratto no", async () => {
    const kit = await confirmed(owner, `Tienda Paquete ${STAMP}`);
    const { buyer } = await person(owner, kit);
    const { requestId } = await requestMyAssistantPack(
      buyer,
      kit.subscriptionId,
      { submitKey: randomUUID() },
      null,
    );
    await expect(approveAssistantPack(other.owner, requestId, null)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(declineAssistantPack(other.owner, requestId, {}, null)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
      tx.auditLog.findMany({
        where: {
          tenantId: null,
          entityId: requestId,
          action: 'security.cross_tenant_access_attempt',
        },
      }),
    );
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect((await requestRow(requestId)).status).toBe('PENDING');

    // Una persona di un altro contratto non chiede su questo.
    const foreign = await confirmed(owner, `Bodega Paquete ${STAMP}`);
    const stranger = await person(owner, foreign);
    await expect(
      requestMyAssistantPack(stranger.buyer, kit.subscriptionId, { submitKey: randomUUID() }, null),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
