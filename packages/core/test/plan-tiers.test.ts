import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import {
  addDays,
  dayOfWeek,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
  type PlanCode,
  type SubscriptionStatus,
} from '@floral/domain';
import {
  ConflictError,
  MemoryMailer,
  addCarePlant,
  addCustomLineToQuote,
  addCustomerAddress,
  addDeliveryWindow,
  changeQuoteStatus,
  confirmCareContract,
  createCareContract,
  createCareSlot,
  createCatalogItem,
  createCustomer,
  createDeliverySubscription,
  createQuote,
  endCareContract,
  endDeliverySubscription,
  getCareSettings,
  getPublicStorefront,
  getStorefrontServicesSettings,
  getTeam,
  getTenantPlan,
  inviteMember,
  saveQuoteWeeklyPlan,
  saveStorefrontService,
  setMemberActive,
  setOnlineStorePublished,
  setStorefrontServicePublished,
  submitServiceRequest,
  updateCareSettings,
  updateDeliverySettings,
  updateOnlineStore,
  updatePrimaryLocation,
  updateTenantProfile,
  type BuyerContext,
  type TenantContext,
} from '../src/index';
import { assignTenantPlan } from '../src/platform';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * I livelli del piano (D-23, ADR-102) senza pagamenti: un livello «Attivo» o «Prova» vale anche
 * nella fase di prova (per fioreria), con gli utenti del livello e gli extra; un cambio che toglie
 * Floral Care si ferma con contratti o abbonamenti aperti; «Fiori ogni settimana» in vetrina solo con
 * Floral Care nel livello.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const STAMP = Date.now().toString(36);
const mailer = new MemoryMailer();
const inviteDeps = { mailer, appUrl: 'http://localhost:3000/' };
const today = (): CalendarDate => todayInTimeZone(TZ);
const iso = (date: CalendarDate) => toIsoDate(date);
const email = (label: string) => `livelli-${label}-${STAMP}@example.com`;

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

let admin: TestUser;

function setPlan(
  shop: TestShop,
  planCode: PlanCode,
  status: SubscriptionStatus,
  extraUsers?: number,
) {
  return assignTenantPlan({
    operatorEmail: admin.email,
    tenantSlug: shop.tenant.slug,
    planCode,
    status,
    extraUsers: extraUsers ?? null,
  });
}

async function conflictOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof ConflictError) return error.reason;
    throw error;
  }
}

function invite(shop: TestShop, label: string, role: 'STAFF' | 'MANAGER' = 'STAFF') {
  return inviteMember(shop.owner, { email: email(label), role }, inviteDeps);
}

async function seats(shop: TestShop) {
  return (await getTeam(shop.owner)).seats;
}

/** Un posto si libera sospendendo: restano solo il titolare (1 su 2 nell'Esencial). */
async function onlyOwner(shop: TestShop): Promise<void> {
  await setMemberActive(shop.owner, shop.staff.membershipId, false);
  await setMemberActive(shop.owner, shop.manager.membershipId, false);
}

beforeAll(async () => {
  admin = await createTestUser(db, { name: 'Equipo de plataforma' });
  await withSystemContext(db, { reason: 'test: promuove admin di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: admin.id }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
});

afterAll(async () => {
  await disconnectDb();
});

describe('gli utenti del livello (Team)', () => {
  it('Esencial «Attivo»: 2 posti; gli inviti in attesa contano, quelli scaduti no', async () => {
    const shop = await createTestShop();
    await setPlan(shop, 'ESSENTIAL', 'ACTIVE');
    // Titolare, gerente e staff: già oltre il limite. Nessuno esce, ma niente inviti.
    expect(await seats(shop)).toEqual({ used: 3, limit: 2 });
    expect(await conflictOf(invite(shop, 'a'))).toBe('team_full');

    await onlyOwner(shop);
    expect(await seats(shop)).toEqual({ used: 1, limit: 2 });
    await invite(shop, 'a');
    expect(await seats(shop)).toEqual({ used: 2, limit: 2 });
    expect(await conflictOf(invite(shop, 'b'))).toBe('team_full');
    // Un invito nuovo alla stessa email sostituisce quello in attesa: non conta due volte.
    await invite(shop, 'a', 'MANAGER');
    expect(await seats(shop)).toEqual({ used: 2, limit: 2 });
    // Riattivare un membro vuole un posto.
    expect(await conflictOf(setMemberActive(shop.owner, shop.manager.membershipId, true))).toBe(
      'team_full',
    );

    // Un invito scaduto non tiene il posto.
    await withSystemContext(db, { reason: 'test: invito scaduto' }, (tx) =>
      tx.invitation.updateMany({
        where: { tenantId: shop.tenant.tenantId, status: 'PENDING' },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      }),
    );
    expect(await seats(shop)).toEqual({ used: 1, limit: 2 });
    await setMemberActive(shop.owner, shop.manager.membershipId, true);
    expect(await seats(shop)).toEqual({ used: 2, limit: 2 });
  });

  it('gli utenti extra si sommano al livello; con «Pilota» nessun limite', async () => {
    const shop = await createTestShop();
    await setPlan(shop, 'ESSENTIAL', 'ACTIVE', 2);
    expect(await seats(shop)).toEqual({ used: 3, limit: 4 });
    await invite(shop, 'c');
    expect(await conflictOf(invite(shop, 'd'))).toBe('team_full');

    await setPlan(shop, 'ESSENTIAL', 'PILOT');
    expect(await seats(shop)).toEqual({ used: 4, limit: null });
    await invite(shop, 'd');
    expect((await seats(shop)).used).toBe(5);
  });

  it('due inviti insieme sull’ultimo posto: ne passa uno solo', async () => {
    const shop = await createTestShop();
    await setPlan(shop, 'ESSENTIAL', 'ACTIVE');
    await onlyOwner(shop);
    const results = await Promise.allSettled([invite(shop, 'e'), invite(shop, 'f')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((result) => result.status === 'rejected');
    expect(failed?.status === 'rejected' && failed.reason).toMatchObject({ reason: 'team_full' });
    expect(await seats(shop)).toEqual({ used: 2, limit: 2 });
  });

  it('l’invito aspetta il lock dei posti della fioreria', async () => {
    const shop = await createTestShop();
    await setPlan(shop, 'ESSENTIAL', 'ACTIVE');
    await onlyOwner(shop);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken!: () => void;
    const lockTaken = new Promise<void>((resolve) => {
      taken = resolve;
    });
    // Un'altra transazione tiene il lock dei posti: l'invito deve aspettarla.
    const holder = withSystemContext(
      db,
      { reason: 'test: tiene il lock dei posti' },
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:team-seats'), hashtext(${shop.tenant.tenantId}))`;
        taken();
        await held;
      },
    );
    await lockTaken;
    let done = false;
    const pending = invite(shop, 'k').then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    release();
    await holder;
    await pending;
    expect(done).toBe(true);
  });

  it('isolamento: i posti si contano per fioreria', async () => {
    const a = await createTestShop();
    const b = await createTestShop();
    await setPlan(a, 'ESSENTIAL', 'ACTIVE', 1);
    await setPlan(b, 'PROFESSIONAL', 'PILOT');
    for (const label of ['g', 'h', 'i']) await invite(b, label);
    expect(await seats(a)).toEqual({ used: 3, limit: 3 });
    expect(await seats(b)).toEqual({ used: 6, limit: null });
    expect(await conflictOf(invite(a, 'j'))).toBe('team_full');
  });
});

// -----------------------------------------------------------------------------
// Scendere di livello con Floral Care in uso
// -----------------------------------------------------------------------------

async function setUpCareOffer(ctx: TenantContext): Promise<string> {
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_livelli_${ctx.tenantSlug}`,
    latitude: '21.8818',
    longitude: '-102.2916',
  });
  await updateCareSettings(ctx, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['MONTHLY_1', 'WEEKLY'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: '',
  });
  const slot = await createCareSlot(ctx, {
    weekday: String(dayOfWeek(today())),
    start: '06:00',
    end: '06:20',
    capacity: '2',
  });
  return slot.id;
}

/** Un contratto di Floral Care settimanale confermato, che parte oggi. */
async function careContract(ctx: TenantContext, slotId: string): Promise<string> {
  const customer = await createCustomer(ctx, {
    ...CUSTOMER,
    type: 'COMPANY',
    displayName: 'Hotel de los Livelli',
    phone: '+524495550177',
  });
  const site = await addCustomerAddress(ctx, customer.id, {
    label: 'Recepción',
    recipientName: '',
    recipientPhone: '',
    addressLine1: 'Av. Universidad 400',
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryNotes: '',
    placeId: `ChIJ_hotel_livelli_${STAMP}`,
    latitude: '21.9',
    longitude: '-102.2916',
  });
  const settings = await getCareSettings(ctx);
  const contract = await createCareContract(ctx, customer.id, {
    seats: '',
    contactName: 'Recepción',
    contactPhone: '',
    accessNotes: '',
    notes: '',
    outOfRangeConfirmed: '',
    customerAddressId: site.id,
    frequency: 'WEEKLY',
    slotIds: [slotId],
    startDate: iso(today()),
    serviceIds: settings.services
      .filter((service) => service.presetKey === 'watering')
      .map((service) => service.id),
  });
  await addCarePlant(ctx, contract.id, { name: 'Potos', quantity: '6', size: 'MEDIUM' });
  await confirmCareContract(ctx, contract.id);
  return contract.id;
}

async function openShop(shop: TestShop, name: string): Promise<void> {
  await updateTenantProfile(shop.owner, {
    displayName: name,
    contactEmail: `contacto-${shop.tenant.slug}@example.com`,
    contactPhone: '449 555 0100',
    timezone: TZ,
  });
  await updateDeliverySettings(shop.owner, { closedWeekdays: ['0'], defaultFee: '50' });
  await addDeliveryWindow(shop.owner, { start: '09:00', end: '12:00' });
  await updateOnlineStore(shop.owner, {
    description: '',
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 0123',
  });
  await createCatalogItem(
    shop.owner,
    itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de la vetrina', isOnline: true }),
  );
  await setOnlineStorePublished(shop.owner, true);
}

function firstOpenDay(from: CalendarDate): CalendarDate {
  return dayOfWeek(from) === 0 ? addDays(from, 1) : from;
}

/** Un abbonamento «Fiori ogni settimana» di un cliente del banco, nato dal preventivo. */
async function deliverySubscription(shop: TestShop): Promise<string> {
  const start = firstOpenDay(addDays(today(), 10));
  const customer = await createCustomer(shop.owner, {
    ...CUSTOMER,
    displayName: 'Oficina Livelli',
  });
  const quote = await createQuote(shop.owner, { customerId: customer.id });
  await addCustomLineToQuote(shop.owner, quote.id, {
    description: 'Ramo de oficina',
    quantity: '1',
    unitPrice: '300',
  });
  await saveQuoteWeeklyPlan(shop.owner, quote.id, {
    weekday: String(dayOfWeek(start)),
    window: '09:00-12:00',
    startDate: iso(start),
    duration: 'THREE_MONTHS',
    mode: 'DELIVERY',
    deliveryFee: '120',
  });
  await changeQuoteStatus(shop.owner, quote.id, 'SENT');
  await changeQuoteStatus(shop.owner, quote.id, 'ACCEPTED');
  const address = await addCustomerAddress(shop.owner, customer.id, {
    label: 'Oficina',
    recipientName: 'Recepción',
    recipientPhone: '449 555 0122',
    addressLine1: 'Av. Convención 1914',
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryNotes: '',
  });
  const created = await createDeliverySubscription(shop.owner, quote.id, {
    customerNotified: 'on',
    customerAddressId: address.id,
  });
  return created.id;
}

describe('scendere di livello (ADR-102)', () => {
  it('senza Floral Care si ferma con contratti o abbonamenti aperti; poi passa', async () => {
    const shop = await createTestShop('Florería Livelli');
    await openShop(shop, 'Florería Livelli');
    const slotId = await setUpCareOffer(shop.owner);
    const contractId = await careContract(shop.owner, slotId);
    const subscriptionId = await deliverySubscription(shop);

    expect(await conflictOf(setPlan(shop, 'ESSENTIAL', 'ACTIVE'))).toBe(
      'plan_change_care_contracts',
    );
    // Niente è cambiato: la fioreria resta senza abbonamento (fase di prova).
    expect((await getTenantPlan(shop.owner)).subscription).toBeNull();
    // Con Floral Care nel livello, o con «Pilota» (tutto incluso), passa.
    await setPlan(shop, 'PROFESSIONAL', 'ACTIVE');
    await setPlan(shop, 'ESSENTIAL', 'PILOT');

    // Finito il contratto resta l'abbonamento.
    await withSystemContext(db, { reason: 'test: contratto iniziato un mese fa' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: contractId },
        data: { startDate: new Date(Date.now() - 30 * 86_400_000) },
      }),
    );
    await endCareContract(shop.owner, contractId, {
      endDate: iso(addDays(today(), -1)),
      customerNotified: 'on',
    });
    expect(await conflictOf(setPlan(shop, 'ESSENTIAL', 'ACTIVE'))).toBe(
      'plan_change_delivery_subscriptions',
    );

    await endDeliverySubscription(shop.owner, subscriptionId, { customerNotified: 'on' });
    const result = await setPlan(shop, 'ESSENTIAL', 'ACTIVE');
    expect(result).toMatchObject({ planCode: 'ESSENTIAL', status: 'ACTIVE' });
    expect((await getTenantPlan(shop.owner)).entitlements.floralCare).toBe(false);
  });
});

describe('«Fiori ogni settimana» solo con Floral Care nel livello', () => {
  it('sparisce dalla vetrina, non si pubblica e non si chiede; torna con il Profesional', async () => {
    const shop = await createTestShop('Florería Livelli Vetrina');
    await openShop(shop, 'Florería Livelli Vetrina');
    const weekly = (await saveStorefrontService(shop.owner, { kind: 'WEEKLY' }, {})).id;
    await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true);
    const kinds = async () =>
      ((await getPublicStorefront(shop.tenant.slug, {}))?.services ?? []).map(
        (service) => service.kind,
      );
    expect(await kinds()).toContain('WEEKLY');

    await setPlan(shop, 'ESSENTIAL', 'ACTIVE');
    expect(await kinds()).not.toContain('WEEKLY');
    expect((await getStorefrontServicesSettings(shop.owner)).weeklyIncluded).toBe(false);
    const buyer = await createTestUser(db, { name: 'Sofía Livelli' });
    const who: BuyerContext = { userId: buyer.id, country: 'MX' };
    const start = firstOpenDay(addDays(today(), 10));
    expect(
      await conflictOf(
        submitServiceRequest(
          who,
          shop.tenant.slug,
          weekly,
          {
            buyerAddressId: '',
            addressLine1: 'Av. Universidad 940',
            addressLine2: '',
            neighborhood: 'Bosques del Prado',
            city: 'Aguascalientes',
            region: 'AGU',
            postalCode: '20127',
            deliveryNotes: '',
            placeId: `ChIJ_livelli_semanal_${STAMP}`,
            latitude: '21.9100',
            longitude: '-102.3000',
            date: iso(start),
            weekday: String(dayOfWeek(start)),
            window: '09:00-12:00',
            duration: 'THREE_MONTHS',
            budget: '700',
            contactPhone: '449 555 0104',
            submitKey: crypto.randomUUID(),
          },
          [],
          { fromSearch: false },
          null,
        ),
      ),
    ).toBe('service_unavailable');

    await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, false);
    expect(
      await conflictOf(setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true)),
    ).toBe('service_weekly_not_included');

    await setPlan(shop, 'PROFESSIONAL', 'ACTIVE');
    await setStorefrontServicePublished(shop.owner, { kind: 'WEEKLY' }, true);
    expect(await kinds()).toContain('WEEKLY');
  });
});
