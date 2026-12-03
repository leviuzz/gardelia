import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { addTestMember, createTestTenant, type TestUser } from '@floral/db/testing';
import { AUDIT_ACTIONS } from '@floral/domain';
import {
  changePlatformShopPlan,
  getPlatformShop,
  grantPlatformShopCredits,
  listPlatformShops,
  reactivatePlatformShop,
  suspendPlatformShop,
  type PlatformContext,
  type PlatformShopMailDeps,
} from '../src/admin';
import {
  MemoryMailer,
  NotFoundError,
  ValidationError,
  createCatalogItem,
  getPublicStore,
  resolveTenantContext,
  searchPublicStores,
} from '../src/index';
import { createTestShop, itemInput } from '../src/testing';
import { addCustomer, openOnlineShop } from './support/online-shop';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * Pannello della piattaforma (ADR-099), le fiorerie: l'elenco con ricerca, filtri e pagine; la
 * scheda letta nel contesto di quella fioreria (mai righe di un'altra) e registrata una volta ogni 10
 * minuti; piano e crediti con `via: 'platform-panel'`; la sospensione (la squadra non entra, nessun
 * evento per chi ne fa parte, vetrina e ricerca la nascondono, email ai titolari senza il motivo) e la
 * riattivazione (torna tutto com'era).
 */

const db = getDb();
const STAMP = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const MINUTE = 60_000;
let admin: TestUser;
let ctx: PlatformContext;

beforeAll(async () => {
  admin = await createPanelAdmin('Admin Florerías');
  ctx = await panelContext(admin, { requestId: 'r-shops', ip: '203.0.113.7' });
});

afterAll(async () => {
  await disconnectDb();
});

describe('l’elenco delle fiorerie', () => {
  it('ricerca per nome o indirizzo, filtri per stato e modo, 25 per pagina, dalla più nuova', async () => {
    const created = [];
    for (let i = 0; i < 26; i += 1) {
      created.push(await createTestTenant(db, { displayName: `Lista ${STAMP} ${i}` }));
    }
    const [live, suspended] = [created[3]!, created[4]!];
    await withSystemContext(db, { reason: 'test: modo e stato' }, async (tx) => {
      await tx.tenant.update({ where: { id: live.tenantId }, data: { mode: 'LIVE' } });
      await tx.tenant.update({ where: { id: suspended.tenantId }, data: { status: 'SUSPENDED' } });
    });

    const first = await listPlatformShops(ctx, { q: STAMP, status: null, mode: null, page: 1 });
    expect(first).toMatchObject({ total: 26, page: 1, pageCount: 2 });
    expect(first.items).toHaveLength(25);
    expect(first.items[0]?.slug).toBe(created[25]!.slug);
    const second = await listPlatformShops(ctx, { q: STAMP, status: null, mode: null, page: 2 });
    expect(second.items.map((item) => item.slug)).toEqual([created[0]!.slug]);
    expect(second.items[0]).toMatchObject({
      name: `Lista ${STAMP} 0`,
      status: 'ACTIVE',
      mode: 'DEMO',
      plan: null,
      members: 1,
      storePublished: false,
      deletionPending: false,
    });

    // Il nome senza badare alle maiuscole; l'indirizzo (slug) anche in parte.
    expect(
      (
        await listPlatformShops(ctx, {
          q: `LISTA ${STAMP.toUpperCase()}`,
          status: null,
          mode: null,
          page: 1,
        })
      ).total,
    ).toBe(26);
    const bySlug = await listPlatformShops(ctx, {
      q: created[7]!.slug.toUpperCase(),
      status: null,
      mode: null,
      page: 1,
    });
    expect(bySlug.items.map((item) => item.slug)).toEqual([created[7]!.slug]);

    const onlySuspended = await listPlatformShops(ctx, {
      q: STAMP,
      status: 'SUSPENDED',
      mode: null,
      page: 1,
    });
    expect(onlySuspended.items.map((item) => item.slug)).toEqual([suspended.slug]);
    const onlyLive = await listPlatformShops(ctx, {
      q: STAMP,
      status: null,
      mode: 'LIVE',
      page: 1,
    });
    expect(onlyLive.items.map((item) => item.slug)).toEqual([live.slug]);
    // Una pagina oltre l'ultima: vuota, con i conti giusti.
    expect(
      await listPlatformShops(ctx, { q: STAMP, status: null, mode: null, page: 9 }),
    ).toMatchObject({
      items: [],
      total: 26,
      pageCount: 2,
    });

    // Il piano registrato compare nell'elenco.
    await changePlatformShopPlan(ctx, created[1]!.tenantId, {
      planCode: 'PROFESSIONAL',
      status: 'PILOT',
    });
    const withPlan = await listPlatformShops(ctx, {
      q: created[1]!.slug,
      status: null,
      mode: null,
      page: 1,
    });
    expect(withPlan.items[0]?.plan).toEqual({ code: 'PROFESSIONAL', status: 'PILOT', until: null });
  });
});

describe('la scheda di una fioreria', () => {
  it('numeri, piano, crediti, squadra e storia: solo le righe di quella fioreria', async () => {
    const a = await createTestShop(`Florería Ficha A ${STAMP}`);
    const b = await createTestShop(`Florería Ficha B ${STAMP}`);
    await addCustomer(a.owner, 'Cliente de A uno');
    await addCustomer(a.owner, 'Cliente de A dos');
    await createCatalogItem(a.owner, itemInput({ name: 'Rosa de A' }));
    await addCustomer(b.owner, 'Cliente secreto de B');
    await createCatalogItem(b.owner, itemInput({ name: 'Rosa de B' }));
    await createCatalogItem(b.owner, itemInput({ name: 'Tulipán de B' }));
    await changePlatformShopPlan(ctx, a.tenant.tenantId, {
      planCode: 'PROFESSIONAL',
      status: 'PILOT',
      until: '',
      note: 'Piloto Aguascalientes',
    });
    await grantPlatformShopCredits(ctx, a.tenant.tenantId, {
      feature: 'BOUQUET_PREVIEW',
      units: '7',
      note: 'Paquete 7',
    });
    // I crediti dell'assistente delle piante non ci sono più (ADR-104).
    await expect(
      grantPlatformShopCredits(ctx, a.tenant.tenantId, {
        feature: 'PLANT_ASSISTANT',
        units: '4',
        note: '',
      }),
    ).rejects.toMatchObject({ fieldErrors: { feature: 'invalid_option' } });
    await grantPlatformShopCredits(ctx, b.tenant.tenantId, {
      feature: 'BOUQUET_PREVIEW',
      units: '9',
      note: 'Paquete de B',
    });

    const shop = await getPlatformShop(ctx, a.tenant.tenantId);
    expect(shop).toMatchObject({
      id: a.tenant.tenantId,
      slug: a.tenant.slug,
      status: 'ACTIVE',
      mode: 'DEMO',
      deleteAfter: null,
      plan: {
        planCode: 'PROFESSIONAL',
        subscription: { planCode: 'PROFESSIONAL', status: 'PILOT' },
      },
      imageCredits: { includedLimit: 15, includedUsed: 0, extraGranted: 7, extraRemaining: 7 },
      counts: {
        ordersLast30Days: 0,
        onlineOrdersLast30Days: 0,
        customers: 2,
        catalogItems: 1,
        careContracts: 0,
        deliverySubscriptions: 0,
      },
      store: null,
    });
    expect(shop.team.map((member) => [member.email, member.role, member.status])).toEqual([
      [a.tenant.owner.email, 'OWNER', 'ACTIVE'],
      [a.managerUser.email, 'MANAGER', 'ACTIVE'],
      [a.staffUser.email, 'STAFF', 'ACTIVE'],
    ]);
    expect(shop.team[0]).toMatchObject({ twoFactorEnabled: false, emailVerified: true });
    expect(shop.history.map((row) => row.action)).toEqual([
      AUDIT_ACTIONS.aiCreditsGranted,
      AUDIT_ACTIONS.subscriptionAssigned,
    ]);
    for (const row of shop.history) {
      expect(row).toMatchObject({
        actor: { userId: admin.id, email: admin.email },
        shop: { id: a.tenant.tenantId, slug: a.tenant.slug },
        via: 'platform-panel',
      });
    }
    expect(shop.history[1]?.metadata).toMatchObject({
      planCode: 'PROFESSIONAL',
      note: 'Piloto Aguascalientes',
    });

    // Isolamento: niente della fioreria B.
    const all = JSON.stringify(shop);
    expect(all).not.toContain(b.tenant.tenantId);
    expect(all).not.toContain(b.tenant.owner.email);
    expect(all).not.toContain(b.staffUser.email);
    expect(all).not.toContain('Paquete de B');
    expect(all).not.toContain('Cliente secreto de B');
  });

  it('aprirla va nel registro una volta ogni 10 minuti (solo id)', async () => {
    const target = await createTestShop(`Florería Vista ${STAMP}`);
    const tenantId = target.tenant.tenantId;
    await getPlatformShop(ctx, tenantId);
    await getPlatformShop(ctx, tenantId);
    const viewed = () =>
      auditRows({ tenantId: null, entityId: tenantId, action: AUDIT_ACTIONS.platformTenantViewed });
    const once = await viewed();
    expect(once).toHaveLength(1);
    expect(once[0]).toMatchObject({
      actorUserId: admin.id,
      entityType: 'Tenant',
      requestId: 'r-shops',
      ipAddress: '203.0.113.7',
      metadata: { via: 'platform-panel' },
    });
    // La fioreria non vede che la piattaforma ha aperto la sua scheda (PROPOSTO 8).
    expect(await auditRows({ tenantId, action: AUDIT_ACTIONS.platformTenantViewed })).toEqual([]);
    await getPlatformShop(ctx, tenantId, new Date(Date.now() + 11 * MINUTE));
    expect(await viewed()).toHaveLength(2);
    // Un altro amministratore ha il suo conto.
    const other = await panelContext(await createPanelAdmin('Admin Vista'));
    await getPlatformShop(other, tenantId);
    expect(await viewed()).toHaveLength(3);
  });

  it('un id sconosciuto è un 404, senza traccia', async () => {
    const missing = crypto.randomUUID();
    await expect(getPlatformShop(ctx, missing)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getPlatformShop(ctx, 'no-es-un-id')).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      changePlatformShopPlan(ctx, missing, { planCode: 'PROFESSIONAL', status: 'PILOT' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      grantPlatformShopCredits(ctx, missing, { feature: 'BOUQUET_PREVIEW', units: '1' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await auditRows({ entityId: missing })).toEqual([]);
  });
});

describe('piano e crediti dal pannello', () => {
  it('registro nella fioreria con `via`, richiesta e IP; i moduli si validano', async () => {
    const target = await createTestShop(`Florería Plan ${STAMP}`);
    const tenantId = target.tenant.tenantId;
    await expect(
      changePlatformShopPlan(ctx, tenantId, { planCode: 'GOLD', status: 'PILOT' }),
    ).rejects.toMatchObject({ fieldErrors: { planCode: 'invalid_option' } });
    await expect(
      changePlatformShopPlan(ctx, tenantId, {
        planCode: 'PROFESSIONAL',
        status: 'PILOT',
        until: '2020-01-01',
      }),
    ).rejects.toMatchObject({ fieldErrors: { until: 'out_of_range' } });
    await expect(
      grantPlatformShopCredits(ctx, tenantId, { feature: 'BOUQUET_PREVIEW', units: '0' }),
    ).rejects.toBeInstanceOf(ValidationError);

    const result = await changePlatformShopPlan(ctx, tenantId, {
      planCode: 'PROFESSIONAL',
      status: 'ACTIVE',
      until: '2099-03-31',
      note: 'Pagado en transferencia',
    });
    expect(result).toMatchObject({ planCode: 'PROFESSIONAL', status: 'ACTIVE', previous: null });
    // «Fino al» finisce alle 23:59:59 di Città del Messico.
    expect(result.currentPeriodEnd?.toISOString()).toBe('2099-04-01T05:59:59.999Z');
    const credits = await grantPlatformShopCredits(ctx, tenantId, {
      feature: 'BOUQUET_PREVIEW',
      units: '12',
      note: '',
    });
    expect(credits).toMatchObject({ units: 12, feature: 'BOUQUET_PREVIEW', totalGranted: 12 });

    const rows = await auditRows({ tenantId, actorUserId: admin.id });
    expect(rows.map((row) => row.action)).toEqual([
      AUDIT_ACTIONS.subscriptionAssigned,
      AUDIT_ACTIONS.aiCreditsGranted,
    ]);
    expect(rows[0]).toMatchObject({
      entityType: 'TenantSubscription',
      requestId: 'r-shops',
      ipAddress: '203.0.113.7',
      metadata: {
        via: 'platform-panel',
        planCode: 'PROFESSIONAL',
        status: 'ACTIVE',
        note: 'Pagado en transferencia',
        previousPlanCode: null,
      },
    });
    expect(rows[1]?.metadata).toMatchObject({ via: 'platform-panel', units: 12, note: null });
  });
});

describe('sospendere e riattivare una fioreria', () => {
  it('la squadra non entra, vetrina e ricerca la nascondono; riattivata torna com’era', async () => {
    const shop = await createTestShop(`Florería Suspendible ${STAMP}`);
    const tenantId = shop.tenant.tenantId;
    await openOnlineShop(shop, `Florería Suspendible ${STAMP}`);
    // Due titolari che ricevono l'email, uno senza l'email confermata che no.
    const coOwner = await addTestMember(db, tenantId, 'OWNER');
    const unverified = await addTestMember(db, tenantId, 'OWNER');
    await db.user.update({ where: { id: unverified.id }, data: { emailVerified: false } });
    const outsider = (await createTestShop('Florería Curiosa')).tenant.owner;

    const inSearch = async () =>
      (await searchPublicStores({ city: 'Aguascalientes' })).sameCity.some(
        (store) => store.slug === shop.tenant.slug,
      );
    expect(await getPublicStore(shop.tenant.slug)).not.toBeNull();
    expect(await inSearch()).toBe(true);

    const mailer = new MemoryMailer();
    const mail: PlatformShopMailDeps = {
      mailer,
      appUrl: 'http://localhost:3000/app',
      contactUrl: 'https://wa.me/524490000000',
    };
    await expect(suspendPlatformShop(ctx, tenantId, { note: '  ' }, mail)).rejects.toMatchObject({
      fieldErrors: { note: 'required' },
    });
    const suspended = await suspendPlatformShop(
      ctx,
      tenantId,
      { note: 'Venta de productos prohibidos' },
      mail,
    );
    expect(suspended).toMatchObject({ tenantId, status: 'SUSPENDED' });

    // La squadra non entra; per chi ne fa parte nessun evento di sicurezza, per un estraneo sì.
    for (const userId of [shop.tenant.owner.id, shop.staffUser.id]) {
      expect(await resolveTenantContext({ userId, slug: shop.tenant.slug })).toBeNull();
    }
    expect(await resolveTenantContext({ userId: outsider.id, slug: shop.tenant.slug })).toBeNull();
    const denied = await auditRows({
      tenantId: null,
      entityId: tenantId,
      action: AUDIT_ACTIONS.securityTenantAccessDenied,
    });
    expect(denied.map((row) => row.actorUserId)).toEqual([outsider.id]);

    // Vetrina e ricerca non la mostrano; i flag del negozio restano com'erano.
    expect(await getPublicStore(shop.tenant.slug)).toBeNull();
    expect(await inSearch()).toBe(false);
    const store = await withSystemContext(db, { reason: 'test: negozio' }, (tx) =>
      tx.onlineStore.findUniqueOrThrow({ where: { tenantId } }),
    );
    expect(store).toMatchObject({ isPublished: true, ordersEnabled: true });

    // Le email ai titolari attivi e confermati, senza il motivo, con il contatto.
    expect(mailer.sent.map((message) => message.to).sort()).toEqual(
      [shop.tenant.owner.email, coOwner.email].sort(),
    );
    for (const message of mailer.sent) {
      expect(message.category).toBe('tenant_suspended');
      expect(message.subject).toContain(`Florería Suspendible ${STAMP}`);
      expect(`${message.text}${message.html}`).not.toContain('prohibidos');
      expect(message.text).toContain('https://wa.me/524490000000');
    }

    // Nel registro della fioreria, con il motivo.
    const suspendedRows = await auditRows({ tenantId, action: AUDIT_ACTIONS.tenantSuspended });
    expect(suspendedRows).toHaveLength(1);
    expect(suspendedRows[0]).toMatchObject({
      actorUserId: admin.id,
      entityType: 'Tenant',
      entityId: tenantId,
      metadata: { via: 'platform-panel', note: 'Venta de productos prohibidos' },
    });
    await expect(
      suspendPlatformShop(ctx, tenantId, { note: 'Otra vez' }, mail),
    ).rejects.toMatchObject({ reason: 'tenant_not_active' });

    // La scheda si legge anche sospesa.
    expect((await getPlatformShop(ctx, tenantId)).status).toBe('SUSPENDED');

    mailer.sent.length = 0;
    const reactivated = await reactivatePlatformShop(ctx, tenantId, { note: 'Aclarado' }, mail);
    expect(reactivated.status).toBe('ACTIVE');
    expect(
      await resolveTenantContext({ userId: shop.tenant.owner.id, slug: shop.tenant.slug }),
    ).not.toBeNull();
    expect(await getPublicStore(shop.tenant.slug)).not.toBeNull();
    expect(await inSearch()).toBe(true);
    expect(mailer.sent).toHaveLength(2);
    expect(mailer.sent[0]).toMatchObject({ category: 'tenant_reactivated' });
    expect(mailer.sent[0]?.text).toContain('http://localhost:3000/app');
    expect(mailer.sent[0]?.text).not.toContain('Aclarado');
    expect(
      (await auditRows({ tenantId, action: AUDIT_ACTIONS.tenantReactivated }))[0]?.metadata,
    ).toMatchObject({ via: 'platform-panel', note: 'Aclarado' });
    await expect(reactivatePlatformShop(ctx, tenantId, {}, mail)).rejects.toMatchObject({
      reason: 'tenant_not_suspended',
    });
  });

  it('senza il contatto l’email non ha il pulsante; una fioreria in eliminazione non si sospende', async () => {
    const shop = await createTestShop(`Florería Sin Contacto ${STAMP}`);
    const mailer = new MemoryMailer();
    await suspendPlatformShop(
      ctx,
      shop.tenant.tenantId,
      { note: 'Prueba' },
      { mailer, appUrl: 'http://localhost:3000/app', contactUrl: null },
    );
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.html).not.toContain('<a href');
    expect(mailer.sent[0]?.text).toContain('soporte@gardelia.co');

    const archived = await createTestShop(`Florería Eliminándose ${STAMP}`);
    await withSystemContext(db, { reason: 'test: eliminazione in corso' }, (tx) =>
      tx.tenant.update({
        where: { id: archived.tenant.tenantId },
        data: {
          status: 'ARCHIVED',
          deletionRequestedAt: new Date(),
          deletionRequestedById: archived.tenant.owner.id,
          deleteAfter: new Date(Date.now() + 86_400_000),
        },
      }),
    );
    await expect(
      suspendPlatformShop(ctx, archived.tenant.tenantId, { note: 'Prueba' }, null),
    ).rejects.toMatchObject({ reason: 'tenant_not_active' });
    await expect(
      reactivatePlatformShop(ctx, archived.tenant.tenantId, {}, null),
    ).rejects.toMatchObject({ reason: 'tenant_not_suspended' });
  });
});
