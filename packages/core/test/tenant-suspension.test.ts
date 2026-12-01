import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import type { BouquetPreviewSpec } from '@floral/domain';
import { reactivatePlatformShop, suspendPlatformShop, type PlatformContext } from '../src/admin';
import {
  ConflictError,
  MemoryStorage,
  createCatalogItem,
  createTenant,
  getBuyerAccountDeletionBlockers,
  listSuspendedTenants,
  listUserTenants,
  placeMarketplaceOrder,
  requestBouquetPreview,
  saveBouquetConfiguration,
  setAiProvider,
  setObjectStorage,
  type AiImageProvider,
  type GeneratedImage,
} from '../src/index';
import { processNextAiJob } from '../src/ai/worker';
import { assignTenantPlan, changeTenantStatus } from '../src/platform';
import { createTestShop, itemInput, type TestShop } from '../src/testing';
import { openOnlineShop, orderMailDeps, pickupOrderForm } from './support/online-shop';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * La sospensione di una fioreria (ADR-099) negli altri punti del sistema: il lavoro dell'IA la salta
 * finché è sospesa (i lavori in coda aspettano), chi ne è titolare non apre un'altra fioreria, chi
 * compra può eliminare il conto anche con un suo ordine aperto, la squadra la trova fra le «Fiorerie
 * sospese»; anche dalla riserva su GitHub (`via: 'platform-cli'`, senza email).
 */

const db = getDb();

class StubProvider implements AiImageProvider {
  readonly id = 'stub';
  readonly model = 'stub-suspension';
  readonly simulated = false;
  readonly acceptsImages = false;
  readonly estimatedCostMicros = 40_000;
  calls = 0;

  async generate(_request: { readonly spec: BouquetPreviewSpec }): Promise<GeneratedImage> {
    this.calls += 1;
    return { bytes: new Uint8Array([137, 80, 78, 71, 1]), contentType: 'image/png', costMicros: 1 };
  }
}

const provider = new StubProvider();
let admin: TestUser;
let ctx: PlatformContext;

beforeAll(async () => {
  admin = await createPanelAdmin('Admin Suspensiones');
  ctx = await panelContext(admin);
  setObjectStorage(new MemoryStorage());
  setAiProvider(provider);
});

afterAll(async () => {
  setAiProvider(undefined);
  setObjectStorage(null);
  await disconnectDb();
});

async function jobStatus(jobId: string): Promise<string> {
  const job = await withSystemContext(db, { reason: 'test: stato del lavoro' }, (tx) =>
    tx.aiJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true } }),
  );
  return job.status;
}

describe('i lavori dell’IA di una fioreria sospesa', () => {
  it('restano in coda finché è sospesa e partono alla riattivazione, senza consumare', async () => {
    const shop = await createTestShop('Florería IA Suspendida');
    await assignTenantPlan({
      operatorEmail: admin.email,
      tenantSlug: shop.tenant.slug,
      planCode: 'PROFESSIONAL',
      status: 'PILOT',
    });
    const rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja' }));
    const design = await saveBouquetConfiguration(shop.owner, {
      name: 'Ramo en pausa',
      style: 'ROMANTIC',
      size: 'MEDIUM',
      budget: '',
      notes: '',
      lines: [{ catalogItemId: rose.id, quantity: 6 }],
    });
    const queued = await requestBouquetPreview(shop.owner, design.id);
    expect(queued.status).toBe('QUEUED');

    await suspendPlatformShop(ctx, shop.tenant.tenantId, { note: 'Prueba de la cola' }, null);
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('idle');
    expect(await jobStatus(queued.jobId)).toBe('QUEUED');
    expect(provider.calls).toBe(0);

    await reactivatePlatformShop(ctx, shop.tenant.tenantId, {}, null);
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('succeeded');
    expect(await jobStatus(queued.jobId)).toBe('SUCCEEDED');
  });
});

describe('chi ne fa parte', () => {
  it('la trova fra le «Fiorerie sospese» e non fra le sue; il titolare non apre un’altra fioreria', async () => {
    const shop: TestShop = await createTestShop('Florería En Pausa');
    const owner = shop.tenant.owner;
    expect(await listSuspendedTenants(owner.id)).toEqual([]);
    expect((await listUserTenants(owner.id)).map((tenant) => tenant.slug)).toEqual([
      shop.tenant.slug,
    ]);

    await suspendPlatformShop(ctx, shop.tenant.tenantId, { note: 'Abuso grave' }, null);
    expect(await listSuspendedTenants(owner.id)).toEqual([
      { slug: shop.tenant.slug, displayName: 'Florería En Pausa', role: 'OWNER' },
    ]);
    expect(await listSuspendedTenants(shop.staffUser.id)).toEqual([
      { slug: shop.tenant.slug, displayName: 'Florería En Pausa', role: 'STAFF' },
    ]);
    expect(await listUserTenants(owner.id)).toEqual([]);
    const stranger = await createTestUser(db, { name: 'Ajena a la pausa' });
    expect(await listSuspendedTenants(stranger.id)).toEqual([]);
    expect(await listSuspendedTenants('no-es-un-id')).toEqual([]);

    const onboarding = {
      displayName: 'Florería Nueva Tras La Pausa',
      legalName: '',
      taxId: '',
      contactEmail: '',
      contactPhone: '449 555 0199',
      timezone: 'America/Mexico_City',
      location: {
        addressLine1: 'Calle Morelos 45',
        addressLine2: '',
        neighborhood: 'Centro',
        city: 'Aguascalientes',
        region: 'AGU',
        postalCode: '20000',
        phone: '',
        deliveryRadiusKm: '5',
      },
    };
    await expect(
      createTenant({ userId: owner.id, country: 'MX', data: onboarding }),
    ).rejects.toMatchObject({ reason: 'tenant_owner_suspended' });
    // Lo staff della fioreria sospesa sì: non ne è titolare.
    await expect(
      createTenant({ userId: shop.staffUser.id, country: 'MX', data: onboarding }),
    ).resolves.toMatchObject({ slug: expect.any(String) });

    await reactivatePlatformShop(ctx, shop.tenant.tenantId, {}, null);
    expect(await listSuspendedTenants(owner.id)).toEqual([]);
    await expect(
      createTenant({ userId: owner.id, country: 'MX', data: onboarding }),
    ).resolves.toMatchObject({ slug: expect.any(String) });
  });
});

describe('chi compra', () => {
  it('elimina il conto anche con un ordine aperto in una fioreria sospesa', async () => {
    const shop = await createTestShop('Florería Pedido Suspendido');
    const itemId = await openOnlineShop(shop, 'Florería Pedido Suspendido');
    const user = await createTestUser(db, { name: 'Compradora Paciente' });
    const buyer = { userId: user.id, country: 'MX' as const };
    await placeMarketplaceOrder(
      buyer,
      shop.tenant.slug,
      pickupOrderForm(itemId),
      { fromSearch: false },
      orderMailDeps(),
    );
    expect(await getBuyerAccountDeletionBlockers(buyer)).toEqual(['orders_in_progress']);
    await suspendPlatformShop(ctx, shop.tenant.tenantId, { note: 'Fraude' }, null);
    expect(await getBuyerAccountDeletionBlockers(buyer)).toEqual([]);
    await reactivatePlatformShop(ctx, shop.tenant.tenantId, {}, null);
    expect(await getBuyerAccountDeletionBlockers(buyer)).toEqual(['orders_in_progress']);
  });
});

describe('dalla riserva su GitHub', () => {
  it('sospende e riattiva con `via: platform-cli`; il motivo è obbligatorio per sospendere', async () => {
    const shop = await createTestShop('Florería Por GitHub');
    await expect(
      changeTenantStatus({
        operatorEmail: admin.email,
        tenantSlug: shop.tenant.slug,
        action: 'suspend',
      }),
    ).rejects.toMatchObject({ fieldErrors: { note: 'required' } });
    await expect(
      changeTenantStatus({
        operatorEmail: shop.tenant.owner.email,
        tenantSlug: shop.tenant.slug,
        action: 'suspend',
        note: 'Yo mismo',
      }),
    ).rejects.toMatchObject({ reason: 'platform_admin_required' });
    await expect(
      changeTenantStatus({
        operatorEmail: admin.email,
        tenantSlug: 'no-existe-esta-floreria',
        action: 'suspend',
        note: 'Nada',
      }),
    ).rejects.toMatchObject({ entity: 'Tenant' });
    expect(
      await changeTenantStatus({
        operatorEmail: admin.email,
        tenantSlug: ` ${shop.tenant.slug.toUpperCase()} `,
        action: 'suspend',
        note: 'Reporte de fraude',
      }),
    ).toMatchObject({ tenantId: shop.tenant.tenantId, status: 'SUSPENDED' });
    await expect(
      changeTenantStatus({
        operatorEmail: admin.email,
        tenantSlug: shop.tenant.slug,
        action: 'suspend',
        note: 'Otra vez',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(
      await changeTenantStatus({
        operatorEmail: admin.email,
        tenantSlug: shop.tenant.slug,
        action: 'reactivate',
      }),
    ).toMatchObject({ status: 'ACTIVE' });
    const rows = await auditRows({
      tenantId: shop.tenant.tenantId,
      entityId: shop.tenant.tenantId,
    });
    expect(rows.map((row) => [row.action, row.metadata])).toEqual([
      ['tenant.suspended', { via: 'platform-cli', note: 'Reporte de fraude' }],
      ['tenant.reactivated', { via: 'platform-cli', note: null }],
    ]);
  });
});
