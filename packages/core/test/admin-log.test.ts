import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb } from '@floral/db';
import type { TestUser } from '@floral/db/testing';
import { AUDIT_ACTIONS, PLATFORM_LIMITS, type PlatformLogKind } from '@floral/domain';
import {
  changePlatformShopPlan,
  checkPlatformStepUp,
  getPlatformShop,
  listPlatformLog,
  type PlatformContext,
  type PlatformLogRowDto,
} from '../src/admin';
import { assignTenantPlan } from '../src/platform';
import { createTestShop, type TestShop } from '../src/testing';
import { createPanelAdmin, panelContext } from './support/platform';

/**
 * Pannello della piattaforma (ADR-099), il registro: eventi senza fioreria e operazioni della
 * piattaforma (dal pannello e da GitHub), dal più nuovo, 25 per pagina; Tutto, Sicurezza, Modifiche;
 * per ogni riga chi (l'email), quando, cosa e quale fioreria.
 */

let admin: TestUser;
let ctx: PlatformContext;
let shop: TestShop;

/**
 * Le righe di questo amministratore, dal più nuovo. I test girano in parallelo e scrivono nel registro:
 * si scorrono le pagine finché si trovano tutte (una riga spinta alla pagina dopo si conta una volta).
 */
async function mine(kind: PlatformLogKind, expected: number): Promise<PlatformLogRowDto[]> {
  const found = new Map<string, PlatformLogRowDto>();
  for (let page = 1; page <= 40 && found.size < expected; page += 1) {
    const result = await listPlatformLog(ctx, { kind, page });
    for (const row of result.items) {
      if (row.actor?.userId === admin.id) found.set(row.id, row);
    }
    if (page >= result.pageCount) break;
  }
  return [...found.values()].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
  );
}

beforeAll(async () => {
  admin = await createPanelAdmin('Admin Registro');
  ctx = await panelContext(admin);
  shop = await createTestShop('Florería Registro');
  // Una scheda aperta, una modifica dal pannello, un codice sbagliato, una modifica da GitHub.
  await getPlatformShop(ctx, shop.tenant.tenantId);
  await changePlatformShopPlan(ctx, shop.tenant.tenantId, {
    planCode: 'PROFESSIONAL',
    status: 'PILOT',
  });
  await checkPlatformStepUp(ctx, '000000', async () => false);
  await assignTenantPlan({
    operatorEmail: admin.email,
    tenantSlug: shop.tenant.slug,
    planCode: 'PROFESSIONAL',
    status: 'ACTIVE',
  });
});

afterAll(async () => {
  await disconnectDb();
});

describe('il registro della piattaforma', () => {
  it('«Tutto»: dal più nuovo, con l’email di chi ha agito e la fioreria', async () => {
    const rows = await mine('all', 4);
    expect(rows.map((row) => [row.action, row.via])).toEqual([
      [AUDIT_ACTIONS.subscriptionAssigned, 'platform-cli'],
      [AUDIT_ACTIONS.securityPlatformStepUpFailed, null],
      [AUDIT_ACTIONS.subscriptionAssigned, 'platform-panel'],
      [AUDIT_ACTIONS.platformTenantViewed, 'platform-panel'],
    ]);
    for (const row of rows) expect(row.actor).toEqual({ userId: admin.id, email: admin.email });
    const shopRef = { id: shop.tenant.tenantId, slug: shop.tenant.slug, name: 'Florería Registro' };
    expect(rows[0]?.shop).toEqual(shopRef);
    expect(rows[0]?.metadata).toMatchObject({ planCode: 'PROFESSIONAL', status: 'ACTIVE' });
    // L'evento di sicurezza non parla di una fioreria; la scheda aperta sì (senza esserne una riga).
    expect(rows[1]?.shop).toBeNull();
    expect(rows[3]).toMatchObject({ entityType: 'Tenant', shop: shopRef });
  });

  it('«Sicurezza» e «Modifiche»: le modifiche senza le schede aperte', async () => {
    expect((await mine('security', 1)).map((row) => row.action)).toEqual([
      AUDIT_ACTIONS.securityPlatformStepUpFailed,
    ]);
    expect((await mine('changes', 2)).map((row) => [row.action, row.via])).toEqual([
      [AUDIT_ACTIONS.subscriptionAssigned, 'platform-cli'],
      [AUDIT_ACTIONS.subscriptionAssigned, 'platform-panel'],
    ]);
    const security = await listPlatformLog(ctx, { kind: 'security', page: 1 });
    expect(security.items.every((row) => row.action.startsWith('security.'))).toBe(true);
    const changes = await listPlatformLog(ctx, { kind: 'changes', page: 1 });
    expect(
      changes.items.every(
        (row) =>
          row.via !== null &&
          row.action !== AUDIT_ACTIONS.platformTenantViewed &&
          row.action !== AUDIT_ACTIONS.platformPersonViewed,
      ),
    ).toBe(true);
  });

  it('25 righe per pagina, dal più nuovo; i conti tornano', async () => {
    const first = await listPlatformLog(ctx, { kind: 'all', page: 1 });
    expect(first.total).toBeGreaterThanOrEqual(4);
    expect(first.pageCount).toBe(Math.max(1, Math.ceil(first.total / PLATFORM_LIMITS.pageSize)));
    expect(first.items.length).toBe(Math.min(PLATFORM_LIMITS.pageSize, first.total));
    const times = first.items.map((row) => row.createdAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    if (first.pageCount > 1) {
      const second = await listPlatformLog(ctx, { kind: 'all', page: 2 });
      expect(second.items.length).toBeGreaterThan(0);
      expect(second.page).toBe(2);
    }
    // Ogni riga è della piattaforma: senza fioreria, oppure un'operazione da CLI o pannello.
    for (const row of first.items) {
      expect(row.via !== null || row.shop === null || row.entityType === 'Tenant').toBe(true);
    }
  });
});
