import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, todayInTimeZone, toIsoDate, type CalendarDate } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  ValidationError,
  acceptCarePortalInvite,
  addCarePlant,
  addCustomerAddress,
  answerMyCarePriceChange,
  confirmCareContract,
  countDeclinedCarePriceChanges,
  createCareContract,
  createCareSlot,
  createCustomer,
  exportBuyerData,
  getCareContract,
  getCareSettings,
  getMyCareContract,
  inviteCarePortal,
  keepCarePriceAfterDecline,
  listCareContracts,
  listMyCareContracts,
  repriceCareContract,
  sendCarePriceChange,
  updateCarePlant,
  updateCareSettings,
  updatePrimaryLocation,
  withdrawCarePriceChange,
  type BuyerContext,
  type CarePortalDeps,
  type CarePriceMailDeps,
  type MyCarePriceDeps,
  type TenantContext,
} from '../src/index';
import { loadJobScope } from '../src/scope';
import { closeEndedCareContractTx } from '../src/services/care-generation';
import { applyCarePriceChangeTx } from '../src/services/care-price-changes';
import { issueNextCareChargeTx } from '../src/services/care-charges';
import { jobWriteScope } from '../src/scope';
import { contextFor, createTestShop, type TestShop } from '../src/testing';

/**
 * Marketplace M6-2a «Prezzo nuovo dopo aver corretto le piante» (ADR-090): la fioreria manda al
 * cliente il prezzo di adesso, il cliente lo accetta o dice no in Mi Floral Care (solo chi vede i
 * soldi), il lavoro di ogni giorno applica quello accettato dal mese dopo; ritiri automatici, «Da
 * gestire», dati della persona, isolamento fra fiorerie e fra contratti.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const STAMP = Date.now().toString(36);
const today = (): CalendarDate => todayInTimeZone(TZ);
const iso = (date: CalendarDate) => toIsoDate(date);

const mailer = new MemoryMailer();
const portalDeps: CarePortalDeps = {
  mailer,
  appUrl: 'https://gardelia.example.test',
  secret: 'q'.repeat(48),
};
const priceDeps: CarePriceMailDeps = { mailer, appUrl: 'https://gardelia.example.test' };
const answerDeps: MyCarePriceDeps = {
  mailer,
  contractUrl: (slug, id) => `https://gardelia.example.test/app/${slug}/subscriptions/${id}`,
};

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
    placeId: `ChIJ_price_${ctx.tenantSlug}`,
    latitude: '21.8818',
    longitude: '-102.2916',
  });
  await updateCareSettings(ctx, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['MONTHLY_1', 'MONTHLY_2', 'WEEKLY'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: 'Avisar con un día de anticipación.',
  });
}

interface Kit {
  readonly customerId: string;
  readonly subscriptionId: string;
}

/** Un contratto mensile confermato con 4 piante medie, che parte fra due giorni. */
async function newContract(ctx: TenantContext, name: string): Promise<Kit> {
  const start = addDays(today(), 2);
  slotCount += 1;
  const time = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const slot = await createCareSlot(ctx, {
    weekday: String(dayOfWeek(start)),
    start: time(300 + slotCount * 15),
    end: time(300 + slotCount * 15 + 15),
    capacity: '3',
  });
  const customer = await createCustomer(ctx, {
    type: 'COMPANY',
    displayName: name,
    legalName: null,
    taxId: null,
    email: `precio-${STAMP}-${name.replace(/\W/g, '').toLowerCase()}@price.example.test`,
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
  const settings = await getCareSettings(ctx);
  const contract = await createCareContract(ctx, customer.id, {
    customerAddressId: place.id,
    frequency: 'MONTHLY_1',
    slotIds: [slot.id],
    startDate: iso(start),
    seats: '',
    serviceIds: settings.services
      .filter((service) => service.presetKey === 'watering')
      .map((service) => service.id),
    contactName: 'Recepción',
    contactPhone: '',
    accessNotes: '',
    notes: '',
    outOfRangeConfirmed: '',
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

/** Una pianta grande in più: il prezzo di adesso sale di 40 MXN a visita. */
async function addLargePlant(ctx: TenantContext, kit: Kit): Promise<void> {
  await addCarePlant(ctx, kit.subscriptionId, { name: 'Palma', quantity: '1', size: 'LARGE' });
}

async function changeRow(id: string) {
  return withSystemContext(db, { reason: 'test: prezzo nuovo' }, (tx) =>
    tx.carePriceChange.findUniqueOrThrow({ where: { id } }),
  );
}

async function contractRow(id: string) {
  return withSystemContext(db, { reason: 'test: contratto' }, (tx) =>
    tx.customerSubscription.findUniqueOrThrow({
      where: { id },
      select: { perVisitMinor: true, priceVersion: true, status: true },
    }),
  );
}

async function crossTenantEvents(entityId: string) {
  const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({ where: { tenantId: null, entityId } }),
  );
  return events.filter((event) => event.action === 'security.cross_tenant_access_attempt');
}

/** Il lavoro di ogni giorno, solo per questo prezzo accettato. */
async function applyByJob(ctx: TenantContext, changeId: string): Promise<boolean> {
  return withTenantContext(db, { tenantId: ctx.tenantId, userId: null }, async (tx) => {
    const job = await loadJobScope(tx, ctx.tenantId, 'care.price.apply');
    if (!job) throw new Error('fioreria non attiva');
    return applyCarePriceChangeTx(tx, job, changeId);
  });
}

async function chargePrices(subscriptionId: string) {
  return withSystemContext(db, { reason: 'test: cargos' }, (tx) =>
    tx.careCharge.findMany({
      where: { subscriptionId },
      orderBy: { period: 'asc' },
      select: { period: true, unitPriceMinor: true },
    }),
  );
}

function firstOfNextMonth(): CalendarDate {
  const now = today();
  return now.month === 12
    ? { year: now.year + 1, month: 1, day: 1 }
    : { year: now.year, month: now.month + 1, day: 1 };
}

beforeAll(async () => {
  shop = await createTestShop('Florería Precio Nuevo');
  await withSystemContext(db, { reason: 'test: fioreria reale' }, (tx) =>
    tx.tenant.update({
      where: { id: shop.tenant.tenantId },
      data: { mode: 'LIVE', contactEmail: `contacto-${STAMP}@price.example.test` },
    }),
  );
  owner = await contextFor(shop.tenant.owner.id, shop.tenant.slug);
  await setUpOffer(owner);
  other = await createTestShop('Florería Precio Ajena');
  await setUpOffer(other.owner);
});

afterAll(async () => {
  await disconnectDb();
});

describe('mandare il prezzo nuovo', () => {
  it('solo con il prezzo diverso e qualcuno che vede i soldi; uno aperto alla volta', async () => {
    const kit = await newContract(owner, 'Hotel Precio Nuevo');
    await expect(sendCarePriceChange(owner, kit.subscriptionId, priceDeps)).rejects.toThrow(
      new ConflictError('care_price_unchanged'),
    );
    await addLargePlant(owner, kit);
    // Nessuno del cliente vede i prezzi: si aggiorna a voce, non si manda.
    await person(owner, kit, false);
    await expect(sendCarePriceChange(owner, kit.subscriptionId, priceDeps)).rejects.toThrow(
      new ConflictError('care_price_change_no_portal'),
    );
    const withMoney = await person(owner, kit);
    await expect(sendCarePriceChange(shop.staff, kit.subscriptionId, priceDeps)).rejects.toThrow(
      ForbiddenError,
    );
    const before = mailer.sent.length;
    const sent = await sendCarePriceChange(shop.manager, kit.subscriptionId, priceDeps);
    expect(sent.recipients).toBe(1);
    const mails = mailer.sent.slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: withMoney.user.email });
    expect(mails[0]?.subject).toContain('precio nuevo');
    expect(mails[0]?.text).toContain('/cuenta/floral-care/');
    // Il doppio invio non ne crea un altro.
    await expect(sendCarePriceChange(owner, kit.subscriptionId, priceDeps)).rejects.toThrow(
      new ConflictError('care_price_change_pending'),
    );
    const row = await changeRow(sent.id);
    expect(row).toMatchObject({ status: 'PENDING', fromPriceVersion: 1 });
    const contract = await getCareContract(owner, kit.subscriptionId);
    expect(contract.priceChange).toMatchObject({ id: sent.id, status: 'PENDING' });
    expect(contract.priceChange?.after?.perVisitMinor).toBe(contract.saved!.perVisitMinor + 4000);
    expect(contract.priceChange?.after?.plants).toEqual({ SMALL: 0, MEDIUM: 4, LARGE: 1 });
    expect(contract.priceChange?.before?.plants).toBeNull();
    expect(contract.canSendPrice).toBe(false);
    expect(contract.priceRecipients).toBe(1);
    // Il contratto resta al prezzo di prima.
    expect(contract.saved!.perVisitMinor).toBe(contract.current!.perVisitMinor - 4000);
    // Il registro: importi e numero, mai indirizzi email.
    const audit = await withSystemContext(db, { reason: 'test: registro' }, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: sent.id, action: 'care_price_change.sent' },
      }),
    );
    expect(JSON.stringify(audit.metadata)).not.toContain('@');
  });

  it('si ritira da solo se cambiano le piante, con «Ritira» o con «Aggiorna prezzo»', async () => {
    const kit = await newContract(owner, 'Hotel Precio Retirado');
    await person(owner, kit);
    await addLargePlant(owner, kit);
    const first = await sendCarePriceChange(owner, kit.subscriptionId, null);
    // Cambiare il nome di una pianta non tocca il prezzo mandato.
    const plant = (await getCareContract(owner, kit.subscriptionId)).plants.find(
      (item) => item.name === 'Potos',
    )!;
    await updateCarePlant(owner, plant.id, {
      name: 'Potos verde',
      quantity: '4',
      size: 'MEDIUM',
    });
    expect((await changeRow(first.id)).status).toBe('PENDING');
    // Una pianta in più: il prezzo mandato non vale più.
    await addCarePlant(owner, kit.subscriptionId, {
      name: 'Helecho',
      quantity: '2',
      size: 'SMALL',
    });
    expect((await changeRow(first.id)).status).toBe('WITHDRAWN');

    const second = await sendCarePriceChange(owner, kit.subscriptionId, null);
    await withdrawCarePriceChange(owner, kit.subscriptionId, second.id);
    expect((await changeRow(second.id)).status).toBe('WITHDRAWN');
    await expect(withdrawCarePriceChange(owner, kit.subscriptionId, second.id)).rejects.toThrow(
      new ConflictError('care_price_change_not_pending'),
    );

    const third = await sendCarePriceChange(owner, kit.subscriptionId, null);
    expect(
      await repriceCareContract(owner, kit.subscriptionId, { customerNotified: 'on' }),
    ).toEqual({ changed: true });
    expect((await changeRow(third.id)).status).toBe('WITHDRAWN');
    expect((await getCareContract(owner, kit.subscriptionId)).priceChange).toBeNull();
  });
});

describe('la risposta del cliente in Mi Floral Care', () => {
  it('solo chi vede i soldi; «Aceptar» una volta, l’avviso ai gestori, e «Aggiorna prezzo» si ferma', async () => {
    const kit = await newContract(owner, 'Hotel Precio Aceptado');
    const viewer = await person(owner, kit, false);
    const payer = await person(owner, kit);
    await addLargePlant(owner, kit);
    const sent = await sendCarePriceChange(owner, kit.subscriptionId, null);

    // Senza i soldi il prezzo nuovo non c'è, e non si risponde.
    expect((await getMyCareContract(viewer.buyer, kit.subscriptionId)).priceChange).toBeNull();
    await expect(
      answerMyCarePriceChange(viewer.buyer, kit.subscriptionId, sent.id, true, {}, answerDeps),
    ).rejects.toThrow(NotFoundError);

    const mine = await getMyCareContract(payer.buyer, kit.subscriptionId);
    expect(mine.priceChange).toMatchObject({ id: sent.id, status: 'PENDING', canAnswer: true });
    expect(mine.priceChange?.after?.plants).toEqual({ SMALL: 0, MEDIUM: 4, LARGE: 1 });
    const listed = await listMyCareContracts(payer.buyer);
    expect(listed.find((item) => item.subscriptionId === kit.subscriptionId)).toMatchObject({
      priceChangePending: true,
    });
    expect(
      (await listMyCareContracts(viewer.buyer)).find(
        (item) => item.subscriptionId === kit.subscriptionId,
      )?.priceChangePending,
    ).toBe(false);

    const before = mailer.sent.length;
    expect(
      await answerMyCarePriceChange(payer.buyer, kit.subscriptionId, sent.id, true, {}, answerDeps),
    ).toEqual({ status: 'ACCEPTED' });
    // L'avviso ai proprietari e gerenti, senza il motivo.
    const notices = mailer.sent.slice(before);
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(notices.every((mail) => mail.subject.includes('aceptó el precio nuevo'))).toBe(true);
    await expect(
      answerMyCarePriceChange(payer.buyer, kit.subscriptionId, sent.id, false, {}, answerDeps),
    ).rejects.toThrow(new ConflictError('care_price_change_not_pending'));

    const accepted = await getMyCareContract(payer.buyer, kit.subscriptionId);
    expect(accepted.priceChange).toMatchObject({ status: 'ACCEPTED', canAnswer: false });
    const next = firstOfNextMonth();
    expect(accepted.priceChange?.effectiveMonth).toBe(
      `${next.year}-${String(next.month).padStart(2, '0')}`,
    );
    // La fioreria lo vede; un prezzo accettato lo applica il lavoro, non «Aggiorna prezzo».
    expect((await getCareContract(owner, kit.subscriptionId)).priceChange?.status).toBe('ACCEPTED');
    await expect(
      repriceCareContract(owner, kit.subscriptionId, { customerNotified: 'on' }),
    ).rejects.toThrow(new ConflictError('care_price_change_accepted'));
    await expect(sendCarePriceChange(owner, kit.subscriptionId, null)).rejects.toThrow(
      new ConflictError('care_price_change_pending'),
    );
    // Il registro della persona del portale, mai il motivo.
    const audit = await withSystemContext(db, { reason: 'test: registro' }, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: sent.id, action: 'care_price_change.accepted' },
      }),
    );
    expect(audit.actorUserId).toBe(payer.user.id);
    expect(audit.metadata).toMatchObject({ source: 'portal' });
  });

  it('il lavoro lo applica una volta sola: questo mese al prezzo vecchio, il prossimo al nuovo', async () => {
    const kit = await newContract(owner, 'Hotel Precio Aplicado');
    const payer = await person(owner, kit);
    await addLargePlant(owner, kit);
    const saved = (await contractRow(kit.subscriptionId)).perVisitMinor;
    const sent = await sendCarePriceChange(owner, kit.subscriptionId, null);
    await answerMyCarePriceChange(payer.buyer, kit.subscriptionId, sent.id, true, {}, null);

    expect(await applyByJob(owner, sent.id)).toBe(true);
    expect(await applyByJob(owner, sent.id)).toBe(false);
    expect(await contractRow(kit.subscriptionId)).toMatchObject({
      perVisitMinor: saved + 4000,
      priceVersion: 2,
    });
    expect(await changeRow(sent.id)).toMatchObject({ status: 'APPLIED' });
    // L'addebito del mese della risposta è nato al prezzo vecchio; il mese dopo prende il nuovo.
    await withTenantContext(db, { tenantId: owner.tenantId, userId: null }, async (tx) => {
      const job = await loadJobScope(tx, owner.tenantId, 'care.charges.issue');
      await issueNextCareChargeTx(tx, jobWriteScope(job!), kit.subscriptionId, {
        today: firstOfNextMonth(),
      });
    });
    // Ogni mese prima di quello da cui vale resta al prezzo vecchio; da lì, il nuovo.
    const effective = firstOfNextMonth();
    const prices = await chargePrices(kit.subscriptionId);
    expect(prices.length).toBeGreaterThan(0);
    for (const charge of prices) {
      const period = charge.period.getUTCFullYear() * 12 + charge.period.getUTCMonth() + 1;
      expect(charge.unitPriceMinor).toBe(
        period < effective.year * 12 + effective.month ? saved : saved + 4000,
      );
    }
    expect(prices.at(-1)!.unitPriceMinor).toBe(saved + 4000);
    // Nella scheda: accettato, vale dal mese dopo (finché il mese non arriva).
    expect((await getCareContract(owner, kit.subscriptionId)).priceChange?.status).toBe('APPLIED');
  });

  it('accettato il mese prima: niente addebito al prezzo vecchio, il primo del mese è già nuovo', async () => {
    const kit = await newContract(owner, 'Hotel Precio Fin De Mes');
    const payer = await person(owner, kit);
    await addLargePlant(owner, kit);
    const saved = (await contractRow(kit.subscriptionId)).perVisitMinor;
    const sent = await sendCarePriceChange(owner, kit.subscriptionId, null);
    await answerMyCarePriceChange(payer.buyer, kit.subscriptionId, sent.id, true, {}, null);
    // Il cliente ha risposto l'ultimo giorno del mese scorso; il mese in corso non è ancora emesso.
    const now = today();
    const lastMonth =
      now.month === 1 ? { y: now.year - 1, m: 12 } : { y: now.year, m: now.month - 1 };
    await withSystemContext(db, { reason: 'test: risposta del mese scorso' }, async (tx) => {
      await tx.carePriceChange.update({
        where: { id: sent.id },
        data: { answeredAt: new Date(Date.UTC(lastMonth.y, lastMonth.m, 0, 23, 0, 0)) },
      });
      await tx.careChargeLine.deleteMany({ where: { subscriptionId: kit.subscriptionId } });
      await tx.careCharge.deleteMany({ where: { subscriptionId: kit.subscriptionId } });
      await tx.careVisitBilling.deleteMany({
        where: { visit: { subscriptionId: kit.subscriptionId } },
      });
      await tx.customerSubscription.update({
        where: { id: kit.subscriptionId },
        data: { chargedThrough: null },
      });
    });
    expect(await applyByJob(owner, sent.id)).toBe(true);
    // Il prezzo nuovo è salvato prima che nasca l'addebito del mese in corso.
    expect(await chargePrices(kit.subscriptionId)).toEqual([]);
    for (const day of [now, firstOfNextMonth()]) {
      await withTenantContext(db, { tenantId: owner.tenantId, userId: null }, async (tx) => {
        const job = await loadJobScope(tx, owner.tenantId, 'care.charges.issue');
        await issueNextCareChargeTx(tx, jobWriteScope(job!), kit.subscriptionId, { today: day });
      });
    }
    const prices = await chargePrices(kit.subscriptionId);
    expect(prices.length).toBeGreaterThan(0);
    for (const charge of prices) expect(charge.unitPriceMinor).toBe(saved + 4000);
  });

  it('«No, gracias» va in «Da gestire» con il filtro; «Tieni il prezzo di prima» lo chiude', async () => {
    const kit = await newContract(owner, 'Hotel Precio Rechazado');
    const payer = await person(owner, kit);
    await addLargePlant(owner, kit);
    const sent = await sendCarePriceChange(owner, kit.subscriptionId, null);
    await expect(
      answerMyCarePriceChange(
        payer.buyer,
        kit.subscriptionId,
        sent.id,
        false,
        { reason: 'x'.repeat(301) },
        null,
      ),
    ).rejects.toThrow(ValidationError);
    const counted = (await countDeclinedCarePriceChanges(owner)) ?? 0;
    expect(
      await answerMyCarePriceChange(
        payer.buyer,
        kit.subscriptionId,
        sent.id,
        false,
        { reason: 'Son menos plantas' },
        answerDeps,
      ),
    ).toEqual({ status: 'DECLINED' });
    expect(await changeRow(sent.id)).toMatchObject({
      status: 'DECLINED',
      declineReason: 'Son menos plantas',
      handledAt: null,
    });
    expect(await countDeclinedCarePriceChanges(owner)).toBe(counted + 1);
    expect(await countDeclinedCarePriceChanges(shop.staff)).toBeNull();
    const filtered = await listCareContracts(owner, { price: 'declined' });
    expect(filtered.price).toBe('declined');
    expect(filtered.items.find((item) => item.id === kit.subscriptionId)).toMatchObject({
      priceDeclined: true,
    });
    const shopView = await getCareContract(owner, kit.subscriptionId);
    expect(shopView.priceChange).toMatchObject({
      status: 'DECLINED',
      declineReason: 'Son menos plantas',
    });
    // Si può mandare di nuovo; intanto il «no» si gestisce con il prezzo di prima.
    expect(shopView.canSendPrice).toBe(true);
    await keepCarePriceAfterDecline(owner, kit.subscriptionId, sent.id);
    expect(await countDeclinedCarePriceChanges(owner)).toBe(counted);
    await expect(keepCarePriceAfterDecline(owner, kit.subscriptionId, sent.id)).rejects.toThrow(
      new ConflictError('care_price_change_not_declined'),
    );
    expect((await getCareContract(owner, kit.subscriptionId)).priceChange).toBeNull();

    // Un altro «no», poi un prezzo mandato di nuovo: il «no» di prima è gestito da solo.
    const again = await sendCarePriceChange(owner, kit.subscriptionId, null);
    await answerMyCarePriceChange(payer.buyer, kit.subscriptionId, again.id, false, {}, null);
    expect(await changeRow(again.id)).toMatchObject({ declineReason: null });
    const third = await sendCarePriceChange(owner, kit.subscriptionId, null);
    expect((await changeRow(again.id)).handledAt).not.toBeNull();
    expect((await changeRow(third.id)).status).toBe('PENDING');

    // «Descargar mis datos»: le risposte della persona, con il motivo.
    const data = await exportBuyerData(payer.buyer);
    expect(data.floralCare.priceAnswers).toEqual([
      expect.objectContaining({ answer: 'DECLINED', reason: 'Son menos plantas' }),
      expect.objectContaining({ answer: 'DECLINED', reason: null }),
    ]);
  });

  it('a fine contratto il prezzo accettato e non applicato si ritira, con la risposta', async () => {
    const kit = await newContract(owner, 'Hotel Precio Fin');
    const payer = await person(owner, kit);
    await addLargePlant(owner, kit);
    const sent = await sendCarePriceChange(owner, kit.subscriptionId, null);
    await answerMyCarePriceChange(payer.buyer, kit.subscriptionId, sent.id, true, {}, null);
    await withSystemContext(db, { reason: 'test: contratto da chiudere' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: kit.subscriptionId },
        data: {
          endDate: new Date(Date.UTC(2026, 0, 1)),
          startDate: new Date(Date.UTC(2025, 11, 1)),
        },
      }),
    );
    const closed = await withTenantContext(
      db,
      { tenantId: owner.tenantId, userId: null },
      async (tx) => {
        const job = await loadJobScope(tx, owner.tenantId, 'care.contracts.close');
        return closeEndedCareContractTx(tx, jobWriteScope(job!), kit.subscriptionId);
      },
    );
    expect(closed).toBe(true);
    const row = await changeRow(sent.id);
    expect(row.status).toBe('WITHDRAWN');
    expect(row.answeredAt).not.toBeNull();
    expect(await applyByJob(owner, sent.id)).toBe(false);
  });
});

describe('isolamento', () => {
  it('fra fiorerie (404 con l’evento) e fra contratti dello stesso cliente', async () => {
    const kit = await newContract(owner, 'Hotel Precio Aislado');
    const payer = await person(owner, kit);
    await addLargePlant(owner, kit);
    const sent = await sendCarePriceChange(owner, kit.subscriptionId, null);

    await expect(sendCarePriceChange(other.owner, kit.subscriptionId, null)).rejects.toThrow(
      NotFoundError,
    );
    await expect(withdrawCarePriceChange(other.owner, kit.subscriptionId, sent.id)).rejects.toThrow(
      NotFoundError,
    );
    expect(await crossTenantEvents(sent.id)).not.toHaveLength(0);
    await expect(
      keepCarePriceAfterDecline(other.owner, kit.subscriptionId, sent.id),
    ).rejects.toThrow(NotFoundError);

    // Un'altra persona, di un altro contratto: il prezzo di questo non lo vede e non risponde.
    const elsewhere = await newContract(owner, 'Hotel Precio Vecino');
    const neighbour = await person(owner, elsewhere);
    await expect(
      answerMyCarePriceChange(neighbour.buyer, kit.subscriptionId, sent.id, true, {}, null),
    ).rejects.toThrow(NotFoundError);
    await expect(
      answerMyCarePriceChange(neighbour.buyer, elsewhere.subscriptionId, sent.id, true, {}, null),
    ).rejects.toThrow(NotFoundError);
    expect((await changeRow(sent.id)).status).toBe('PENDING');
    // La persona giusta, sul contratto giusto.
    expect(
      await answerMyCarePriceChange(payer.buyer, kit.subscriptionId, sent.id, true, {}, null),
    ).toEqual({ status: 'ACCEPTED' });
  });
});
