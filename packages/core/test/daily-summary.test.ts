import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { addDays, dayOfWeek, todayInTimeZone, toIsoDate, type CalendarDate } from '@floral/domain';
import {
  MemoryMailer,
  addCarePlant,
  addCatalogItemToOrder,
  addCustomerAddress,
  addCustomerOccasion,
  assignOrder,
  changeOrderStatus,
  confirmCareContract,
  confirmDraftOrder,
  createCareContract,
  createCareSlot,
  createCatalogItem,
  createCustomer,
  createDailySummaryOffToken,
  createDraftOrder,
  describeDailySummaryOff,
  getCareSettings,
  getMyNotificationSettings,
  turnOffDailySummary,
  updateCareSettings,
  updateMyNotificationSettings,
  updatePrimaryLocation,
  type CatalogItemDto,
  type EmailMessage,
  type Mailer,
  type OrderMailDeps,
  type TenantContext,
} from '../src/index';
import { sendTenantDailySummaries } from '../src/jobs/daily-summary';
import { contextFor, createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Il riassunto del giorno per la squadra (ADR-096): ogni mattina un'email per persona e fioreria
 * con gli ordini e le visite di oggi, i numeri di domani e le date speciali dei prossimi 7 giorni.
 * Acceso di default per proprietario e gerente, spento per lo staff; una volta al giorno; niente
 * se il giorno è vuoto; mai dalle demo; tentativi e invii interrotti; lo «spegni» con un clic dal
 * link firmato; «Le mie notifiche» cambia solo la riga di chi è collegato.
 *
 * Il lavoro gira fioreria per fioreria (`sendTenantDailySummaries`): la funzione che sceglie le
 * fiorerie è provata nei test RLS, e qui non si toccano le fiorerie degli altri test.
 */

const db = getDb();
const APP = 'https://gardelia.example.test';
const SECRET = 'segreto-di-prova-per-il-riassunto-0123456789';
const STAMP = Date.now().toString(36);

const mailer = new MemoryMailer();
const deps = (sender: Mailer = mailer): OrderMailDeps => ({
  mailer: sender,
  appUrl: APP,
  secret: SECRET,
  links: {
    order: (slug, id) => `${APP}/app/${slug}/orders/${id}`,
    account: `${APP}/cuenta`,
    search: `${APP}/`,
    ordersDay: (slug) => `${APP}/app/${slug}/orders/day`,
    careAgenda: (slug) => `${APP}/app/${slug}/subscriptions/agenda`,
    notifications: (slug) => `${APP}/app/${slug}/notifications`,
  },
});

class FailingMailer implements Mailer {
  readonly kind = 'memory' as const;
  async send(_message: EmailMessage): Promise<void> {
    throw new Error('smtp giù');
  }
}

/** Il primo invio a ogni indirizzo fallisce (un errore passeggero), il secondo arriva. */
class FlakyMailer implements Mailer {
  readonly kind = 'memory' as const;
  private readonly seen = new Set<string>();
  constructor(private readonly inner: MemoryMailer) {}
  async send(message: EmailMessage): Promise<void> {
    if (!this.seen.has(message.to)) {
      this.seen.add(message.to);
      throw new Error('smtp: 421, riprova');
    }
    await this.inner.send(message);
  }
}

let shop: TestShop;
let rose: CatalogItemDto;
let anaId: string;
let addressId: string;
let deliveryToday: { id: string; number: string };
let pickupToday: { id: string; number: string };
let pickedUpToday: { id: string; number: string };

const today = (ctx: TenantContext): CalendarDate => todayInTimeZone(ctx.timezone);
const iso = (date: CalendarDate) => toIsoDate(date);

function person(name: string, email: string | null) {
  return {
    type: 'PERSON',
    displayName: name,
    legalName: null,
    taxId: null,
    email,
    phone: '+524495550142',
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  };
}

function inDays(ctx: TenantContext, offset: number) {
  const date = addDays(today(ctx), offset);
  return { month: String(date.month), day: String(date.day) };
}

function schedule(overrides: Record<string, unknown>) {
  return {
    fulfillmentMode: 'PICKUP',
    windowStart: '',
    windowEnd: '',
    customerAddressId: '',
    recipientName: '',
    recipientPhone: '',
    deliveryNotes: '',
    cardMessage: '',
    cardSignature: '',
    deliveryFee: '',
    notes: '',
    ...overrides,
  };
}

/** Un ordine del banco confermato, con il suo numero («PED-0012»). */
async function confirmedOrder(
  ctx: TenantContext,
  customerId: string,
  item: CatalogItemDto,
  when: Record<string, unknown>,
): Promise<{ id: string; number: string }> {
  const { id } = await createDraftOrder(ctx, { customerId });
  await addCatalogItemToOrder(ctx, id, { catalogItemId: item.id, quantity: '3' });
  await confirmDraftOrder(ctx, id, schedule(when));
  const row = await withTenantContext(db, ctx, (tx) =>
    tx.order.findFirstOrThrow({ where: { tenantId: ctx.tenantId, id }, select: { number: true } }),
  );
  return { id, number: `PED-${String(row.number).padStart(4, '0')}` };
}

/** Una fioreria LIVE (le demo non mandano email), con i contesti risolti di nuovo. */
async function liveShop(name: string): Promise<TestShop> {
  const created = await createTestShop(name);
  await withSystemContext(db, { reason: 'test: fioreria reale' }, (tx) =>
    tx.tenant.update({ where: { id: created.tenant.tenantId }, data: { mode: 'LIVE' } }),
  );
  return {
    ...created,
    owner: await contextFor(created.tenant.owner.id, created.tenant.slug),
    manager: await contextFor(created.managerUser.id, created.tenant.slug),
    staff: await contextFor(created.staffUser.id, created.tenant.slug),
  };
}

async function summaryRows(tenantId: string) {
  return withSystemContext(db, { reason: 'test: riassunti del giorno' }, (tx) =>
    tx.dailySummaryEmail.findMany({
      where: { tenantId },
      select: {
        id: true,
        membershipId: true,
        status: true,
        attempts: true,
        lastError: true,
        sentAt: true,
      },
    }),
  );
}

async function rowOf(tenantId: string, membershipId: string) {
  const rows = await summaryRows(tenantId);
  return rows.find((row) => row.membershipId === membershipId) ?? null;
}

async function setRow(id: string, data: Record<string, unknown>) {
  await withSystemContext(db, { reason: 'test: stato del riassunto' }, (tx) =>
    tx.dailySummaryEmail.update({ where: { id }, data }),
  );
}

async function auditsFor(ctx: TenantContext, membershipId: string) {
  return withTenantContext(db, ctx, (tx) =>
    tx.auditLog.findMany({
      where: {
        tenantId: ctx.tenantId,
        action: 'member.daily_summary_changed',
        entityId: membershipId,
      },
      orderBy: { createdAt: 'asc' },
      select: { actorUserId: true, metadata: true },
    }),
  );
}

function sentTo(email: string): EmailMessage[] {
  return mailer.sent.filter((message) => message.to === email);
}

/** Il token del link «spegni» nell'intestazione List-Unsubscribe. */
function offToken(message: EmailMessage | undefined): string {
  const header = message?.headers?.['List-Unsubscribe'] ?? '';
  const match = /\/api\/avisos\/([A-Za-z0-9_-]+)>$/.exec(header);
  if (!match?.[1]) throw new Error('link per spegnere il riassunto mancante');
  return match[1];
}

// --- Floral Care: una visita oggi ----------------------------------------------------------

async function setUpCareOffer(ctx: TenantContext): Promise<void> {
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_summary_${ctx.tenantSlug}`,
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
    termsText: '',
  });
}

/** Un contratto settimanale confermato con la prima visita spostata a oggi (come «Cambiar fecha»). */
async function careVisitToday(ctx: TenantContext, customerId: string): Promise<void> {
  const start = addDays(today(ctx), 2);
  const slot = await createCareSlot(ctx, {
    weekday: String(dayOfWeek(start)),
    start: '09:00',
    end: '11:00',
    capacity: '3',
  });
  const place = await addCustomerAddress(ctx, customerId, {
    label: 'Oficina',
    recipientName: '',
    recipientPhone: '',
    addressLine1: 'Av. Universidad 300',
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryNotes: '',
    placeId: `ChIJ_summary_office_${STAMP}`,
    latitude: '21.9',
    longitude: '-102.2916',
  });
  const settings = await getCareSettings(ctx);
  const contract = await createCareContract(ctx, customerId, {
    customerAddressId: place.id,
    frequency: 'WEEKLY',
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
  await addCarePlant(ctx, contract.id, { name: 'Potos', quantity: '2', size: 'MEDIUM' });
  await confirmCareContract(ctx, contract.id);
  await withSystemContext(db, { reason: 'test: visita di oggi' }, async (tx) => {
    const first = await tx.careVisit.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, subscriptionId: contract.id, status: 'SCHEDULED' },
      orderBy: { scheduledDate: 'asc' },
      select: { id: true },
    });
    const day = today(ctx);
    await tx.careVisit.update({
      where: { id: first.id },
      data: { scheduledDate: new Date(Date.UTC(day.year, day.month - 1, day.day)) },
    });
  });
}

beforeAll(async () => {
  shop = await liveShop('Florería Resumen');
  const owner = shop.owner;
  rose = await createCatalogItem(owner, itemInput({ name: 'Rosa roja', priceMinor: 3500 }));
  anaId = (await createCustomer(owner, person('Ana Resumen', null))).id;
  addressId = (
    await addCustomerAddress(owner, anaId, {
      label: 'Casa',
      recipientName: 'Ana Resumen',
      recipientPhone: '449 555 0199',
      addressLine1: 'Av. Madero 120',
      addressLine2: '',
      neighborhood: 'Centro',
      city: 'Aguascalientes',
      region: 'AGU',
      postalCode: '20000',
      deliveryNotes: '',
      isDefault: 'on',
    })
  ).id;
  const day = iso(today(owner));
  deliveryToday = await confirmedOrder(owner, anaId, rose, {
    fulfillmentMode: 'DELIVERY',
    scheduledDate: day,
    windowStart: '10:00',
    windowEnd: '13:00',
    customerAddressId: addressId,
    deliveryFee: '0',
  });
  await assignOrder(owner, deliveryToday.id, shop.manager.membershipId);
  pickupToday = await confirmedOrder(owner, anaId, rose, { scheduledDate: day });
  // Ritirato oggi: non è più da fare.
  pickedUpToday = await confirmedOrder(owner, anaId, rose, { scheduledDate: day });
  for (const status of ['IN_PREPARATION', 'READY', 'PICKED_UP']) {
    await changeOrderStatus(owner, pickedUpToday.id, status);
  }
  await confirmedOrder(owner, anaId, rose, {
    fulfillmentMode: 'DELIVERY',
    scheduledDate: iso(addDays(today(owner), 1)),
    customerAddressId: addressId,
    deliveryFee: '0',
  });
  await addCustomerOccasion(owner, anaId, {
    type: 'BIRTHDAY',
    personName: 'Mamá',
    ...inDays(owner, 3),
  });
  // Fra 20 giorni: fuori dai 7 del riassunto.
  await addCustomerOccasion(owner, anaId, { type: 'ANNIVERSARY', ...inDays(owner, 20) });
  await setUpCareOffer(owner);
  await careVisitToday(owner, anaId);
});

afterAll(async () => {
  await disconnectDb();
});

describe('il riassunto del giorno (ADR-096)', () => {
  it('proprietario e gerente lo ricevono, lo staff no; ognuno con il suo «(tú)»', async () => {
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(shop.tenant.tenantId, deps())).toEqual({
      sent: 2,
      failed: 0,
    });
    const ownerMail = sentTo(shop.tenant.owner.email);
    const managerMail = sentTo(shop.managerUser.email);
    expect(ownerMail).toHaveLength(1);
    expect(managerMail).toHaveLength(1);
    expect(sentTo(shop.staffUser.email)).toHaveLength(0);

    const owner = ownerMail[0];
    expect(owner?.category).toBe('daily_summary');
    expect(owner?.subject).toMatch(/^Resumen del .+ · Florería Resumen$/);
    const text = owner?.text ?? '';
    // Gli ordini di oggi ancora da fare, non quello ritirato.
    expect(text).toContain(`${deliveryToday.number} · 10:00–13:00 · A domicilio · Centro`);
    expect(text).toContain(`${pickupToday.number} · A cualquier hora · Recoger en tienda`);
    expect(text).not.toContain(pickedUpToday.number);
    expect(text).toContain('2 pedidos · 1 a domicilio · 1 para recoger');
    // La visita di oggi, domani e le date speciali dei prossimi 7 giorni.
    expect(text).toContain('09:00–11:00 · Ana Resumen · sin asignar');
    expect(text).toContain('Mañana: 1 a domicilio.');
    expect(text).toContain('En 3 días');
    expect(text).toContain('Cumpleaños (Mamá) · Ana Resumen');
    expect(text).not.toContain('Aniversario');
    // I pulsanti e lo «spegni».
    expect(text).toContain(`Ver el día: ${APP}/app/${shop.tenant.slug}/orders/day`);
    expect(text).toContain(`Ver la agenda: ${APP}/app/${shop.tenant.slug}/subscriptions/agenda`);
    expect(text).toContain(`${APP}/app/${shop.tenant.slug}/notifications`);
    expect(owner?.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(owner?.headers?.['List-Unsubscribe']).toMatch(
      new RegExp(`^<${APP}/api/avisos/[A-Za-z0-9_-]{64}>$`),
    );
    // Mai indirizzi o telefoni.
    expect(text).not.toContain('Madero');
    expect(text).not.toContain('449 555');
    expect(text).not.toContain('+52449');
    expect(owner?.html).not.toContain('Madero');

    // «(tú)» solo sull'ordine assegnato a chi legge.
    const ownerLine = text.split('\n').find((line) => line.includes(deliveryToday.number));
    const managerLine = (managerMail[0]?.text ?? '')
      .split('\n')
      .find((line) => line.includes(deliveryToday.number));
    expect(ownerLine).not.toContain('(tú)');
    expect(managerLine).toContain('(tú)');
    expect(managerMail[0]?.text).toContain('1 asignado a ti');

    const rows = await summaryRows(shop.tenant.tenantId);
    expect(rows.map((row) => row.status).sort()).toEqual(['SENT', 'SENT']);
    expect(rows.every((row) => row.attempts === 1 && row.sentAt !== null)).toBe(true);
  });

  it('una volta al giorno: un secondo giro non manda niente', async () => {
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(shop.tenant.tenantId, deps())).toEqual({
      sent: 0,
      failed: 0,
    });
    expect(mailer.sent).toHaveLength(0);
  });

  it('lo staff lo accende da «Le mie notifiche» e arriva solo a lui', async () => {
    const before = await getMyNotificationSettings(shop.staff);
    expect(before).toEqual({
      dailySummary: {
        on: false,
        byDefault: true,
        roleDefault: false,
        sections: { orders: true, visits: true, occasions: true },
      },
      emailsSent: true,
    });
    await updateMyNotificationSettings(shop.staff, { dailySummary: 'on' });
    // Di nuovo uguale: nessun cambio, nessuna riga nuova nel registro.
    await updateMyNotificationSettings(shop.staff, { dailySummary: 'on' });
    expect(await auditsFor(shop.owner, shop.staff.membershipId)).toEqual([
      { actorUserId: shop.staffUser.id, metadata: { on: true, via: 'settings' } },
    ]);
    expect((await getMyNotificationSettings(shop.staff)).dailySummary).toMatchObject({
      on: true,
      byDefault: false,
    });
    // Solo la sua riga: il gerente resta com'era.
    expect((await getMyNotificationSettings(shop.manager)).dailySummary).toMatchObject({
      on: true,
      byDefault: true,
    });

    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(shop.tenant.tenantId, deps())).toEqual({
      sent: 1,
      failed: 0,
    });
    expect(mailer.sent.map((message) => message.to)).toEqual([shop.staffUser.email]);
  });

  it('il link dell’email lo spegne con un clic, una volta sola; un link falso non vale', async () => {
    mailer.sent.length = 0;
    // Il link dell'email del proprietario di prima (lo rifà con la stessa firma).
    const token = createDailySummaryOffToken(SECRET, {
      tenantId: shop.tenant.tenantId,
      membershipId: shop.owner.membershipId,
    });
    expect(await describeDailySummaryOff(SECRET, token)).toEqual({
      shopName: 'Florería Resumen',
      tenantSlug: shop.tenant.slug,
      locale: 'es-MX',
      on: true,
    });
    expect(await turnOffDailySummary(SECRET, token, { requestId: 'req-1' })).toMatchObject({
      on: false,
    });
    expect(await turnOffDailySummary(SECRET, token)).toMatchObject({ on: false });
    expect(await auditsFor(shop.owner, shop.owner.membershipId)).toEqual([
      { actorUserId: shop.tenant.owner.id, metadata: { on: false, via: 'email_link' } },
    ]);
    expect((await getMyNotificationSettings(shop.owner)).dailySummary).toMatchObject({
      on: false,
      byDefault: false,
    });

    // Un carattere cambiato, un'altra chiave o un'appartenenza di un'altra fioreria: niente.
    const forged = `${token.slice(0, 10)}${token[10] === 'A' ? 'B' : 'A'}${token.slice(11)}`;
    expect(await describeDailySummaryOff(SECRET, forged)).toBeNull();
    expect(await turnOffDailySummary(`${SECRET}-altro`, token)).toBeNull();
    const other = await liveShop('Florería Resumen Ajena');
    const crossed = createDailySummaryOffToken(SECRET, {
      tenantId: shop.tenant.tenantId,
      membershipId: other.owner.membershipId,
    });
    expect(await turnOffDailySummary(SECRET, crossed)).toBeNull();
    expect((await getMyNotificationSettings(other.owner)).dailySummary.on).toBe(true);
  });

  it('un errore passeggero del server di posta: il secondo tentativo parte subito, nello stesso giro', async () => {
    const flaky = await liveShop('Florería Resumen Intermitente');
    const customer = (await createCustomer(flaky.owner, person('Iris Intermitente', null))).id;
    const item = await createCatalogItem(flaky.owner, itemInput({ name: 'Alstroemeria' }));
    await confirmedOrder(flaky.owner, customer, item, { scheduledDate: iso(today(flaky.owner)) });
    const tenantId = flaky.tenant.tenantId;
    mailer.sent.length = 0;
    // Su Vercel il lavoro gira una volta al giorno: senza questo, il riassunto saltava il giorno.
    expect(await sendTenantDailySummaries(tenantId, deps(new FlakyMailer(mailer)))).toEqual({
      sent: 2,
      failed: 0,
    });
    expect(mailer.sent.map((message) => message.to).sort()).toEqual(
      [flaky.tenant.owner.email, flaky.managerUser.email].sort(),
    );
    const rows = await summaryRows(tenantId);
    expect(rows.map((row) => [row.status, row.attempts])).toEqual([
      ['SENT', 2],
      ['SENT', 2],
    ]);
  });

  it('un invio fallito si riprova fino a 3 volte; uno fermo da un’ora si chiude senza rimandarlo', async () => {
    const second = await liveShop('Florería Resumen Dos');
    const customer = (await createCustomer(second.owner, person('Beto Dos', null))).id;
    const item = await createCatalogItem(second.owner, itemInput({ name: 'Girasol' }));
    await confirmedOrder(second.owner, customer, item, { scheduledDate: iso(today(second.owner)) });
    const tenantId = second.tenant.tenantId;

    // Il server di posta non risponde: due tentativi nello stesso giro, poi FAILED.
    expect(await sendTenantDailySummaries(tenantId, deps(new FailingMailer()))).toEqual({
      sent: 0,
      failed: 2,
    });
    let owner = await rowOf(tenantId, second.owner.membershipId);
    expect(owner).toMatchObject({ status: 'FAILED', attempts: 2, lastError: 'send_failed' });

    // Il terzo tentativo (un giro dopo, lo stesso giorno) riesce.
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(tenantId, deps())).toEqual({ sent: 2, failed: 0 });
    owner = await rowOf(tenantId, second.owner.membershipId);
    expect(owner).toMatchObject({ status: 'SENT', attempts: 3, lastError: null });

    // Fallito 3 volte: basta.
    const manager = await rowOf(tenantId, second.manager.membershipId);
    if (!manager) throw new Error('riga del gerente mancante');
    await setRow(manager.id, { status: 'FAILED', attempts: 3, sentAt: null });
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(tenantId, deps())).toEqual({ sent: 0, failed: 0 });

    // In invio da due ore (il processo si è fermato a metà): si chiude, non si rimanda.
    await setRow(manager.id, { status: 'SENDING', attempts: 1, lastError: null });
    await withSystemContext(
      db,
      { reason: 'test: riassunto fermo' },
      (tx) =>
        tx.$executeRaw`UPDATE "DailySummaryEmail"
        SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '2 hours'
        WHERE id = ${manager.id}::uuid`,
    );
    expect(await sendTenantDailySummaries(tenantId, deps())).toEqual({ sent: 0, failed: 0 });
    expect(await rowOf(tenantId, second.manager.membershipId)).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      lastError: 'interrupted',
    });
    expect(mailer.sent).toHaveLength(0);
  });

  it('giorno vuoto: nessuna email, la riga resta SKIPPED e la fioreria esce dal giro', async () => {
    const empty = await liveShop('Florería Resumen Vacía');
    const tenantId = empty.tenant.tenantId;
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(tenantId, deps())).toEqual({ sent: 0, failed: 0 });
    expect(mailer.sent).toHaveLength(0);
    const rows = await summaryRows(tenantId);
    expect(rows.map((row) => row.status).sort()).toEqual(['SKIPPED', 'SKIPPED']);
    const due = await db.$queryRaw<{ tenant_id: string }[]>`
      SELECT tenant_id FROM app_daily_summaries_due(1000000)`;
    expect(due.map((row) => row.tenant_id)).not.toContain(tenantId);

    // Un tentativo fallito prima, e ora il giorno è vuoto: SKIPPED, non si riprova.
    const owner = rows.find((row) => row.membershipId === empty.owner.membershipId);
    if (!owner) throw new Error('riga del proprietario mancante');
    await setRow(owner.id, { status: 'FAILED', attempts: 1, lastError: 'send_failed' });
    await sendTenantDailySummaries(tenantId, deps());
    expect(await rowOf(tenantId, empty.owner.membershipId)).toMatchObject({
      status: 'SKIPPED',
      lastError: null,
    });
  });

  it('una giornata grande: i conti su tutti gli ordini, la data vicina anche fra migliaia', async () => {
    const big = await liveShop('Florería Resumen Grande');
    const tenantId = big.tenant.tenantId;
    const elena = (await createCustomer(big.owner, person('Elena Grande', null))).id;
    const day = today(big.owner);
    const far = addDays(day, 40);
    await withSystemContext(db, { reason: 'test: giornata grande' }, async (tx) => {
      await tx.order.createMany({
        data: Array.from({ length: 501 }, (_, index) => ({
          tenantId,
          number: 9000 + index,
          customerId: elena,
          currency: 'MXN',
          fulfillmentMode: 'PICKUP' as const,
          status: 'CONFIRMED' as const,
          scheduledDate: new Date(Date.UTC(day.year, day.month - 1, day.day)),
          subtotalMinor: 100,
          totalMinor: 100,
        })),
      });
      // Migliaia di date lontane (un import da CSV), scritte prima di quella vicina.
      await tx.customerOccasion.createMany({
        data: Array.from({ length: 5000 }, () => ({
          tenantId,
          customerId: elena,
          type: 'BIRTHDAY' as const,
          month: far.month,
          day: far.day,
        })),
      });
    });
    const fede = (await createCustomer(big.owner, person('Fede Cercano', null))).id;
    await addCustomerOccasion(big.owner, fede, { type: 'ANNIVERSARY', ...inDays(big.owner, 2) });

    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(tenantId, deps())).toEqual({ sent: 2, failed: 0 });
    const text = sentTo(big.tenant.owner.email)[0]?.text ?? '';
    expect(text).toContain('501 pedidos · 501 para recoger');
    expect(text).toContain('y 476 más');
    expect(text).toContain('En 2 días');
    expect(text).toContain('Aniversario · Fede Cercano');
    expect(text).not.toContain('Cumpleaños · Elena Grande');
  });

  it('una persona in due fiorerie riceve un riassunto per ciascuna', async () => {
    const third = await liveShop('Florería Resumen Tres');
    const customer = (await createCustomer(third.owner, person('Carla Tres', null))).id;
    const item = await createCatalogItem(third.owner, itemInput({ name: 'Lirio' }));
    await confirmedOrder(third.owner, customer, item, { scheduledDate: iso(today(third.owner)) });
    // Il gerente della prima fioreria è anche gerente della terza.
    await withSystemContext(db, { reason: 'test: persona in due fiorerie' }, (tx) =>
      tx.membership.create({
        data: { tenantId: third.tenant.tenantId, userId: shop.managerUser.id, role: 'MANAGER' },
      }),
    );
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(third.tenant.tenantId, deps())).toEqual({
      sent: 3,
      failed: 0,
    });
    const mine = sentTo(shop.managerUser.email);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.subject).toMatch(/· Florería Resumen Tres$/);
    // Il link «spegni» di quella email vale per la terza fioreria, non per la prima.
    const info = await describeDailySummaryOff(SECRET, offToken(mine[0]));
    expect(info).toMatchObject({ shopName: 'Florería Resumen Tres', on: true });
  });

  it('le demo non lo mandano mai', async () => {
    const demo = await createTestShop('Florería Resumen Demo');
    const customer = (await createCustomer(demo.owner, person('Dora Demo', null))).id;
    const item = await createCatalogItem(demo.owner, itemInput({ name: 'Clavel' }));
    await confirmedOrder(demo.owner, customer, item, { scheduledDate: iso(today(demo.owner)) });
    mailer.sent.length = 0;
    expect(await sendTenantDailySummaries(demo.tenant.tenantId, deps())).toEqual({
      sent: 0,
      failed: 0,
    });
    expect(await summaryRows(demo.tenant.tenantId)).toEqual([]);
    expect((await getMyNotificationSettings(demo.owner)).emailsSent).toBe(false);
  });
});
