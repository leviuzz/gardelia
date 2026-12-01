import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import {
  ForbiddenError,
  NotFoundError,
  PlanRequiredError,
  ValidationError,
  getEntitlements,
  getPlanCatalog,
  getTenantPlan,
  requireEntitlement,
} from '../src/index';
import { assignTenantPlan } from '../src/platform';
import { createTestShop, type TestShop } from '../src/testing';

const db = getDb();
let admin: TestUser;

async function createPlatformAdmin(): Promise<TestUser> {
  const user = await createTestUser(db, { name: 'Equipo de plataforma' });
  await withSystemContext(db, { reason: 'test: promuove admin di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: user.id }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
  return user;
}

function assign(shop: TestShop, overrides: Record<string, unknown> = {}) {
  return assignTenantPlan({
    operatorEmail: admin.email,
    tenantSlug: shop.tenant.slug,
    planCode: 'PROFESSIONAL',
    status: 'PILOT',
    ...overrides,
  });
}

beforeAll(async () => {
  admin = await createPlatformAdmin();
});

afterAll(async () => {
  await disconnectDb();
});

describe('piano predefinito', () => {
  it('fase di prova (D-29): senza abbonamento è Esencial ma ha tutte le funzioni, nessuna immagine', async () => {
    const shop = await createTestShop();
    const plan = await getTenantPlan(shop.owner);
    expect(plan).toMatchObject({
      planCode: 'ESSENTIAL',
      subscription: null,
      allFeaturesIncluded: true,
      seatLimit: null,
      entitlements: {
        bouquetBuilder: true,
        inventory: true,
        floralCare: true,
        storefrontDesigner: true,
        aiPreviewsPerMonth: 0,
      },
      planEntitlements: { inventory: false, floralCare: false, includedUsers: 2 },
    });
    await expect(requireEntitlement(shop.owner, 'bouquetBuilder')).resolves.toBeUndefined();
    await expect(requireEntitlement(shop.owner, 'inventory')).resolves.toBeUndefined();
  });

  it('il piano è visibile a proprietario e manager, non allo staff', async () => {
    const shop = await createTestShop();
    await expect(getTenantPlan(shop.manager)).resolves.toMatchObject({ planCode: 'ESSENTIAL' });
    await expect(getTenantPlan(shop.staff)).rejects.toBeInstanceOf(ForbiddenError);
    // Gli entitlements servono a tutti i ruoli per mostrare cosa è disponibile.
    await expect(getEntitlements(shop.staff)).resolves.toMatchObject({
      bouquetBuilder: true,
      inventory: true,
    });
  });
});

describe('assegnazione dalla piattaforma (pilota)', () => {
  it('solo un SUPER_ADMIN può assegnare un piano', async () => {
    const shop = await createTestShop();
    const outsider = await createTestUser(db);
    await expect(
      assignTenantPlan({
        operatorEmail: outsider.email,
        tenantSlug: shop.tenant.slug,
        planCode: 'PROFESSIONAL',
        status: 'PILOT',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Nemmeno il proprietario della fioreria.
    await expect(
      assignTenantPlan({
        operatorEmail: shop.tenant.owner.email,
        tenantSlug: shop.tenant.slug,
        planCode: 'PROFESSIONAL',
        status: 'ACTIVE',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await getTenantPlan(shop.owner)).planCode).toBe('ESSENTIAL');
  });

  it('Profesional in pilota dà le immagini incluse, con audit nel tenant e senza effetti sugli altri', async () => {
    const shop = await createTestShop();
    const other = await createTestShop();
    const result = await assign(shop, { note: 'Piloto Aguascalientes' });
    expect(result).toMatchObject({ planCode: 'PROFESSIONAL', status: 'PILOT', previous: null });

    const plan = await getTenantPlan(shop.owner);
    expect(plan).toMatchObject({
      planCode: 'PROFESSIONAL',
      allFeaturesIncluded: true,
      seatLimit: null,
      entitlements: { aiPreviewsPerMonth: 15, storefrontDesigner: true },
      subscription: {
        planCode: 'PROFESSIONAL',
        status: 'PILOT',
        source: 'MANUAL',
        extraUsers: 0,
        grantsAccess: true,
      },
    });
    await expect(requireEntitlement(shop.manager, 'bouquetBuilder')).resolves.toBeUndefined();

    const audit = await withTenantContext(db, shop.owner, (tx) =>
      tx.auditLog.findFirst({
        where: { tenantId: shop.owner.tenantId, action: 'subscription.assigned' },
      }),
    );
    expect(audit).toMatchObject({ actorUserId: admin.id, entityType: 'TenantSubscription' });
    expect(audit?.metadata).toMatchObject({
      planCode: 'PROFESSIONAL',
      status: 'PILOT',
      via: 'platform-cli',
    });

    // L'altra fioreria resta senza immagini incluse (le funzioni le ha tutte: fase di prova).
    expect(await getTenantPlan(other.owner)).toMatchObject({
      planCode: 'ESSENTIAL',
      entitlements: { aiPreviewsPerMonth: 0 },
    });
  });

  it('cancellazione o periodo scaduto riportano al piano predefinito', async () => {
    const shop = await createTestShop();
    await assign(shop);
    const cancelled = await assign(shop, { status: 'CANCELLED' });
    expect(cancelled.previous).toEqual({ planCode: 'PROFESSIONAL', status: 'PILOT' });
    expect(await getTenantPlan(shop.owner)).toMatchObject({
      planCode: 'ESSENTIAL',
      subscription: { planCode: 'PROFESSIONAL', status: 'CANCELLED', grantsAccess: false },
    });

    // Assegnazione fatta "nel passato" con periodo ormai terminato.
    await assignTenantPlan(
      {
        operatorEmail: admin.email,
        tenantSlug: shop.tenant.slug,
        planCode: 'PROFESSIONAL',
        status: 'ACTIVE',
        currentPeriodEnd: new Date('2020-02-01T00:00:00Z'),
      },
      new Date('2020-01-01T00:00:00Z'),
    );
    const expired = await getTenantPlan(shop.owner);
    expect(expired.planCode).toBe('ESSENTIAL');
    expect(expired.subscription).toMatchObject({ status: 'ACTIVE', grantsAccess: false });
    // Si perdono le immagini incluse; le funzioni restano (fase di prova, D-29).
    expect(expired.entitlements).toMatchObject({ aiPreviewsPerMonth: 0, bouquetBuilder: true });
  });

  it('valida piano, stato, scadenza, utenti extra, nota e fioreria', async () => {
    const shop = await createTestShop();
    await expect(assign(shop, { planCode: 'GOLD' })).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { planCode: 'PLUS' })).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { extraUsers: 51 })).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { extraUsers: -1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { extraUsers: 1.5 })).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { status: 'PAST_DUE' })).rejects.toBeInstanceOf(ValidationError);
    await expect(
      assign(shop, { currentPeriodEnd: new Date(Date.now() - 1000) }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { note: 'x'.repeat(201) })).rejects.toBeInstanceOf(ValidationError);
    await expect(assign(shop, { tenantSlug: 'no-existe-esta-floreria' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('livelli attivi (ADR-102): valgono anche nella fase di prova', () => {
  it('Esencial «Attivo»: niente inventario, Floral Care e Designer; 2 utenti', async () => {
    const shop = await createTestShop();
    await assign(shop, { planCode: 'ESSENTIAL', status: 'ACTIVE' });
    const plan = await getTenantPlan(shop.owner);
    expect(plan).toMatchObject({
      planCode: 'ESSENTIAL',
      allFeaturesIncluded: false,
      seatLimit: 2,
      entitlements: {
        bouquetBuilder: false,
        inventory: false,
        floralCare: false,
        storefrontDesigner: false,
        aiPreviewsPerMonth: 0,
      },
    });
    for (const feature of ['inventory', 'floralCare', 'bouquetBuilder'] as const) {
      await expect(requireEntitlement(shop.owner, feature)).rejects.toBeInstanceOf(
        PlanRequiredError,
      );
    }
  });

  it('Profesional «Prova» e Premium «Attivo»: «Disegna il tuo ramo» solo nel Premium', async () => {
    const shop = await createTestShop();
    await assign(shop, { planCode: 'PROFESSIONAL', status: 'TRIALING' });
    expect(await getTenantPlan(shop.owner)).toMatchObject({
      seatLimit: 3,
      entitlements: { inventory: true, floralCare: true, storefrontDesigner: false },
    });
    await expect(requireEntitlement(shop.owner, 'storefrontDesigner')).rejects.toBeInstanceOf(
      PlanRequiredError,
    );

    await assign(shop, { planCode: 'PREMIUM', status: 'ACTIVE' });
    expect(await getTenantPlan(shop.owner)).toMatchObject({
      planCode: 'PREMIUM',
      seatLimit: 5,
      entitlements: { storefrontDesigner: true, aiPreviewsPerMonth: 30 },
    });
    await expect(requireEntitlement(shop.owner, 'storefrontDesigner')).resolves.toBeUndefined();
  });

  it('gli utenti extra si sommano al livello e restano se la riga di comando non li dice', async () => {
    const shop = await createTestShop();
    await assign(shop, { planCode: 'PROFESSIONAL', status: 'ACTIVE', extraUsers: 2 });
    expect(await getTenantPlan(shop.owner)).toMatchObject({
      seatLimit: 5,
      subscription: { extraUsers: 2 },
    });
    const again = await assign(shop, { planCode: 'PREMIUM', status: 'ACTIVE' });
    expect(again.extraUsers).toBe(2);
    expect((await getTenantPlan(shop.owner)).seatLimit).toBe(7);
    // Con «Pilota» nessun limite, gli extra restano registrati.
    await assign(shop, { status: 'PILOT' });
    expect(await getTenantPlan(shop.owner)).toMatchObject({
      seatLimit: null,
      subscription: { extraUsers: 2 },
    });

    const audit = await withTenantContext(db, shop.owner, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId: shop.owner.tenantId, action: 'subscription.assigned' },
        orderBy: { createdAt: 'asc' },
        select: { metadata: true },
      }),
    );
    expect(audit.map((row) => row.metadata)).toEqual([
      expect.objectContaining({ extraUsers: 2, previousExtraUsers: null }),
      expect.objectContaining({ extraUsers: 2, previousExtraUsers: 2 }),
      expect.objectContaining({ extraUsers: 2, previousExtraUsers: 2 }),
    ]);
  });

  it('i tre livelli dal più basso, letti da tutta la squadra', async () => {
    const shop = await createTestShop();
    const catalog = await getPlanCatalog(shop.staff);
    expect(catalog.map((plan) => plan.code)).toEqual(['ESSENTIAL', 'PROFESSIONAL', 'PREMIUM']);
    expect(catalog.map((plan) => plan.entitlements.includedUsers)).toEqual([2, 3, 5]);
    expect(catalog.map((plan) => plan.entitlements.aiPreviewsPerMonth)).toEqual([0, 15, 30]);
  });
});
