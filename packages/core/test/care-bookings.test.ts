import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import { addDays, dayOfWeek, toIsoDate, todayInTimeZone } from '@floral/domain';
import {
  ConflictError,
  ForbiddenError,
  MemoryMailer,
  NotFoundError,
  SimulatedPlantAssistant,
  ValidationError,
  acceptCareBooking,
  addCareTravelTier,
  answerCareBookingProposal,
  createCareSlot,
  createCatalogItem,
  getBuyerServiceRequest,
  getServiceRequest,
  getServiceRequestForm,
  prepareCareContractFromRequest,
  previewCareBooking,
  proposeCareBooking,
  quoteFromServiceRequest,
  saveStorefrontService,
  setOnlineStorePublished,
  setPlantAssistant,
  setStorefrontServicePublished,
  submitServiceRequest,
  updateCareAssistantOffer,
  updateCareSettings,
  updateOnlineStore,
  updatePrimaryLocation,
  updateTenantProfile,
  type BuyerContext,
  type OrderMailDeps,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090): il modulo con le fasce «Disponible» e il prezzo
 * subito (traslado dalla distanza), l'invio con il prezzo del server, «Accetta la prenotazione»
 * (contratto con le piante dichiarate, visite, Mi Floral Care, richiesta chiusa), la fascia piena e
 * le tariffe cambiate che portano alla proposta, la risposta di chi compra sul giro visto, e
 * l'isolamento fra fiorerie e fra persone.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const APP = 'http://localhost:3000';
const STORE = { latitude: 21.8818, longitude: -102.2916 };
/** Un punto a `km` a nord della tienda. */
const north = (km: number) => ({
  latitude: STORE.latitude + km * 0.008993,
  longitude: STORE.longitude,
});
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
  },
};
const key = () => crypto.randomUUID();
const TERMS = 'Visitas de 60 minutos. Avisa con 24 horas para cambiar.';

let shop: TestShop;
let other: TestShop;
let careService = '';
let slotTue = '';
let slotThu = '';

const startDate = () => toIsoDate(addDays(todayInTimeZone(TZ), 3));

async function openShop(target: TestShop, name: string): Promise<void> {
  await updateTenantProfile(target.owner, {
    displayName: name,
    contactEmail: `contacto-${target.tenant.slug}@example.com`,
    contactPhone: '449 555 0100',
    timezone: TZ,
  });
  await updatePrimaryLocation(target.owner, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_tienda_${target.tenant.slug}`,
    latitude: String(STORE.latitude),
    longitude: String(STORE.longitude),
  });
  await updateOnlineStore(target.owner, {
    description: '',
    paymentMethods: ['TRANSFER'],
    paymentInstructions: 'CLABE 0123',
  });
  await createCatalogItem(
    target.owner,
    itemInput({ type: 'BOUQUET', saleUnit: 'PIECE', name: 'Ramo de la vetrina', isOnline: true }),
  );
  await setOnlineStorePublished(target.owner, true);
}

async function careSettings(
  target: TestShop,
  visitFee = '450',
  frequencies: readonly string[] = ['MONTHLY_1', 'WEEKLY'],
): Promise<void> {
  await updateCareSettings(target.owner, {
    visitFee,
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies,
    maxDistanceKm: '20',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: TERMS,
  });
}

async function buyer(name: string): Promise<BuyerContext & { email: string }> {
  const user = await createTestUser(db, { name });
  return { userId: user.id, country: 'MX', email: user.email };
}

function bookingInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const at = north(6);
  return {
    buyerAddressId: '',
    addressLine1: 'Av. Las Américas 120',
    addressLine2: '',
    neighborhood: 'La Fuente',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20239',
    deliveryNotes: 'Casa azul',
    placeId: 'ChIJ_cliente_americas',
    latitude: String(at.latitude),
    longitude: String(at.longitude),
    plantsSmall: '8',
    plantsMedium: '',
    plantsLarge: '2',
    frequency: 'MONTHLY_1',
    slotIds: slotThu,
    startDate: startDate(),
    termsAccepted: 'on',
    contactPhone: '449 555 0177',
    submitKey: key(),
    ...overrides,
  };
}

function book(who: BuyerContext, overrides: Record<string, unknown> = {}) {
  return submitServiceRequest(
    who,
    shop.tenant.slug,
    careService,
    bookingInput(overrides),
    [],
    { fromSearch: false },
    deps,
  );
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (caught: unknown) => caught,
  );
}

async function conflictOf(promise: Promise<unknown>): Promise<string | null> {
  const error = await errorOf(promise);
  return error instanceof ConflictError ? error.reason : null;
}

async function fieldErrorsOf(promise: Promise<unknown>) {
  const error = await errorOf(promise);
  return error instanceof ValidationError ? error.fieldErrors : null;
}

function drain() {
  return mailer.sent.splice(0);
}

beforeAll(async () => {
  shop = await createTestShop('Florería Reserva');
  other = await createTestShop('Florería Reserva Ajena');
  await openShop(shop, 'Florería Reserva');
  await openShop(other, 'Florería Reserva Ajena');
  await careSettings(shop);
  await addCareTravelTier(shop.owner, { upToKm: '2', fee: '0' });
  await addCareTravelTier(shop.owner, { upToKm: '10', fee: '80' });
  // Martedì con un posto solo, giovedì con cinque.
  slotTue = (
    await createCareSlot(shop.owner, { weekday: '2', start: '09:00', end: '11:00', capacity: '1' })
  ).id;
  slotThu = (
    await createCareSlot(shop.owner, { weekday: '4', start: '10:00', end: '12:00', capacity: '5' })
  ).id;
  careService = (await saveStorefrontService(shop.owner, { kind: 'CARE' }, {})).id;
  await setStorefrontServicePublished(shop.owner, { kind: 'CARE' }, true);
  drain();
});

afterAll(async () => {
  await disconnectDb();
});

describe('il modulo e il prezzo subito', () => {
  it('fasce, «desde $X», termini; il prezzo con il traslado; fuori raggio e senza posizione', async () => {
    const who = await buyer('Ana Plantas');
    const form = await getServiceRequestForm(who, shop.tenant.slug, careService);
    expect(form?.care).toMatchObject({
      frequencies: ['MONTHLY_1', 'WEEKLY'],
      priceFromMinor: 45000 + 1000,
      termsText: TERMS,
    });
    expect(form?.care?.slots.map((slot) => [slot.weekday, slot.start, slot.available])).toEqual([
      [2, '09:00', true],
      [4, '10:00', true],
    ]);

    const preview = await previewCareBooking(who, shop.tenant.slug, careService, bookingInput());
    expect(preview).toMatchObject({
      problem: null,
      quote: {
        plantCount: 10,
        careMinor: 8 * 1000 + 2 * 4000,
        travelSurchargeMinor: 8000,
        perVisitMinor: 45000 + 16000 + 8000,
        monthMinMinor: 69000,
        monthMaxMinor: 69000,
      },
    });
    expect(preview?.quote?.distanceKm).toBeCloseTo(6, 0);
    expect(preview?.firstVisit).not.toBeNull();

    const far = north(30);
    expect(
      await previewCareBooking(
        who,
        shop.tenant.slug,
        careService,
        bookingInput({ latitude: String(far.latitude), longitude: String(far.longitude) }),
      ),
    ).toMatchObject({ problem: 'care_out_of_range', quote: null });

    const nowhere = await previewCareBooking(
      who,
      shop.tenant.slug,
      careService,
      bookingInput({ placeId: '', latitude: '', longitude: '' }),
    );
    expect(nowhere?.quote).toMatchObject({ travelSurchargeMinor: 0, distanceKm: null });
  });
});

describe('l’invio', () => {
  it('il prezzo è quello del server; termini e una pianta almeno; la posizione resta', async () => {
    const who = await buyer('Beto Reserva');
    expect(await fieldErrorsOf(book(who, { termsAccepted: '' }))).toEqual({
      termsAccepted: 'care_booking_terms_required',
    });
    expect(
      await fieldErrorsOf(book(who, { plantsSmall: '0', plantsMedium: '', plantsLarge: '' })),
    ).toEqual({ plantsSmall: 'care_booking_no_plants' });
    // Un prezzo scritto dal browser non conta.
    const sent = await book(who, { perVisitMinor: '1' });
    const mine = await getBuyerServiceRequest(who, sent.requestId);
    expect(mine.request.status).toBe('NEW');
    expect(mine.booking).toMatchObject({
      plantsSmall: 8,
      plantsLarge: 2,
      frequency: 'MONTHLY_1',
      startDate: startDate(),
      price: { perVisitMinor: 69000, travelSurchargeMinor: 8000 },
      canAnswerProposal: false,
      subscriptionId: null,
    });
    expect(mine.booking?.termsAcceptedAt).not.toBeNull();
    const row = await withSystemContext(db, { reason: 'test: posizione' }, (tx) =>
      tx.serviceRequest.findUniqueOrThrow({
        where: { id: sent.requestId },
        select: { placeId: true, latitude: true, coordinatesAt: true },
      }),
    );
    expect(row.placeId).toBe('ChIJ_cliente_americas');
    expect(row.latitude).not.toBeNull();
    // Non si prepara un preventivo per una prenotazione, né «Nuovo contratto» dalla richiesta:
    // il contratto nasce solo da «Accetta la prenotazione» (revisione di M6).
    expect(await conflictOf(quoteFromServiceRequest(shop.owner, sent.requestId))).toBe(
      'care_booking_use_accept',
    );
    expect(await conflictOf(prepareCareContractFromRequest(shop.owner, sent.requestId))).toBe(
      'care_booking_use_accept',
    );
    expect((await getServiceRequest(shop.owner, sent.requestId)).canCreateContract).toBe(false);
    drain();
  });
});

describe('«Accetta la prenotazione»', () => {
  it('contratto con le piante, visite, Mi Floral Care, richiesta chiusa; una volta sola', async () => {
    const who = await buyer('Carla Acepta');
    const sent = await book(who);
    drain();
    const view = await getServiceRequest(shop.owner, sent.requestId);
    expect(view.booking).toMatchObject({
      canAccept: true,
      canPropose: true,
      now: { priceChanged: false, problem: null },
    });
    expect((await getServiceRequest(shop.staff, sent.requestId)).booking?.canAccept).toBe(false);
    await expect(acceptCareBooking(shop.staff, sent.requestId, deps)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const { subscriptionId } = await acceptCareBooking(shop.manager, sent.requestId, deps);
    const contract = await withSystemContext(db, { reason: 'test: contratto' }, (tx) =>
      tx.customerSubscription.findUniqueOrThrow({
        where: { id: subscriptionId },
        select: {
          status: true,
          frequency: true,
          perVisitMinor: true,
          plants: {
            select: { name: true, quantity: true, size: true },
            orderBy: { sortOrder: 'asc' },
          },
          visits: { select: { status: true } },
          slots: { select: { slotId: true } },
        },
      }),
    );
    expect(contract).toMatchObject({
      status: 'ACTIVE',
      frequency: 'MONTHLY_1',
      perVisitMinor: 69000,
      plants: [
        { name: 'Plantas chicas', quantity: 8, size: 'SMALL' },
        { name: 'Plantas grandes', quantity: 2, size: 'LARGE' },
      ],
      slots: [{ slotId: slotThu }],
    });
    expect(contract.visits.length).toBeGreaterThan(0);
    const access = await withSystemContext(db, { reason: 'test: accesso' }, (tx) =>
      tx.carePortalAccess.findMany({
        where: { subscriptionId, userId: who.userId, revokedAt: null },
        select: { canSeeMoney: true },
      }),
    );
    expect(access).toEqual([{ canSeeMoney: true }]);
    const mine = await getBuyerServiceRequest(who, sent.requestId);
    expect(mine.request.status).toBe('CLOSED');
    expect(mine.booking?.subscriptionId).toBe(subscriptionId);
    const mail = drain().find((message) => message.to === who.email);
    expect(mail?.subject).toContain('aceptó tu reserva de Floral Care');
    expect(mail?.text).toContain('$690.00 por visita');

    // Doppio clic: la seconda volta non è più aperta.
    expect(await conflictOf(acceptCareBooking(shop.owner, sent.requestId, deps))).toBe(
      'care_booking_not_open',
    );
  });
});

describe('fascia piena e prezzo cambiato: si propone', () => {
  it('chi compra accetta la proposta sul giro visto; poi la fioreria accetta', async () => {
    const first = await buyer('Dani Primero');
    const second = await buyer('Eva Segunda');
    // Le due prenotazioni sul martedì (un posto): la seconda arriva prima che la prima sia accettata.
    const a = await book(first, { slotIds: slotTue });
    const b = await book(second, { slotIds: slotTue });
    await acceptCareBooking(shop.owner, a.requestId, deps);
    drain();
    const full = await getServiceRequest(shop.owner, b.requestId);
    expect(full.booking).toMatchObject({
      canAccept: false,
      canPropose: true,
      now: { slotsAvailable: false, problem: 'care_booking_slot_unavailable' },
    });
    expect(await conflictOf(acceptCareBooking(shop.owner, b.requestId, deps))).toBe(
      'care_booking_slot_unavailable',
    );

    await proposeCareBooking(
      shop.owner,
      b.requestId,
      { slotIds: slotThu, startDate: startDate(), message: 'El martes ya no tenemos lugar.' },
      deps,
    );
    const proposed = await getBuyerServiceRequest(second, b.requestId);
    expect(proposed.request.status).toBe('QUOTED');
    expect(proposed.booking).toMatchObject({
      canAnswerProposal: true,
      slots: [{ id: slotThu, weekday: 4 }],
      proposal: { round: 1, message: 'El martes ya no tenemos lugar.', answer: null },
    });
    const toBuyer = drain().find((message) => message.to === second.email);
    expect(toBuyer?.subject).toContain('te propone otro horario');
    expect(toBuyer?.text).not.toContain('ya no tenemos lugar');

    expect(
      await conflictOf(answerCareBookingProposal(second, b.requestId, { round: '2' }, true, deps)),
    ).toBe('care_booking_proposal_changed');
    await answerCareBookingProposal(second, b.requestId, { round: '1' }, true, deps);
    const back = await getServiceRequest(shop.owner, b.requestId);
    expect(back.request.status).toBe('NEW');
    expect(back.booking?.proposal).toMatchObject({ answer: 'ACCEPTED' });
    expect(back.booking?.canAccept).toBe(true);
    expect(drain().some((message) => message.subject.includes('aceptó el horario propuesto'))).toBe(
      true,
    );
    await acceptCareBooking(shop.owner, b.requestId, deps);
    expect((await getBuyerServiceRequest(second, b.requestId)).request.status).toBe('CLOSED');
    drain();
  });

  it('con le tariffe cambiate non si accetta; «No, gracias» torna fra le nuove col motivo', async () => {
    const who = await buyer('Fede Tarifa');
    const sent = await book(who);
    await careSettings(shop, '500');
    try {
      const view = await getServiceRequest(shop.owner, sent.requestId);
      expect(view.booking).toMatchObject({ canAccept: false, now: { priceChanged: true } });
      expect(await conflictOf(acceptCareBooking(shop.owner, sent.requestId, deps))).toBe(
        'care_booking_price_changed',
      );
      await proposeCareBooking(
        shop.owner,
        sent.requestId,
        { slotIds: slotThu, startDate: startDate(), message: '' },
        deps,
      );
      const proposed = await getBuyerServiceRequest(who, sent.requestId);
      expect(proposed.booking?.price.perVisitMinor).toBe(50000 + 16000 + 8000);
      drain();
      await answerCareBookingProposal(
        who,
        sent.requestId,
        { round: '1', reason: 'Es más de lo que pensaba' },
        false,
        deps,
      );
      const back = await getServiceRequest(shop.owner, sent.requestId);
      expect(back.request.status).toBe('NEW');
      expect(back.booking?.proposal).toMatchObject({
        answer: 'DECLINED',
        declineReason: 'Es más de lo que pensaba',
      });
      const toShop = drain();
      expect(toShop.length).toBeGreaterThan(0);
      expect(toShop.every((message) => !message.text.includes('Es más de lo que pensaba'))).toBe(
        true,
      );
      // Il «no» lascia la proposta rifiutata: la fioreria propone di nuovo o rifiuta, non accetta
      // le fasce e il prezzo che il cliente ha appena rifiutato (revisione di M6).
      expect(back.booking).toMatchObject({
        canAccept: false,
        canPropose: true,
        now: { priceChanged: false, problem: null },
      });
      expect(await conflictOf(acceptCareBooking(shop.owner, sent.requestId, deps))).toBe(
        'care_booking_proposal_declined',
      );
    } finally {
      await careSettings(shop);
    }
  });
});

describe('«Fechas que tú eliges» (M6-2b)', () => {
  /** Il primo `weekday` da `offset` giorni in poi (`AAAA-MM-GG`). */
  const nextWeekday = (weekday: number, offset: number) => {
    let day = addDays(todayInTimeZone(TZ), offset);
    while (dayOfWeek(day) !== weekday) day = addDays(day, 1);
    return toIsoDate(day);
  };
  const dated = (dates: readonly string[], extra: Record<string, unknown> = {}) => ({
    frequency: 'CUSTOM',
    slotIds: '',
    startDate: '',
    customDates: dates,
    ...extra,
  });

  it('anteprima e invio con le date; «Accetta» crea una visita per data', async () => {
    await careSettings(shop, '450', ['MONTHLY_1', 'WEEKLY', 'CUSTOM']);
    // Lontano dalle visite degli altri test (60 giorni): i posti sono quelli della fascia.
    const thu1 = nextWeekday(4, 80);
    const second = nextWeekday(4, 87);
    const tue = nextWeekday(2, 80);
    const who = await buyer('Fer Fechas');
    const preview = await previewCareBooking(
      who,
      shop.tenant.slug,
      careService,
      bookingInput(dated([`${second}|${slotThu}`, `${thu1}|${slotThu}`], { pickDate: tue })),
    );
    expect(preview?.problem).toBeNull();
    // In ordine, con il posto di adesso; il giorno guardato con le sue fasce.
    expect(preview?.dates.map((item) => [item.date, item.slotId, item.available])).toEqual([
      [thu1, slotThu, true],
      [second, slotThu, true],
    ]);
    expect(preview?.daySlots.map((slot) => slot.id)).toEqual([slotTue]);
    expect(preview?.quote).toMatchObject({ monthMinMinor: null, monthMaxMinor: null });
    expect(preview?.quote?.dates).toEqual({
      count: 2,
      totalMinor: 2 * (preview?.quote?.perVisitMinor ?? 0),
    });

    // Una data passata non si manda.
    const yesterday = toIsoDate(addDays(todayInTimeZone(TZ), -1));
    expect(await fieldErrorsOf(book(who, dated([`${yesterday}|${slotTue}`])))).toMatchObject({
      customDates: 'care_date_past',
    });

    const sent = await book(who, dated([`${second}|${slotThu}`, `${thu1}|${slotThu}`]));
    const card = await getServiceRequest(shop.owner, sent.requestId);
    expect(card.booking).toMatchObject({
      frequency: 'CUSTOM',
      startDate: thu1,
      canAccept: true,
      price: { monthMinMinor: null, monthMaxMinor: null },
    });
    expect(card.booking?.dates.map((item) => [item.date, item.slotId])).toEqual([
      [thu1, slotThu],
      [second, slotThu],
    ]);
    expect(card.booking?.price.datesTotalMinor).toBe(2 * (card.booking?.price.perVisitMinor ?? 0));

    const { subscriptionId } = await acceptCareBooking(shop.owner, sent.requestId, deps);
    drain();
    const visits = await withSystemContext(db, { reason: 'test: visite a date' }, (tx) =>
      tx.careVisit.findMany({
        where: { subscriptionId },
        orderBy: { scheduledDate: 'asc' },
        select: { scheduledDate: true, slotId: true, status: true },
      }),
    );
    expect(
      visits.map((visit) => [visit.scheduledDate?.toISOString().slice(0, 10), visit.slotId]),
    ).toEqual([
      [thu1, slotThu],
      [second, slotThu],
    ]);
    const contract = await withSystemContext(db, { reason: 'test: contratto a date' }, (tx) =>
      tx.customerSubscription.findUniqueOrThrow({
        where: { id: subscriptionId },
        select: { frequency: true, status: true },
      }),
    );
    expect(contract).toEqual({ frequency: 'CUSTOM', status: 'ACTIVE' });
  });

  it('senza posto in una data non si accetta: si propongono altre date', async () => {
    const tue = nextWeekday(2, 94);
    const thu = nextWeekday(4, 94);
    const first = await buyer('Gil Martes');
    const late = await buyer('Hana Martes');
    // Il martedì ha un posto solo: la seconda prenotazione resta senza.
    const a = await book(first, dated([`${tue}|${slotTue}`]));
    const b = await book(late, dated([`${tue}|${slotTue}`]));
    await acceptCareBooking(shop.owner, a.requestId, deps);
    drain();
    const full = await getServiceRequest(shop.owner, b.requestId);
    expect(full.booking).toMatchObject({
      canAccept: false,
      canPropose: true,
      now: { slotsAvailable: false, problem: 'care_booking_date_unavailable' },
    });
    expect(await conflictOf(acceptCareBooking(shop.owner, b.requestId, deps))).toBe(
      'care_booking_date_unavailable',
    );
    // La proposta vuole le date (non fasce e primo giorno) e con posto.
    expect(
      await fieldErrorsOf(
        proposeCareBooking(shop.owner, b.requestId, { slotIds: slotThu, startDate: thu }, deps),
      ),
    ).toMatchObject({ customDates: 'care_dates_required' });
    expect(
      await fieldErrorsOf(
        proposeCareBooking(shop.owner, b.requestId, { customDates: `${tue}|${slotTue}` }, deps),
      ),
    ).toMatchObject({ customDates: 'care_booking_date_unavailable' });
    await proposeCareBooking(
      shop.owner,
      b.requestId,
      { customDates: `${thu}|${slotThu}`, message: 'El martes ya no hay lugar.' },
      deps,
    );
    const proposed = await getBuyerServiceRequest(late, b.requestId);
    expect(proposed.booking).toMatchObject({
      canAnswerProposal: true,
      startDate: thu,
      proposal: { round: 1, answer: null },
    });
    expect(proposed.booking?.dates.map((item) => item.date)).toEqual([thu]);
    drain();
    await answerCareBookingProposal(late, b.requestId, { round: '1' }, true, deps);
    await acceptCareBooking(shop.owner, b.requestId, deps);
    expect((await getBuyerServiceRequest(late, b.requestId)).request.status).toBe('CLOSED');
    drain();
    await careSettings(shop);
  });
});

describe('isolamento', () => {
  it('un’altra fioreria risponde 404 con l’evento; un’altra persona 404', async () => {
    const who = await buyer('Gabi Mia');
    const stranger = await buyer('Hugo Ajeno');
    const sent = await book(who);
    await expect(acceptCareBooking(other.owner, sent.requestId, deps)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      proposeCareBooking(
        other.owner,
        sent.requestId,
        { slotIds: slotThu, startDate: startDate() },
        deps,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    const events = await withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
      tx.auditLog.findMany({
        where: {
          tenantId: null,
          entityId: sent.requestId,
          action: 'security.cross_tenant_access_attempt',
        },
      }),
    );
    expect(events.length).toBeGreaterThanOrEqual(2);
    await expect(
      answerCareBookingProposal(stranger, sent.requestId, { round: '1' }, true, deps),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getBuyerServiceRequest(stranger, sent.requestId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    drain();
  });
});

describe("l'Asistente de plantas prenotando (M6-3)", () => {
  const offer = (fee: string) => ({
    offered: 'on',
    monthlyCredits: '15',
    monthlyFee: fee,
    packCredits: '',
    packPrice: '',
  });

  it('chi compra lo sceglie col canone visto; offerta cambiata: si propone; il contratto lo ha', async () => {
    setPlantAssistant(new SimulatedPlantAssistant());
    try {
      await updateCareAssistantOffer(shop.owner, offer('79'));
      const person = await buyer('Gil Asistente');
      const preview = await previewCareBooking(
        person,
        shop.tenant.slug,
        careService,
        bookingInput({ assistant: 'on' }),
      );
      expect(preview?.assistantOffer).toEqual({ monthlyCredits: 15, monthlyFeeMinor: 7_900 });
      const sent = await book(person, { assistant: 'on', slotIds: slotThu });
      const seen = await withSystemContext(db, { reason: 'test: prenotazione' }, (tx) =>
        tx.careBookingRequest.findFirstOrThrow({
          where: { requestId: sent.requestId },
          select: {
            assistant: true,
            assistantMonthlyCredits: true,
            assistantMonthlyFeeMinor: true,
          },
        }),
      );
      expect(seen).toEqual({
        assistant: true,
        assistantMonthlyCredits: 15,
        assistantMonthlyFeeMinor: 7_900,
      });
      const fresh = await getServiceRequest(shop.owner, sent.requestId);
      expect(fresh.booking).toMatchObject({
        assistant: { monthlyCredits: 15, monthlyFeeMinor: 7_900 },
        canAccept: true,
      });

      // Il canone cambia: non si accetta direttamente, si propone con l'offerta di adesso.
      await updateCareAssistantOffer(shop.owner, offer('89'));
      const changed = await getServiceRequest(shop.owner, sent.requestId);
      expect(changed.booking).toMatchObject({ canAccept: false, now: { priceChanged: true } });
      expect(await conflictOf(acceptCareBooking(shop.owner, sent.requestId, deps))).toBe(
        'care_booking_price_changed',
      );
      await proposeCareBooking(
        shop.owner,
        sent.requestId,
        { slotIds: slotThu, startDate: startDate(), message: '' },
        deps,
      );
      const proposed = await getBuyerServiceRequest(person, sent.requestId);
      expect(proposed.booking?.assistant).toEqual({ monthlyCredits: 15, monthlyFeeMinor: 8_900 });
      await answerCareBookingProposal(person, sent.requestId, { round: '1' }, true, deps);
      const { subscriptionId } = await acceptCareBooking(shop.owner, sent.requestId, deps);
      const contract = await withSystemContext(db, { reason: 'test: contratto' }, (tx) =>
        tx.customerSubscription.findUniqueOrThrow({
          where: { id: subscriptionId },
          select: {
            assistantEnabled: true,
            assistantMonthlyCredits: true,
            assistantMonthlyFeeMinor: true,
          },
        }),
      );
      expect(contract).toEqual({
        assistantEnabled: true,
        assistantMonthlyCredits: 15,
        assistantMonthlyFeeMinor: 8_900,
      });
      drain();

      // La fioreria non lo offre più: chi lo sceglie lo legge sul campo.
      await updateCareAssistantOffer(shop.owner, { offered: '' });
      const late = await buyer('Hugo Tarde');
      expect(await fieldErrorsOf(book(late, { assistant: 'on' }))).toEqual({
        assistant: 'care_booking_assistant_unavailable',
      });
    } finally {
      setPlantAssistant(undefined);
    }
  });

  it("offerta tolta dopo la prenotazione: «Aceptar» dice perché, la proposta toglie l'assistente", async () => {
    setPlantAssistant(new SimulatedPlantAssistant());
    try {
      await updateCareAssistantOffer(shop.owner, offer('79'));
      const person = await buyer('Ines Asistente');
      const sent = await book(person, { assistant: 'on' });
      await updateCareAssistantOffer(shop.owner, { offered: '' });
      const fresh = await getServiceRequest(shop.owner, sent.requestId);
      expect(fresh.booking).toMatchObject({
        canAccept: false,
        canPropose: true,
        now: { problem: 'care_booking_assistant_unavailable' },
      });
      // Il motivo vero, non «la fascia è piena».
      expect(await conflictOf(acceptCareBooking(shop.owner, sent.requestId, deps))).toBe(
        'care_booking_assistant_unavailable',
      );
      await proposeCareBooking(
        shop.owner,
        sent.requestId,
        { slotIds: slotThu, startDate: startDate(), message: '' },
        deps,
      );
      const proposed = await getBuyerServiceRequest(person, sent.requestId);
      expect(proposed.booking?.assistant).toBeNull();
      const after = await getServiceRequest(shop.owner, sent.requestId);
      expect(after.booking?.assistant).toBeNull();
      drain();
    } finally {
      setPlantAssistant(undefined);
    }
  });
});

describe('il contratto nasce al prezzo visto (revisione di M6)', () => {
  // Una fascia sua, così i posti del giovedì delle altre prove restano.
  let slotLate = '';
  beforeAll(async () => {
    slotLate = (
      await createCareSlot(shop.owner, {
        weekday: '4',
        start: '15:00',
        end: '17:00',
        capacity: '5',
      })
    ).id;
  });

  async function customerOf(requestId: string): Promise<string> {
    const row = await withSystemContext(db, { reason: 'test: cliente della richiesta' }, (tx) =>
      tx.serviceRequest.findUniqueOrThrow({
        where: { id: requestId },
        select: { customerId: true },
      }),
    );
    return row.customerId!;
  }

  async function contractPrice(subscriptionId: string) {
    return withSystemContext(db, { reason: 'test: prezzo del contratto' }, (tx) =>
      tx.customerSubscription.findUniqueOrThrow({
        where: { id: subscriptionId },
        select: { perVisitMinor: true },
      }),
    );
  }

  it("lo stesso indirizzo in rubrica con un'altra posizione: si propone con quella", async () => {
    const who = await buyer('Jazmín Rubrica');
    const sent = await book(who, { slotIds: slotLate });
    expect((await getBuyerServiceRequest(who, sent.requestId)).booking?.price).toMatchObject({
      perVisitMinor: 69000,
      travelSurchargeMinor: 8000,
    });
    drain();
    // La fioreria ha già lo stesso indirizzo nella rubrica del cliente, a 1 km: il contratto userà
    // quello, quindi anche il prezzo di adesso.
    const near = north(1);
    await withSystemContext(db, { reason: 'test: indirizzo in rubrica' }, async (tx) =>
      tx.customerAddress.create({
        data: {
          tenantId: shop.tenant.tenantId,
          customerId: await customerOf(sent.requestId),
          addressLine1: 'Av. Las Américas 120',
          city: 'Aguascalientes',
          region: 'AGU',
          postalCode: '20239',
          countryCode: 'MX',
          latitude: near.latitude,
          longitude: near.longitude,
          coordinatesAt: new Date(),
        },
        select: { id: true },
      }),
    );
    const view = await getServiceRequest(shop.owner, sent.requestId);
    expect(view.booking).toMatchObject({
      canAccept: false,
      now: { priceChanged: true, quote: { travelSurchargeMinor: 0 } },
    });
    expect(await conflictOf(acceptCareBooking(shop.owner, sent.requestId, deps))).toBe(
      'care_booking_price_changed',
    );
    await proposeCareBooking(
      shop.owner,
      sent.requestId,
      { slotIds: slotLate, startDate: startDate(), message: '' },
      deps,
    );
    expect((await getBuyerServiceRequest(who, sent.requestId)).booking?.price).toMatchObject({
      perVisitMinor: 45000 + 16000,
      travelSurchargeMinor: 0,
    });
    await answerCareBookingProposal(who, sent.requestId, { round: '1' }, true, deps);
    const { subscriptionId } = await acceptCareBooking(shop.owner, sent.requestId, deps);
    expect((await contractPrice(subscriptionId)).perVisitMinor).toBe(45000 + 16000);
    drain();
  });

  it("la posizione della richiesta cancellata: il contratto usa la distanza misurata all'invio", async () => {
    const who = await buyer('Kiko Sin Posición');
    const sent = await book(who, { slotIds: slotLate });
    drain();
    // Come fa la pulizia dopo 30 giorni: la posizione si cancella, la distanza della prenotazione resta.
    await withSystemContext(db, { reason: 'test: posizione cancellata' }, (tx) =>
      tx.serviceRequest.update({
        where: { id: sent.requestId },
        data: { latitude: null, longitude: null, coordinatesAt: null },
        select: { id: true },
      }),
    );
    const view = await getServiceRequest(shop.owner, sent.requestId);
    expect(view.booking).toMatchObject({ canAccept: true, now: { priceChanged: false } });
    const { subscriptionId } = await acceptCareBooking(shop.owner, sent.requestId, deps);
    expect((await contractPrice(subscriptionId)).perVisitMinor).toBe(69000);
    drain();
  });
});
