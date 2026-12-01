/**
 * Row-Level Security: il database stesso impedisce a un tenant di vedere o modificare
 * i dati di un altro, anche se il codice applicativo dimenticasse un filtro.
 * Questi test usano il ruolo applicativo (DATABASE_URL → TEST_DATABASE_URL).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  checkRlsSafety,
  createDbClient,
  disconnectDb,
  getDb,
  isForeignKeyViolation,
  isRlsViolation,
  withBuyerOrderContext,
  withBuyerRequestContext,
  withPortalContext,
  withPortalWriteContext,
  withSystemContext,
  withTenantContext,
  withUserContext,
  type TransactionClient,
} from '../src/index';
import {
  addTestMember,
  createTestCatalogItem,
  createTestTenant,
  createTestUser,
  type TestTenant,
  type TestUser,
} from '../src/testing';

const db = getDb();

/** Tabelle volutamente SENZA RLS: identità/sessioni gestite da Better Auth e metadati Prisma. */
const TABLES_WITHOUT_RLS = new Set([
  'User',
  'Session',
  'Account',
  // Segreti della verifica in due passaggi, cifrati da Better Auth (ADR-077).
  'TwoFactor',
  'Verification',
  'RateLimit',
  '_prisma_migrations',
]);

let tenantA: TestTenant;
let tenantB: TestTenant;
let itemA: { id: string };
let itemB: { id: string };

beforeAll(async () => {
  tenantA = await createTestTenant(db, { displayName: 'Florería A' });
  tenantB = await createTestTenant(db, { displayName: 'Florería B' });
  itemA = await createTestCatalogItem(db, tenantA.tenantId, { name: 'Rosa A' });
  itemB = await createTestCatalogItem(db, tenantB.tenantId, { name: 'Rosa B' });
});

afterAll(async () => {
  await disconnectDb();
});

describe('configurazione di sicurezza', () => {
  it('il ruolo applicativo non è superuser, né BYPASSRLS, né proprietario delle tabelle', async () => {
    const report = await checkRlsSafety(db);
    expect(report).toMatchObject({
      isSuperuser: false,
      canBypassRls: false,
      ownsTables: false,
      rlsEffective: true,
    });
  });

  it('il ruolo delle migrazioni (proprietario delle tabelle) non passa il controllo', async () => {
    const ownerUrl = process.env.DATABASE_MIGRATION_URL;
    if (!ownerUrl) throw new Error('DATABASE_MIGRATION_URL mancante nei test di integrazione');
    const owner = createDbClient({ connectionString: ownerUrl, poolMax: 1 });
    try {
      const report = await checkRlsSafety(owner);
      expect(report.ownsTables).toBe(true);
      expect(report.rlsEffective).toBe(false);
    } finally {
      await owner.$disconnect();
    }
  });

  it('ogni tabella con "tenantId" ha RLS abilitata e forzata, con almeno una policy', async () => {
    const tables = await db.$queryRaw<
      { table: string; rls: boolean; forced: boolean; policies: bigint }[]
    >`
      SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenantId' AND NOT a.attisdropped)`;
    expect(tables.length).toBeGreaterThanOrEqual(10);
    for (const table of tables) {
      expect({ table: table.table, rls: table.rls, forced: table.forced }).toEqual({
        table: table.table,
        rls: true,
        forced: true,
      });
      expect(Number(table.policies), `${table.table} senza policy`).toBeGreaterThan(0);
    }
  });

  it('ogni tabella per persona ("userId", niente "tenantId") ha la RLS per utente', async () => {
    const tables = await db.$queryRaw<
      { table: string; rls: boolean; forced: boolean; userPolicies: bigint }[]
    >`
      SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*) FROM pg_policies p
              WHERE p.schemaname = 'public' AND p.tablename = c.relname
                AND p.qual LIKE '%app_current_user_id()%'
                AND p.with_check LIKE '%app_current_user_id()%') AS "userPolicies"
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'userId' AND NOT a.attisdropped)
        AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenantId' AND NOT a.attisdropped)`;
    const perPerson = tables.filter((table) => !TABLES_WITHOUT_RLS.has(table.table));
    // Conto del cliente del marketplace (blocco C1).
    expect(perPerson.map((table) => table.table).sort()).toEqual(
      // M8-1: «Mis fechas especiales» e i loro promemoria.
      expect.arrayContaining([
        'BuyerAddress',
        'BuyerOccasion',
        'BuyerOccasionReminder',
        'BuyerProfile',
      ]),
    );
    for (const table of perPerson) {
      expect({ table: table.table, rls: table.rls, forced: table.forced }).toEqual({
        table: table.table,
        rls: true,
        forced: true,
      });
      expect(Number(table.userPolicies), `${table.table} senza policy per utente`).toBe(1);
    }
  });

  it('ogni tabella senza RLS è nella lista esplicita delle eccezioni', async () => {
    const tables = await db.$queryRaw<{ table: string }[]>`
      SELECT c.relname AS table FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`;
    const unexpected = tables.map((t) => t.table).filter((name) => !TABLES_WITHOUT_RLS.has(name));
    expect(unexpected).toEqual([]);
  });
});

describe('isolamento dei tenant nel database', () => {
  it('senza contesto le tabelle dei tenant risultano vuote (fail closed)', async () => {
    expect(await db.catalogItem.count()).toBe(0);
    expect(await db.tenant.count()).toBe(0);
    expect(await db.membership.count()).toBe(0);
  });

  it('nel contesto A si vedono solo le righe di A', async () => {
    const items = await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.catalogItem.findMany({ select: { id: true, tenantId: true } }),
    );
    expect(items.map((item) => item.id)).toContain(itemA.id);
    expect(items.map((item) => item.id)).not.toContain(itemB.id);
    expect(new Set(items.map((item) => item.tenantId))).toEqual(new Set([tenantA.tenantId]));
  });

  it('un ID di B letto nel contesto A non esiste', async () => {
    const found = await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.catalogItem.findUnique({ where: { id: itemB.id } }),
    );
    expect(found).toBeNull();
  });

  it('UPDATE e DELETE di righe di B dal contesto A non hanno effetto', async () => {
    const result = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      async (tx) => ({
        updated: await tx.catalogItem.updateMany({
          where: { id: itemB.id },
          data: { name: 'Hackeado' },
        }),
        deleted: await tx.catalogItem.deleteMany({ where: { id: itemB.id } }),
      }),
    );
    expect(result.updated.count).toBe(0);
    expect(result.deleted.count).toBe(0);

    const itemBNow = await withTenantContext(
      db,
      { tenantId: tenantB.tenantId, userId: null },
      (tx) => tx.catalogItem.findUnique({ where: { id: itemB.id } }),
    );
    expect(itemBNow?.name).toBe('Rosa B');
  });

  it('non si può inserire una riga con il tenantId di un altro tenant (WITH CHECK)', async () => {
    const attempt = withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.catalogItem.create({
        data: {
          tenantId: tenantB.tenantId,
          type: 'CUT_FLOWER',
          name: 'Intruso',
          saleUnit: 'STEM',
          priceMinor: 100,
          currency: 'MXN',
        },
      }),
    );
    await expect(attempt).rejects.toSatisfy(isRlsViolation);
  });

  it('non si può spostare una riga verso un altro tenant', async () => {
    const attempt = withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.catalogItem.update({ where: { id: itemA.id }, data: { tenantId: tenantB.tenantId } }),
    );
    await expect(attempt).rejects.toSatisfy(isRlsViolation);
  });

  it('le FK composite impediscono riferimenti fra tenant, anche in contesto di sistema', async () => {
    const bouquet = await createTestCatalogItem(db, tenantA.tenantId, {
      type: 'BOUQUET',
      name: 'Ramo A',
    });
    const recipe = await withSystemContext(db, { reason: 'test: create recipe' }, (tx) =>
      tx.bouquetRecipe.create({ data: { tenantId: tenantA.tenantId, catalogItemId: bouquet.id } }),
    );
    // Anche aggirando la RLS, la riga (tenant A) non può puntare a un ingrediente del tenant B.
    const attempt = withSystemContext(db, { reason: 'test: cross-tenant FK' }, (tx) =>
      tx.bouquetRecipeLine.create({
        data: {
          tenantId: tenantA.tenantId,
          recipeId: recipe.id,
          ingredientItemId: itemB.id,
          quantity: 3,
        },
      }),
    );
    await expect(attempt).rejects.toSatisfy(isForeignKeyViolation);
  });

  it('il contesto non sopravvive alla transazione (nessuna fuga fra connessioni del pool)', async () => {
    await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.catalogItem.count(),
    );
    const leaked = await Promise.all(Array.from({ length: 5 }, () => db.catalogItem.count()));
    expect(leaked).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('membership e risoluzione del tenant', () => {
  it('un utente vede le proprie membership in tutti i tenant, non quelle altrui', async () => {
    const shared = await createTestUser(db);
    await addTestMember(db, tenantA.tenantId, 'STAFF', shared);
    await addTestMember(db, tenantB.tenantId, 'MANAGER', shared);

    const memberships = await withUserContext(db, shared.id, (tx) =>
      tx.membership.findMany({ select: { tenantId: true, userId: true } }),
    );
    expect(new Set(memberships.map((m) => m.tenantId))).toEqual(
      new Set([tenantA.tenantId, tenantB.tenantId]),
    );
    expect(memberships.every((m) => m.userId === shared.id)).toBe(true);
  });

  it('il tenant è leggibile solo dai membri attivi', async () => {
    const outsider = await createTestUser(db);
    const member = await addTestMember(db, tenantA.tenantId, 'STAFF');

    const asOutsider = await withUserContext(db, outsider.id, (tx) =>
      tx.tenant.findUnique({ where: { slug: tenantA.slug } }),
    );
    expect(asOutsider).toBeNull();

    const asMember = await withUserContext(db, member.id, (tx) =>
      tx.tenant.findUnique({ where: { slug: tenantA.slug } }),
    );
    expect(asMember?.id).toBe(tenantA.tenantId);

    await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.membership.updateMany({
        where: { tenantId: tenantA.tenantId, userId: member.id },
        data: { status: 'SUSPENDED' },
      }),
    );
    const asSuspended = await withUserContext(db, member.id, (tx) =>
      tx.tenant.findUnique({ where: { slug: tenantA.slug } }),
    );
    expect(asSuspended).toBeNull();
  });

  it('un utente non può aggiungersi a un tenant altrui', async () => {
    const intruder = await createTestUser(db);
    const attempt = withUserContext(db, intruder.id, (tx) =>
      tx.membership.create({
        data: { tenantId: tenantB.tenantId, userId: intruder.id, role: 'OWNER' },
      }),
    );
    await expect(attempt).rejects.toSatisfy(isRlsViolation);
  });
});

describe('registro di audit e dati globali', () => {
  it('l’audit log è append-only per il ruolo applicativo', async () => {
    const scope = { tenantId: tenantA.tenantId, userId: null };
    const entry = await withTenantContext(db, scope, (tx) =>
      tx.auditLog.create({
        data: { tenantId: tenantA.tenantId, action: 'test.event', entityType: 'Test' },
      }),
    );
    const result = await withTenantContext(db, scope, async (tx) => ({
      updated: await tx.auditLog.updateMany({ where: { id: entry.id }, data: { action: 'x' } }),
      deleted: await tx.auditLog.deleteMany({ where: { id: entry.id } }),
    }));
    expect(result).toEqual({ updated: { count: 0 }, deleted: { count: 0 } });

    const crossTenant = withTenantContext(db, scope, (tx) =>
      tx.auditLog.create({
        data: { tenantId: tenantB.tenantId, action: 'test.forged', entityType: 'Test' },
      }),
    );
    await expect(crossTenant).rejects.toSatisfy(isRlsViolation);
  });

  it('la tassonomia globale è leggibile da tutti ma scrivibile solo dal sistema', async () => {
    await expect(db.canonicalFlower.count()).resolves.toBeGreaterThanOrEqual(0);
    const attempt = db.canonicalFlower.create({
      data: {
        slug: `test-${Date.now()}`,
        scientificName: 'Testus floralis',
        category: 'CUT_FLOWER',
        names: { 'es-MX': 'Prueba' },
      },
    });
    await expect(attempt).rejects.toSatisfy(isRlsViolation);
  });
});

describe('piani e abbonamenti', () => {
  it('i piani sono leggibili da tutti ma modificabili solo dalla piattaforma', async () => {
    const plans = await db.saasPlan.findMany({ select: { code: true }, orderBy: { code: 'asc' } });
    expect(plans.map((plan) => plan.code)).toEqual(['ESSENTIAL', 'PROFESSIONAL', 'PREMIUM']);

    const scope = { tenantId: tenantA.tenantId, userId: null };
    const result = await withTenantContext(db, scope, async (tx) => ({
      updated: await tx.saasPlan.updateMany({
        where: { code: 'ESSENTIAL' },
        data: { entitlements: { bouquetBuilder: true, aiPreviewsPerMonth: 999 } },
      }),
      deleted: await tx.saasPlan.deleteMany({ where: { code: 'PROFESSIONAL' } }),
    }));
    expect(result).toEqual({ updated: { count: 0 }, deleted: { count: 0 } });
    const forged = withTenantContext(db, scope, (tx) =>
      tx.saasPlan.create({ data: { code: 'PREMIUM', entitlements: {} } }),
    );
    await expect(forged).rejects.toThrow();
  });

  it('il tenant legge solo il proprio abbonamento e non può crearlo né modificarlo', async () => {
    const tenantC = await createTestTenant(db, { displayName: 'Florería C' });
    const tenantD = await createTestTenant(db, { displayName: 'Florería D' });
    const plus = await db.saasPlan.findUniqueOrThrow({ where: { code: 'PROFESSIONAL' } });
    await withSystemContext(db, { reason: 'test: assegna piano' }, async (tx) => {
      await tx.tenantSubscription.create({
        data: { tenantId: tenantC.tenantId, planId: plus.id, status: 'PILOT' },
      });
      await tx.tenantSubscription.create({
        data: { tenantId: tenantD.tenantId, planId: plus.id, status: 'ACTIVE' },
      });
    });

    const scopeC = { tenantId: tenantC.tenantId, userId: null };
    const visible = await withTenantContext(db, scopeC, (tx) =>
      tx.tenantSubscription.findMany({ select: { tenantId: true } }),
    );
    expect(visible).toEqual([{ tenantId: tenantC.tenantId }]);

    const tampering = await withTenantContext(db, scopeC, async (tx) => ({
      updated: await tx.tenantSubscription.updateMany({ data: { status: 'ACTIVE' } }),
      deleted: await tx.tenantSubscription.deleteMany({}),
    }));
    expect(tampering).toEqual({ updated: { count: 0 }, deleted: { count: 0 } });

    const selfAssigned = withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.tenantSubscription.create({
        data: { tenantId: tenantA.tenantId, planId: plus.id, status: 'ACTIVE' },
      }),
    );
    await expect(selfAssigned).rejects.toSatisfy(isRlsViolation);
    expect(await db.tenantSubscription.count()).toBe(0);
  });

  it('i livelli (ADR-102): funzioni e utenti di ognuno, e gli utenti extra fra 0 e 50', async () => {
    const plans = await db.saasPlan.findMany({ orderBy: { code: 'asc' } });
    expect(Object.fromEntries(plans.map((plan) => [plan.code, plan.entitlements]))).toEqual({
      ESSENTIAL: {
        bouquetBuilder: false,
        inventory: false,
        floralCare: false,
        storefrontDesigner: false,
        aiPreviewsPerMonth: 0,
        includedUsers: 2,
      },
      PROFESSIONAL: {
        bouquetBuilder: true,
        inventory: true,
        floralCare: true,
        storefrontDesigner: false,
        aiPreviewsPerMonth: 15,
        includedUsers: 3,
      },
      PREMIUM: {
        bouquetBuilder: true,
        inventory: true,
        floralCare: true,
        storefrontDesigner: true,
        aiPreviewsPerMonth: 30,
        includedUsers: 5,
      },
    });

    const tenantE = await createTestTenant(db, { displayName: 'Florería E' });
    const premium = plans.find((plan) => plan.code === 'PREMIUM')!;
    const assign = (extraUsers: number) =>
      withSystemContext(db, { reason: 'test: utenti extra' }, (tx) =>
        tx.tenantSubscription.upsert({
          where: { tenantId: tenantE.tenantId },
          create: { tenantId: tenantE.tenantId, planId: premium.id, status: 'ACTIVE', extraUsers },
          update: { extraUsers },
        }),
      );
    await expect(assign(51)).rejects.toThrow(/TenantSubscription_extraUsers_check/);
    await expect(assign(-1)).rejects.toThrow(/TenantSubscription_extraUsers_check/);
    expect((await assign(50)).extraUsers).toBe(50);
    expect((await assign(0)).extraUsers).toBe(0);
    await withSystemContext(db, { reason: 'test: pulizia' }, (tx) =>
      tx.tenantSubscription.deleteMany({ where: { tenantId: tenantE.tenantId } }),
    );
  });
});

describe('foto del catalogo e Mis ramos', () => {
  const photo = (tenantId: string, keyTenant: string, catalogItemId: string) => ({
    tenantId,
    catalogItemId,
    storageKey: `tenants/${keyTenant}/catalog-photos/foto.jpg`,
    thumbKey: `tenants/${keyTenant}/catalog-photos/foto-thumb.jpg`,
    contentType: 'image/jpeg',
    width: 800,
    height: 600,
    sizeBytes: 1000,
    createdById: '00000000-0000-4000-8000-000000000001',
  });

  it('la foto di un articolo resta nel suo tenant e i file nella sua cartella', async () => {
    const ctxA = { tenantId: tenantA.tenantId, userId: null };
    const created = await withTenantContext(db, ctxA, (tx) =>
      tx.catalogItemPhoto.create({ data: photo(tenantA.tenantId, tenantA.tenantId, itemA.id) }),
    );
    // B non la vede.
    const seenByB = await withTenantContext(
      db,
      { tenantId: tenantB.tenantId, userId: null },
      (tx) => tx.catalogItemPhoto.findUnique({ where: { id: created.id } }),
    );
    expect(seenByB).toBeNull();
    // File sotto la cartella di un'altra fioreria: rifiutato dal database.
    await expect(
      withTenantContext(db, ctxA, (tx) =>
        tx.catalogItemPhoto.create({ data: photo(tenantA.tenantId, tenantB.tenantId, itemA.id) }),
      ),
    ).rejects.toThrow(/CatalogItemPhoto_keys_check/);
    // Articolo di un'altra fioreria: la FK composita lo impedisce.
    await expect(
      withTenantContext(db, ctxA, (tx) =>
        tx.catalogItemPhoto.create({ data: photo(tenantA.tenantId, tenantA.tenantId, itemB.id) }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
  });
});

describe('M2-1: tamaños dei prodotti e colori della ricetta (ADR-091)', () => {
  const ctxA = () => ({ tenantId: tenantA.tenantId, userId: null });

  /** Un prodotto di A creato senza i controlli dei servizi (come farebbe un codice sbagliato). */
  function item(
    tenantId: string,
    data: Partial<{
      id: string;
      type: 'BOUQUET' | 'PLANT' | 'ACCESSORY' | 'CUT_FLOWER';
      name: string;
      sizeOfItemId: string | null;
      sizeLabel: string | null;
      isOnline: boolean;
      occasions: string[];
      status: 'ACTIVE' | 'ARCHIVED';
    }> = {},
  ) {
    const type = data.type ?? 'BOUQUET';
    return withTenantContext(db, { tenantId, userId: null }, (tx) =>
      tx.catalogItem.create({
        data: {
          tenantId,
          type,
          name: data.name ?? `Ramo ${randomUUID().slice(0, 6)}`,
          saleUnit: type === 'CUT_FLOWER' ? 'STEM' : 'PIECE',
          priceMinor: 59_000,
          currency: 'MXN',
          ...(data.id ? { id: data.id } : {}),
          sizeOfItemId: data.sizeOfItemId ?? null,
          sizeLabel: data.sizeLabel ?? null,
          isOnline: data.isOnline ?? false,
          occasions: data.occasions ?? [],
          status: data.status ?? 'ACTIVE',
        },
        select: { id: true },
      }),
    );
  }

  it('il principale di un tamaño è della stessa fioreria: la FK composita lo impone', async () => {
    const mainB = await item(tenantB.tenantId, { type: 'BOUQUET', sizeLabel: 'Chico' });
    // Anche nel contesto di sistema (senza RLS) la chiave di un'altra fioreria non passa.
    await expect(
      withSystemContext(db, { reason: 'test: size of another shop' }, (tx) =>
        tx.catalogItem.create({
          data: {
            tenantId: tenantA.tenantId,
            type: 'BOUQUET',
            name: 'Intruso · Mediano',
            saleUnit: 'PIECE',
            priceMinor: 1,
            currency: 'MXN',
            sizeOfItemId: mainB.id,
            sizeLabel: 'Mediano',
          },
        }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
    // E dal contesto di A il principale di B non si vede: non si può nemmeno puntare.
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: mainB.id, sizeLabel: 'Mediano' }),
    ).rejects.toSatisfy(isForeignKeyViolation);
  });

  it('un tamaño ha il suo nome, non è sé stesso e non decide il negozio', async () => {
    const main = await item(tenantA.tenantId, { sizeLabel: 'Chico' });
    const selfId = randomUUID();
    await expect(
      item(tenantA.tenantId, { id: selfId, sizeOfItemId: selfId, sizeLabel: 'Grande' }),
    ).rejects.toThrow(/CatalogItem_size_check/);
    await expect(item(tenantA.tenantId, { sizeOfItemId: main.id })).rejects.toThrow(
      /CatalogItem_size_check/,
    );
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'Grande', isOnline: true }),
    ).rejects.toThrow(/CatalogItem_size_check/);
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'Grande', occasions: ['LOVE'] }),
    ).rejects.toThrow(/CatalogItem_size_check/);
    // Un tamaño acceso dopo, con un aggiornamento, è rifiutato lo stesso.
    const size = await item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'Grande' });
    await expect(
      withTenantContext(db, ctxA(), (tx) =>
        tx.catalogItem.update({ where: { id: size.id }, data: { isOnline: true } }),
      ),
    ).rejects.toThrow(/CatalogItem_size_check/);
  });

  it('tamaños solo per ramos, piante e accessori; il nome senza spazi ai lati, fino a 40', async () => {
    await expect(
      item(tenantA.tenantId, { type: 'CUT_FLOWER', sizeLabel: 'Docena' }),
    ).rejects.toThrow(/CatalogItem_size_type_check/);
    for (const type of ['BOUQUET', 'PLANT', 'ACCESSORY'] as const) {
      await expect(item(tenantA.tenantId, { type, sizeLabel: 'Chico' })).resolves.toBeTruthy();
    }
    await expect(item(tenantA.tenantId, { sizeLabel: ' Chico' })).rejects.toThrow(
      /CatalogItem_sizeLabel_check/,
    );
    await expect(item(tenantA.tenantId, { sizeLabel: '' })).rejects.toThrow(
      /CatalogItem_sizeLabel_check/,
    );
    await expect(item(tenantA.tenantId, { sizeLabel: 'x'.repeat(41) })).rejects.toThrow(
      /CatalogItem_sizeLabel_check/,
    );
  });

  it('un nome per gruppo fra gli attivi, senza badare alle maiuscole; il principale conta', async () => {
    const main = await item(tenantA.tenantId, { sizeLabel: 'Chico' });
    await item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'Mediano' });
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'MEDIANO' }),
    ).rejects.toThrow(/CatalogItem_sizeLabel_group_key/);
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'chico' }),
    ).rejects.toThrow(/CatalogItem_sizeLabel_group_key/);
    // Un archiviato non tiene il nome; un altro gruppo (o un'altra fioreria) nemmeno.
    await item(tenantA.tenantId, {
      sizeOfItemId: main.id,
      sizeLabel: 'Grande',
      status: 'ARCHIVED',
    });
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: main.id, sizeLabel: 'Grande' }),
    ).resolves.toBeTruthy();
    const other = await item(tenantA.tenantId, { sizeLabel: 'Chico' });
    await expect(
      item(tenantA.tenantId, { sizeOfItemId: other.id, sizeLabel: 'Mediano' }),
    ).resolves.toBeTruthy();
    const mainB = await item(tenantB.tenantId, { sizeLabel: 'Chico' });
    await expect(
      item(tenantB.tenantId, { sizeOfItemId: mainB.id, sizeLabel: 'Mediano' }),
    ).resolves.toBeTruthy();
  });

  it('un gruppo si cancella con la fioreria: il principale e i tamaños vanno via insieme', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería tamaños' });
    const main = await item(fresh.tenantId, { sizeLabel: 'Chico' });
    await item(fresh.tenantId, { sizeOfItemId: main.id, sizeLabel: 'Mediano' });
    // La cancellazione della fioreria toglie i prodotti in un'istruzione sola (a cascata).
    const removed = await withSystemContext(
      db,
      { reason: 'test: purge a size group' },
      (tx) => tx.$executeRaw`DELETE FROM "CatalogItem" WHERE "tenantId" = ${fresh.tenantId}::uuid`,
    );
    expect(removed).toBe(2);
  });

  it('le caselle della ricetta: il colore lo decide la fioreria e la riga si vede, di default', async () => {
    const bouquet = await item(tenantA.tenantId);
    const paper = await createTestCatalogItem(db, tenantA.tenantId, { type: 'PACKAGING' });
    const line = await withTenantContext(db, ctxA(), async (tx) => {
      const recipe = await tx.bouquetRecipe.create({
        data: { tenantId: tenantA.tenantId, catalogItemId: bouquet.id },
      });
      return tx.bouquetRecipeLine.create({
        data: {
          tenantId: tenantA.tenantId,
          recipeId: recipe.id,
          ingredientItemId: paper.id,
          quantity: 1,
        },
      });
    });
    expect({ picks: line.customerPicksColor, shown: line.showOnline }).toEqual({
      picks: false,
      shown: true,
    });
  });
});

describe('M2-2: complementi, floreros nel negozio e confezione (ADR-091)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });

  /** Un prodotto creato senza i controlli dei servizi (come farebbe un codice sbagliato). */
  function product(
    tenantId: string,
    type: 'BOUQUET' | 'CONTAINER' | 'ACCESSORY' | 'FOLIAGE' | 'PACKAGING',
    isOnline = false,
  ) {
    return withTenantContext(db, ctx(tenantId), (tx) =>
      tx.catalogItem.create({
        data: {
          tenantId,
          type,
          name: `${type} ${randomUUID().slice(0, 6)}`,
          saleUnit: type === 'FOLIAGE' ? 'BUNCH' : 'PIECE',
          priceMinor: 25_000,
          currency: 'MXN',
          isOnline,
        },
        select: { id: true },
      }),
    );
  }

  function extra(tenantId: string, itemId: string, extraItemId: string, sortOrder = 0) {
    return withTenantContext(db, ctx(tenantId), (tx) =>
      tx.catalogItemExtra.create({
        data: { tenantId, itemId, extraItemId, sortOrder },
        select: { id: true },
      }),
    );
  }

  it('il complemento è della stessa fioreria: la FK composita lo impone, anche senza RLS', async () => {
    const bouquetA = await product(tenantA.tenantId, 'BOUQUET');
    const vaseB = await product(tenantB.tenantId, 'CONTAINER');
    await expect(
      withSystemContext(db, { reason: 'test: extra of another shop' }, (tx) =>
        tx.catalogItemExtra.create({
          data: {
            tenantId: tenantA.tenantId,
            itemId: bouquetA.id,
            extraItemId: vaseB.id,
            sortOrder: 0,
          },
        }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
    await expect(extra(tenantA.tenantId, bouquetA.id, vaseB.id)).rejects.toSatisfy(
      isForeignKeyViolation,
    );
  });

  it('mai sé stesso, ordine da 0 a 5, uno per coppia; B non vede quelli di A', async () => {
    const bouquet = await product(tenantA.tenantId, 'BOUQUET');
    const vase = await product(tenantA.tenantId, 'CONTAINER');
    await expect(extra(tenantA.tenantId, bouquet.id, bouquet.id)).rejects.toThrow(
      /CatalogItemExtra_self_check/,
    );
    await expect(extra(tenantA.tenantId, bouquet.id, vase.id, 6)).rejects.toThrow(
      /CatalogItemExtra_sortOrder_check/,
    );
    await expect(extra(tenantA.tenantId, bouquet.id, vase.id, -1)).rejects.toThrow(
      /CatalogItemExtra_sortOrder_check/,
    );
    await extra(tenantA.tenantId, bouquet.id, vase.id, 5);
    await expect(extra(tenantA.tenantId, bouquet.id, vase.id, 1)).rejects.toThrow(
      /CatalogItemExtra_tenantId_itemId_extraItemId_key|Unique constraint/,
    );
    const seenByB = await withTenantContext(db, ctx(tenantB.tenantId), (tx) =>
      tx.catalogItemExtra.count({ where: { itemId: bouquet.id } }),
    );
    expect(seenByB).toBe(0);
  });

  it('i complementi se ne vanno con i prodotti della fioreria', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería complementos' });
    const bouquet = await product(fresh.tenantId, 'BOUQUET');
    const vase = await product(fresh.tenantId, 'CONTAINER');
    await extra(fresh.tenantId, bouquet.id, vase.id);
    await withSystemContext(
      db,
      { reason: 'test: purge extras' },
      (tx) => tx.$executeRaw`DELETE FROM "CatalogItem" WHERE "tenantId" = ${fresh.tenantId}::uuid`,
    );
    const left = await withSystemContext(db, { reason: 'test: count extras' }, (tx) =>
      tx.catalogItemExtra.count({ where: { tenantId: fresh.tenantId } }),
    );
    expect(left).toBe(0);
  });

  it('i floreros possono andare nel negozio; il fogliame e la carta no', async () => {
    await expect(product(tenantA.tenantId, 'CONTAINER', true)).resolves.toBeTruthy();
    await expect(product(tenantA.tenantId, 'FOLIAGE', true)).rejects.toThrow(
      /CatalogItem_isOnline_type_check/,
    );
    await expect(product(tenantA.tenantId, 'PACKAGING', true)).rejects.toThrow(
      /CatalogItem_isOnline_type_check/,
    );
  });

  it('la confezione: prezzo obbligatorio se accesa e mai negativo; la carta della stessa fioreria', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería armado' });
    const paper = await product(fresh.tenantId, 'PACKAGING');
    const paperB = await product(tenantB.tenantId, 'PACKAGING');
    await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.onlineStore.create({ data: { tenantId: fresh.tenantId } }),
    );
    const update = (data: {
      arrangeEnabled?: boolean;
      arrangeFeeMinor?: number | null;
      arrangePaperItemId?: string | null;
    }) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.onlineStore.update({ where: { tenantId: fresh.tenantId }, data }),
      );
    await expect(update({ arrangeEnabled: true, arrangeFeeMinor: null })).rejects.toThrow(
      /OnlineStore_arrange_check/,
    );
    await expect(update({ arrangeFeeMinor: -1 })).rejects.toThrow(/OnlineStore_arrange_check/);
    await expect(
      update({ arrangeEnabled: true, arrangeFeeMinor: 0, arrangePaperItemId: paper.id }),
    ).resolves.toBeTruthy();
    await expect(
      withSystemContext(db, { reason: 'test: paper of another shop' }, (tx) =>
        tx.onlineStore.update({
          where: { tenantId: fresh.tenantId },
          data: { arrangePaperItemId: paperB.id },
        }),
      ),
    ).rejects.toSatisfy(isForeignKeyViolation);
  });

  it('la ricerca delle fiorerie e la sitemap contano i floreros online', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería floreros' });
    const vase = await product(fresh.tenantId, 'CONTAINER', true);
    await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.onlineStore.create({
        data: { tenantId: fresh.tenantId, isPublished: true, publishedAt: new Date() },
      }),
    );
    const directory = await db.$queryRaw<{ slug: string; online_items: number }[]>`
      SELECT slug, online_items FROM app_public_store_directory()`;
    expect(directory.find((row) => row.slug === fresh.slug)?.online_items).toBe(1);
    const sitemap = await db.$queryRaw<{ slug: string; item_id: string | null }[]>`
      SELECT slug, item_id FROM app_public_sitemap(50000)`;
    expect(sitemap.some((row) => row.slug === fresh.slug && row.item_id === vase.id)).toBe(true);
  });
});

describe('M9-1: «Disegna il tuo ramo» (ADR-092)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });

  /** Un articolo creato senza i controlli dei servizi (come farebbe un codice sbagliato). */
  function item(
    tenantId: string,
    type: 'CUT_FLOWER' | 'FOLIAGE' | 'PACKAGING' | 'CONTAINER' | 'ACCESSORY' | 'BOUQUET' | 'PLANT',
    data: { isDesignerOnline?: boolean; status?: 'ACTIVE' | 'ARCHIVED' } = {},
  ) {
    return withTenantContext(db, ctx(tenantId), (tx) =>
      tx.catalogItem.create({
        data: {
          tenantId,
          type,
          name: `${type} ${randomUUID().slice(0, 6)}`,
          saleUnit: type === 'CUT_FLOWER' ? 'STEM' : 'PIECE',
          priceMinor: 3_500,
          currency: 'MXN',
          ...data,
        },
        select: { id: true },
      }),
    );
  }

  it('si offrono solo fiori, verde, carta, vasi e accessori attivi', async () => {
    for (const type of ['CUT_FLOWER', 'FOLIAGE', 'PACKAGING', 'CONTAINER', 'ACCESSORY'] as const) {
      await expect(item(tenantA.tenantId, type, { isDesignerOnline: true })).resolves.toBeTruthy();
    }
    for (const type of ['BOUQUET', 'PLANT'] as const) {
      await expect(item(tenantA.tenantId, type, { isDesignerOnline: true })).rejects.toThrow(
        /CatalogItem_isDesignerOnline_check/,
      );
    }
    await expect(
      item(tenantA.tenantId, 'CUT_FLOWER', { isDesignerOnline: true, status: 'ARCHIVED' }),
    ).rejects.toThrow(/CatalogItem_isDesignerOnline_check/);
  });

  it('archiviare un articolo offerto vuole il consenso tolto nella stessa istruzione', async () => {
    const offered = await item(tenantA.tenantId, 'CUT_FLOWER', { isDesignerOnline: true });
    const archive = (data: { status: 'ARCHIVED'; isDesignerOnline?: boolean }) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.catalogItem.update({ where: { id: offered.id }, data }),
      );
    await expect(archive({ status: 'ARCHIVED' })).rejects.toThrow(
      /CatalogItem_isDesignerOnline_check/,
    );
    await expect(archive({ status: 'ARCHIVED', isDesignerOnline: false })).resolves.toBeTruthy();
  });

  it('una misura non si offre', async () => {
    const main = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.catalogItem.create({
        data: {
          tenantId: tenantA.tenantId,
          type: 'ACCESSORY',
          name: `Globo ${randomUUID().slice(0, 6)}`,
          saleUnit: 'PIECE',
          priceMinor: 9_000,
          currency: 'MXN',
          sizeLabel: 'Chico',
        },
        select: { id: true },
      }),
    );
    await expect(
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.catalogItem.create({
          data: {
            tenantId: tenantA.tenantId,
            type: 'ACCESSORY',
            name: `Globo grande ${randomUUID().slice(0, 6)}`,
            saleUnit: 'PIECE',
            priceMinor: 12_000,
            currency: 'MXN',
            sizeOfItemId: main.id,
            sizeLabel: 'Grande',
            isDesignerOnline: true,
          },
        }),
      ),
    ).rejects.toThrow(/CatalogItem_isDesignerOnline_check/);
  });

  it('la scheda si accende solo con gli ordini online; spegnendoli si spegne anche lei', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería diseña' });
    await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.onlineStore.create({ data: { tenantId: fresh.tenantId } }),
    );
    const update = (data: { designerEnabled?: boolean; ordersEnabled?: boolean }) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.onlineStore.update({ where: { tenantId: fresh.tenantId }, data }),
      );
    await expect(update({ designerEnabled: true })).rejects.toThrow(/OnlineStore_designer_check/);
    await expect(update({ designerEnabled: true, ordersEnabled: true })).resolves.toBeTruthy();
    await expect(update({ ordersEnabled: false })).rejects.toThrow(/OnlineStore_designer_check/);
    await expect(update({ ordersEnabled: false, designerEnabled: false })).resolves.toBeTruthy();
  });

  it('la chiave d’invio è unica nella fioreria, non fra fiorerie', async () => {
    const key = randomUUID();
    const first = await onlineOrder(tenantA.tenantId, null);
    const second = await onlineOrder(tenantA.tenantId, null);
    const other = await onlineOrder(tenantB.tenantId, null);
    const setKey = (order: { id: string; tenantId: string }) =>
      withTenantContext(db, ctx(order.tenantId), (tx) =>
        tx.order.update({ where: { id: order.id }, data: { submitKey: key } }),
      );
    await setKey(first);
    await expect(setKey(second)).rejects.toThrow(/Order_tenantId_submitKey_key|Unique constraint/);
    await expect(setKey(other)).resolves.toBeTruthy();
  });

  it('il boceto solo sulle righe del Diseñador, nella cartella della fioreria', async () => {
    const order = await onlineOrder(tenantA.tenantId, null);
    const design = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.bouquetConfiguration.create({
        data: {
          tenantId: tenantA.tenantId,
          name: 'Ramo personalizado',
          currency: 'MXN',
          componentsMinor: 42_000,
          laborMinor: 8_000,
          totalMinor: 50_000,
          pricingVersion: 'builder-v1',
          origin: 'STOREFRONT',
          createdById: randomUUID(),
        },
        select: { id: true },
      }),
    );
    const line = (data: {
      kind: 'BUILDER' | 'CUSTOM';
      sketchKey: string;
      bouquetConfigurationId?: string;
    }) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.orderLine.create({
          data: {
            tenantId: tenantA.tenantId,
            orderId: order.id,
            description: 'Ramo personalizado',
            quantity: 1,
            unitPriceMinor: 50_000,
            lineTotalMinor: 50_000,
            ...data,
          },
          select: { id: true },
        }),
      );
    const own = `tenants/${tenantA.tenantId}/order-sketches/${randomUUID()}.png`;
    await expect(
      line({ kind: 'BUILDER', bouquetConfigurationId: design.id, sketchKey: own }),
    ).resolves.toBeTruthy();
    await expect(line({ kind: 'CUSTOM', sketchKey: own })).rejects.toThrow(
      /OrderLine_sketchKey_check/,
    );
    await expect(
      line({
        kind: 'BUILDER',
        bouquetConfigurationId: design.id,
        sketchKey: `tenants/${tenantB.tenantId}/order-sketches/${randomUUID()}.png`,
      }),
    ).rejects.toThrow(/OrderLine_sketchKey_check/);
    await expect(
      line({
        kind: 'BUILDER',
        bouquetConfigurationId: design.id,
        sketchKey: `tenants/${tenantA.tenantId}/catalog-photos/${randomUUID()}.png`,
      }),
    ).rejects.toThrow(/OrderLine_sketchKey_check/);
  });
});

describe('M4-1: giorni e orari delle consegne (ADR-093)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });
  /** Un giorno a `offset` giorni da oggi (UTC; i test lasciano margine per il fuso). */
  const day = (offset: number) => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() + offset);
    return date;
  };
  const iso = (date: Date) => date.toISOString().slice(0, 10);

  it('una fascia vale nei suoi giorni della settimana: da 1 a 7 valori fra 0 e 6', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería fasce' });
    const window = await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.deliveryWindow.create({
        data: { tenantId: fresh.tenantId, startMinutes: 540, endMinutes: 720 },
        select: { id: true, weekdays: true },
      }),
    );
    // Le fasce di prima (e quelle senza giorni) valgono tutti i giorni.
    expect(window.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const set = (weekdays: number[]) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.deliveryWindow.update({ where: { id: window.id }, data: { weekdays } }),
      );
    await expect(set([6])).resolves.toBeTruthy();
    for (const wrong of [[], [7], [-1], [0, 1, 2, 3, 4, 5, 6, 0]]) {
      await expect(set(wrong)).rejects.toThrow(/DeliveryWindow_weekdays_check/);
    }
    // Un valore vuoto o un array a due dimensioni (solo un codice sbagliato in SQL).
    for (const sql of ['ARRAY[1, NULL]::integer[]', 'ARRAY[[1, 2], [3, 4]]::integer[]']) {
      await expect(
        withTenantContext(db, ctx(fresh.tenantId), (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE "DeliveryWindow" SET "weekdays" = ${sql} WHERE "id" = $1::uuid`,
            window.id,
          ),
        ),
      ).rejects.toThrow(/DeliveryWindow_weekdays_check/);
    }
  });

  it('una chiusura: fine dopo l’inizio, al massimo 92 giorni, la nota da 1 a 80 senza spazi', async () => {
    const close = (data: { startDate: Date; endDate: Date; note?: string }) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.deliveryClosure.create({
          data: { tenantId: tenantA.tenantId, note: 'Vacaciones', ...data },
          select: { id: true },
        }),
      );
    const start = new Date('2027-01-01T00:00:00Z');
    // Dal 1 gennaio al 2 aprile 2027: 92 giorni, compresi il primo e l'ultimo.
    await expect(
      close({ startDate: start, endDate: new Date('2027-04-02T00:00:00Z') }),
    ).resolves.toBeTruthy();
    await expect(close({ startDate: start, endDate: start })).resolves.toBeTruthy();
    await expect(
      close({ startDate: start, endDate: new Date('2027-04-03T00:00:00Z') }),
    ).rejects.toThrow(/DeliveryClosure_values_check/);
    await expect(
      close({ startDate: start, endDate: new Date('2026-12-31T00:00:00Z') }),
    ).rejects.toThrow(/DeliveryClosure_values_check/);
    for (const note of ['', ' Navidad', 'Navidad ', 'x'.repeat(81)]) {
      await expect(close({ startDate: start, endDate: start, note })).rejects.toThrow(
        /DeliveryClosure_values_check/,
      );
    }
    await expect(
      close({ startDate: start, endDate: start, note: 'x'.repeat(80) }),
    ).resolves.toBeTruthy();
  });

  it('le chiusure di una fioreria: l’altra non le vede, non le tocca e non le crea', async () => {
    const own = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.deliveryClosure.create({
        data: {
          tenantId: tenantA.tenantId,
          startDate: day(10),
          endDate: day(12),
          note: 'Inventario',
        },
        select: { id: true },
      }),
    );
    const fromB = await withTenantContext(db, ctx(tenantB.tenantId), async (tx) => ({
      found: await tx.deliveryClosure.findMany({ where: { id: own.id } }),
      updated: await tx.deliveryClosure.updateMany({
        where: { id: own.id },
        data: { note: 'Cambiada' },
      }),
      deleted: await tx.deliveryClosure.deleteMany({ where: { id: own.id } }),
    }));
    expect(fromB).toEqual({ found: [], updated: { count: 0 }, deleted: { count: 0 } });
    await expect(
      withTenantContext(db, ctx(tenantB.tenantId), (tx) =>
        tx.deliveryClosure.create({
          data: { tenantId: tenantA.tenantId, startDate: day(1), endDate: day(2), note: 'Intrusa' },
        }),
      ),
    ).rejects.toSatisfy(isRlsViolation);
    const still = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.deliveryClosure.findUnique({ where: { id: own.id }, select: { note: true } }),
    );
    expect(still?.note).toBe('Inventario');
  });

  it('il negozio online: almeno un modo, l’ora limite con l’anticipo 0, 1–3 giorni per accettare', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería horarios' });
    const created = await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.onlineStore.create({ data: { tenantId: fresh.tenantId } }),
    );
    expect(created).toMatchObject({
      offersDelivery: true,
      offersPickup: true,
      sameDayCutoffMinutes: null,
      acceptDays: 3,
      minLeadDays: 1,
    });
    const update = (data: {
      offersDelivery?: boolean;
      offersPickup?: boolean;
      sameDayCutoffMinutes?: number | null;
      minLeadDays?: number;
      acceptDays?: number;
    }) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.onlineStore.update({ where: { tenantId: fresh.tenantId }, data }),
      );
    await expect(update({ offersDelivery: false, offersPickup: false })).rejects.toThrow(
      /OnlineStore_fulfillment_check/,
    );
    await expect(update({ offersDelivery: false })).resolves.toBeTruthy();
    await expect(update({ offersDelivery: true, offersPickup: false })).resolves.toBeTruthy();
    // Per lo stesso giorno l'ora limite serve; con un anticipo può restare.
    await expect(update({ minLeadDays: 0 })).rejects.toThrow(/OnlineStore_sameDayCutoff_check/);
    for (const minutes of [-1, 1440]) {
      await expect(update({ sameDayCutoffMinutes: minutes })).rejects.toThrow(
        /OnlineStore_sameDayCutoff_check/,
      );
    }
    await expect(update({ minLeadDays: 0, sameDayCutoffMinutes: 840 })).resolves.toBeTruthy();
    await expect(update({ sameDayCutoffMinutes: null })).rejects.toThrow(
      /OnlineStore_sameDayCutoff_check/,
    );
    await expect(update({ minLeadDays: 2 })).resolves.toMatchObject({ sameDayCutoffMinutes: 840 });
    for (const acceptDays of [0, 4]) {
      await expect(update({ acceptDays })).rejects.toThrow(/OnlineStore_acceptDays_check/);
    }
    await expect(update({ acceptDays: 1 })).resolves.toMatchObject({ acceptDays: 1 });
  });

  it('la ricerca dà i modi, l’ora limite e solo le chiusure dei prossimi 60 giorni', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería cierres' });
    await withTenantContext(db, ctx(fresh.tenantId), async (tx) => {
      await tx.onlineStore.create({
        data: {
          tenantId: fresh.tenantId,
          isPublished: true,
          publishedAt: new Date(),
          offersDelivery: false,
          minLeadDays: 0,
          sameDayCutoffMinutes: 780,
        },
      });
      for (const [from, to] of [
        [-10, -5],
        [3, 5],
        [-3, 2],
        [100, 102],
      ] as const) {
        await tx.deliveryClosure.create({
          data: {
            tenantId: fresh.tenantId,
            startDate: day(from),
            endDate: day(to),
            note: 'Cerrado',
          },
        });
      }
    });
    const rows = await db.$queryRaw<
      {
        slug: string;
        offers_delivery: boolean;
        offers_pickup: boolean;
        same_day_cutoff_minutes: number | null;
        closures: { startDate: string; endDate: string }[];
      }[]
    >`SELECT slug, offers_delivery, offers_pickup, same_day_cutoff_minutes, closures
      FROM app_public_store_directory()`;
    const row = rows.find((entry) => entry.slug === fresh.slug);
    expect(row).toMatchObject({
      offers_delivery: false,
      offers_pickup: true,
      same_day_cutoff_minutes: 780,
    });
    // Le chiusure passate e quelle lontane non servono al primo giorno; le note mai.
    expect(row!.closures).toEqual([
      { startDate: iso(day(-3)), endDate: iso(day(2)) },
      { startDate: iso(day(3)), endDate: iso(day(5)) },
    ]);
  });
});

describe('M4-2: capienza degli ordini e giorni preparati (ADR-093)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });
  const window = (tenantId: string, startMinutes: number) =>
    withTenantContext(db, ctx(tenantId), (tx) =>
      tx.deliveryWindow.create({
        data: { tenantId, startMinutes, endMinutes: startMinutes + 60 },
        select: { id: true },
      }),
    );
  const plan = (tenantId: string, date: string, dailyCapacity: number | null = null) =>
    withTenantContext(db, ctx(tenantId), (tx) =>
      tx.deliveryDayPlan.create({
        data: { tenantId, date: new Date(`${date}T00:00:00Z`), dailyCapacity },
        select: { id: true },
      }),
    );

  it('i limiti: la fascia da 1 a 200, il giorno da 1 a 1000, o vuoti', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería capienza' });
    const { id } = await window(fresh.tenantId, 540);
    const setWindow = (capacity: number | null) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.deliveryWindow.update({ where: { id }, data: { capacity } }),
      );
    for (const ok of [null, 1, 200]) await expect(setWindow(ok)).resolves.toBeTruthy();
    for (const wrong of [0, -1, 201]) {
      await expect(setWindow(wrong)).rejects.toThrow(/DeliveryWindow_capacity_check/);
    }
    const setDay = (deliveryDailyCapacity: number | null) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.tenant.update({ where: { id: fresh.tenantId }, data: { deliveryDailyCapacity } }),
      );
    for (const ok of [null, 1, 1000]) await expect(setDay(ok)).resolves.toBeTruthy();
    for (const wrong of [0, 1001]) {
      await expect(setDay(wrong)).rejects.toThrow(/Tenant_deliveryDailyCapacity_check/);
    }
    await expect(plan(fresh.tenantId, '2027-02-14', 0)).rejects.toThrow(
      /DeliveryDayPlan_dailyCapacity_check/,
    );
    const day = await plan(fresh.tenantId, '2027-02-14', 80);
    // Un giorno preparato per data.
    await expect(plan(fresh.tenantId, '2027-02-14', 90)).rejects.toThrow();
    const setDayWindow = (capacity: number) =>
      withTenantContext(db, ctx(fresh.tenantId), (tx) =>
        tx.deliveryDayWindowCapacity.create({
          data: { tenantId: fresh.tenantId, planId: day.id, windowId: id, capacity },
        }),
      );
    await expect(setDayWindow(0)).rejects.toThrow(/DeliveryDayWindowCapacity_capacity_check/);
    await expect(setDayWindow(201)).rejects.toThrow(/DeliveryDayWindowCapacity_capacity_check/);
    await expect(setDayWindow(30)).resolves.toBeTruthy();
    // Togliendo la fascia se ne vanno anche i suoi limiti dei giorni preparati.
    await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.deliveryWindow.deleteMany({ where: { id, tenantId: fresh.tenantId } }),
    );
    const left = await withTenantContext(db, ctx(fresh.tenantId), (tx) =>
      tx.deliveryDayWindowCapacity.count({ where: { planId: day.id } }),
    );
    expect(left).toBe(0);
  });

  it('i giorni preparati di una fioreria: l’altra non li vede, non li tocca e non li crea', async () => {
    const own = await plan(tenantA.tenantId, '2027-05-10', 40);
    const fromB = await withTenantContext(db, ctx(tenantB.tenantId), async (tx) => ({
      found: await tx.deliveryDayPlan.findMany({ where: { id: own.id } }),
      updated: await tx.deliveryDayPlan.updateMany({
        where: { id: own.id },
        data: { dailyCapacity: 1 },
      }),
      deleted: await tx.deliveryDayPlan.deleteMany({ where: { id: own.id } }),
    }));
    expect(fromB).toEqual({ found: [], updated: { count: 0 }, deleted: { count: 0 } });
    await expect(
      withTenantContext(db, ctx(tenantB.tenantId), (tx) =>
        tx.deliveryDayPlan.create({
          data: { tenantId: tenantA.tenantId, date: new Date('2027-05-11T00:00:00Z') },
        }),
      ),
    ).rejects.toThrow();
  });

  it('la fascia di un giorno preparato è della stessa fioreria, anche senza la RLS', async () => {
    const ownPlan = await plan(tenantA.tenantId, '2027-11-01', null);
    const foreignWindow = await window(tenantB.tenantId, 600);
    const attempt = withSystemContext(db, { reason: 'test: cross-tenant FK' }, (tx) =>
      tx.deliveryDayWindowCapacity.create({
        data: {
          tenantId: tenantA.tenantId,
          planId: ownPlan.id,
          windowId: foreignWindow.id,
          capacity: 5,
        },
      }),
    );
    await expect(attempt).rejects.toThrow(/DeliveryDayWindowCapacity_tenantId_windowId_fkey/);
    // E dall'altra fioreria non si legge il limite della fascia di un altro.
    const ownWindow = await window(tenantA.tenantId, 660);
    await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.deliveryDayWindowCapacity.create({
        data: {
          tenantId: tenantA.tenantId,
          planId: ownPlan.id,
          windowId: ownWindow.id,
          capacity: 5,
        },
      }),
    );
    const seenByB = await withTenantContext(db, ctx(tenantB.tenantId), (tx) =>
      tx.deliveryDayWindowCapacity.findMany({ where: { planId: ownPlan.id } }),
    );
    expect(seenByB).toEqual([]);
  });

  it('i giorni per accettare copiati sull’ordine (revisione di M4): da 1 a 3, o vuoti', async () => {
    const order = await onlineOrder(tenantA.tenantId, null);
    const setDays = (acceptDays: number | null) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.order.updateMany({
          where: { id: order.id, tenantId: tenantA.tenantId },
          data: { acceptDays },
        }),
      );
    await expect(setDays(0)).rejects.toThrow(/Order_acceptDays_check/);
    await expect(setDays(4)).rejects.toThrow(/Order_acceptDays_check/);
    await expect(setDays(2)).resolves.toMatchObject({ count: 1 });
    await expect(setDays(null)).resolves.toMatchObject({ count: 1 });
  });
});

describe('anteprime AI: crediti e coda', () => {
  it('i crediti extra si leggono solo nel proprio tenant e non si possono auto-assegnare', async () => {
    const tenantC = await createTestTenant(db, { displayName: 'Florería Créditos' });
    const operator = await createTestUser(db);
    await withSystemContext(db, { reason: 'test: concede crediti' }, (tx) =>
      tx.aiCreditGrant.create({
        data: {
          tenantId: tenantC.tenantId,
          feature: 'BOUQUET_PREVIEW',
          units: 50,
          grantedById: operator.id,
        },
      }),
    );
    const scopeC = { tenantId: tenantC.tenantId, userId: null };
    const own = await withTenantContext(db, scopeC, (tx) =>
      tx.aiCreditGrant.findMany({ select: { units: true } }),
    );
    expect(own).toEqual([{ units: 50 }]);
    const fromA = await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.aiCreditGrant.count(),
    );
    expect(fromA).toBe(0);

    const tampering = await withTenantContext(db, scopeC, async (tx) => ({
      updated: await tx.aiCreditGrant.updateMany({ data: { units: 10_000 } }),
      deleted: await tx.aiCreditGrant.deleteMany({}),
    }));
    expect(tampering).toEqual({ updated: { count: 0 }, deleted: { count: 0 } });
    const selfGranted = withTenantContext(db, scopeC, (tx) =>
      tx.aiCreditGrant.create({
        data: {
          tenantId: tenantC.tenantId,
          feature: 'BOUQUET_PREVIEW',
          units: 999,
          grantedById: operator.id,
        },
      }),
    );
    await expect(selfGranted).rejects.toSatisfy(isRlsViolation);
  });

  it('la coda preleva job di qualsiasi tenant senza lasciare attivo il bypass', async () => {
    const requester = await createTestUser(db);
    const job = await withSystemContext(db, { reason: 'test: accoda job' }, (tx) =>
      tx.aiJob.create({
        data: {
          tenantId: tenantB.tenantId,
          feature: 'BOUQUET_PREVIEW',
          requestedById: requester.id,
          inputHash: 'hash-test',
          input: {},
          estimatedCostMicros: 40_000,
        },
      }),
    );
    // Prelevato da una transazione nel contesto di A: la funzione vede anche B,
    // ma alla fine il contesto di A resta soggetto alla RLS.
    const result = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      async (tx) => {
        const claimed = await tx.$queryRaw<{ job_id: string; tenant_id: string }[]>`
          SELECT * FROM app_claim_ai_job(60, ${tenantB.tenantId}::uuid)`;
        const bypass = await tx.$queryRaw<{ on: boolean }[]>`SELECT app_rls_bypass() AS "on"`;
        const visible = await tx.aiJob.count({ where: { id: job.id } });
        return { claimed, bypass: bypass[0]?.on, visible };
      },
    );
    expect(result.claimed).toEqual([
      { job_id: job.id, tenant_id: tenantB.tenantId, requested_by: requester.id },
    ]);
    expect(result.bypass).toBe(false);
    expect(result.visible).toBe(0);

    const spent = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      (tx) => tx.$queryRaw<{ total: bigint }[]>`
        SELECT app_ai_spend_since(${new Date(Date.now() - 60_000)}::timestamptz) AS total`,
    );
    expect(Number(spent[0]?.total)).toBeGreaterThanOrEqual(40_000);
    const running = await withSystemContext(db, { reason: 'test: verifica stato' }, (tx) =>
      tx.aiJob.findUniqueOrThrow({
        where: { id: job.id },
        select: { status: true, attempts: true },
      }),
    );
    expect(running).toEqual({ status: 'RUNNING', attempts: 1 });
  });
});

describe('Diseñador: forma dei contenitori e copertina del disegno (ADR-098)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });

  /** Un articolo scritto senza i controlli dei servizi (come farebbe un codice sbagliato). */
  function item(
    tenantId: string,
    type: 'CONTAINER' | 'PACKAGING' | 'CUT_FLOWER' | 'ACCESSORY',
    containerShape: string | null,
  ) {
    return withTenantContext(db, ctx(tenantId), (tx) =>
      tx.catalogItem.create({
        data: {
          tenantId,
          type,
          name: `${type} ${randomUUID().slice(0, 6)}`,
          saleUnit: type === 'CUT_FLOWER' ? 'STEM' : 'PIECE',
          priceMinor: 3_500,
          currency: 'MXN',
          containerShape,
        },
        select: { id: true },
      }),
    );
  }

  function design(tenantId: string, cover: { coverKind?: string; coverJobId?: string } = {}) {
    return withTenantContext(db, ctx(tenantId), (tx) =>
      tx.bouquetConfiguration.create({
        data: {
          tenantId,
          name: 'Ramo de prueba',
          currency: 'MXN',
          componentsMinor: 42_000,
          laborMinor: 8_000,
          totalMinor: 50_000,
          pricingVersion: 'builder-v1',
          createdById: randomUUID(),
          ...cover,
        },
        select: { id: true },
      }),
    );
  }

  /** Un'immagine dell'IA (le scrive solo la coda, nel contesto di sistema). */
  async function image(tenantId: string, bouquetConfigurationId: string | null) {
    const requester = await createTestUser(db);
    return withSystemContext(db, { reason: 'test: immagine di un disegno' }, (tx) =>
      tx.aiJob.create({
        data: {
          tenantId,
          feature: 'BOUQUET_PREVIEW',
          requestedById: requester.id,
          inputHash: `hash-${randomUUID()}`,
          input: {},
          estimatedCostMicros: 40_000,
          bouquetConfigurationId,
        },
        select: { id: true },
      }),
    );
  }

  it('la forma solo per i contenitori, una delle quattro; vuota vale per tutti', async () => {
    for (const shape of ['VASE', 'BOX', 'BASKET', 'POT', null]) {
      await expect(item(tenantA.tenantId, 'CONTAINER', shape)).resolves.toBeTruthy();
    }
    for (const shape of ['vase', 'CUP', '']) {
      await expect(item(tenantA.tenantId, 'CONTAINER', shape)).rejects.toThrow(
        /CatalogItem_containerShape_check/,
      );
    }
    for (const type of ['PACKAGING', 'CUT_FLOWER', 'ACCESSORY'] as const) {
      await expect(item(tenantA.tenantId, type, 'VASE')).rejects.toThrow(
        /CatalogItem_containerShape_check/,
      );
      await expect(item(tenantA.tenantId, type, null)).resolves.toBeTruthy();
    }
    // Un contenitore che cambia tipo perde la forma nella stessa istruzione.
    const vase = await item(tenantA.tenantId, 'CONTAINER', 'VASE');
    const retype = (containerShape?: null) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.catalogItem.update({
          where: { id: vase.id },
          data: { type: 'ACCESSORY', ...(containerShape === null ? { containerShape } : {}) },
          select: { type: true, containerShape: true },
        }),
      );
    await expect(retype()).rejects.toThrow(/CatalogItem_containerShape_check/);
    await expect(retype(null)).resolves.toEqual({ type: 'ACCESSORY', containerShape: null });
  });

  it('la copertina: automatica, la foto vera, o un’immagine con la sua riga', async () => {
    const own = await design(tenantA.tenantId);
    const job = await image(tenantA.tenantId, own.id);
    await expect(design(tenantA.tenantId, { coverKind: 'PHOTO' })).resolves.toBeTruthy();
    await expect(
      design(tenantA.tenantId, { coverKind: 'AI', coverJobId: job.id }),
    ).resolves.toBeTruthy();
    for (const cover of [
      { coverKind: 'AI' },
      { coverKind: 'PHOTO', coverJobId: job.id },
      { coverJobId: job.id },
      { coverKind: 'AUTO' },
      { coverKind: 'ai', coverJobId: job.id },
    ]) {
      await expect(design(tenantA.tenantId, cover)).rejects.toThrow(
        /BouquetConfiguration_cover_check/,
      );
    }
    // Tornare automatica toglie tutte e due le colonne insieme.
    const chosen = await design(tenantA.tenantId, { coverKind: 'AI', coverJobId: job.id });
    const reset = (data: { coverKind: null; coverJobId?: null }) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.bouquetConfiguration.update({ where: { id: chosen.id }, data, select: { id: true } }),
      );
    await expect(reset({ coverKind: null })).rejects.toThrow(/BouquetConfiguration_cover_check/);
    await expect(reset({ coverKind: null, coverJobId: null })).resolves.toBeTruthy();
  });

  it('l’immagine della copertina è della stessa fioreria, anche senza la RLS', async () => {
    const designA = await design(tenantA.tenantId);
    const designB = await design(tenantB.tenantId);
    const imageOfB = await image(tenantB.tenantId, designB.id);
    // Anche nel contesto di sistema (nessuna RLS) la chiave composita non trova (A, immagine di B).
    const pointAtB = withSystemContext(
      db,
      { reason: 'test: copertina di un’altra fioreria' },
      (tx) =>
        tx.bouquetConfiguration.update({
          where: { id: designA.id },
          data: { coverKind: 'AI', coverJobId: imageOfB.id },
        }),
    );
    await expect(pointAtB).rejects.toSatisfy(isForeignKeyViolation);
    // Dal contesto di A, lo stesso.
    const fromA = withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.bouquetConfiguration.update({
        where: { id: designA.id },
        data: { coverKind: 'AI', coverJobId: imageOfB.id },
      }),
    );
    await expect(fromA).rejects.toSatisfy(isForeignKeyViolation);
    // B non vede la copertina di A, né la sua immagine.
    const own = await image(tenantA.tenantId, designA.id);
    await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.bouquetConfiguration.update({
        where: { id: designA.id },
        data: { coverKind: 'AI', coverJobId: own.id },
      }),
    );
    const seenByB = await withTenantContext(db, ctx(tenantB.tenantId), async (tx) => ({
      designs: await tx.bouquetConfiguration.count({ where: { coverJobId: own.id } }),
      images: await tx.aiJob.count({ where: { id: own.id } }),
    }));
    expect(seenByB).toEqual({ designs: 0, images: 0 });
  });

  it('la fioreria si cancella in un’istruzione anche con una copertina scelta', async () => {
    const fresh = await createTestTenant(db, { displayName: 'Florería copertina' });
    const first = await design(fresh.tenantId);
    const second = await design(fresh.tenantId);
    const job = await image(fresh.tenantId, first.id);
    // L'immagine di un disegno è la copertina anche del suo gemello (cache per contenuto).
    await withTenantContext(db, ctx(fresh.tenantId), async (tx) => {
      for (const id of [first.id, second.id]) {
        await tx.bouquetConfiguration.update({
          where: { id },
          data: { coverKind: 'AI', coverJobId: job.id },
        });
      }
    });
    const left = await withSystemContext(
      db,
      { reason: 'test: cancella la fioreria' },
      async (tx) => {
        const removed =
          await tx.$executeRaw`DELETE FROM "Tenant" WHERE id = ${fresh.tenantId}::uuid`;
        const images = await tx.aiJob.count({ where: { tenantId: fresh.tenantId } });
        const designs = await tx.bouquetConfiguration.count({
          where: { tenantId: fresh.tenantId },
        });
        return { removed, images, designs };
      },
    );
    expect(left).toEqual({ removed: 1, images: 0, designs: 0 });
  });
});

// -----------------------------------------------------------------------------
// Floral Care, pagina del cliente (ADR-084)
// -----------------------------------------------------------------------------

/** Le sole tabelle che danno righe in modalità portale (policy `portal_read`). */
const PORTAL_READ_TABLES = [
  // Blocco 6b (ADR-085): solo i propri casi e le proprie risposte dell'assistente.
  'AssistantAnswer',
  'AssistantCase',
  'Customer',
  'CustomerAddress',
  'CustomerSubscription',
  // ADR-097: la pausa del proprio contratto (Mi Floral Care la dice al cliente).
  'CustomerSubscriptionPause',
  'CustomerSubscriptionService',
  'CustomerSubscriptionSlot',
  'CareCharge',
  'CareChargeLine',
  'CareMessage',
  'CarePhoto',
  'CarePlant',
  // M6-2 (ADR-090): il prezzo nuovo del proprio contratto, solo con i soldi visibili.
  'CarePriceChange',
  // M6-3b (ADR-085): le richieste di pacchetti e le allocazioni con un prezzo, solo con i soldi.
  'AssistantCreditAllocation',
  'AssistantCreditRequest',
  'CarePortalRead',
  'CareSlot',
  'CareVisit',
  'CareVisitPlantResult',
  'CareVisitServiceResult',
];

let contractCount = 1000;

/** Un cliente con la sua sede e un contratto di Floral Care attivo (fixture di sistema). */
async function careContract(tenantId: string, name: string) {
  contractCount += 1;
  const number = contractCount;
  return withSystemContext(db, { reason: 'test fixture: care contract' }, async (tx) => {
    const customer = await tx.customer.create({ data: { tenantId, displayName: name } });
    const address = await tx.customerAddress.create({
      data: {
        tenantId,
        customerId: customer.id,
        addressLine1: 'Av. Siempre Viva 1',
        city: 'Aguascalientes',
        region: 'AGU',
        postalCode: '20000',
        countryCode: 'MX',
      },
    });
    const subscription = await tx.customerSubscription.create({
      data: {
        tenantId,
        number,
        customerId: customer.id,
        customerAddressId: address.id,
        kind: 'CARE',
        status: 'ACTIVE',
        frequency: 'MONTHLY_1',
        startDate: new Date('2026-11-01T00:00:00Z'),
        currency: 'MXN',
        confirmedAt: new Date(),
        missedVisitPolicy: 'COUNTS',
        deadPlantPolicy: 'INCLUDED',
        lateCancelHours: 12,
        minNoticeHours: 24,
      },
    });
    return { customerId: customer.id, subscriptionId: subscription.id, tenantId };
  });
}

/** Un accesso al portale già accettato da `person` (tutti i contratti del cliente, o uno). */
async function grantPortal(
  contract: { tenantId: string; customerId: string; subscriptionId: string },
  person: TestUser,
  options: { onlyContract?: boolean; canSeeMoney?: boolean } = {},
) {
  return withSystemContext(db, { reason: 'test fixture: portal access' }, async (tx) => {
    const invite = await tx.carePortalInvite.create({
      data: {
        tenantId: contract.tenantId,
        customerId: contract.customerId,
        subscriptionId: options.onlyContract ? contract.subscriptionId : null,
        email: person.email,
        canSeeMoney: options.canSeeMoney ?? true,
        status: 'ACCEPTED',
        expiresAt: new Date(Date.now() + 86_400_000),
        acceptedAt: new Date(),
        acceptedUserId: person.id,
      },
    });
    return tx.carePortalAccess.create({
      data: {
        tenantId: contract.tenantId,
        customerId: contract.customerId,
        subscriptionId: options.onlyContract ? contract.subscriptionId : null,
        userId: person.id,
        inviteId: invite.id,
        canSeeMoney: options.canSeeMoney ?? true,
      },
    });
  });
}

async function tenantTables(tx: TransactionClient): Promise<string[]> {
  const rows = await tx.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND t.table_type = 'BASE TABLE'
    ORDER BY c.table_name`;
  return rows.map((row) => row.table_name);
}

describe('pagina del cliente di Floral Care (ADR-084)', () => {
  let person: TestUser;
  let stranger: TestUser;
  let own: Awaited<ReturnType<typeof careContract>>;
  let otherCustomer: Awaited<ReturnType<typeof careContract>>;
  let otherShop: Awaited<ReturnType<typeof careContract>>;

  beforeAll(async () => {
    person = await createTestUser(db);
    stranger = await createTestUser(db);
    own = await careContract(tenantA.tenantId, 'Hotel Jardín');
    otherCustomer = await careContract(tenantA.tenantId, 'Oficinas Centro');
    otherShop = await careContract(tenantB.tenantId, 'Clínica Norte');
    await grantPortal(own, person, { canSeeMoney: false });
    await grantPortal(otherShop, person);
  });

  it('ogni policy del portale è una lettura ammessa, un inserimento dei messaggi o la guardia delle visite', async () => {
    const policies = await withSystemContext(
      db,
      { reason: 'test: policy del portale' },
      (tx) =>
        tx.$queryRaw<{ tablename: string; policyname: string; cmd: string; permissive: string }[]>`
        SELECT tablename, policyname, cmd, permissive
        FROM pg_policies
        WHERE schemaname = 'public'
          AND (coalesce(qual, '') LIKE '%app_portal_%' OR coalesce(with_check, '') LIKE '%app_portal_%')
        ORDER BY tablename, policyname`,
    );
    const reads = policies.filter((policy) => policy.policyname === 'portal_read');
    expect(reads.map((policy) => policy.tablename).sort()).toEqual([...PORTAL_READ_TABLES].sort());
    expect(
      reads.every((policy) => policy.cmd === 'SELECT' && policy.permissive === 'PERMISSIVE'),
    ).toBe(true);
    // Blocco 5b: il portale inserisce solo i propri messaggi e le loro foto; blocco 6b: i propri
    // casi, risposte e chiamate dell'assistente (mai UPDATE o DELETE).
    expect(policies.filter((policy) => policy.policyname !== 'portal_read')).toEqual([
      {
        tablename: 'AssistantAnswer',
        policyname: 'portal_insert',
        cmd: 'INSERT',
        permissive: 'PERMISSIVE',
      },
      {
        tablename: 'AssistantCall',
        policyname: 'portal_insert',
        cmd: 'INSERT',
        permissive: 'PERMISSIVE',
      },
      {
        tablename: 'AssistantCase',
        policyname: 'portal_insert',
        cmd: 'INSERT',
        permissive: 'PERMISSIVE',
      },
      {
        tablename: 'CareMessage',
        policyname: 'portal_insert',
        cmd: 'INSERT',
        permissive: 'PERMISSIVE',
      },
      {
        tablename: 'CarePhoto',
        policyname: 'portal_insert',
        cmd: 'INSERT',
        permissive: 'PERMISSIVE',
      },
      {
        tablename: 'CareVisit',
        policyname: 'portal_write_guard',
        cmd: 'UPDATE',
        permissive: 'RESTRICTIVE',
      },
    ]);
  });

  it('senza accesso il portale non si apre e non imposta niente', async () => {
    const opened = await withPortalContext(
      db,
      { userId: stranger.id, subscriptionId: own.subscriptionId },
      async () => 'aperto',
    );
    expect(opened).toBeNull();
    // Lo stesso contratto da chi ha accesso solo in un'altra fioreria, o con un ID inventato.
    expect(
      await withPortalContext(
        db,
        { userId: person.id, subscriptionId: otherCustomer.subscriptionId },
        async () => 'aperto',
      ),
    ).toBeNull();
    const settings = await withUserContext(db, stranger.id, async (tx) => {
      await tx.$queryRaw`SELECT * FROM app_portal_enter(${own.subscriptionId}::uuid)`;
      return tx.$queryRaw<{ tenant: string | null; sub: string | null }[]>`
        SELECT app_portal_tenant_id()::text AS tenant, app_portal_subscription_id()::text AS sub`;
    });
    expect(settings).toEqual([{ tenant: null, sub: null }]);
  });

  it('in modalità portale si vede solo il contratto aperto, e nient’altro della fioreria', async () => {
    const seen = await withPortalContext(
      db,
      { userId: person.id, subscriptionId: own.subscriptionId },
      async (tx, entry) => {
        const counts: Record<string, number> = {};
        for (const table of await tenantTables(tx)) {
          const rows = await tx.$queryRawUnsafe<{ n: bigint }[]>(
            `SELECT count(*)::bigint AS n FROM "${table}"`,
          );
          counts[table] = Number(rows[0]?.n ?? 0);
        }
        const contracts = await tx.customerSubscription.findMany({ select: { id: true } });
        const customers = await tx.customer.findMany({ select: { id: true } });
        return { entry, counts, contracts, customers };
      },
    );
    expect(seen).not.toBeNull();
    if (!seen) return;
    expect(seen.entry).toMatchObject({
      tenantId: tenantA.tenantId,
      customerId: own.customerId,
      subscriptionId: own.subscriptionId,
      canSeeMoney: false,
      readOnly: false,
      shop: { name: 'Florería A', timezone: 'America/Mexico_City', currency: 'MXN' },
    });
    expect(seen.contracts).toEqual([{ id: own.subscriptionId }]);
    expect(seen.customers).toEqual([{ id: own.customerId }]);
    for (const [table, count] of Object.entries(seen.counts)) {
      if (!PORTAL_READ_TABLES.includes(table))
        expect({ table, count }).toEqual({ table, count: 0 });
    }
    expect(seen.counts.CustomerAddress).toBe(1);
  });

  it('dal portale non si scrive, e i GUC del portale non passano alla transazione dopo', async () => {
    const attempt = await withPortalContext(
      db,
      { userId: person.id, subscriptionId: own.subscriptionId },
      async (tx) => {
        const updated = await tx.customerSubscription.updateMany({
          where: { id: own.subscriptionId },
          data: { notes: 'cambiata dal portale' },
        });
        let inserted = true;
        try {
          await tx.$executeRaw`SAVEPOINT p`;
          await tx.customer.create({
            data: { tenantId: tenantA.tenantId, displayName: 'Intrusa' },
          });
        } catch (error) {
          inserted = !isRlsViolation(error);
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT p`;
        }
        return { updated: updated.count, inserted };
      },
    );
    expect(attempt).toEqual({ updated: 0, inserted: false });
    const after = await withUserContext(
      db,
      person.id,
      (tx) =>
        tx.$queryRaw<{ tenant: string | null; sub: string | null }[]>`
        SELECT app_portal_tenant_id()::text AS tenant, app_portal_subscription_id()::text AS sub`,
    );
    expect(after).toEqual([{ tenant: null, sub: null }]);
  });

  it('dal portale si inseriscono solo i propri messaggi, con la loro foto, sul contratto aperto', async () => {
    // Un messaggio della fioreria sullo stesso contratto: la persona non ci attacca foto.
    const shopMessage = await withSystemContext(db, { reason: 'test: messaggio fioreria' }, (tx) =>
      tx.careMessage.create({
        data: {
          tenantId: tenantA.tenantId,
          customerId: own.customerId,
          subscriptionId: own.subscriptionId,
          authorKind: 'SHOP',
          body: 'Mañana pasamos a las 9.',
          submitKey: randomUUID(),
        },
      }),
    );
    const base = {
      tenantId: tenantA.tenantId,
      customerId: own.customerId,
      subscriptionId: own.subscriptionId,
      authorKind: 'CUSTOMER' as const,
      authorUserId: person.id,
      body: 'Perfecto, gracias.',
    };
    const photoOf = (messageId: string) => ({
      tenantId: tenantA.tenantId,
      subscriptionId: own.subscriptionId,
      messageId,
      storageKey: `tenants/${tenantA.tenantId}/care-photos/${own.subscriptionId}-${randomUUID()}.jpg`,
      thumbKey: `tenants/${tenantA.tenantId}/care-photos/${own.subscriptionId}-${randomUUID()}-thumb.jpg`,
      contentType: 'image/jpeg',
      width: 640,
      height: 480,
      sizeBytes: 1000,
    });
    const result = await withPortalContext(
      db,
      { userId: person.id, subscriptionId: own.subscriptionId },
      async (tx) => {
        const attempt = async (run: () => Promise<unknown>) => {
          await tx.$executeRaw`SAVEPOINT m`;
          try {
            await run();
            await tx.$executeRaw`RELEASE SAVEPOINT m`;
            return 'ok';
          } catch (error) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT m`;
            if (isRlsViolation(error)) return 'rls';
            throw error;
          }
        };
        const mineKey = randomUUID();
        const mine = await attempt(() =>
          tx.careMessage.create({ data: { ...base, submitKey: mineKey } }),
        );
        const asShop = await attempt(() =>
          tx.careMessage.create({ data: { ...base, authorKind: 'SHOP', submitKey: randomUUID() } }),
        );
        const asSomeoneElse = await attempt(() =>
          tx.careMessage.create({
            data: { ...base, authorUserId: stranger.id, submitKey: randomUUID() },
          }),
        );
        const otherContract = await attempt(() =>
          tx.careMessage.create({
            data: {
              ...base,
              customerId: otherCustomer.customerId,
              subscriptionId: otherCustomer.subscriptionId,
              submitKey: randomUUID(),
            },
          }),
        );
        const alreadyRead = await attempt(() =>
          tx.careMessage.create({
            data: { ...base, readByShopAt: new Date(), submitKey: randomUUID() },
          }),
        );
        const message = await tx.careMessage.findFirstOrThrow({
          where: { tenantId: tenantA.tenantId, submitKey: mineKey },
          select: { id: true },
        });
        const photo = await attempt(() =>
          tx.carePhoto.create({ data: photoOf(message.id), select: { id: true } }),
        );
        const photoOnShopMessage = await attempt(() =>
          tx.carePhoto.create({ data: photoOf(shopMessage.id), select: { id: true } }),
        );
        const updated = await tx.careMessage.updateMany({
          where: { tenantId: tenantA.tenantId, id: message.id },
          data: { body: 'cambiato' },
        });
        const deleted = await tx.carePhoto.deleteMany({
          where: { tenantId: tenantA.tenantId, messageId: message.id },
        });
        const marked = await tx.$queryRaw<
          { at: Date | null }[]
        >`SELECT app_portal_mark_read() AS at`;
        const reads = await tx.carePortalRead.findMany({ select: { userId: true } });
        const thread = await tx.careMessage.count();
        return {
          mine,
          asShop,
          asSomeoneElse,
          otherContract,
          alreadyRead,
          photo,
          photoOnShopMessage,
          updated: updated.count,
          deleted: deleted.count,
          marked: marked[0]?.at instanceof Date,
          reads,
          thread,
        };
      },
    );
    expect(result).toEqual({
      mine: 'ok',
      asShop: 'rls',
      asSomeoneElse: 'rls',
      otherContract: 'rls',
      alreadyRead: 'rls',
      photo: 'ok',
      photoOnShopMessage: 'rls',
      updated: 0,
      deleted: 0,
      marked: true,
      reads: [{ userId: person.id }],
      thread: 2,
    });
    // Fuori dal portale il segno di lettura non si scrive.
    const outside = await withUserContext(
      db,
      person.id,
      (tx) => tx.$queryRaw<{ at: Date | null }[]>`SELECT app_portal_mark_read() AS at`,
    );
    expect(outside).toEqual([{ at: null }]);
  });

  it('a contratto finito il portale non scrive più messaggi (il filo si legge e basta)', async () => {
    const ended = await careContract(tenantA.tenantId, 'Consultorio Cerrado');
    await grantPortal(ended, person, { onlyContract: true });
    await withSystemContext(db, { reason: 'test: contratto finito' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: ended.subscriptionId },
        data: { status: 'ENDED', endDate: new Date(), endedAt: new Date() },
      }),
    );
    const outcome = await withPortalContext(
      db,
      { userId: person.id, subscriptionId: ended.subscriptionId },
      async (tx, entry) => {
        try {
          await tx.careMessage.create({
            data: {
              tenantId: tenantA.tenantId,
              customerId: ended.customerId,
              subscriptionId: ended.subscriptionId,
              authorKind: 'CUSTOMER',
              authorUserId: person.id,
              body: '¿Siguen?',
              submitKey: randomUUID(),
            },
          });
          return { readOnly: entry.readOnly, inserted: true };
        } catch (error) {
          if (!isRlsViolation(error)) throw error;
          return { readOnly: entry.readOnly, inserted: false };
        }
      },
    );
    expect(outcome).toEqual({ readOnly: true, inserted: false });
  });

  it('assistente (6b): solo i propri casi e risposte; i crediti solo con le funzioni, mai sotto zero', async () => {
    const tenantId = tenantA.tenantId;
    await withSystemContext(db, { reason: 'test: crediti dell’assistente' }, (tx) =>
      tx.assistantCreditAllocation.create({
        data: { tenantId, subscriptionId: own.subscriptionId, kind: 'GIVE', credits: 2 },
      }),
    );
    const key = () =>
      `tenants/${tenantId}/care-photos/${own.subscriptionId}-assistant-${randomUUID()}`;
    const caseOf = (overrides: Record<string, unknown> = {}) => ({
      tenantId,
      customerId: own.customerId,
      subscriptionId: own.subscriptionId,
      channel: 'PORTAL' as const,
      askedByUserId: person.id,
      photoUsable: true,
      storageKey: `${key()}.jpg`,
      thumbKey: `${key()}-thumb.jpg`,
      ...overrides,
    });
    // Un caso della fioreria sullo stesso contratto: la persona non lo vede.
    await withSystemContext(db, { reason: 'test: caso della fioreria' }, (tx) =>
      tx.assistantCase.create({ data: caseOf({ channel: 'SHOP', askedByUserId: null }) }),
    );
    const result = await withPortalContext(
      db,
      { userId: person.id, subscriptionId: own.subscriptionId },
      async (tx) => {
        const attempt = async (run: () => Promise<unknown>) => {
          await tx.$executeRaw`SAVEPOINT a`;
          try {
            await run();
            await tx.$executeRaw`RELEASE SAVEPOINT a`;
            return 'ok';
          } catch (error) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT a`;
            if (isRlsViolation(error)) return 'rls';
            throw error;
          }
        };
        const mine = await tx.assistantCase.create({ data: caseOf(), select: { id: true } });
        const asShop = await attempt(() =>
          tx.assistantCase.create({ data: caseOf({ channel: 'SHOP' }) }),
        );
        const forSomeoneElse = await attempt(() =>
          tx.assistantCase.create({ data: caseOf({ askedByUserId: stranger.id }) }),
        );
        const dayStart = new Date(Date.now() - 60_000);
        const credits = () =>
          tx.$queryRaw<
            {
              allocated: number;
              used: number;
              held: number;
              answers_since: number;
              cases_since: number;
            }[]
          >`SELECT * FROM app_portal_assistant_credits(${dayStart})`;
        const reserve = async () =>
          (
            await tx.$queryRaw<{ hold: string | null }[]>`
            SELECT app_portal_assistant_reserve(120) AS hold`
          )[0]?.hold ?? null;
        const before = (await credits())[0];
        const first = await reserve();
        const second = await reserve();
        const third = await reserve();
        // La risposta usa la prima riserva nella stessa transazione; la seconda si rende.
        const answer = await attempt(() =>
          tx.assistantAnswer.create({
            data: {
              tenantId,
              caseId: mine.id,
              subscriptionId: own.subscriptionId,
              channel: 'PORTAL',
              askedByUserId: person.id,
              kind: 'CARE',
              question: '¿Cada cuándo la riego?',
              answer: 'Cuando la tierra esté seca.',
            },
          }),
        );
        const answerForSomeoneElse = await attempt(() =>
          tx.assistantAnswer.create({
            data: {
              tenantId,
              caseId: mine.id,
              subscriptionId: own.subscriptionId,
              channel: 'PORTAL',
              askedByUserId: stranger.id,
              question: '¿?',
              answer: 'No.',
            },
          }),
        );
        // La chiamata si scrive senza RETURNING: il portale non legge le chiamate.
        await tx.assistantCall.createMany({
          data: [
            {
              tenantId,
              caseId: mine.id,
              kind: 'ANSWER',
              status: 'SUCCEEDED',
              model: 'claude-haiku-5-5',
              promptVersion: 'v2',
              costMicros: 200,
            },
          ],
        });
        const released = await tx.$queryRaw<{ ok: boolean }[]>`
          SELECT app_portal_assistant_release(${first}::uuid) AS ok`;
        await tx.$queryRaw`SELECT app_portal_assistant_release(${second}::uuid)`;
        return {
          asShop,
          forSomeoneElse,
          before,
          first,
          second,
          third,
          answer,
          answerForSomeoneElse,
          released: released[0]?.ok,
          after: (await credits())[0],
          visibleCases: await tx.assistantCase.count(),
          visibleCalls: await tx.assistantCall.count(),
        };
      },
    );
    expect(result).toMatchObject({
      asShop: 'rls',
      forSomeoneElse: 'rls',
      before: { allocated: 2, used: 0, held: 0, answers_since: 0, cases_since: 1 },
      third: null,
      answer: 'ok',
      answerForSomeoneElse: 'rls',
      released: true,
      after: { allocated: 2, used: 1, held: 0, answers_since: 1, cases_since: 1 },
      visibleCases: 1,
      visibleCalls: 0,
    });
    expect(result?.first).toBeTruthy();
    expect(result?.second).toBeTruthy();
    // Fuori dal portale le funzioni non danno niente.
    const outside = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      (tx) =>
        tx.$queryRaw<{ hold: string | null }[]>`SELECT app_portal_assistant_reserve(120) AS hold`,
    );
    expect(outside[0]?.hold).toBeNull();
  });

  it('assistente (6b): due domande insieme sull’ultimo credito, una sola riserva passa', async () => {
    const race = await careContract(tenantA.tenantId, 'Oficinas Carrera');
    await grantPortal(race, person);
    await withSystemContext(db, { reason: 'test: un credito' }, (tx) =>
      tx.assistantCreditAllocation.create({
        data: {
          tenantId: race.tenantId,
          subscriptionId: race.subscriptionId,
          kind: 'GIVE',
          credits: 1,
        },
      }),
    );
    const attemptReserve = () =>
      withPortalContext(
        db,
        { userId: person.id, subscriptionId: race.subscriptionId },
        async (tx) => {
          const rows = await tx.$queryRaw<{ hold: string | null }[]>`
            SELECT app_portal_assistant_reserve(120) AS hold`;
          // Tiene aperta la transazione: l'altra aspetta il lock del contratto.
          await tx.$executeRaw`SELECT pg_sleep(0.3)`;
          return rows[0]?.hold ?? null;
        },
      );
    const holds = await Promise.all([attemptReserve(), attemptReserve()]);
    expect(holds.filter((hold) => hold !== null)).toHaveLength(1);
  });

  it('nel contesto di scrittura la fioreria deve essere quella del contratto', async () => {
    const wrongShop = await withPortalWriteContext(
      db,
      { userId: person.id, tenantId: tenantB.tenantId, subscriptionId: own.subscriptionId },
      async () => 'aperto',
    );
    expect(wrongShop).toBeNull();
    const guarded = await withPortalWriteContext(
      db,
      { userId: person.id, tenantId: tenantA.tenantId, subscriptionId: own.subscriptionId },
      async (tx) => {
        // Nel contesto di scrittura si legge tutta la fioreria (i posti si contano sulle visite di
        // tutti i clienti); la guardia sulle visite la provano i test dei servizi.
        const other = await tx.customerSubscription.count({
          where: { id: otherCustomer.subscriptionId },
        });
        return { other };
      },
    );
    expect(guarded).toEqual({ other: 1 });
  });
});

// -----------------------------------------------------------------------------
// Marketplace M3: chi compra scrive solo sul suo ordine (ADR-088)
// -----------------------------------------------------------------------------

/** Le tabelle dell'ordine con la guardia di chi compra (policy RESTRICTIVE `buyer_order_guard`). */
const BUYER_ORDER_GUARD_TABLES = [
  'Order',
  'OrderBuyerRead',
  'OrderChangeRequest',
  'OrderLine',
  'OrderMessage',
  'OrderNotice',
  'OrderPayment',
  'OrderPaymentProof',
  'OrderPhoto',
  'OrderReview',
  'OrderStatusEvent',
  'PublicLink',
];

let orderNumber = 9000;

/** Un ordine online confermato di `buyer` (fixture di sistema). */
async function onlineOrder(tenantId: string, buyer: TestUser | null) {
  orderNumber += 1;
  const number = orderNumber;
  return withSystemContext(db, { reason: 'test fixture: online order' }, async (tx) => {
    const customer = await tx.customer.create({
      data: { tenantId, displayName: `Cliente en línea ${number}` },
    });
    return tx.order.create({
      data: {
        tenantId,
        number,
        customerId: customer.id,
        status: 'CONFIRMED',
        currency: 'MXN',
        fulfillmentMode: 'PICKUP',
        scheduledDate: new Date('2026-12-01T00:00:00Z'),
        subtotalMinor: 10000,
        totalMinor: 10000,
        placedOnline: buyer !== null,
        buyerUserId: buyer?.id ?? null,
      },
      select: { id: true, tenantId: true },
    });
  });
}

describe('ordini online: la guardia di chi compra (ADR-088)', () => {
  let buyer: TestUser;
  let stranger: TestUser;
  let mine: { id: string; tenantId: string };
  let another: { id: string; tenantId: string };
  let counter: { id: string; tenantId: string };
  let otherShop: { id: string; tenantId: string };

  beforeAll(async () => {
    buyer = await createTestUser(db);
    stranger = await createTestUser(db);
    mine = await onlineOrder(tenantA.tenantId, buyer);
    another = await onlineOrder(tenantA.tenantId, stranger);
    counter = await onlineOrder(tenantA.tenantId, null);
    otherShop = await onlineOrder(tenantB.tenantId, buyer);
  });

  it('ogni guardia è RESTRICTIVE, per tutti i comandi, sulle sole tabelle dell’ordine', async () => {
    const policies = await withSystemContext(
      db,
      { reason: 'test: guardia ordini' },
      (tx) =>
        tx.$queryRaw<{ tablename: string; cmd: string; permissive: string }[]>`
        SELECT tablename, cmd, permissive FROM pg_policies
        WHERE schemaname = 'public' AND policyname = 'buyer_order_guard'
        ORDER BY tablename`,
    );
    expect(policies.map((policy) => policy.tablename)).toEqual(BUYER_ORDER_GUARD_TABLES);
    expect(policies.every((p) => p.cmd === 'ALL' && p.permissive === 'RESTRICTIVE')).toBe(true);
  });

  it('con la guardia si vede e si tocca solo quell’ordine; senza, la fioreria vede tutto', async () => {
    const guarded = await withBuyerOrderContext(
      db,
      { tenantId: tenantA.tenantId, userId: buyer.id, orderId: mine.id },
      async (tx) => {
        const visible = await tx.order.findMany({
          where: { tenantId: tenantA.tenantId },
          select: { id: true },
        });
        const touched = await tx.order.updateMany({
          where: { tenantId: tenantA.tenantId, id: another.id },
          data: { notes: 'no' },
        });
        return { visible: visible.map((row) => row.id), touched: touched.count };
      },
    );
    expect(guarded).toEqual({ visible: [mine.id], touched: 0 });

    const message = (orderId: string) => ({
      tenantId: tenantA.tenantId,
      orderId,
      authorKind: 'BUYER' as const,
      authorUserId: buyer.id,
      body: 'Hola',
      submitKey: randomUUID(),
    });
    await expect(
      withBuyerOrderContext(
        db,
        { tenantId: tenantA.tenantId, userId: buyer.id, orderId: mine.id },
        (tx) => tx.orderMessage.create({ data: message(another.id) }),
      ),
    ).rejects.toSatisfy(isRlsViolation);
    await withBuyerOrderContext(
      db,
      { tenantId: tenantA.tenantId, userId: buyer.id, orderId: mine.id },
      (tx) => tx.orderMessage.create({ data: message(mine.id) }),
    );

    // La variabile non passa alla transazione dopo: la fioreria vede di nuovo tutti i suoi ordini.
    const shop = await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.order.count({ where: { tenantId: tenantA.tenantId, id: { in: [mine.id, another.id] } } }),
    );
    expect(shop).toBe(2);
  });

  it('la fioreria di un ordine la dà solo a chi l’ha fatto online', async () => {
    const shopOf = (user: TestUser, orderId: string) =>
      withUserContext(
        db,
        user.id,
        (tx) =>
          tx.$queryRaw<{ tenant_id: string; shop_active: boolean }[]>`
          SELECT tenant_id, shop_active FROM app_buyer_order_shop(${orderId}::uuid)`,
      );
    expect(await shopOf(buyer, mine.id)).toEqual([
      { tenant_id: tenantA.tenantId, shop_active: true },
    ]);
    expect(await shopOf(buyer, otherShop.id)).toEqual([
      { tenant_id: tenantB.tenantId, shop_active: true },
    ]);
    expect(await shopOf(buyer, another.id)).toEqual([]);
    expect(await shopOf(stranger, mine.id)).toEqual([]);
    expect(await shopOf(buyer, counter.id)).toEqual([]);
    // Senza utente nel contesto non risponde niente.
    const anonymous = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      (tx) =>
        tx.$queryRaw<
          { tenant_id: string }[]
        >`SELECT tenant_id FROM app_buyer_order_shop(${mine.id}::uuid)`,
    );
    expect(anonymous).toEqual([]);
  });

  it('«I miei ordini» conta i messaggi nuovi della fioreria dopo l’ultima lettura', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const newMessages = async () => {
      const rows = await withUserContext(
        db,
        buyer.id,
        (tx) =>
          tx.$queryRaw<{ order_id: string; new_messages: number }[]>`
          SELECT order_id, new_messages FROM app_buyer_orders()`,
      );
      return rows.find((row) => row.order_id === order.id)?.new_messages;
    };
    await withSystemContext(db, { reason: 'test: messaggi della fioreria' }, async (tx) => {
      for (const body of ['Uno', 'Dos']) {
        await tx.orderMessage.create({
          data: {
            tenantId: order.tenantId,
            orderId: order.id,
            authorKind: 'SHOP',
            body,
            submitKey: randomUUID(),
            createdAt: new Date(Date.now() - 60_000),
          },
        });
      }
    });
    expect(await newMessages()).toBe(2);
    await withBuyerOrderContext(
      db,
      { tenantId: order.tenantId, userId: buyer.id, orderId: order.id },
      (tx) =>
        tx.orderBuyerRead.create({
          data: { tenantId: order.tenantId, orderId: order.id, userId: buyer.id },
        }),
    );
    expect(await newMessages()).toBe(0);
  });

  it('un messaggio ha testo o foto, e la foto sta nella cartella della sua fioreria', async () => {
    const base = {
      tenantId: tenantA.tenantId,
      orderId: mine.id,
      authorKind: 'SHOP' as const,
    };
    const insert = (data: Record<string, unknown>) =>
      withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.orderMessage.create({ data: { ...base, submitKey: randomUUID(), ...data } }),
      );
    await expect(insert({ body: '' })).rejects.toThrow();
    await expect(
      insert({
        body: '',
        photoKey: `tenants/${tenantB.tenantId}/order-messages/x.jpg`,
        photoThumbKey: `tenants/${tenantB.tenantId}/order-messages/x-thumb.jpg`,
        photoWidth: 10,
        photoHeight: 10,
      }),
    ).rejects.toThrow();
    await expect(insert({ body: 'Hola', readByShopAt: new Date() })).rejects.toThrow();
    await expect(
      insert({
        body: '',
        photoKey: `tenants/${tenantA.tenantId}/order-messages/x.jpg`,
        photoThumbKey: `tenants/${tenantA.tenantId}/order-messages/x-thumb.jpg`,
        photoWidth: 10,
        photoHeight: 10,
      }),
    ).resolves.toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // M3-2: cambi da confermare e domande «sì / no»
  // ---------------------------------------------------------------------------

  const snapshot = { lines: [], totalMinor: 10000 };

  it('la richiesta di cambi: chi compra tocca solo quella del suo ordine', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const other = await onlineOrder(tenantA.tenantId, stranger);
    await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, async (tx) => {
      for (const target of [order, other]) {
        await tx.orderChangeRequest.create({
          data: {
            tenantId: tenantA.tenantId,
            orderId: target.id,
            status: 'ASKED',
            before: snapshot,
            after: snapshot,
            round: 1,
            askedAt: new Date(),
          },
        });
      }
    });
    const seen = await withBuyerOrderContext(
      db,
      { tenantId: tenantA.tenantId, userId: buyer.id, orderId: order.id },
      async (tx) => {
        const visible = await tx.orderChangeRequest.findMany({
          where: { tenantId: tenantA.tenantId },
          select: { orderId: true },
        });
        const touched = await tx.orderChangeRequest.updateMany({
          where: { tenantId: tenantA.tenantId, orderId: other.id },
          data: { status: 'CONFIRMED', answeredAt: new Date() },
        });
        const own = await tx.orderChangeRequest.updateMany({
          where: { tenantId: tenantA.tenantId, orderId: order.id },
          data: { status: 'DECLINED', answeredAt: new Date() },
        });
        return {
          visible: visible.map((row) => row.orderId),
          touched: touched.count,
          own: own.count,
        };
      },
    );
    expect(seen).toEqual({ visible: [order.id], touched: 0, own: 1 });
    // Dall'altra fioreria non si vede niente.
    const fromB = await withTenantContext(db, { tenantId: tenantB.tenantId, userId: null }, (tx) =>
      tx.orderChangeRequest.count({ where: { orderId: { in: [order.id, other.id] } } }),
    );
    expect(fromB).toBe(0);
  });

  it('la richiesta di cambi: stati, fotografie e testi dentro i limiti', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const create = (data: Record<string, unknown>) =>
      withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.orderChangeRequest.create({
          data: { tenantId: tenantA.tenantId, orderId: order.id, before: snapshot, ...data },
        }),
      );
    // Chiesta senza la fotografia di dopo, risposta senza data, stato sconosciuto, testi lunghi.
    await expect(create({ status: 'ASKED', round: 1, askedAt: new Date() })).rejects.toThrow();
    await expect(
      create({ status: 'DECLINED', after: snapshot, round: 1, askedAt: new Date() }),
    ).rejects.toThrow();
    await expect(create({ status: 'MAYBE' })).rejects.toThrow();
    await expect(create({ before: [] })).rejects.toThrow();
    await expect(create({ message: 'x'.repeat(501) })).rejects.toThrow();
    await expect(create({ declineReason: '' })).rejects.toThrow();
    await expect(create({})).resolves.toMatchObject({ status: 'EDITING', round: 0 });
  });

  it('domanda e risposta: la domanda della fioreria, una risposta di chi compra, dello stesso ordine', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const other = await onlineOrder(tenantA.tenantId, buyer);
    const shopInsert = (data: Record<string, unknown>) =>
      withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.orderMessage.create({
          data: { tenantId: tenantA.tenantId, submitKey: randomUUID(), ...data } as never,
        }),
      );
    const question = await shopInsert({
      orderId: order.id,
      authorKind: 'SHOP',
      kind: 'QUESTION',
      body: '¿Te parece el sábado?',
    });
    // Una domanda la scrive la fioreria e ha il testo.
    await expect(
      shopInsert({ orderId: order.id, authorKind: 'BUYER', kind: 'QUESTION', body: '¿Sí?' }),
    ).rejects.toThrow();
    await expect(
      shopInsert({ orderId: order.id, authorKind: 'SHOP', kind: 'QUESTION', body: '' }),
    ).rejects.toThrow();
    const answer = (orderId: string, data: Record<string, unknown> = {}) =>
      withBuyerOrderContext(db, { tenantId: tenantA.tenantId, userId: buyer.id, orderId }, (tx) =>
        tx.orderMessage.create({
          data: {
            tenantId: tenantA.tenantId,
            orderId,
            authorKind: 'BUYER',
            authorUserId: buyer.id,
            kind: 'ANSWER',
            answer: 'YES',
            answersMessageId: question.id,
            submitKey: randomUUID(),
            ...data,
          } as never,
        }),
      );
    // La risposta non ha testo, ha «YES» o «NO» e risponde a una domanda dello stesso ordine.
    await expect(answer(order.id, { body: 'Sí' })).rejects.toThrow();
    await expect(answer(order.id, { answer: 'MAYBE' })).rejects.toThrow();
    await expect(answer(other.id)).rejects.toSatisfy(isForeignKeyViolation);
    await expect(answer(order.id)).resolves.toBeDefined();
    // Una risposta per domanda.
    await expect(answer(order.id, { answer: 'NO' })).rejects.toThrow();
  });

  it('prove di pagamento (M3-3): chi compra vede e tocca solo quelle del suo ordine', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const other = await onlineOrder(tenantA.tenantId, stranger);
    const proofKey = (orderId: string) =>
      `tenants/${tenantA.tenantId}/order-payment-proofs/${orderId}-${randomUUID()}.jpg`;
    await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, async (tx) => {
      for (const [target, owner] of [
        [order, buyer],
        [other, stranger],
      ] as const) {
        await tx.orderPaymentProof.create({
          data: {
            tenantId: tenantA.tenantId,
            orderId: target.id,
            buyerUserId: owner.id,
            amountMinor: 5000,
            photoKey: proofKey(target.id),
            photoThumbKey: proofKey(target.id),
            photoWidth: 800,
            photoHeight: 600,
            submitKey: randomUUID(),
          },
        });
      }
    });
    const seen = await withBuyerOrderContext(
      db,
      { tenantId: tenantA.tenantId, userId: buyer.id, orderId: order.id },
      async (tx) => {
        const visible = await tx.orderPaymentProof.findMany({
          where: { tenantId: tenantA.tenantId },
          select: { orderId: true },
        });
        const touched = await tx.orderPaymentProof.updateMany({
          where: { tenantId: tenantA.tenantId, orderId: other.id },
          data: { note: 'cambiada' },
        });
        return { visible: visible.map((row) => row.orderId), touched: touched.count };
      },
    );
    expect(seen).toEqual({ visible: [order.id], touched: 0 });
    const fromB = await withTenantContext(db, { tenantId: tenantB.tenantId, userId: null }, (tx) =>
      tx.orderPaymentProof.count({ where: { orderId: { in: [order.id, other.id] } } }),
    );
    expect(fromB).toBe(0);
  });

  it('prove di pagamento (M3-3): foto nella cartella della fioreria, stato coerente', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const key = `tenants/${tenantA.tenantId}/order-payment-proofs/${order.id}.jpg`;
    const base = {
      tenantId: tenantA.tenantId,
      orderId: order.id,
      buyerUserId: buyer.id,
      amountMinor: 5000,
      photoKey: key,
      photoThumbKey: key,
      photoWidth: 800,
      photoHeight: 600,
    };
    const create = (data: Record<string, unknown>) =>
      withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.orderPaymentProof.create({ data: { ...base, submitKey: randomUUID(), ...data } }),
      );
    // Foto di un'altra fioreria, importo a zero, stati senza i loro dati, testi lunghi.
    await expect(
      create({ photoKey: `tenants/${tenantB.tenantId}/order-payment-proofs/x.jpg` }),
    ).rejects.toThrow();
    await expect(create({ amountMinor: 0 })).rejects.toThrow();
    await expect(create({ status: 'REJECTED', reviewedAt: new Date() })).rejects.toThrow();
    await expect(create({ status: 'CONFIRMED', reviewedAt: new Date() })).rejects.toThrow();
    await expect(create({ status: 'MAYBE' })).rejects.toThrow();
    await expect(create({ note: 'x'.repeat(301) })).rejects.toThrow();
    await expect(
      create({ status: 'REJECTED', rejectReason: 'No llegó', reviewedAt: new Date() }),
    ).resolves.toMatchObject({ status: 'REJECTED' });
    await expect(create({})).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('contanti (M3-3): uno in attesa per ordine, stato coerente; rimborso negativo e mai stornato', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const membership = await withSystemContext(db, { reason: 'test: membro' }, (tx) =>
      tx.membership.findFirstOrThrow({
        where: { tenantId: tenantA.tenantId },
        select: { id: true },
      }),
    );
    const collect = (data: Record<string, unknown> = {}) =>
      withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.orderCashCollection.create({
          data: {
            tenantId: tenantA.tenantId,
            orderId: order.id,
            collectedByMembershipId: membership.id,
            amountMinor: 5000,
            submitKey: randomUUID(),
            ...data,
          },
        }),
      );
    await expect(collect()).resolves.toMatchObject({ status: 'PENDING' });
    // Il secondo in attesa sullo stesso ordine no; uno rifiutato sì.
    await expect(collect()).rejects.toThrow();
    await expect(
      collect({ status: 'REJECTED', rejectReason: 'No cuadra', reviewedAt: new Date() }),
    ).resolves.toMatchObject({ status: 'REJECTED' });
    await expect(collect({ status: 'REJECTED', reviewedAt: new Date() })).rejects.toThrow();
    // Il rimborso è negativo e senza pagamento collegato; positivo o legato a un pagamento no.
    const pay = (data: Record<string, unknown>) =>
      withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.orderPayment.create({
          data: {
            tenantId: tenantA.tenantId,
            orderId: order.id,
            method: 'TRANSFER',
            paidOn: new Date('2026-12-01T00:00:00Z'),
            ...data,
          },
          select: { id: true },
        } as never),
      );
    const deposit = await pay({ kind: 'DEPOSIT', amountMinor: 5000 });
    await expect(pay({ kind: 'REFUND', amountMinor: 3000 })).rejects.toThrow();
    await expect(
      pay({ kind: 'REFUND', amountMinor: -3000, reversedPaymentId: deposit.id }),
    ).rejects.toThrow();
    await expect(pay({ kind: 'REFUND', amountMinor: -3000 })).resolves.toBeTruthy();
  });

  it('«Scarica i miei dati»: le prove della persona, senza foto né ID', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    const key = `tenants/${tenantA.tenantId}/order-payment-proofs/${order.id}-data.jpg`;
    await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.orderPaymentProof.create({
        data: {
          tenantId: tenantA.tenantId,
          orderId: order.id,
          buyerUserId: buyer.id,
          amountMinor: 4200,
          note: 'SPEI de las 10',
          photoKey: key,
          photoThumbKey: key,
          photoWidth: 800,
          photoHeight: 600,
          submitKey: randomUUID(),
        },
      }),
    );
    const rows = await withUserContext(
      db,
      buyer.id,
      (tx) =>
        tx.$queryRaw<{ amount_minor: number; note: string; currency: string }[]>`
        SELECT amount_minor, note, currency FROM app_buyer_order_payment_proofs()`,
    );
    expect(rows).toContainEqual({ amount_minor: 4200, note: 'SPEI de las 10', currency: 'MXN' });
    const strangers = await withUserContext(
      db,
      stranger.id,
      (tx) => tx.$queryRaw<{ note: string }[]>`SELECT note FROM app_buyer_order_payment_proofs()`,
    );
    expect(strangers.map((row) => row.note)).not.toContain('SPEI de las 10');
  });

  it('«I miei ordini» dice quali ordini hanno cambi da confermare', async () => {
    const order = await onlineOrder(tenantA.tenantId, buyer);
    await withSystemContext(db, { reason: 'test: ordine da accettare con cambi' }, async (tx) => {
      await tx.order.update({ where: { id: order.id }, data: { status: 'PENDING_ACCEPTANCE' } });
      await tx.orderChangeRequest.create({
        data: {
          tenantId: order.tenantId,
          orderId: order.id,
          status: 'ASKED',
          before: snapshot,
          after: snapshot,
          round: 1,
          askedAt: new Date(),
        },
      });
    });
    const toConfirm = async () => {
      const rows = await withUserContext(
        db,
        buyer.id,
        (tx) =>
          tx.$queryRaw<{ order_id: string; changes_to_confirm: boolean }[]>`
          SELECT order_id, changes_to_confirm FROM app_buyer_orders()`,
      );
      return rows.find((row) => row.order_id === order.id)?.changes_to_confirm;
    };
    expect(await toConfirm()).toBe(true);
    await withSystemContext(db, { reason: 'test: cambi confermati' }, (tx) =>
      tx.orderChangeRequest.update({
        where: { tenantId_orderId: { tenantId: order.tenantId, orderId: order.id } },
        data: { status: 'CONFIRMED', answeredAt: new Date() },
      }),
    );
    expect(await toConfirm()).toBe(false);
  });
});

describe('richieste dei servizi: la guardia di chi compra (ADR-089)', () => {
  let buyer: TestUser;
  let stranger: TestUser;
  let serviceA: string;
  let mine: string;
  let another: string;
  let otherShop: string;
  let requestNumber = 0;

  /** Un servizio della fioreria (fixture di sistema). */
  async function service(tenantId: string, kind = 'EVENT', name: string | null = null) {
    return withSystemContext(db, { reason: 'test fixture: storefront service' }, (tx) =>
      tx.storefrontService.create({
        data: { tenantId, kind, name, isPublished: true },
        select: { id: true },
      }),
    );
  }

  /** Una richiesta di `user` sul servizio (fixture di sistema). */
  async function request(tenantId: string, serviceId: string, user: TestUser | null) {
    requestNumber += 1;
    const number = requestNumber;
    const row = await withSystemContext(db, { reason: 'test fixture: service request' }, (tx) =>
      tx.serviceRequest.create({
        data: {
          tenantId,
          number,
          serviceId,
          kind: 'EVENT',
          buyerUserId: user?.id ?? null,
          currency: 'MXN',
          contactPhone: '+524495550123',
          submitKey: randomUUID(),
        },
        select: { id: true },
      }),
    );
    return row.id;
  }

  beforeAll(async () => {
    buyer = await createTestUser(db);
    stranger = await createTestUser(db);
    serviceA = (await service(tenantA.tenantId)).id;
    const serviceB = (await service(tenantB.tenantId)).id;
    mine = await request(tenantA.tenantId, serviceA, buyer);
    another = await request(tenantA.tenantId, serviceA, stranger);
    otherShop = await request(tenantB.tenantId, serviceB, buyer);
  });

  it('la guardia è RESTRICTIVE, per tutti i comandi, sulle sole tabelle della richiesta', async () => {
    const policies = await withSystemContext(
      db,
      { reason: 'test: guardia richieste' },
      (tx) =>
        tx.$queryRaw<{ tablename: string; cmd: string; permissive: string }[]>`
        SELECT tablename, cmd, permissive FROM pg_policies
        WHERE schemaname = 'public' AND policyname = 'buyer_request_guard'
        ORDER BY tablename`,
    );
    expect(policies.map((policy) => policy.tablename)).toEqual([
      'CareBookingRequest',
      // M7-1: l'abbonamento della richiesta, le sue voci e i salti; il piano del preventivo.
      'CustomerSubscription',
      // M7-2: le pause e i cambi dell'abbonamento, tramite l'abbonamento.
      'CustomerSubscriptionChange',
      'CustomerSubscriptionLine',
      'CustomerSubscriptionPause',
      'CustomerSubscriptionSkip',
      'Quote',
      'QuoteLine',
      'QuoteWeeklyPlan',
      'ServiceRequest',
      'ServiceRequestBuyerRead',
      'ServiceRequestMessage',
      'ServiceRequestNotice',
      'ServiceRequestPhoto',
    ]);
    expect(policies.every((p) => p.cmd === 'ALL' && p.permissive === 'RESTRICTIVE')).toBe(true);
  });

  it('con la guardia si vede e si tocca solo quella richiesta; senza, la fioreria vede tutto', async () => {
    const scope = { tenantId: tenantA.tenantId, userId: buyer.id, requestId: mine };
    const guarded = await withBuyerRequestContext(db, scope, async (tx) => {
      const visible = await tx.serviceRequest.findMany({
        where: { tenantId: tenantA.tenantId },
        select: { id: true },
      });
      const touched = await tx.serviceRequest.updateMany({
        where: { tenantId: tenantA.tenantId, id: another },
        data: { status: 'CANCELLED' },
      });
      return { visible: visible.map((row) => row.id), touched: touched.count };
    });
    expect(guarded).toEqual({ visible: [mine], touched: 0 });

    const photo = (requestId: string) => ({
      tenantId: tenantA.tenantId,
      requestId,
      photoKey: `tenants/${tenantA.tenantId}/service-requests/${requestId}-a.jpg`,
      photoThumbKey: `tenants/${tenantA.tenantId}/service-requests/${requestId}-a-thumb.jpg`,
      photoWidth: 800,
      photoHeight: 600,
    });
    await expect(
      withBuyerRequestContext(db, scope, (tx) =>
        tx.serviceRequestPhoto.create({ data: photo(another) }),
      ),
    ).rejects.toSatisfy(isRlsViolation);
    await withBuyerRequestContext(db, scope, (tx) =>
      tx.serviceRequestPhoto.create({ data: photo(mine) }),
    );

    const shop = await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
      tx.serviceRequest.count({
        where: { tenantId: tenantA.tenantId, id: { in: [mine, another] } },
      }),
    );
    expect(shop).toBe(2);
  });

  it('la fioreria di una richiesta la dà solo a chi l’ha fatta', async () => {
    const shopOf = (user: TestUser, requestId: string) =>
      withUserContext(
        db,
        user.id,
        (tx) =>
          tx.$queryRaw<{ tenant_id: string; shop_active: boolean }[]>`
          SELECT tenant_id, shop_active FROM app_buyer_request_shop(${requestId}::uuid)`,
      );
    expect(await shopOf(buyer, mine)).toEqual([{ tenant_id: tenantA.tenantId, shop_active: true }]);
    expect(await shopOf(buyer, otherShop)).toEqual([
      { tenant_id: tenantB.tenantId, shop_active: true },
    ]);
    expect(await shopOf(buyer, another)).toEqual([]);
    expect(await shopOf(stranger, mine)).toEqual([]);

    const listed = await withUserContext(
      db,
      buyer.id,
      (tx) =>
        tx.$queryRaw<{ request_id: string }[]>`SELECT request_id FROM app_buyer_service_requests()`,
    );
    expect(listed.map((row) => row.request_id).sort()).toEqual([mine, otherShop].sort());
    const anonymous = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      (tx) =>
        tx.$queryRaw<{ request_id: string }[]>`SELECT request_id FROM app_buyer_service_requests()`,
    );
    expect(anonymous).toEqual([]);
  });

  it('CHECK: un predefinito per tipo, il nome solo ai servizi della fioreria, foto nella cartella', async () => {
    await expect(service(tenantA.tenantId, 'EVENT')).rejects.toThrow();
    await expect(service(tenantA.tenantId, 'CUSTOM', null)).rejects.toThrow();
    await expect(service(tenantA.tenantId, 'VENUE', 'Con nombre')).rejects.toThrow();
    await service(tenantA.tenantId, 'CUSTOM', 'Coronas');
    await service(tenantA.tenantId, 'CUSTOM', 'Arreglos para iglesia');
    await expect(
      withSystemContext(db, { reason: 'test: foto fuori cartella' }, (tx) =>
        tx.serviceRequestPhoto.create({
          data: {
            tenantId: tenantA.tenantId,
            requestId: mine,
            photoKey: `tenants/${tenantB.tenantId}/service-requests/x.jpg`,
            photoThumbKey: `tenants/${tenantB.tenantId}/service-requests/x-thumb.jpg`,
            photoWidth: 10,
            photoHeight: 10,
          },
        }),
      ),
    ).rejects.toThrow();
    // Rifiutata ⇔ con il motivo.
    await expect(
      withSystemContext(db, { reason: 'test: rifiuto senza motivo' }, (tx) =>
        tx.serviceRequest.update({ where: { id: mine }, data: { status: 'DECLINED' } }),
      ),
    ).rejects.toThrow();
    // M5-2: il motivo del «No, gracias» solo con la data, al massimo 300 caratteri.
    await expect(
      withSystemContext(db, { reason: 'test: motivo senza data' }, (tx) =>
        tx.serviceRequest.update({ where: { id: mine }, data: { quoteDeclineReason: 'Caro' } }),
      ),
    ).rejects.toThrow();
    await expect(
      withSystemContext(db, { reason: 'test: motivo lungo' }, (tx) =>
        tx.serviceRequest.update({
          where: { id: mine },
          data: { quoteDeclinedAt: new Date(), quoteDeclineReason: 'x'.repeat(301) },
        }),
      ),
    ).rejects.toThrow();
  });

  describe('M5-2: preventivo e messaggi della richiesta', () => {
    let customerA: string;

    /** Un preventivo della fioreria A, legato o no a una richiesta (fixture di sistema). */
    async function quote(serviceRequestId: string | null, status = 'DRAFT') {
      return withSystemContext(db, { reason: 'test fixture: quote' }, async (tx) => {
        const last = await tx.quote.aggregate({
          where: { tenantId: tenantA.tenantId },
          _max: { number: true },
        });
        const row = await tx.quote.create({
          data: {
            tenantId: tenantA.tenantId,
            number: (last._max.number ?? 0) + 1,
            customerId: customerA,
            currency: 'MXN',
            status: status as 'DRAFT',
            serviceRequestId,
          },
          select: { id: true },
        });
        await tx.quoteLine.create({
          data: {
            tenantId: tenantA.tenantId,
            quoteId: row.id,
            kind: 'CUSTOM',
            description: 'Centro de mesa',
            quantity: 1,
            unitPriceMinor: 10000,
            lineTotalMinor: 10000,
          },
        });
        return row.id;
      });
    }

    function message(requestId: string, extra: Record<string, unknown> = {}) {
      return {
        tenantId: tenantA.tenantId,
        requestId,
        authorKind: 'BUYER' as const,
        authorUserId: buyer.id,
        body: 'Hola',
        submitKey: randomUUID(),
        ...extra,
      };
    }

    beforeAll(async () => {
      customerA = (
        await withSystemContext(db, { reason: 'test fixture: customer' }, (tx) =>
          tx.customer.create({
            data: { tenantId: tenantA.tenantId, displayName: 'Cliente richiesta' },
            select: { id: true },
          }),
        )
      ).id;
    });

    it('con la guardia, solo il preventivo della richiesta e le sue righe', async () => {
      const ours = await quote(mine, 'SENT');
      const theirs = await quote(another, 'SENT');
      const loose = await quote(null);
      const scope = { tenantId: tenantA.tenantId, userId: buyer.id, requestId: mine };
      const seen = await withBuyerRequestContext(db, scope, async (tx) => {
        const quotes = await tx.quote.findMany({
          where: { tenantId: tenantA.tenantId, id: { in: [ours, theirs, loose] } },
          select: { id: true },
        });
        const lines = await tx.quoteLine.findMany({
          where: { tenantId: tenantA.tenantId, quoteId: { in: [ours, theirs, loose] } },
          select: { quoteId: true },
        });
        const touched = await tx.quote.updateMany({
          where: { tenantId: tenantA.tenantId, id: { in: [theirs, loose] } },
          data: { status: 'ACCEPTED' },
        });
        return {
          quotes: quotes.map((row) => row.id),
          lines: lines.map((row) => row.quoteId),
          touched: touched.count,
        };
      });
      expect(seen).toEqual({ quotes: [ours], lines: [ours], touched: 0 });
      // Senza guardia la fioreria vede tutti i suoi preventivi, come sempre.
      const shop = await withTenantContext(db, { tenantId: tenantA.tenantId, userId: null }, (tx) =>
        tx.quoteLine.count({
          where: { tenantId: tenantA.tenantId, quoteId: { in: [ours, theirs, loose] } },
        }),
      );
      expect(shop).toBe(3);
      // Un solo preventivo aperto per richiesta: un secondo inviato no, uno annullato sì.
      await expect(quote(mine, 'DRAFT')).rejects.toThrow();
      await quote(mine, 'CANCELLED');
      await quote(null, 'DRAFT');
    });

    it('messaggi: guardia, CHECK, avvisi e le funzioni di chi compra', async () => {
      const scope = { tenantId: tenantA.tenantId, userId: buyer.id, requestId: mine };
      await expect(
        withBuyerRequestContext(db, scope, (tx) =>
          tx.serviceRequestMessage.create({ data: message(another) }),
        ),
      ).rejects.toSatisfy(isRlsViolation);
      await withBuyerRequestContext(db, scope, async (tx) => {
        await tx.serviceRequestMessage.create({ data: message(mine) });
        await tx.serviceRequestNotice.create({
          data: { tenantId: tenantA.tenantId, requestId: mine, kind: 'MESSAGE_TO_SHOP' },
        });
      });
      await expect(
        withBuyerRequestContext(db, scope, (tx) =>
          tx.serviceRequestNotice.create({
            data: { tenantId: tenantA.tenantId, requestId: another, kind: 'MESSAGE_TO_SHOP' },
          }),
        ),
      ).rejects.toSatisfy(isRlsViolation);

      const system = (data: ReturnType<typeof message>) =>
        withSystemContext(db, { reason: 'test: CHECK messaggi' }, (tx) =>
          tx.serviceRequestMessage.create({ data }),
        );
      // Vuoto, troppo lungo, «letto» su un messaggio della fioreria, foto fuori cartella.
      await expect(system(message(mine, { body: '' }))).rejects.toThrow();
      await expect(system(message(mine, { body: 'x'.repeat(2001) }))).rejects.toThrow();
      await expect(
        system(message(mine, { authorKind: 'SHOP', readByShopAt: new Date() })),
      ).rejects.toThrow();
      await expect(
        system(
          message(mine, {
            body: '',
            photoKey: `tenants/${tenantA.tenantId}/order-messages/x.jpg`,
            photoThumbKey: `tenants/${tenantA.tenantId}/order-messages/x-thumb.jpg`,
            photoWidth: 10,
            photoHeight: 10,
          }),
        ),
      ).rejects.toThrow();
      await system(
        message(mine, {
          body: '',
          photoKey: `tenants/${tenantA.tenantId}/service-request-messages/x.jpg`,
          photoThumbKey: `tenants/${tenantA.tenantId}/service-request-messages/x-thumb.jpg`,
          photoWidth: 10,
          photoHeight: 10,
        }),
      );
      await expect(
        withSystemContext(db, { reason: 'test: tipo di avviso' }, (tx) =>
          tx.serviceRequestNotice.create({
            data: { tenantId: tenantA.tenantId, requestId: mine, kind: 'STEP_DELIVERED' },
          }),
        ),
      ).rejects.toThrow();

      // Due messaggi della fioreria: nuovi per chi compra finché non legge.
      await system(message(mine, { authorKind: 'SHOP', authorUserId: null, body: 'Uno' }));
      await system(message(mine, { authorKind: 'SHOP', authorUserId: null, body: 'Dos' }));
      const unread = () =>
        withUserContext(
          db,
          buyer.id,
          (tx) =>
            tx.$queryRaw<{ request_id: string; new_messages: number }[]>`
            SELECT request_id, new_messages FROM app_buyer_service_requests()`,
        );
      expect((await unread()).find((row) => row.request_id === mine)?.new_messages).toBe(2);
      await withBuyerRequestContext(db, scope, (tx) =>
        tx.serviceRequestBuyerRead.create({
          data: { tenantId: tenantA.tenantId, requestId: mine, userId: buyer.id },
        }),
      );
      expect((await unread()).find((row) => row.request_id === mine)?.new_messages).toBe(0);

      // I messaggi scritti dalla persona, per «Descargar mis datos»: solo i suoi.
      const exported = await withUserContext(
        db,
        buyer.id,
        (tx) =>
          tx.$queryRaw<{ body: string; has_photo: boolean }[]>`
          SELECT body, has_photo FROM app_buyer_service_request_messages()`,
      );
      expect(exported.map((row) => [row.body, row.has_photo])).toEqual([
        ['Hola', false],
        ['', true],
      ]);
      const strangerExport = await withUserContext(
        db,
        stranger.id,
        (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM app_buyer_service_request_messages()`,
      );
      expect(strangerExport).toEqual([]);
    });

    it('le foto dei messaggi si cancellano solo 30 giorni dopo la chiusura', async () => {
      const closed = await request(tenantA.tenantId, serviceA, buyer);
      const photoMessage = await withSystemContext(
        db,
        { reason: 'test: foto da cancellare' },
        (tx) =>
          tx.serviceRequestMessage.create({
            data: message(closed, {
              body: '',
              photoKey: `tenants/${tenantA.tenantId}/service-request-messages/old.jpg`,
              photoThumbKey: `tenants/${tenantA.tenantId}/service-request-messages/old-thumb.jpg`,
              photoWidth: 10,
              photoHeight: 10,
            }),
            select: { id: true },
          }),
      );
      const purge = () =>
        withSystemContext(
          db,
          { reason: 'test: foto da cancellare' },
          (tx) =>
            tx.$queryRaw<{ message_id: string }[]>`
          SELECT message_id FROM app_service_request_message_photos_to_purge(30, 1000)`,
        );
      expect((await purge()).map((row) => row.message_id)).not.toContain(photoMessage.id);
      await withSystemContext(db, { reason: 'test: chiusa da 31 giorni' }, (tx) =>
        tx.serviceRequest.update({
          where: { id: closed },
          data: {
            status: 'CLOSED',
            statusChangedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
          },
        }),
      );
      expect((await purge()).map((row) => row.message_id)).toContain(photoMessage.id);
    });

    it('una foto tolta e non ancora cancellata si riprova subito, anche a richiesta aperta', async () => {
      const open = await request(tenantA.tenantId, serviceA, buyer);
      const removed = await withSystemContext(db, { reason: 'test: foto tolta' }, (tx) =>
        tx.serviceRequestMessage.create({
          data: message(open, {
            body: '',
            photoKey: `tenants/${tenantA.tenantId}/service-request-messages/removed.jpg`,
            photoThumbKey: `tenants/${tenantA.tenantId}/service-request-messages/removed-thumb.jpg`,
            photoWidth: 10,
            photoHeight: 10,
            photoRemovedAt: new Date(),
          }),
          select: { id: true },
        }),
      );
      const purge = await withSystemContext(
        db,
        { reason: 'test: foto da cancellare' },
        (tx) =>
          tx.$queryRaw<{ message_id: string }[]>`
          SELECT message_id FROM app_service_request_message_photos_to_purge(30, 1000)`,
      );
      expect(purge.map((row) => row.message_id)).toContain(removed.id);
    });
  });

  describe('M6-1: la prenotazione di Floral Care della richiesta (ADR-090)', () => {
    const SLOT = '01936f3e-0000-7000-8000-0000000000a1';

    /** Una prenotazione valida della richiesta, con le modifiche di `extra`. */
    function booking(requestId: string, extra: Record<string, unknown> = {}) {
      return {
        tenantId: tenantA.tenantId,
        requestId,
        plantsSmall: 6,
        plantsLarge: 1,
        frequency: 'MONTHLY_1' as const,
        slotIds: [SLOT],
        startDate: new Date('2027-01-04'),
        currency: 'MXN',
        visitFeeMinor: 45000,
        careMinor: 10000,
        travelSurchargeMinor: 5000,
        perVisitMinor: 60000,
        monthMinMinor: 60000,
        monthMaxMinor: 60000,
        ...extra,
      };
    }

    function create(data: ReturnType<typeof booking>) {
      return withSystemContext(db, { reason: 'test: prenotazione' }, (tx) =>
        tx.careBookingRequest.create({ data, select: { id: true } }),
      );
    }

    it('i CHECK: almeno una pianta, fasce giuste, prezzo coerente, termini e proposta', async () => {
      const ownRequest = await request(tenantA.tenantId, serviceA, buyer);
      const bad = [
        { plantsSmall: 0, plantsLarge: 0 },
        { plantsSmall: 501 },
        { slotIds: [] },
        { slotIds: [SLOT, '01936f3e-0000-7000-8000-0000000000a2'] },
        { perVisitMinor: 59999 },
        { monthMinMinor: 70000 },
        { termsText: 'Términos' },
        { termsAcceptedAt: new Date() },
        { proposalRound: 1 },
        { proposalMessage: 'Otro día' },
        { proposalAnswer: 'ACCEPTED', proposalAnsweredAt: new Date() },
        {
          proposalRound: 1,
          proposedAt: new Date(),
          proposalAnswer: 'ACCEPTED',
          proposalAnsweredAt: new Date(),
          proposalDeclineReason: 'No me queda',
        },
      ];
      for (const extra of bad) {
        await expect(create(booking(ownRequest, extra))).rejects.toThrow(
          /CareBookingRequest_(values|proposal|schedule)_check/,
        );
      }
      // Settimanale con tre giorni, termini accettati e una proposta rifiutata con il motivo: va.
      const ok = await create(
        booking(ownRequest, {
          frequency: 'WEEKLY',
          slotIds: [
            SLOT,
            '01936f3e-0000-7000-8000-0000000000a2',
            '01936f3e-0000-7000-8000-0000000000a3',
          ],
          monthMinMinor: 240000,
          monthMaxMinor: 300000,
          termsText: 'Términos de la florería',
          termsAcceptedAt: new Date(),
          proposalRound: 1,
          proposedAt: new Date(),
          proposalAnswer: 'DECLINED',
          proposalAnsweredAt: new Date(),
          proposalDeclineReason: 'Ese día trabajo',
        }),
      );
      expect(ok.id).toBeTruthy();
      // Una per richiesta.
      await expect(create(booking(ownRequest))).rejects.toThrow();
    });

    it('M6-2b: con le date scelte a mano da 1 a 12 date in ordine, ognuna con la sua fascia', async () => {
      const ownRequest = await request(tenantA.tenantId, serviceA, buyer);
      const SLOT2 = '01936f3e-0000-7000-8000-0000000000a2';
      const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
      const custom = (extra: Record<string, unknown> = {}) =>
        booking(ownRequest, {
          frequency: 'CUSTOM',
          slotIds: [SLOT, SLOT2],
          customDates: [day('2027-01-04'), day('2027-01-07')],
          startDate: day('2027-01-04'),
          monthMinMinor: null,
          monthMaxMinor: null,
          ...extra,
        });
      const thirteen = Array.from({ length: 13 }, (_, index) =>
        day(`2027-02-${String(index + 1).padStart(2, '0')}`),
      );
      const bad = [
        { customDates: [], slotIds: [] },
        // Una data senza la sua fascia.
        { slotIds: [SLOT] },
        // Non in ordine, o un giorno ripetuto.
        { customDates: [day('2027-01-07'), day('2027-01-04')], startDate: day('2027-01-07') },
        { customDates: [day('2027-01-04'), day('2027-01-04')] },
        // Il primo giorno è la prima data.
        { startDate: day('2027-01-05') },
        // Niente prezzo al mese: conta il totale delle date.
        { monthMinMinor: 120000, monthMaxMinor: 120000 },
        {
          customDates: thirteen,
          slotIds: thirteen.map(() => SLOT),
          startDate: thirteen[0],
        },
      ];
      for (const extra of bad) {
        await expect(create(custom(extra))).rejects.toThrow(/CareBookingRequest_schedule_check/);
      }
      // Le altre frequenze non hanno date e vogliono il prezzo al mese.
      await expect(
        create(booking(ownRequest, { customDates: [day('2027-01-04')] })),
      ).rejects.toThrow(/CareBookingRequest_schedule_check/);
      await expect(
        create(booking(ownRequest, { monthMinMinor: null, monthMaxMinor: null })),
      ).rejects.toThrow(/CareBookingRequest_schedule_check/);
      const ok = await create(custom());
      expect(ok.id).toBeTruthy();
    });

    it('con la guardia, chi compra vede e cambia solo la prenotazione della sua richiesta', async () => {
      const ours = await request(tenantA.tenantId, serviceA, buyer);
      const theirs = await request(tenantA.tenantId, serviceA, stranger);
      const oursId = (await create(booking(ours))).id;
      const theirsId = (await create(booking(theirs))).id;
      const scope = { tenantId: tenantA.tenantId, userId: buyer.id, requestId: ours };
      const seen = await withBuyerRequestContext(db, scope, async (tx) => {
        const rows = await tx.careBookingRequest.findMany({
          where: { tenantId: tenantA.tenantId, id: { in: [oursId, theirsId] } },
          select: { id: true },
        });
        const touched = await tx.careBookingRequest.updateMany({
          where: { tenantId: tenantA.tenantId, id: theirsId },
          data: { proposalRound: 0 },
        });
        return { rows: rows.map((row) => row.id), touched: touched.count };
      });
      expect(seen).toEqual({ rows: [oursId], touched: 0 });
      // La fioreria B non vede quelle di A.
      const fromB = await withTenantContext(
        db,
        { tenantId: tenantB.tenantId, userId: null },
        (tx) => tx.careBookingRequest.count({ where: { id: { in: [oursId, theirsId] } } }),
      );
      expect(fromB).toBe(0);
    });

    it('le coordinate della richiesta si cancellano dopo 30 giorni, il luogo resta', async () => {
      const old = await request(tenantA.tenantId, serviceA, buyer);
      await withSystemContext(db, { reason: 'test: coordinate vecchie' }, (tx) =>
        tx.serviceRequest.update({
          where: { id: old },
          data: {
            placeId: 'place-old',
            latitude: 21.88,
            longitude: -102.29,
            coordinatesAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
          },
        }),
      );
      await expect(
        withSystemContext(db, { reason: 'test: coordinate a metà' }, (tx) =>
          tx.serviceRequest.update({ where: { id: old }, data: { latitude: null } }),
        ),
      ).rejects.toThrow(/ServiceRequest_coordinates_check/);
      const [purged] = await withSystemContext(
        db,
        { reason: 'test: cancellazione' },
        (tx) =>
          tx.$queryRaw<{ requests_purged: number }[]>`
          SELECT requests_purged FROM app_purge_place_coordinates()`,
      );
      expect(purged!.requests_purged).toBeGreaterThanOrEqual(1);
      const row = await withSystemContext(db, { reason: 'test: dopo' }, (tx) =>
        tx.serviceRequest.findUniqueOrThrow({
          where: { id: old },
          select: { placeId: true, latitude: true, coordinatesAt: true },
        }),
      );
      expect(row).toEqual({ placeId: 'place-old', latitude: null, coordinatesAt: null });
    });

    it("M6-3: l'assistente scelto prenotando porta con sé l'offerta vista", async () => {
      const ownRequest = await request(tenantA.tenantId, serviceA, buyer);
      const bad = [
        { assistant: true },
        { assistant: true, assistantMonthlyCredits: 20 },
        { assistant: true, assistantMonthlyCredits: 0, assistantMonthlyFeeMinor: 0 },
        { assistant: true, assistantMonthlyCredits: 101, assistantMonthlyFeeMinor: 0 },
        { assistant: false, assistantMonthlyCredits: 20, assistantMonthlyFeeMinor: 9900 },
      ];
      for (const extra of bad) {
        await expect(create(booking(ownRequest, extra))).rejects.toThrow(
          /CareBookingRequest_assistant_check/,
        );
      }
      const ok = await create(
        booking(ownRequest, {
          assistant: true,
          assistantMonthlyCredits: 20,
          assistantMonthlyFeeMinor: 9900,
        }),
      );
      expect(ok.id).toBeTruthy();
    });
  });
});

describe('M6-2: il prezzo nuovo del contratto in Mi Floral Care (ADR-090)', () => {
  const snapshot = {
    perVisitMinor: 61000,
    monthMinMinor: 61000,
    monthMaxMinor: 61000,
    plants: { SMALL: 8, MEDIUM: 0, LARGE: 2 },
    parts: {
      visitFeeMinor: 25000,
      careFees: { SMALL: 3000, MEDIUM: 5000, LARGE: 6000 },
      travelSurchargeMinor: 0,
      oneTimeMinor: 0,
      distanceMeters: null,
      outOfRange: false,
    },
  };

  function change(contract: { tenantId: string; subscriptionId: string }, extra = {}) {
    return withSystemContext(db, { reason: 'test fixture: price change' }, (tx) =>
      tx.carePriceChange.create({
        data: {
          tenantId: contract.tenantId,
          subscriptionId: contract.subscriptionId,
          fromPriceVersion: 1,
          before: snapshot,
          after: { ...snapshot, perVisitMinor: 69000 },
          ...extra,
        },
        select: { id: true },
      }),
    );
  }

  function answer(person: TestUser, subscriptionId: string, changeId: string, accept: boolean) {
    return withPortalContext(db, { userId: person.id, subscriptionId }, async (tx) => {
      const rows = await tx.$queryRaw<{ status: string | null }[]>`
        SELECT app_portal_answer_price_change(${changeId}::uuid, ${accept}, ${'Son menos'}) AS status`;
      return rows[0]?.status ?? null;
    });
  }

  it('CHECK, una aperta per contratto; risponde solo chi vede i soldi, una volta', async () => {
    const contract = await careContract(tenantA.tenantId, 'Cliente prezzo nuovo');
    const other = await careContract(tenantA.tenantId, 'Cliente altro prezzo');
    const withMoney = await createTestUser(db);
    const noMoney = await createTestUser(db);
    await grantPortal(contract, withMoney, { onlyContract: true, canSeeMoney: true });
    await grantPortal(contract, noMoney, { onlyContract: true, canSeeMoney: false });

    await expect(change(contract, { declineReason: 'No' })).rejects.toThrow(
      /CarePriceChange_values_check/,
    );
    await expect(change(contract, { status: 'APPLIED' })).rejects.toThrow(
      /CarePriceChange_values_check/,
    );
    const pending = await change(contract);
    await expect(change(contract)).rejects.toThrow();
    const foreign = await change(other);

    // Senza i soldi visibili non si legge e non si risponde.
    const hidden = await withPortalContext(
      db,
      { userId: noMoney.id, subscriptionId: contract.subscriptionId },
      (tx) => tx.carePriceChange.count(),
    );
    expect(hidden).toBe(0);
    expect(await answer(noMoney, contract.subscriptionId, pending.id, true)).toBeNull();

    // Con i soldi: si legge solo quella del proprio contratto.
    const seen = await withPortalContext(
      db,
      { userId: withMoney.id, subscriptionId: contract.subscriptionId },
      (tx) => tx.carePriceChange.findMany({ select: { id: true } }),
    );
    expect(seen).toEqual([{ id: pending.id }]);
    // Quella di un altro contratto non si tocca dal portale di questo.
    expect(await answer(withMoney, contract.subscriptionId, foreign.id, true)).toBeNull();
    expect(await answer(withMoney, contract.subscriptionId, pending.id, true)).toBe('ACCEPTED');
    expect(await answer(withMoney, contract.subscriptionId, pending.id, false)).toBeNull();
    const row = await withSystemContext(db, { reason: 'test: risposta' }, (tx) =>
      tx.carePriceChange.findUniqueOrThrow({
        where: { id: pending.id },
        select: { status: true, answeredByUserId: true, declineReason: true },
      }),
    );
    expect(row).toEqual({
      status: 'ACCEPTED',
      answeredByUserId: withMoney.id,
      declineReason: null,
    });
  });

  it('il «no» gestito e il ritiro dopo la risposta; il lavoro, i dati della persona e il segno', async () => {
    const answered = { answeredAt: new Date() };
    const contract = await careContract(tenantA.tenantId, 'Cliente prezzo gestito');
    // Gestito solo un «no»; chi l'ha gestito solo con la data; mai una risposta in attesa.
    await expect(change(contract, { handledAt: new Date() })).rejects.toThrow(
      /CarePriceChange_values_check/,
    );
    await expect(
      change(contract, { status: 'DECLINED', ...answered, handledById: tenantA.owner.id }),
    ).rejects.toThrow(/CarePriceChange_values_check/);
    await expect(change(contract, answered)).rejects.toThrow(/CarePriceChange_values_check/);
    await expect(change(contract, { status: 'ACCEPTED' })).rejects.toThrow(
      /CarePriceChange_values_check/,
    );
    // Accettato e ritirato a fine contratto: la risposta resta.
    await change(contract, { status: 'WITHDRAWN', ...answered });
    await change(contract, {
      status: 'DECLINED',
      ...answered,
      declineReason: 'Son menos',
      handledAt: new Date(),
      handledById: tenantA.owner.id,
    });

    // Il lavoro di ogni giorno: solo gli accettati di contratti aperti.
    const toApply = await careContract(tenantA.tenantId, 'Cliente da applicare');
    const ended = await careContract(tenantA.tenantId, 'Cliente finito');
    const waiting = await careContract(tenantA.tenantId, 'Cliente in attesa');
    const accepted = await change(toApply, { status: 'ACCEPTED', ...answered });
    await change(ended, { status: 'ACCEPTED', ...answered });
    await change(waiting);
    await withSystemContext(db, { reason: 'test: contratto finito' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: ended.subscriptionId },
        data: { status: 'ENDED', endedAt: new Date(), endDate: new Date() },
      }),
    );
    const candidates = await db.$queryRaw<{ change_id: string; tenant_id: string }[]>`
      SELECT change_id, tenant_id FROM app_care_price_changes_to_apply(500)`;
    expect(candidates).toContainEqual({ change_id: accepted.id, tenant_id: tenantA.tenantId });
    const ids = candidates.map((row) => row.change_id);
    expect(ids).toHaveLength(new Set(ids).size);
    const others = await withSystemContext(db, { reason: 'test: candidati' }, (tx) =>
      tx.carePriceChange.findMany({
        where: { id: { in: ids } },
        select: { status: true, subscription: { select: { status: true } } },
      }),
    );
    expect(
      others.every(
        (row) =>
          row.status === 'ACCEPTED' &&
          (row.subscription.status === 'ACTIVE' || row.subscription.status === 'PAUSED'),
      ),
    ).toBe(true);

    // «Descargar mis datos» e il segno nel conto: solo la persona, solo con i prezzi visibili.
    const person = await createTestUser(db);
    const noMoney = await createTestUser(db);
    await grantPortal(waiting, person, { onlyContract: true, canSeeMoney: true });
    await grantPortal(waiting, noMoney, { onlyContract: true, canSeeMoney: false });
    const pending = await withSystemContext(db, { reason: 'test: in attesa' }, (tx) =>
      tx.carePriceChange.findFirstOrThrow({
        where: { subscriptionId: waiting.subscriptionId, status: 'PENDING' },
        select: { id: true },
      }),
    );
    const flag = (user: TestUser) =>
      withUserContext(db, user.id, async (tx) => {
        const rows = await tx.$queryRaw<
          { subscription_id: string; price_change_pending: boolean }[]
        >`
          SELECT subscription_id, price_change_pending FROM app_buyer_care_contracts()`;
        return rows.find((row) => row.subscription_id === waiting.subscriptionId);
      });
    expect((await flag(person))?.price_change_pending).toBe(true);
    expect((await flag(noMoney))?.price_change_pending).toBe(false);
    expect(await answer(person, waiting.subscriptionId, pending.id, false)).toBe('DECLINED');
    expect((await flag(person))?.price_change_pending).toBe(false);
    const answers = (user: TestUser) =>
      withUserContext(
        db,
        user.id,
        (tx) =>
          tx.$queryRaw<
            { contract_number: number; answer: string; decline_reason: string | null }[]
          >`
          SELECT contract_number, answer, decline_reason FROM app_buyer_care_price_answers()`,
      );
    const mine = await answers(person);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ answer: 'DECLINED', decline_reason: 'Son menos' });
    expect(await answers(noMoney)).toEqual([]);
  });
});

describe('M6-2b: le date scelte a mano dei contratti (ADR-090)', () => {
  function slot(tenantId: string, weekday: number) {
    return withSystemContext(db, { reason: 'test fixture: fascia' }, (tx) =>
      tx.careSlot.create({
        data: { tenantId, weekday, startMinutes: 540, endMinutes: 660, capacity: 2 },
        select: { id: true },
      }),
    );
  }
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

  it('le date della bozza: una per giorno, con una fascia della stessa fioreria, isolate', async () => {
    const contract = await careContract(tenantA.tenantId, 'Cliente date bozza');
    const monday = await slot(tenantA.tenantId, 1);
    const foreign = await slot(tenantB.tenantId, 1);
    const asA = { tenantId: tenantA.tenantId, userId: tenantA.owner.id };
    const asB = { tenantId: tenantB.tenantId, userId: tenantB.owner.id };
    const data = {
      tenantId: tenantA.tenantId,
      subscriptionId: contract.subscriptionId,
      date: day('2027-01-04'),
      slotId: monday.id,
    };
    await withTenantContext(db, asA, (tx) => tx.careContractDate.create({ data }));
    // Lo stesso giorno due volte no.
    await expect(
      withTenantContext(db, asA, (tx) => tx.careContractDate.create({ data })),
    ).rejects.toThrow();
    // La fascia di un'altra fioreria no (FK composita).
    await expect(
      withSystemContext(db, { reason: 'test: fascia di un altro' }, (tx) =>
        tx.careContractDate.create({
          data: { ...data, date: day('2027-01-11'), slotId: foreign.id },
        }),
      ),
    ).rejects.toThrow();
    // L'altra fioreria non le vede e non scrive con l'ID della prima.
    expect(
      await withTenantContext(db, asB, (tx) =>
        tx.careContractDate.count({ where: { subscriptionId: contract.subscriptionId } }),
      ),
    ).toBe(0);
    await expect(
      withTenantContext(db, asB, (tx) =>
        tx.careContractDate.create({ data: { ...data, date: day('2027-01-18') } }),
      ),
    ).rejects.toThrow();
    expect(
      await withTenantContext(db, asA, (tx) =>
        tx.careContractDate.count({ where: { subscriptionId: contract.subscriptionId } }),
      ),
    ).toBe(1);
  });

  it('fino a 4 frequenze offerte; il lavoro di ogni giorno non estende i contratti a date', async () => {
    const settings = (frequencies: ('MONTHLY_1' | 'MONTHLY_2' | 'WEEKLY' | 'CUSTOM')[]) =>
      withSystemContext(db, { reason: 'test: frequenze offerte' }, (tx) =>
        tx.careSettings.upsert({
          where: { tenantId: tenantB.tenantId },
          create: { tenantId: tenantB.tenantId, visitFeeMinor: 25000, frequencies },
          update: { frequencies },
          select: { tenantId: true },
        }),
      );
    await settings(['MONTHLY_1', 'MONTHLY_2', 'WEEKLY', 'CUSTOM']);
    await expect(
      settings(['MONTHLY_1', 'MONTHLY_2', 'WEEKLY', 'CUSTOM', 'CUSTOM']),
    ).rejects.toThrow(/CareSettings_rules_check/);

    const dated = await careContract(tenantA.tenantId, 'Cliente a date');
    const monthly = await careContract(tenantA.tenantId, 'Cliente mensile');
    await withSystemContext(db, { reason: 'test: contratto a date' }, (tx) =>
      tx.customerSubscription.update({
        where: { id: dated.subscriptionId },
        data: { frequency: 'CUSTOM' },
      }),
    );
    const rows = await db.$queryRaw<{ subscription_id: string }[]>`
      SELECT subscription_id FROM app_care_contracts_to_extend(60, 100000)`;
    const ids = rows.map((row) => row.subscription_id);
    expect(ids).toContain(monthly.subscriptionId);
    expect(ids).not.toContain(dated.subscriptionId);
  });
});

describe('la pausa dei contratti di Floral Care (ADR-097)', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00Z`);

  async function visit(contract: { tenantId: string; subscriptionId: string }, iso: string) {
    return withSystemContext(db, { reason: 'test fixture: visita' }, async (tx) => {
      const slot =
        (await tx.careSlot.findFirst({
          where: { tenantId: contract.tenantId, weekday: day(iso).getUTCDay() },
          select: { id: true },
        })) ??
        (await tx.careSlot.create({
          data: {
            tenantId: contract.tenantId,
            weekday: day(iso).getUTCDay(),
            startMinutes: 540,
            endMinutes: 660,
            capacity: 9,
          },
          select: { id: true },
        }));
      return tx.careVisit.create({
        data: {
          tenantId: contract.tenantId,
          subscriptionId: contract.subscriptionId,
          scheduleVersion: 1,
          originalDate: day(iso),
          scheduledDate: day(iso),
          slotId: slot.id,
          startMinutes: 540,
          endMinutes: 660,
          status: 'SCHEDULED',
        },
        select: { id: true },
      });
    });
  }

  function cancel(id: string, cancelReason: 'PAUSE' | 'SHOP') {
    return withSystemContext(db, { reason: 'test fixture: visita annullata' }, (tx) =>
      tx.careVisit.update({ where: { id }, data: { status: 'CANCELLED', cancelReason } }),
    );
  }

  it('una data annullata dalla pausa torna con la stessa versione; una tolta dalla fioreria no', async () => {
    const contract = await careContract(tenantA.tenantId, 'Cliente in pausa');
    const first = await visit(contract, '2027-01-14');
    // Due volte la stessa data e versione: no.
    await expect(visit(contract, '2027-01-14')).rejects.toThrow();
    // Annullata dalla pausa: la data è di nuovo libera, e la nuova visita la occupa.
    await cancel(first.id, 'PAUSE');
    const again = await visit(contract, '2027-01-14');
    expect(again.id).not.toBe(first.id);
    await expect(visit(contract, '2027-01-14')).rejects.toThrow();
    // Annullata dalla fioreria: la data resta occupata (non si rigenera da sola).
    const other = await visit(contract, '2027-01-21');
    await cancel(other.id, 'SHOP');
    await expect(visit(contract, '2027-01-21')).rejects.toThrow();
  });

  it('il portale legge le pause del proprio contratto, non quelle di un altro', async () => {
    const person = await createTestUser(db, { name: 'Cliente della pausa' });
    const own = await careContract(tenantA.tenantId, 'Cliente pausa portale');
    const sibling = await careContract(tenantA.tenantId, 'Altro cliente pausa portale');
    await grantPortal(own, person, { onlyContract: true });
    await withSystemContext(db, { reason: 'test fixture: pause' }, (tx) =>
      tx.customerSubscriptionPause.createMany({
        data: [
          {
            tenantId: own.tenantId,
            subscriptionId: own.subscriptionId,
            startDate: day('2027-01-14'),
            resumeDate: day('2027-02-04'),
            createdByKind: 'SHOP',
          },
          {
            tenantId: own.tenantId,
            subscriptionId: sibling.subscriptionId,
            startDate: day('2027-01-14'),
            resumeDate: null,
            createdByKind: 'SHOP',
          },
        ],
      }),
    );
    const seen = await withPortalContext(
      db,
      { userId: person.id, subscriptionId: own.subscriptionId },
      (tx) =>
        tx.customerSubscriptionPause.findMany({
          select: { subscriptionId: true, startDate: true, resumeDate: true },
        }),
    );
    expect(seen).toEqual([
      {
        subscriptionId: own.subscriptionId,
        startDate: day('2027-01-14'),
        resumeDate: day('2027-02-04'),
      },
    ]);
    // Il portale non scrive pause (nessuna policy di inserimento).
    await expect(
      withPortalContext(db, { userId: person.id, subscriptionId: own.subscriptionId }, (tx) =>
        tx.customerSubscriptionPause.create({
          data: {
            tenantId: own.tenantId,
            subscriptionId: own.subscriptionId,
            startDate: day('2027-03-01'),
            createdByKind: 'SHOP',
          },
        }),
      ),
    ).rejects.toThrow();
  });
});

describe("M6-3: l'offerta dell'assistente e le domande del mese (ADR-085)", () => {
  const OFFER = {
    assistantMonthlyCredits: 20,
    assistantMonthlyFeeMinor: 9900,
    assistantPackCredits: 100,
    assistantPackPriceMinor: 29900,
  };

  it("i CHECK dell'offerta nelle Impostazioni e nel contratto", async () => {
    const settings = (data: Record<string, unknown>) =>
      withSystemContext(db, { reason: "test: offerta dell'assistente" }, (tx) =>
        tx.careSettings.upsert({
          where: { tenantId: tenantB.tenantId },
          create: { tenantId: tenantB.tenantId, visitFeeMinor: 25000, ...data },
          update: data,
          select: { tenantId: true },
        }),
      );
    for (const data of [
      { ...OFFER, assistantMonthlyCredits: 0 },
      { ...OFFER, assistantMonthlyCredits: 101 },
      { ...OFFER, assistantPackPriceMinor: null },
      { ...OFFER, assistantPackPriceMinor: 0 },
      { ...OFFER, assistantPackCredits: 501 },
      { ...OFFER, assistantMonthlyFeeMinor: -1 },
    ]) {
      await expect(settings(data)).rejects.toThrow(/CareSettings_assistant_check/);
    }
    await settings(OFFER);
    await settings({ ...OFFER, assistantPackCredits: null, assistantPackPriceMinor: null });
    await settings({
      assistantMonthlyCredits: 0,
      assistantMonthlyFeeMinor: 0,
      assistantPackCredits: null,
      assistantPackPriceMinor: null,
    });

    const contract = await careContract(tenantA.tenantId, 'Cliente con asistente');
    const update = (data: Record<string, unknown>) =>
      withSystemContext(db, { reason: "test: l'assistente nel contratto" }, (tx) =>
        tx.customerSubscription.update({
          where: { id: contract.subscriptionId },
          data,
          select: { id: true },
        }),
      );
    for (const data of [
      { assistantEnabled: true },
      { assistantEnabled: false, ...OFFER },
      { assistantEnabled: true, ...OFFER, assistantPackPriceMinor: null },
    ]) {
      await expect(update(data)).rejects.toThrow(/CustomerSubscription_assistant_check/);
    }
    await update({ assistantEnabled: true, ...OFFER });
  });

  it('le domande del mese: una per contratto e mese, dal primo del mese; i regali senza prezzo', async () => {
    const contract = await careContract(tenantA.tenantId, 'Cliente domande del mese');
    const allocate = (data: Record<string, unknown>) =>
      withSystemContext(db, { reason: 'test: crediti' }, (tx) =>
        tx.assistantCreditAllocation.create({
          data: {
            tenantId: tenantA.tenantId,
            subscriptionId: contract.subscriptionId,
            kind: 'MONTHLY',
            credits: 20,
            priceMinor: 9900,
            period: new Date('2026-12-01T00:00:00Z'),
            ...data,
          },
          select: { id: true },
        }),
      );
    for (const data of [
      { period: null },
      { period: new Date('2026-12-02T00:00:00Z') },
      { credits: 0 },
      { credits: 101 },
      { priceMinor: -1 },
      { kind: 'GIVE', credits: 5 },
      { kind: 'GIVE', credits: 5, period: null, priceMinor: 100 },
      // M6-3b: un pacchetto vuole un prezzo e niente mese.
      { kind: 'PACK', credits: 100, period: null, priceMinor: 0 },
      { kind: 'PACK', credits: 100, priceMinor: 29900 },
    ]) {
      await expect(allocate(data)).rejects.toThrow(/AssistantCreditAllocation_credits_check/);
    }
    await allocate({});
    // Lo stesso mese due volte no; il mese dopo sì; un regalo senza prezzo né mese sì.
    await expect(allocate({})).rejects.toThrow();
    await allocate({ period: new Date('2027-01-01T00:00:00Z') });
    await allocate({ kind: 'GIVE', credits: 5, period: null, priceMinor: 0 });
  });

  it("il lavoro di ogni giorno: solo i contratti attivi con l'assistente senza le domande del mese", async () => {
    // Una fioreria sua: il saldo dei crediti conta (revisione di M6).
    const shop = await createTestTenant(db, { displayName: 'Florería Domande del Mese' });
    const operator = await createTestUser(db);
    const enabled = await careContract(shop.tenantId, 'Cliente asistente activo');
    const without = await careContract(shop.tenantId, 'Cliente sin asistente');
    const ended = await careContract(shop.tenantId, 'Cliente asistente terminado');
    const future = await careContract(shop.tenantId, 'Cliente empieza el mes que viene');
    const over = await careContract(shop.tenantId, 'Cliente terminó antes del mes');
    const big = await careContract(shop.tenantId, 'Cliente con 100 consultas');
    const day = 86_400_000;
    await withSystemContext(db, { reason: "test: contratti con l'assistente" }, async (tx) => {
      for (const id of [enabled, ended, future, over, big].map((row) => row.subscriptionId)) {
        await tx.customerSubscription.update({
          where: { id },
          data: { assistantEnabled: true, ...OFFER },
        });
      }
      await tx.customerSubscription.update({
        where: { id: ended.subscriptionId },
        data: { status: 'ENDED', endedAt: new Date() },
      });
      // Confermato in anticipo: parte almeno dal mese dopo.
      await tx.customerSubscription.update({
        where: { id: future.subscriptionId },
        data: { startDate: new Date(Date.now() + 40 * day) },
      });
      // Ancora attivo (il giro lo chiude dopo), ma l'ultimo giorno è prima del primo del mese.
      await tx.customerSubscription.update({
        where: { id: over.subscriptionId },
        data: {
          startDate: new Date('2026-01-01T00:00:00Z'),
          endDate: new Date(Date.now() - 40 * day),
        },
      });
      await tx.customerSubscription.update({
        where: { id: big.subscriptionId },
        data: { assistantMonthlyCredits: 100 },
      });
    });
    const watched = [enabled, without, ended, future, over, big].map((row) => row.subscriptionId);
    const due = async () =>
      (
        await db.$queryRaw<{ subscription_id: string; period: Date }[]>`
          SELECT subscription_id, period FROM app_care_assistant_monthly_due(100000)`
      ).filter((row) => watched.includes(row.subscription_id));
    const dueIds = async () => (await due()).map((row) => row.subscription_id).sort();
    // Senza saldo nessuno entra nella scelta: non resta in testa ogni giorno.
    expect(await due()).toEqual([]);
    await withSystemContext(db, { reason: 'test: crediti della fioreria' }, (tx) =>
      tx.aiCreditGrant.create({
        data: {
          tenantId: shop.tenantId,
          feature: 'PLANT_ASSISTANT',
          units: 100,
          grantedById: operator.id,
        },
        select: { id: true },
      }),
    );
    expect(await dueIds()).toEqual([enabled.subscriptionId, big.subscriptionId].sort());
    const before = await due();
    const period = before[0]!.period;
    expect(period.getUTCDate()).toBe(1);
    await withSystemContext(db, { reason: 'test: domande del mese' }, (tx) =>
      tx.assistantCreditAllocation.create({
        data: {
          tenantId: shop.tenantId,
          subscriptionId: enabled.subscriptionId,
          kind: 'MONTHLY',
          credits: 20,
          priceMinor: 9900,
          period,
        },
        select: { id: true },
      }),
    );
    // Il mese di `enabled` è dato; per `big` (100) restano 80 crediti: non entra.
    expect(await due()).toEqual([]);
  });
});

describe('M6-3b: i pacchetti chiesti dal cliente (ADR-085)', () => {
  const OFFER = {
    assistantEnabled: true,
    assistantMonthlyCredits: 20,
    assistantMonthlyFeeMinor: 9900,
    assistantPackCredits: 100,
    assistantPackPriceMinor: 29900,
  };
  const UUID = /^[0-9a-f-]{36}$/;

  function updateContract(subscriptionId: string, data: Record<string, unknown>) {
    return withSystemContext(db, { reason: "test: l'assistente nel contratto" }, (tx) =>
      tx.customerSubscription.update({ where: { id: subscriptionId }, data, select: { id: true } }),
    );
  }

  function ask(person: TestUser, subscriptionId: string, key: string) {
    return withPortalContext(db, { userId: person.id, subscriptionId }, async (tx) => {
      const rows = await tx.$queryRaw<{ result: string | null }[]>`
        SELECT app_portal_assistant_request(${key}::uuid) AS result`;
      return rows[0]?.result ?? null;
    });
  }

  it('i CHECK della richiesta e del pacchetto; una sola in attesa per contratto', async () => {
    const contract = await careContract(tenantA.tenantId, 'Cliente paquete check');
    const request = (data: Record<string, unknown>) =>
      withSystemContext(db, { reason: 'test: richiesta di pacchetto' }, (tx) =>
        tx.assistantCreditRequest.create({
          data: {
            tenantId: contract.tenantId,
            subscriptionId: contract.subscriptionId,
            credits: 100,
            priceMinor: 29900,
            submitKey: randomUUID(),
            ...data,
          },
          select: { id: true },
        }),
      );
    const decided = new Date();
    for (const data of [
      { credits: 0 },
      { credits: 501 },
      { priceMinor: 0 },
      { status: 'OTHER', decidedAt: decided },
      // In attesa senza decisione; deciso con la data.
      { decidedAt: decided },
      { status: 'DECLINED' },
      // Approvata solo con i crediti dati; il motivo solo sui rifiutati, al massimo 300.
      { status: 'APPROVED', decidedAt: decided },
      { status: 'CANCELLED', decidedAt: decided, declineReason: 'No' },
      { status: 'DECLINED', decidedAt: decided, declineReason: 'x'.repeat(301) },
      { status: 'DECLINED', decidedAt: decided, declineReason: '' },
    ]) {
      await expect(request(data)).rejects.toThrow(/AssistantCreditRequest_values_check/);
    }
    await request({});
    await expect(request({})).rejects.toThrow();
    await request({ status: 'DECLINED', decidedAt: decided, declineReason: 'Ya tienes muchas' });
    await request({ status: 'CANCELLED', decidedAt: decided });

    // Il pacchetto approvato: crediti con un prezzo e senza mese, legati una volta sola.
    const allocate = (data: Record<string, unknown>) =>
      withSystemContext(db, { reason: 'test: pacchetto' }, (tx) =>
        tx.assistantCreditAllocation.create({
          data: {
            tenantId: contract.tenantId,
            subscriptionId: contract.subscriptionId,
            kind: 'PACK',
            credits: 100,
            priceMinor: 29900,
            ...data,
          },
          select: { id: true },
        }),
      );
    for (const data of [
      { priceMinor: 0 },
      { credits: 501 },
      { period: new Date('2026-12-01T00:00:00Z') },
    ]) {
      await expect(allocate(data)).rejects.toThrow(/AssistantCreditAllocation_credits_check/);
    }
    const pack = await allocate({});
    await request({ status: 'APPROVED', decidedAt: decided, allocationId: pack.id });
    await expect(
      request({ status: 'APPROVED', decidedAt: decided, allocationId: pack.id }),
    ).rejects.toThrow();
    // I crediti di un altro contratto non si legano (FK composita).
    const other = await careContract(tenantA.tenantId, 'Cliente paquete ajeno');
    const foreignPack = await withSystemContext(db, { reason: 'test: pacchetto' }, (tx) =>
      tx.assistantCreditAllocation.create({
        data: {
          tenantId: other.tenantId,
          subscriptionId: other.subscriptionId,
          kind: 'PACK',
          credits: 100,
          priceMinor: 29900,
        },
        select: { id: true },
      }),
    );
    await expect(
      request({ status: 'APPROVED', decidedAt: decided, allocationId: foreignPack.id }),
    ).rejects.toThrow();
  });

  it('dal portale: solo con i soldi e solo con la funzione; il pacchetto dal contratto', async () => {
    const contract = await careContract(tenantA.tenantId, 'Cliente paquete portal');
    const withMoney = await createTestUser(db);
    const noMoney = await createTestUser(db);
    await grantPortal(contract, withMoney, { onlyContract: true, canSeeMoney: true });
    await grantPortal(contract, noMoney, { onlyContract: true, canSeeMoney: false });
    const key = randomUUID();

    // Senza l'assistente (o senza pacchetto) non c'è niente da chiedere.
    expect(await ask(withMoney, contract.subscriptionId, key)).toBe('assistant_pack_unavailable');
    await updateContract(contract.subscriptionId, {
      ...OFFER,
      assistantPackCredits: null,
      assistantPackPriceMinor: null,
    });
    expect(await ask(withMoney, contract.subscriptionId, key)).toBe('assistant_pack_unavailable');
    await updateContract(contract.subscriptionId, OFFER);

    // Senza i soldi visibili niente; con i soldi la richiesta, una volta con la stessa chiave.
    expect(await ask(noMoney, contract.subscriptionId, key)).toBeNull();
    const id = await ask(withMoney, contract.subscriptionId, key);
    expect(id).toMatch(UUID);
    expect(await ask(withMoney, contract.subscriptionId, key)).toBe(id);
    expect(await ask(withMoney, contract.subscriptionId, randomUUID())).toBe(
      'assistant_pack_pending',
    );
    const row = await withSystemContext(db, { reason: 'test: richiesta' }, (tx) =>
      tx.assistantCreditRequest.findUniqueOrThrow({
        where: { id: id! },
        select: { credits: true, priceMinor: true, status: true, requestedByUserId: true },
      }),
    );
    expect(row).toEqual({
      credits: 100,
      priceMinor: 29900,
      status: 'PENDING',
      requestedByUserId: withMoney.id,
    });

    // Il portale la legge solo con i soldi; non la scrive senza la funzione.
    const read = (person: TestUser) =>
      withPortalContext(db, { userId: person.id, subscriptionId: contract.subscriptionId }, (tx) =>
        tx.assistantCreditRequest.findMany({ select: { id: true } }),
      );
    expect(await read(withMoney)).toEqual([{ id }]);
    expect(await read(noMoney)).toEqual([]);
    await expect(
      withPortalWriteContext(
        db,
        {
          userId: withMoney.id,
          tenantId: contract.tenantId,
          subscriptionId: contract.subscriptionId,
        },
        (tx) =>
          tx.assistantCreditRequest.create({
            data: {
              tenantId: contract.tenantId,
              subscriptionId: contract.subscriptionId,
              requestedByUserId: withMoney.id,
              credits: 500,
              priceMinor: 1,
              submitKey: randomUUID(),
            },
          }),
      ),
    ).rejects.toThrow();

    // Le allocazioni con un prezzo si leggono con i soldi; i regali no.
    await withSystemContext(db, { reason: 'test: crediti' }, async (tx) => {
      await tx.assistantCreditAllocation.create({
        data: {
          tenantId: contract.tenantId,
          subscriptionId: contract.subscriptionId,
          kind: 'GIVE',
          credits: 5,
        },
      });
      await tx.assistantCreditAllocation.create({
        data: {
          tenantId: contract.tenantId,
          subscriptionId: contract.subscriptionId,
          kind: 'PACK',
          credits: 100,
          priceMinor: 29900,
        },
      });
    });
    const kinds = (person: TestUser) =>
      withPortalContext(db, { userId: person.id, subscriptionId: contract.subscriptionId }, (tx) =>
        tx.assistantCreditAllocation.findMany({ select: { kind: true } }),
      );
    expect(await kinds(withMoney)).toEqual([{ kind: 'PACK' }]);
    expect(await kinds(noMoney)).toEqual([]);

    // «Descargar mis datos»: solo le richieste della persona.
    const mine = (person: TestUser) =>
      withUserContext(
        db,
        person.id,
        (tx) =>
          tx.$queryRaw<{ credits: number; status: string }[]>`
          SELECT credits, status FROM app_buyer_assistant_requests()`,
      );
    expect(await mine(withMoney)).toEqual([{ credits: 100, status: 'PENDING' }]);
    expect(await mine(noMoney)).toEqual([]);

    // Contratto chiuso (in sola lettura per 30 giorni): niente richieste nuove.
    await withSystemContext(db, { reason: 'test: chiusura' }, (tx) =>
      tx.assistantCreditRequest.update({
        where: { id: id! },
        data: { status: 'CANCELLED', decidedAt: new Date() },
      }),
    );
    await updateContract(contract.subscriptionId, {
      status: 'ENDED',
      endedAt: new Date(),
      endDate: new Date(),
    });
    expect(await ask(withMoney, contract.subscriptionId, randomUUID())).toBe(
      'assistant_contract_closed',
    );
  });
});

describe('M8-1: consenso, date di chi compra e codici online (ADR-094)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });
  const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const randomCode = () =>
    Array.from({ length: 6 }, () => CODE_ALPHABET[Math.floor(Math.random() * 32)]).join('');

  /** Un cliente con una data e il codice della sua promo partito (come il lavoro di ADR-047). */
  async function sentPromo(tenantId: string, email: string) {
    return withSystemContext(db, { reason: 'test fixture: sent promo' }, async (tx) => {
      const customer = await tx.customer.create({
        data: { tenantId, displayName: 'Cliente con promo', email, marketingConsent: true },
      });
      const occasion = await tx.customerOccasion.create({
        data: { tenantId, customerId: customer.id, type: 'BIRTHDAY', month: 5, day: 10 },
      });
      return tx.occasionPromoEmail.create({
        data: {
          tenantId,
          occasionId: occasion.id,
          customerId: customer.id,
          occurrenceDate: new Date('2027-05-10T00:00:00Z'),
          status: 'SENT',
          sentAt: new Date(),
          discountKind: 'PERCENT',
          discountValue: 15,
          currency: 'MXN',
          code: randomCode(),
        },
        select: { id: true, code: true, occasionId: true },
      });
    });
  }

  const promoOnOrder = (
    tenantId: string,
    orderId: string,
    data: {
      promoEmailId?: string | null;
      promoCode?: string | null;
      promoDiscountKind?: 'PERCENT' | 'AMOUNT' | null;
      promoDiscountValue?: number | null;
      status?: 'CONFIRMED' | 'CANCELLED';
      cancelReason?: string;
    },
  ) =>
    withTenantContext(db, ctx(tenantId), (tx) =>
      tx.order.updateMany({ where: { id: orderId, tenantId }, data }),
    );

  it('il consenso: la fonte solo con il consenso acceso, della fioreria o del cliente online', async () => {
    const customer = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.customer.create({
        data: { tenantId: tenantA.tenantId, displayName: 'Consenso M8' },
        select: { id: true },
      }),
    );
    const set = (data: { marketingConsent: boolean; marketingConsentSource: string | null }) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.customer.updateMany({ where: { id: customer.id, tenantId: tenantA.tenantId }, data }),
      );
    await expect(set({ marketingConsent: false, marketingConsentSource: 'SHOP' })).rejects.toThrow(
      /Customer_marketingConsentSource_check/,
    );
    await expect(set({ marketingConsent: true, marketingConsentSource: 'EMAIL' })).rejects.toThrow(
      /Customer_marketingConsentSource_check/,
    );
    for (const source of ['SHOP', 'ONLINE', null]) {
      await expect(
        set({ marketingConsent: true, marketingConsentSource: source }),
      ).resolves.toMatchObject({ count: 1 });
    }
    await expect(
      set({ marketingConsent: false, marketingConsentSource: null }),
    ).resolves.toMatchObject({ count: 1 });
  });

  it('le date di chi compra: le regole delle ricorrenze, e ognuno vede e tocca solo le sue', async () => {
    const ana = await createTestUser(db);
    const beto = await createTestUser(db);
    for (const user of [ana, beto]) {
      await withUserContext(db, user.id, (tx) =>
        tx.buyerProfile.create({ data: { userId: user.id } }),
      );
    }
    const create = (userId: string, data: Record<string, unknown>) =>
      withUserContext(db, userId, (tx) =>
        tx.buyerOccasion.create({
          data: { userId, type: 'BIRTHDAY', month: 5, day: 14, ...data },
          select: { id: true },
        }),
      );
    for (const wrong of [
      { month: 13 },
      { day: 0 },
      { remindDaysBefore: 61 },
      { type: 'CUSTOM' },
      { personName: '' },
      { year: 1800 },
    ]) {
      await expect(create(ana.id, wrong)).rejects.toThrow(/BuyerOccasion_values_check/);
    }
    const mama = await create(ana.id, { personName: 'Mamá' });
    // Beto non vede, non cambia e non cancella la data di Ana, e non ne crea a nome suo.
    const fromBeto = await withUserContext(db, beto.id, async (tx) => ({
      found: await tx.buyerOccasion.findMany({ where: { id: mama.id } }),
      updated: await tx.buyerOccasion.updateMany({ where: { id: mama.id }, data: { day: 1 } }),
      deleted: await tx.buyerOccasion.deleteMany({ where: { id: mama.id } }),
    }));
    expect(fromBeto).toEqual({ found: [], updated: { count: 0 }, deleted: { count: 0 } });
    await expect(
      withUserContext(db, beto.id, (tx) =>
        tx.buyerOccasion.create({ data: { userId: ana.id, type: 'BIRTHDAY', month: 1, day: 1 } }),
      ),
    ).rejects.toThrow();
    // Il promemoria è della stessa persona della data, anche senza la RLS; uno per data e anno.
    const remind = (userId: string, date: string) =>
      withSystemContext(db, { reason: 'test: buyer reminder' }, (tx) =>
        tx.buyerOccasionReminder.create({
          data: { userId, occasionId: mama.id, occurrenceDate: new Date(`${date}T00:00:00Z`) },
        }),
      );
    await expect(remind(beto.id, '2027-05-14')).rejects.toThrow(
      /BuyerOccasionReminder_userId_occasionId_fkey/,
    );
    await expect(remind(ana.id, '2027-05-14')).resolves.toBeTruthy();
    await expect(remind(ana.id, '2027-05-14')).rejects.toThrow();
    await expect(
      withUserContext(db, ana.id, (tx) =>
        tx.buyerOccasionReminder.create({
          data: {
            userId: ana.id,
            occasionId: mama.id,
            occurrenceDate: new Date('2028-05-14T00:00:00Z'),
            status: 'SENT',
          },
        }),
      ),
    ).rejects.toThrow(/BuyerOccasionReminder_values_check/);
    // Cancellando la data se ne vanno i suoi promemoria.
    await withUserContext(db, ana.id, (tx) => tx.buyerOccasion.delete({ where: { id: mama.id } }));
    const left = await withUserContext(db, ana.id, (tx) =>
      tx.buyerOccasionReminder.count({ where: { occasionId: mama.id } }),
    );
    expect(left).toBe(0);
  });

  it('il codice sull’ordine: fotografia tutta o niente e i valori della promo', async () => {
    const order = await onlineOrder(tenantA.tenantId, null);
    const promo = await sentPromo(tenantA.tenantId, 'codigo-m8@example.test');
    const snapshot = {
      promoCode: promo.code,
      promoDiscountKind: 'PERCENT' as const,
      promoDiscountValue: 15,
    };
    for (const wrong of [
      { promoCode: promo.code },
      { ...snapshot, promoCode: 'K7M-4Q' },
      { ...snapshot, promoDiscountValue: 0 },
      { ...snapshot, promoDiscountValue: 95 },
      { promoEmailId: promo.id },
    ]) {
      await expect(promoOnOrder(tenantA.tenantId, order.id, wrong)).rejects.toThrow(
        /Order_promoCode_check/,
      );
    }
    await expect(
      promoOnOrder(tenantA.tenantId, order.id, { ...snapshot, promoEmailId: promo.id }),
    ).resolves.toMatchObject({ count: 1 });
    // Un importo fisso può superare 90.
    await expect(
      promoOnOrder(tenantA.tenantId, order.id, {
        ...snapshot,
        promoDiscountKind: 'AMOUNT',
        promoDiscountValue: 25_000,
      }),
    ).resolves.toMatchObject({ count: 1 });
  });

  it('un codice in un solo ordine non annullato; mai il codice di un’altra fioreria', async () => {
    const promo = await sentPromo(tenantA.tenantId, 'uno-solo@example.test');
    const link = {
      promoEmailId: promo.id,
      promoCode: promo.code,
      promoDiscountKind: 'PERCENT' as const,
      promoDiscountValue: 15,
    };
    const first = await onlineOrder(tenantA.tenantId, null);
    const second = await onlineOrder(tenantA.tenantId, null);
    await promoOnOrder(tenantA.tenantId, first.id, link);
    await expect(promoOnOrder(tenantA.tenantId, second.id, link)).rejects.toThrow();
    // Annullato il primo, il codice torna libero (senza toccare la riga del codice).
    await promoOnOrder(tenantA.tenantId, first.id, { status: 'CANCELLED', cancelReason: 'Prueba' });
    await expect(promoOnOrder(tenantA.tenantId, second.id, link)).resolves.toMatchObject({
      count: 1,
    });
    // Il primo, annullato, tiene la sua fotografia.
    const kept = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.order.findFirst({
        where: { id: first.id },
        select: { promoEmailId: true, promoCode: true },
      }),
    );
    expect(kept).toEqual({ promoEmailId: promo.id, promoCode: promo.code });
    // Il codice di A non si lega a un ordine di B, nemmeno senza la RLS.
    const orderB = await onlineOrder(tenantB.tenantId, null);
    const attempt = withSystemContext(db, { reason: 'test: cross-tenant promo' }, (tx) =>
      tx.order.update({ where: { id: orderB.id }, data: link }),
    );
    await expect(attempt).rejects.toThrow(/Order_tenantId_promoEmailId_fkey/);
  });

  it('le date da ricordare: con il promemoria e l’email verificata, nei mesi chiesti, a pagine', async () => {
    const shop = await createTestTenant(db, { displayName: 'Florería del promemoria' });
    const closed = await createTestTenant(db, { displayName: 'Florería sin pedidos' });
    await withSystemContext(db, { reason: 'test fixture: stores' }, async (tx) => {
      await tx.onlineStore.create({
        data: {
          tenantId: shop.tenantId,
          isPublished: true,
          publishedAt: new Date(),
          ordersEnabled: true,
          paymentMethods: ['CASH'],
        },
      });
      await tx.onlineStore.create({
        data: { tenantId: closed.tenantId, isPublished: true, publishedAt: new Date() },
      });
    });
    const verified = await createTestUser(db);
    const unverified = await createTestUser(db);
    await db.user.update({ where: { id: unverified.id }, data: { emailVerified: false } });
    const ids: Record<string, string> = {};
    for (const user of [verified, unverified]) {
      await withUserContext(db, user.id, (tx) =>
        tx.buyerProfile.create({ data: { userId: user.id } }),
      );
    }
    const add = async (key: string, userId: string, data: Record<string, unknown>) => {
      const row = await withUserContext(db, userId, (tx) =>
        tx.buyerOccasion.create({
          data: { userId, type: 'BIRTHDAY', month: 5, day: 14, ...data },
          select: { id: true },
        }),
      );
      ids[key] = row.id;
    };
    await add('may', verified.id, { shopTenantId: shop.tenantId });
    await add('mayClosedShop', verified.id, { shopTenantId: closed.tenantId });
    await add('june', verified.id, { month: 6 });
    await add('noRemind', verified.id, { remind: false });
    await add('unverified', unverified.id, {});
    const candidates = async (months: number[], after: string | null, max: number) => {
      const rows = await withSystemContext(
        db,
        { reason: 'test: reminder candidates' },
        (tx) =>
          tx.$queryRaw<{ occasion_id: string; shop_slug: string | null }[]>`
          SELECT occasion_id, shop_slug FROM app_buyer_occasion_candidates(${months}::int[], ${after}::uuid, ${max})`,
      );
      const mine = new Set(Object.values(ids));
      return rows.filter((row) => mine.has(row.occasion_id));
    };
    const may = await candidates([5], null, 500);
    expect(new Map(may.map((row) => [row.occasion_id, row.shop_slug]))).toEqual(
      new Map([
        [ids.may!, shop.slug],
        // La fioreria che non prende ordini online non si propone.
        [ids.mayClosedShop!, null],
      ]),
    );
    expect((await candidates([5, 6], null, 500)).map((row) => row.occasion_id)).toContain(ids.june);
    // A pagine: dopo l'ultimo id visto.
    const sorted = [ids.may!, ids.mayClosedShop!].sort();
    const afterFirst = await candidates([5], sorted[0]!, 500);
    expect(afterFirst.map((row) => row.occasion_id)).toEqual([sorted[1]]);
  });

  it('le fiorerie del consenso: solo per l’email verificata della persona del contesto', async () => {
    const lucia = await createTestUser(db, { email: `lucia-${randomUUID()}@example.test` });
    const own = await createTestTenant(db, { displayName: 'Florería del consenso' });
    const other = await createTestTenant(db, { displayName: 'Florería sin consenso' });
    await withSystemContext(db, { reason: 'test fixture: consent customers' }, async (tx) => {
      await tx.customer.create({
        data: {
          tenantId: own.tenantId,
          displayName: 'Lucía',
          email: lucia.email.toUpperCase(),
          marketingConsent: true,
          marketingConsentAt: new Date('2026-12-01T10:00:00Z'),
          marketingConsentSource: 'ONLINE',
        },
      });
      await tx.customer.create({
        data: { tenantId: other.tenantId, displayName: 'Lucía', email: lucia.email },
      });
    });
    const consents = (userId: string | null) =>
      userId
        ? withUserContext(
            db,
            userId,
            (tx) =>
              tx.$queryRaw<{ tenant_id: string; shop_slug: string }[]>`
              SELECT tenant_id, shop_slug FROM app_buyer_shop_consents()`,
          )
        : withSystemContext(
            db,
            { reason: 'test: no user' },
            (tx) =>
              tx.$queryRaw<
                { tenant_id: string }[]
              >`SELECT tenant_id FROM app_buyer_shop_consents()`,
          );
    expect(await consents(lucia.id)).toEqual([{ tenant_id: own.tenantId, shop_slug: own.slug }]);
    // Un'altra persona non vede le fiorerie di Lucía; senza persona, niente.
    const someone = await createTestUser(db);
    expect(await consents(someone.id)).toEqual([]);
    expect(await consents(null)).toEqual([]);
    // Con l'email non verificata, niente.
    await db.user.update({ where: { id: lucia.id }, data: { emailVerified: false } });
    expect(await consents(lucia.id)).toEqual([]);
  });

  it('la fioreria delle date: solo le date della persona del contesto, solo nome e vetrina', async () => {
    const owner = await createTestUser(db);
    const stranger = await createTestUser(db);
    const open = await createTestTenant(db, { displayName: 'Florería de la fecha' });
    const quiet = await createTestTenant(db, { displayName: 'Florería sin tienda' });
    await withSystemContext(db, { reason: 'test fixture: store of the date' }, (tx) =>
      tx.onlineStore.create({
        data: {
          tenantId: open.tenantId,
          isPublished: true,
          publishedAt: new Date(),
          ordersEnabled: true,
          paymentMethods: ['CASH'],
        },
      }),
    );
    for (const user of [owner, stranger]) {
      await withUserContext(db, user.id, (tx) =>
        tx.buyerProfile.create({ data: { userId: user.id } }),
      );
    }
    const create = (shopTenantId: string | null) =>
      withUserContext(db, owner.id, (tx) =>
        tx.buyerOccasion.create({
          data: { userId: owner.id, type: 'BIRTHDAY', month: 3, day: 3, shopTenantId },
          select: { id: true },
        }),
      );
    const withShop = await create(open.tenantId);
    const withQuietShop = await create(quiet.tenantId);
    await create(null);
    const shops = (userId: string) =>
      withUserContext(
        db,
        userId,
        (tx) =>
          tx.$queryRaw<
            { occasion_id: string; shop_slug: string; shop_name: string; orders_open: boolean }[]
          >`SELECT occasion_id, shop_slug, shop_name, orders_open FROM app_buyer_occasion_shops()`,
      );
    // Chi compra non legge "Tenant" (RLS): la funzione gli dà solo nome e vetrina.
    const direct = await withUserContext(db, owner.id, (tx) =>
      tx.tenant.findFirst({ where: { id: open.tenantId } }),
    );
    expect(direct).toBeNull();
    const rows = await shops(owner.id);
    expect(new Map(rows.map((row) => [row.occasion_id, row]))).toEqual(
      new Map([
        [
          withShop.id,
          {
            occasion_id: withShop.id,
            shop_slug: open.slug,
            shop_name: 'Florería de la fecha',
            orders_open: true,
          },
        ],
        [
          withQuietShop.id,
          {
            occasion_id: withQuietShop.id,
            shop_slug: quiet.slug,
            shop_name: 'Florería sin tienda',
            orders_open: false,
          },
        ],
      ]),
    );
    // Un'altra persona e il contesto senza persona non vedono niente.
    expect(await shops(stranger.id)).toEqual([]);
    const none = await withSystemContext(
      db,
      { reason: 'test: no user' },
      (tx) =>
        tx.$queryRaw<{ occasion_id: string }[]>`SELECT occasion_id FROM app_buyer_occasion_shops()`,
    );
    expect(none).toEqual([]);
  });
});

describe('M8-2: opinioni, la prima risposta e l’email del giorno dopo (ADR-094)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });
  const HOUR = 60 * 60 * 1000;

  /** Un ordine online ritirato da `ago` millisecondi, di `buyer` (fixture di sistema). */
  async function deliveredOrder(tenantId: string, buyer: TestUser | null, ago: number) {
    orderNumber += 1;
    const number = orderNumber;
    return withSystemContext(db, { reason: 'test fixture: delivered order' }, async (tx) => {
      const customer = await tx.customer.create({
        data: { tenantId, displayName: `Cliente opinión ${number}` },
      });
      return tx.order.create({
        data: {
          tenantId,
          number,
          customerId: customer.id,
          status: 'PICKED_UP',
          statusChangedAt: new Date(Date.now() - ago),
          currency: 'MXN',
          fulfillmentMode: 'PICKUP',
          scheduledDate: new Date('2026-12-01T00:00:00Z'),
          subtotalMinor: 10000,
          totalMinor: 10000,
          placedOnline: buyer !== null,
          buyerUserId: buyer?.id ?? null,
        },
        select: { id: true, tenantId: true },
      });
    });
  }

  const review = (
    tenantId: string,
    orderId: string,
    data: Record<string, unknown> = {},
    buyerUserId: string | null = null,
  ) =>
    withTenantContext(db, ctx(tenantId), (tx) =>
      tx.orderReview.create({
        data: { tenantId, orderId, rating: 5, buyerUserId, ...data },
        select: { id: true },
      }),
    );

  it('i CHECK, una per ordine, mai l’ordine di un’altra fioreria', async () => {
    const buyer = await createTestUser(db);
    for (const wrong of [
      { rating: 0 },
      { rating: 6 },
      { comment: '' },
      { comment: 'a'.repeat(501) },
      { reply: 'Gracias' },
      { repliedAt: new Date() },
      { reportReason: 'SPAM', reportedAt: new Date() },
      { reportReason: 'OFFENSIVE' },
      { reportReason: 'OTHER', reportedAt: new Date() },
      { reportNote: 'Sin motivo' },
      { status: 'HIDDEN' },
      { status: 'GONE' },
      { moderationNote: 'Nota' },
    ]) {
      const order = await deliveredOrder(tenantA.tenantId, buyer, HOUR);
      await expect(review(tenantA.tenantId, order.id, wrong)).rejects.toThrow(
        /OrderReview_values_check/,
      );
    }
    const order = await deliveredOrder(tenantA.tenantId, buyer, HOUR);
    await expect(
      review(
        tenantA.tenantId,
        order.id,
        {
          comment: 'Llegó perfecto.',
          reply: '¡Gracias!',
          repliedAt: new Date(),
          reportReason: 'OTHER',
          reportNote: 'No es de este pedido.',
          reportedAt: new Date(),
          status: 'HIDDEN',
          moderatedAt: new Date(),
          moderationNote: 'Revisada',
        },
        buyer.id,
      ),
    ).resolves.toMatchObject({ id: expect.any(String) });
    // Una per ordine.
    await expect(review(tenantA.tenantId, order.id)).rejects.toThrow();
    // L'ordine di B non riceve un'opinione con la fioreria A, nemmeno senza la RLS.
    const orderB = await deliveredOrder(tenantB.tenantId, buyer, HOUR);
    const attempt = withSystemContext(db, { reason: 'test: cross-tenant review' }, (tx) =>
      tx.orderReview.create({
        data: { tenantId: tenantA.tenantId, orderId: orderB.id, rating: 4 },
      }),
    );
    await expect(attempt).rejects.toThrow(/OrderReview_tenantId_orderId_fkey/);
  });

  it('chi compra vede e tocca solo l’opinione del suo ordine (guardia); la fioreria tutte le sue', async () => {
    const buyer = await createTestUser(db);
    const mine = await deliveredOrder(tenantA.tenantId, buyer, HOUR);
    const other = await deliveredOrder(tenantA.tenantId, buyer, HOUR);
    const mineReview = await review(tenantA.tenantId, mine.id, {}, buyer.id);
    const otherReview = await review(tenantA.tenantId, other.id, {}, buyer.id);
    const scope = { tenantId: tenantA.tenantId, userId: buyer.id, orderId: mine.id };
    const seen = await withBuyerOrderContext(db, scope, (tx) =>
      tx.orderReview.findMany({ select: { id: true } }),
    );
    expect(seen).toEqual([{ id: mineReview.id }]);
    const touched = await withBuyerOrderContext(db, scope, (tx) =>
      tx.orderReview.deleteMany({ where: { id: otherReview.id } }),
    );
    expect(touched.count).toBe(0);
    // Una nuova sull'altro ordine no: la guardia la rifiuta.
    const third = await deliveredOrder(tenantA.tenantId, buyer, HOUR);
    await expect(
      withBuyerOrderContext(db, scope, (tx) =>
        tx.orderReview.create({
          data: { tenantId: tenantA.tenantId, orderId: third.id, rating: 3 },
        }),
      ),
    ).rejects.toSatisfy(isRlsViolation);
    // La fioreria B non vede quelle di A.
    const fromB = await withTenantContext(db, ctx(tenantB.tenantId), (tx) =>
      tx.orderReview.findMany({ where: { id: { in: [mineReview.id, otherReview.id] } } }),
    );
    expect(fromB).toEqual([]);
  });

  it('l’email del giorno dopo: fra 12 ore e 7 giorni, senza opinione e senza l’email già partita', async () => {
    const buyer = await createTestUser(db);
    const shop = await createTestTenant(db, { displayName: 'Florería de las opiniones' });
    const due = await deliveredOrder(shop.tenantId, buyer, 13 * HOUR);
    const tooSoon = await deliveredOrder(shop.tenantId, buyer, 11 * HOUR);
    const tooLate = await deliveredOrder(shop.tenantId, buyer, 8 * 24 * HOUR);
    const reviewed = await deliveredOrder(shop.tenantId, buyer, 13 * HOUR);
    await review(shop.tenantId, reviewed.id, {}, buyer.id);
    const asked = await deliveredOrder(shop.tenantId, buyer, 13 * HOUR);
    await withTenantContext(db, ctx(shop.tenantId), (tx) =>
      tx.orderNotice.create({
        data: { tenantId: shop.tenantId, orderId: asked.id, kind: 'REVIEW_ASK' },
      }),
    );
    // Del banco (senza chi compra) no.
    const counter = await deliveredOrder(shop.tenantId, null, 13 * HOUR);
    const rows = await withSystemContext(
      db,
      { reason: 'test: review asks' },
      (tx) =>
        tx.$queryRaw<{ tenant_id: string; order_id: string }[]>`
        SELECT tenant_id, order_id FROM app_orders_to_ask_review(500)`,
    );
    const ours = rows.filter((row) => row.tenant_id === shop.tenantId).map((row) => row.order_id);
    expect(ours).toEqual([due.id]);
    expect(ours).not.toContain(tooSoon.id);
    expect(ours).not.toContain(tooLate.id);
    expect(ours).not.toContain(counter.id);
    // Un tipo di avviso sconosciuto no.
    await expect(
      withTenantContext(db, ctx(shop.tenantId), (tx) =>
        tx.orderNotice.create({ data: { tenantId: shop.tenantId, orderId: due.id, kind: 'NOPE' } }),
      ),
    ).rejects.toThrow(/OrderNotice_kind_check/);
  });

  it('«Descargar mis datos» e la ricerca: solo le opinioni della persona, solo le visibili', async () => {
    const buyer = await createTestUser(db);
    const stranger = await createTestUser(db);
    const shop = await createTestTenant(db, { displayName: 'Florería con opiniones' });
    await withSystemContext(db, { reason: 'test fixture: published store' }, (tx) =>
      tx.onlineStore.create({
        data: {
          tenantId: shop.tenantId,
          isPublished: true,
          publishedAt: new Date(),
          ordersEnabled: true,
          paymentMethods: ['CASH'],
        },
      }),
    );
    const ratings = [5, 4, 3];
    for (const rating of ratings) {
      const order = await deliveredOrder(shop.tenantId, buyer, HOUR);
      await review(shop.tenantId, order.id, { rating, comment: `Opinión ${rating}` }, buyer.id);
    }
    const hiddenOrder = await deliveredOrder(shop.tenantId, stranger, HOUR);
    await review(
      shop.tenantId,
      hiddenOrder.id,
      { rating: 1, status: 'HIDDEN', moderatedAt: new Date() },
      stranger.id,
    );
    const mine = await withUserContext(
      db,
      buyer.id,
      (tx) =>
        tx.$queryRaw<{ rating: number; comment: string | null; status: string }[]>`
        SELECT rating, comment, status FROM app_buyer_order_reviews()`,
    );
    expect(mine.map((row) => row.rating).sort()).toEqual([3, 4, 5]);
    expect(
      await withSystemContext(
        db,
        { reason: 'test: no user' },
        (tx) => tx.$queryRaw<unknown[]>`SELECT rating FROM app_buyer_order_reviews()`,
      ),
    ).toEqual([]);
    const directory = await withSystemContext(
      db,
      { reason: 'test: directory' },
      (tx) =>
        tx.$queryRaw<{ slug: string; review_count: number; review_rating_sum: number }[]>`
        SELECT slug, review_count, review_rating_sum FROM app_public_store_directory()`,
    );
    expect(directory.find((row) => row.slug === shop.slug)).toEqual({
      slug: shop.slug,
      review_count: 3,
      review_rating_sum: 12,
    });
  });

  it('la prima risposta: una colonna dell’ordine, NULL senza risposta', async () => {
    const order = await deliveredOrder(tenantA.tenantId, null, HOUR);
    const at = new Date('2026-12-01T10:00:00Z');
    await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.order.updateMany({ where: { id: order.id }, data: { firstResponseAt: at } }),
    );
    const row = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.order.findFirst({ where: { id: order.id }, select: { firstResponseAt: true } }),
    );
    expect(row?.firstResponseAt?.toISOString()).toBe(at.toISOString());
  });

  it('la prima risposta degli ordini di prima: il riempimento apre la RLS (revisione di M8)', async () => {
    const migration = (name: string) =>
      readFileSync(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), 'utf8');
    /** Le istruzioni di un file SQL di dati (senza corpi di funzione): una per «;» a fine riga. */
    const statements = (sql: string) =>
      sql
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .split(/;\s*(?:\n|$)/)
        .map((statement) => statement.trim())
        .filter(Boolean);
    const reviews = migration('20261130220000_order_reviews');
    const start = reviews.indexOf('UPDATE "Order" o\nSET "firstResponseAt"');
    const oldBackfill = reviews.slice(start, reviews.indexOf(';', start));
    expect(start).toBeGreaterThan(0);

    // Un ordine online di prima, accettato dalla squadra due giorni fa, senza "firstResponseAt".
    const member = await createTestUser(db, { name: 'Gerente primera respuesta' });
    const buyer = await createTestUser(db, { name: 'Compra primera respuesta' });
    const order = await deliveredOrder(tenantA.tenantId, buyer, 40 * HOUR);
    const placedAt = new Date(Date.now() - 50 * HOUR);
    const acceptedAt = new Date(Date.now() - 48 * HOUR);
    await withSystemContext(db, { reason: 'test fixture: accepted before M8' }, (tx) =>
      tx.orderStatusEvent.createMany({
        data: [
          {
            tenantId: tenantA.tenantId,
            orderId: order.id,
            fromStatus: null,
            toStatus: 'PENDING_ACCEPTANCE',
            createdById: buyer.id,
            createdAt: placedAt,
          },
          {
            tenantId: tenantA.tenantId,
            orderId: order.id,
            fromStatus: 'PENDING_ACCEPTANCE',
            toStatus: 'CONFIRMED',
            createdById: member.id,
            createdAt: acceptedAt,
          },
        ],
      }),
    );

    const ownerUrl = process.env.DATABASE_MIGRATION_URL;
    if (!ownerUrl) throw new Error('DATABASE_MIGRATION_URL mancante nei test di integrazione');
    const owner = createDbClient({ connectionString: ownerUrl, poolMax: 1 });
    const rollback = new Error('rollback');
    try {
      // Tutto in una transazione annullata: il database dei test è condiviso con gli altri file.
      await owner
        .$transaction(async (tx) => {
          const read = async () => {
            await tx.$executeRawUnsafe(`SELECT set_config('app.bypass_rls', 'on', true)`);
            const rows = await tx.$queryRawUnsafe<{ first: Date | null }[]>(
              `SELECT "firstResponseAt" AS first FROM "Order" WHERE id = $1::uuid`,
              order.id,
            );
            await tx.$executeRawUnsafe(`SELECT set_config('app.bypass_rls', '', true)`);
            return rows[0]?.first ?? null;
          };
          // Il riempimento di order_reviews così com'era: il proprietario è soggetto alla RLS
          // forzata e non vede righe.
          expect(await tx.$executeRawUnsafe(oldBackfill)).toBe(0);
          expect(await read()).toBeNull();
          // La migrazione nuova apre la RLS: la prima risposta è l'accettazione della squadra.
          const fix = statements(migration('20261130235000_order_first_response_backfill'));
          expect(fix).toHaveLength(3);
          for (const statement of fix) await tx.$executeRawUnsafe(statement);
          expect((await read())?.toISOString()).toBe(acceptedAt.toISOString());
          // Si può rieseguire: niente cambia, e la RLS è di nuovo chiusa.
          for (const statement of fix) await tx.$executeRawUnsafe(statement);
          expect((await read())?.toISOString()).toBe(acceptedAt.toISOString());
          const bypass = await tx.$queryRawUnsafe<{ value: string }[]>(
            `SELECT coalesce(current_setting('app.bypass_rls', true), '') AS value`,
          );
          expect(bypass[0]?.value).toBe('');
          throw rollback;
        })
        .catch((error: unknown) => {
          if (error !== rollback) throw error;
        });
    } finally {
      await owner.$disconnect();
    }
  });

  it('«Ripeti l’ordine»: la bozza punta a un ordine della stessa fioreria, mai a sé stessa', async () => {
    const source = await deliveredOrder(tenantA.tenantId, null, HOUR);
    const draft = await deliveredOrder(tenantA.tenantId, null, HOUR);
    await expect(
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.order.update({
          where: { id: draft.id },
          data: { repeatedFromOrderId: source.id },
          select: { repeatedFromOrderId: true },
        }),
      ),
    ).resolves.toEqual({ repeatedFromOrderId: source.id });
    await expect(
      withSystemContext(db, { reason: 'test: ordine da sé stesso' }, (tx) =>
        tx.order.update({ where: { id: source.id }, data: { repeatedFromOrderId: source.id } }),
      ),
    ).rejects.toThrow(/Order_repeatedFrom_check/);
    // Un ordine di B non nasce da uno di A, nemmeno senza la RLS.
    const orderB = await deliveredOrder(tenantB.tenantId, null, HOUR);
    await expect(
      withSystemContext(db, { reason: 'test: ripetuto da un’altra fioreria' }, (tx) =>
        tx.order.update({ where: { id: orderB.id }, data: { repeatedFromOrderId: source.id } }),
      ),
    ).rejects.toThrow(/Order_tenantId_repeatedFromOrderId_fkey/);
  });
});

describe('M7-1: «Fiori ogni settimana», gli abbonamenti di consegne (ADR-095)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });
  const DAY = 24 * 60 * 60 * 1000;
  const weeklyServices = new Map<string, string>();

  /** Il servizio «Flores cada semana» della fioreria (uno per tipo e fioreria). */
  async function weeklyService(tenantId: string): Promise<string> {
    const known = weeklyServices.get(tenantId);
    if (known) return known;
    const row = await withSystemContext(db, { reason: 'test fixture: weekly service' }, (tx) =>
      tx.storefrontService.create({
        data: { tenantId, kind: 'WEEKLY', isPublished: true },
        select: { id: true },
      }),
    );
    weeklyServices.set(tenantId, row.id);
    return row.id;
  }

  /**
   * Il prossimo numero libero di una tabella numerata per fioreria, da 50000 in su: i contratti di
   * Floral Care dei test qui sopra (`careContract`) contano da 1001 con un contatore loro.
   */
  async function nextNumber(
    tx: TransactionClient,
    tenantId: string,
    table: 'quote' | 'serviceRequest' | 'customerSubscription',
  ): Promise<number> {
    const where = { where: { tenantId }, _max: { number: true } } as const;
    const last =
      table === 'quote'
        ? await tx.quote.aggregate(where)
        : table === 'serviceRequest'
          ? await tx.serviceRequest.aggregate(where)
          : await tx.customerSubscription.aggregate(where);
    return Math.max((last._max.number ?? 0) + 1, 50_000);
  }

  /**
   * Un abbonamento di consegne (fixture di sistema): la richiesta di `user` (senza: un cliente del
   * banco), il preventivo accettato, il ritiro in negozio il giovedì dalle 10 alle 14.
   */
  async function weeklySubscription(
    tenantId: string,
    user: TestUser | null,
    over: Record<string, unknown> = {},
  ) {
    const serviceId = user ? await weeklyService(tenantId) : null;
    return withSystemContext(db, { reason: 'test fixture: delivery subscription' }, async (tx) => {
      const customer = await tx.customer.create({
        data: { tenantId, displayName: 'Cliente semanal' },
      });
      const request =
        serviceId && user
          ? await tx.serviceRequest.create({
              data: {
                tenantId,
                number: await nextNumber(tx, tenantId, 'serviceRequest'),
                serviceId,
                kind: 'WEEKLY',
                status: 'CLOSED',
                buyerUserId: user.id,
                customerId: customer.id,
                currency: 'MXN',
                contactPhone: '+524495550123',
                submitKey: randomUUID(),
              },
              select: { id: true },
            })
          : null;
      const quote = await tx.quote.create({
        data: {
          tenantId,
          number: await nextNumber(tx, tenantId, 'quote'),
          customerId: customer.id,
          status: 'ACCEPTED',
          currency: 'MXN',
          subtotalMinor: 65000,
          totalMinor: 65000,
          serviceRequestId: request?.id ?? null,
        },
        select: { id: true },
      });
      const subscription = await tx.customerSubscription.create({
        data: {
          tenantId,
          number: await nextNumber(tx, tenantId, 'customerSubscription'),
          customerId: customer.id,
          kind: 'DELIVERY',
          status: 'ACTIVE',
          startDate: new Date('2027-01-07T00:00:00Z'),
          currency: 'MXN',
          confirmedAt: new Date(),
          quoteId: quote.id,
          serviceRequestId: request?.id ?? null,
          weekday: 4,
          windowStartMinutes: 600,
          windowEndMinutes: 840,
          fulfillmentMode: 'PICKUP',
          perDeliverySubtotalMinor: 65000,
          perDeliveryDiscountMinor: 0,
          perDeliveryFeeMinor: 0,
          perDeliveryTaxMinor: 0,
          perDeliveryTotalMinor: 65000,
          ...over,
        },
        select: { id: true },
      });
      return {
        tenantId,
        customerId: customer.id,
        requestId: request?.id ?? null,
        quoteId: quote.id,
        subscriptionId: subscription.id,
      };
    });
  }

  /** Un ordine di una consegna dell'abbonamento (fixture di sistema). */
  async function deliveryOrder(
    sub: { tenantId: string; customerId: string; subscriptionId: string },
    date: string,
    over: Record<string, unknown> = {},
  ) {
    orderNumber += 1;
    const number = orderNumber;
    return withSystemContext(db, { reason: 'test fixture: subscription order' }, (tx) =>
      tx.order.create({
        data: {
          tenantId: sub.tenantId,
          number,
          customerId: sub.customerId,
          status: 'CONFIRMED',
          currency: 'MXN',
          fulfillmentMode: 'PICKUP',
          scheduledDate: new Date(`${date}T00:00:00Z`),
          subtotalMinor: 65000,
          totalMinor: 65000,
          subscriptionId: sub.subscriptionId,
          subscriptionDate: new Date(`${date}T00:00:00Z`),
          ...over,
        },
        select: { id: true },
      }),
    );
  }

  const skip = (
    sub: { tenantId: string; subscriptionId: string },
    date: string,
    data: Record<string, unknown> = {},
  ) =>
    withTenantContext(db, ctx(sub.tenantId), (tx) =>
      tx.customerSubscriptionSkip.create({
        data: {
          tenantId: sub.tenantId,
          subscriptionId: sub.subscriptionId,
          date: new Date(`${date}T00:00:00Z`),
          reason: 'SHOP',
          ...data,
        },
        select: { id: true },
      }),
    );

  /** M7-2: una pausa (fixture nel contesto della fioreria). */
  const pause = (
    sub: { tenantId: string; subscriptionId: string },
    start: string,
    resume: string | null,
    data: Record<string, unknown> = {},
  ) =>
    withTenantContext(db, ctx(sub.tenantId), (tx) =>
      tx.customerSubscriptionPause.create({
        data: {
          tenantId: sub.tenantId,
          subscriptionId: sub.subscriptionId,
          startDate: new Date(`${start}T00:00:00Z`),
          resumeDate: resume === null ? null : new Date(`${resume}T00:00:00Z`),
          createdByKind: 'SHOP',
          ...data,
        },
        select: { id: true },
      }),
    );

  /** M7-2: le condizioni di una consegna come le salva il cambio (JSON). */
  const terms = (totalMinor: number) => ({
    lines: [
      {
        ref: null,
        kind: 'CUSTOM',
        description: 'Ramo',
        quantity: 1,
        unitPriceMinor: totalMinor,
        lineTotalMinor: totalMinor,
      },
    ],
    subtotalMinor: totalMinor,
    discountMinor: 0,
    deliveryFeeMinor: 0,
    taxMinor: 0,
    totalMinor,
    window: null,
    mode: 'PICKUP',
    address: null,
  });

  /** M7-2: un cambio della fioreria (fixture nel contesto della fioreria). */
  const change = (
    sub: { tenantId: string; subscriptionId: string },
    data: Record<string, unknown> = {},
  ) =>
    withTenantContext(db, ctx(sub.tenantId), (tx) =>
      tx.customerSubscriptionChange.create({
        data: {
          tenantId: sub.tenantId,
          subscriptionId: sub.subscriptionId,
          fromVersion: 1,
          before: terms(65000),
          after: terms(70000),
          ...data,
        },
        select: { id: true },
      }),
    );

  /** Oggi nel fuso delle fiorerie di prova ("AAAA-MM-GG"), letto dal database come la funzione. */
  async function shopToday(): Promise<string> {
    const [row] = await db.$queryRaw<{ today: string }[]>`
      SELECT ((now() AT TIME ZONE 'America/Mexico_City')::date)::text AS today`;
    return row!.today;
  }
  const plusDays = (iso: string, days: number) =>
    new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
  const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

  it('il piano del preventivo: uno per preventivo, giorno, fascia intera, durata, costo solo a domicilio', async () => {
    const sub = await weeklySubscription(tenantA.tenantId, null);
    const plan = (data: Record<string, unknown> = {}) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.quoteWeeklyPlan.upsert({
          where: { tenantId_quoteId: { tenantId: tenantA.tenantId, quoteId: sub.quoteId } },
          create: {
            tenantId: tenantA.tenantId,
            quoteId: sub.quoteId,
            weekday: 4,
            startDate: new Date('2027-01-07T00:00:00Z'),
            duration: 'THREE_MONTHS',
            fulfillmentMode: 'DELIVERY',
            deliveryFeeMinor: 8000,
            ...data,
          },
          update: { weekday: 4, ...data },
          select: { quoteId: true },
        }),
      );
    await expect(plan()).resolves.toEqual({ quoteId: sub.quoteId });
    for (const bad of [
      { weekday: 7 },
      { windowStartMinutes: 600 },
      { windowStartMinutes: 840, windowEndMinutes: 600 },
      { duration: 'FOREVER' },
      { fulfillmentMode: 'PICKUP', deliveryFeeMinor: 8000 },
      { deliveryFeeMinor: -1 },
    ]) {
      await expect(plan(bad)).rejects.toThrow(/QuoteWeeklyPlan_values_check/);
    }
    await expect(plan({ windowStartMinutes: 600, windowEndMinutes: 840 })).resolves.toBeTruthy();
    // Il preventivo di un'altra fioreria no, nemmeno senza la RLS.
    const subB = await weeklySubscription(tenantB.tenantId, null);
    const attempt = withSystemContext(db, { reason: 'test: cross-tenant plan' }, (tx) =>
      tx.quoteWeeklyPlan.create({
        data: {
          tenantId: tenantA.tenantId,
          quoteId: subB.quoteId,
          weekday: 1,
          startDate: new Date('2027-01-04T00:00:00Z'),
          duration: 'OPEN',
          fulfillmentMode: 'PICKUP',
        },
      }),
    );
    await expect(attempt).rejects.toThrow(/QuoteWeeklyPlan_tenantId_quoteId_fkey/);
  });

  it('l’abbonamento di consegne: giorno, modo, prezzo coerente, la fine con il perché; Floral Care senza', async () => {
    await expect(weeklySubscription(tenantA.tenantId, null)).resolves.toBeTruthy();
    const delivery = {
      fulfillmentMode: 'DELIVERY',
      perDeliveryFeeMinor: 8000,
      perDeliveryTotalMinor: 73000,
    };
    for (const bad of [
      { weekday: null },
      { weekday: 7 },
      { fulfillmentMode: null },
      { windowEndMinutes: null },
      { perDeliveryTotalMinor: 60000 },
      { perDeliveryDiscountMinor: 70000 },
      // A domicilio senza indirizzo; il ritiro con un costo di consegna.
      delivery,
      { perDeliveryFeeMinor: 8000, perDeliveryTotalMinor: 73000 },
      { frequency: 'MONTHLY_1' },
      // Mai bozza; finito con il perché, e il perché solo quando è finito.
      { status: 'DRAFT', confirmedAt: null },
      { status: 'ENDED', endedAt: new Date() },
      { endReason: 'BUYER' },
      { status: 'ENDED', endedAt: new Date(), endReason: 'NOPE' },
      { status: 'ENDED', endedAt: new Date(), endReason: 'BUYER', endMessage: 'Gracias' },
      { status: 'ENDED', endedAt: new Date(), endReason: 'SHOP', endMessage: ' Gracias ' },
    ]) {
      await expect(weeklySubscription(tenantA.tenantId, null, bad)).rejects.toThrow(
        /CustomerSubscription_delivery_check/,
      );
    }
    await expect(
      weeklySubscription(tenantA.tenantId, null, {
        status: 'ENDED',
        endedAt: new Date(),
        endReason: 'SHOP',
        endMessage: 'Gracias por todo',
      }),
    ).resolves.toBeTruthy();
    // Un contratto di Floral Care non ha niente dell'abbonamento di consegne.
    const care = await careContract(tenantA.tenantId, 'Contrato sin entregas');
    await expect(
      withSystemContext(db, { reason: 'test: care with weekday' }, (tx) =>
        tx.customerSubscription.update({
          where: { id: care.subscriptionId },
          data: { weekday: 4 },
        }),
      ),
    ).rejects.toThrow(/CustomerSubscription_delivery_check/);
    // Un abbonamento per preventivo e uno per richiesta.
    const sub = await weeklySubscription(tenantA.tenantId, null);
    await expect(
      weeklySubscription(tenantA.tenantId, null, { quoteId: sub.quoteId }),
    ).rejects.toThrow();
  });

  it('le voci e i salti: le regole delle righe, un salto valido per giorno, i nomi solo dove servono', async () => {
    const sub = await weeklySubscription(tenantA.tenantId, null);
    const line = (data: Record<string, unknown>) =>
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.customerSubscriptionLine.create({
          data: {
            tenantId: tenantA.tenantId,
            subscriptionId: sub.subscriptionId,
            description: 'Ramo de temporada',
            quantity: 1,
            unitPriceMinor: 65000,
            lineTotalMinor: 65000,
            ...data,
          },
          select: { id: true },
        }),
      );
    await expect(line({ kind: 'CATALOG_ITEM', catalogItemId: itemA.id })).resolves.toBeTruthy();
    await expect(line({ kind: 'CUSTOM' })).resolves.toBeTruthy();
    await expect(line({ kind: 'CATALOG_ITEM' })).rejects.toThrow(
      /CustomerSubscriptionLine_kind_item_check/,
    );
    await expect(line({ kind: 'CUSTOM', lineTotalMinor: 1 })).rejects.toThrow(
      /CustomerSubscriptionLine_values_check/,
    );
    await expect(line({ kind: 'CUSTOM', quantity: 0, lineTotalMinor: 0 })).rejects.toThrow(
      /CustomerSubscriptionLine_values_check/,
    );
    // L'articolo di un'altra fioreria no, nemmeno senza la RLS.
    await expect(
      withSystemContext(db, { reason: 'test: cross-tenant line' }, (tx) =>
        tx.customerSubscriptionLine.create({
          data: {
            tenantId: tenantA.tenantId,
            subscriptionId: sub.subscriptionId,
            kind: 'CATALOG_ITEM',
            catalogItemId: itemB.id,
            description: 'Ajeno',
            quantity: 1,
            unitPriceMinor: 100,
            lineTotalMinor: 100,
          },
        }),
      ),
    ).rejects.toThrow(/CustomerSubscriptionLine_tenantId_catalogItemId_fkey/);

    const first = await skip(sub, '2027-01-14', { note: 'Vacaciones del cliente' });
    await expect(skip(sub, '2027-01-14')).rejects.toThrow();
    // Annullato il primo, se ne scrive un altro per lo stesso giorno.
    await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.customerSubscriptionSkip.update({
        where: { id: first.id },
        data: { undoneAt: new Date() },
      }),
    );
    await expect(skip(sub, '2027-01-14', { reason: 'BUYER' })).resolves.toBeTruthy();
    for (const bad of [
      { reason: 'NOPE' },
      { reason: 'BUYER', note: 'Solo la florería escribe notas' },
      { note: ' con spazi ' },
      { reason: 'CLOSED', createdById: tenantA.owner.id },
      { undoneById: tenantA.owner.id },
    ]) {
      await expect(skip(sub, '2027-01-21', bad)).rejects.toThrow(
        /CustomerSubscriptionSkip_values_check/,
      );
    }
  });

  it('gli ordini dell’abbonamento: uno per consegna anche annullato, mai con un preventivo, mai di un’altra fioreria', async () => {
    const sub = await weeklySubscription(tenantA.tenantId, null);
    const order = await deliveryOrder(sub, '2027-01-07', {
      status: 'CANCELLED',
      cancelReason: 'Prueba',
    });
    expect(order.id).toBeTruthy();
    await expect(deliveryOrder(sub, '2027-01-07')).rejects.toThrow();
    await expect(deliveryOrder(sub, '2027-01-14')).resolves.toBeTruthy();
    await expect(deliveryOrder(sub, '2027-01-21', { subscriptionDate: null })).rejects.toThrow(
      /Order_subscription_check/,
    );
    await expect(deliveryOrder(sub, '2027-01-28', { quoteId: sub.quoteId })).rejects.toThrow(
      /Order_subscription_check/,
    );
    const subB = await weeklySubscription(tenantB.tenantId, null);
    await expect(
      deliveryOrder({ ...subB, subscriptionId: sub.subscriptionId }, '2027-01-07'),
    ).rejects.toThrow(/Order_tenantId_subscriptionId_fkey/);
  });

  it('la guardia: chi compra vede e tocca solo l’abbonamento della sua richiesta, mai Floral Care', async () => {
    const buyer = await createTestUser(db);
    const stranger = await createTestUser(db);
    const mine = await weeklySubscription(tenantA.tenantId, buyer);
    const another = await weeklySubscription(tenantA.tenantId, stranger);
    const care = await careContract(tenantA.tenantId, 'Contrato de otro servicio');
    for (const sub of [mine, another]) {
      await withSystemContext(db, { reason: 'test fixture: lines and plans' }, async (tx) => {
        await tx.customerSubscriptionLine.create({
          data: {
            tenantId: sub.tenantId,
            subscriptionId: sub.subscriptionId,
            kind: 'CUSTOM',
            description: 'Ramo',
            quantity: 1,
            unitPriceMinor: 65000,
            lineTotalMinor: 65000,
          },
        });
        await tx.quoteWeeklyPlan.create({
          data: {
            tenantId: sub.tenantId,
            quoteId: sub.quoteId,
            weekday: 4,
            startDate: new Date('2027-01-07T00:00:00Z'),
            duration: 'OPEN',
            fulfillmentMode: 'PICKUP',
          },
        });
      });
    }
    await skip(another, '2027-01-14');
    const scope = { tenantId: tenantA.tenantId, userId: buyer.id, requestId: mine.requestId! };
    const seen = await withBuyerRequestContext(db, scope, async (tx) => {
      const where = { where: { tenantId: tenantA.tenantId } };
      const subscriptions = await tx.customerSubscription.findMany({
        ...where,
        select: { id: true },
      });
      const lines = await tx.customerSubscriptionLine.findMany({
        ...where,
        select: { subscriptionId: true },
      });
      const plans = await tx.quoteWeeklyPlan.findMany({ ...where, select: { quoteId: true } });
      const skips = await tx.customerSubscriptionSkip.findMany({
        ...where,
        select: { subscriptionId: true },
      });
      const ended = await tx.customerSubscription.updateMany({
        where: {
          tenantId: tenantA.tenantId,
          id: { in: [another.subscriptionId, care.subscriptionId] },
        },
        data: { notes: 'Tocado' },
      });
      return {
        subscriptions: subscriptions.map((row) => row.id),
        lines: lines.map((row) => row.subscriptionId),
        plans: plans.map((row) => row.quoteId),
        skips: skips.length,
        ended: ended.count,
      };
    });
    expect(seen).toEqual({
      subscriptions: [mine.subscriptionId],
      lines: [mine.subscriptionId],
      plans: [mine.quoteId],
      skips: 0,
      ended: 0,
    });
    // Salta una consegna del suo abbonamento sì, di un altro no.
    await expect(
      withBuyerRequestContext(db, scope, (tx) =>
        tx.customerSubscriptionSkip.create({
          data: {
            tenantId: tenantA.tenantId,
            subscriptionId: mine.subscriptionId,
            date: new Date('2027-01-21T00:00:00Z'),
            reason: 'BUYER',
            createdById: buyer.id,
          },
          select: { id: true },
        }),
      ),
    ).resolves.toBeTruthy();
    await expect(
      withBuyerRequestContext(db, scope, (tx) =>
        tx.customerSubscriptionSkip.create({
          data: {
            tenantId: tenantA.tenantId,
            subscriptionId: another.subscriptionId,
            date: new Date('2027-01-21T00:00:00Z'),
            reason: 'BUYER',
            createdById: buyer.id,
          },
        }),
      ),
    ).rejects.toSatisfy(isRlsViolation);
    // Senza la guardia la fioreria vede tutto.
    const all = await withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
      tx.customerSubscription.count({
        where: {
          tenantId: tenantA.tenantId,
          id: { in: [mine.subscriptionId, another.subscriptionId, care.subscriptionId] },
        },
      }),
    );
    expect(all).toBe(3);
  });

  it('il lavoro di ogni giorno: solo le consegne da oggi a 2 giorni senza ordine né salto, e le scadute', async () => {
    const shop = await createTestTenant(db, { displayName: 'Florería de cada semana' });
    const today = await shopToday();
    const tomorrow = plusDays(today, 1);
    const at = (weekday: number, over: Record<string, unknown> = {}) =>
      weeklySubscription(shop.tenantId, null, {
        weekday,
        startDate: new Date(`${plusDays(today, -14)}T00:00:00Z`),
        ...over,
      });
    const due = await at(weekdayOf(tomorrow));
    const later = await at(weekdayOf(plusDays(today, 5)));
    const ordered = await at(weekdayOf(tomorrow));
    await deliveryOrder(ordered, tomorrow);
    const skipped = await at(weekdayOf(tomorrow));
    await skip(skipped, tomorrow);
    const undone = await at(weekdayOf(tomorrow));
    const undoneSkip = await skip(undone, tomorrow);
    await withTenantContext(db, ctx(shop.tenantId), (tx) =>
      tx.customerSubscriptionSkip.update({
        where: { id: undoneSkip.id },
        data: { undoneAt: new Date() },
      }),
    );
    const notStarted = await at(weekdayOf(tomorrow), {
      startDate: new Date(`${plusDays(today, 3)}T00:00:00Z`),
    });
    const finished = await at(weekdayOf(plusDays(today, 5)), {
      endDate: new Date(`${plusDays(today, -1)}T00:00:00Z`),
    });
    const ended = await at(weekdayOf(tomorrow), {
      status: 'ENDED',
      endedAt: new Date(),
      endReason: 'BUYER',
    });
    const care = await careContract(shop.tenantId, 'Contrato de cuidado');
    // Revisione di M7: la consegna in pausa non è da fare (prima tornava a ogni giro); una pausa
    // finita prima di domani, o vuota (annullata prima di cominciare), non conta.
    const pause = (
      target: { readonly subscriptionId: string },
      startDate: string,
      resumeDate: string | null,
    ) =>
      withTenantContext(db, ctx(shop.tenantId), (tx) =>
        tx.customerSubscriptionPause.create({
          data: {
            tenantId: shop.tenantId,
            subscriptionId: target.subscriptionId,
            startDate: new Date(`${startDate}T00:00:00Z`),
            resumeDate: resumeDate ? new Date(`${resumeDate}T00:00:00Z`) : null,
            createdByKind: 'SHOP',
            ...(resumeDate === startDate ? { endedAt: new Date(), endedByKind: 'SHOP' } : {}),
          },
        }),
      );
    const paused = await at(weekdayOf(tomorrow));
    await pause(paused, tomorrow, null);
    const pausedUntil = await at(weekdayOf(tomorrow));
    await pause(pausedUntil, today, plusDays(tomorrow, 7));
    const pauseOver = await at(weekdayOf(tomorrow));
    await pause(pauseOver, plusDays(today, -7), tomorrow);
    const pauseEmpty = await at(weekdayOf(tomorrow));
    await pause(pauseEmpty, tomorrow, tomorrow);
    const rows = await withSystemContext(
      db,
      { reason: 'test: subscriptions due' },
      (tx) =>
        tx.$queryRaw<{ tenant_id: string; subscription_id: string }[]>`
        SELECT tenant_id, subscription_id FROM app_delivery_subscriptions_due(500)`,
    );
    const ours = rows
      .filter((row) => row.tenant_id === shop.tenantId)
      .map((row) => row.subscription_id)
      .sort();
    expect(ours).toEqual(
      [
        due.subscriptionId,
        undone.subscriptionId,
        finished.subscriptionId,
        pauseOver.subscriptionId,
        pauseEmpty.subscriptionId,
      ].sort(),
    );
    for (const out of [later, ordered, skipped, notStarted, ended, paused, pausedUntil]) {
      expect(ours).not.toContain(out.subscriptionId);
    }
    expect(ours).not.toContain(care.subscriptionId);
    await expect(
      withSystemContext(
        db,
        { reason: 'test: no rows' },
        (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM app_delivery_subscriptions_due(0)`,
      ),
    ).resolves.toEqual([]);
  });

  it('chi compra: il segno in «Mis pedidos», lo stato in «Mis solicitudes», i suoi dati', async () => {
    const buyer = await createTestUser(db);
    const stranger = await createTestUser(db);
    const mine = await weeklySubscription(tenantA.tenantId, buyer);
    await weeklySubscription(tenantA.tenantId, stranger);
    const order = await deliveryOrder(mine, '2027-01-07', {
      placedOnline: true,
      buyerUserId: buyer.id,
      status: 'PICKED_UP',
    });
    await skip(mine, '2027-01-14', { reason: 'BUYER', createdById: buyer.id });
    await skip(mine, '2027-01-21');
    const other = await onlineOrder(tenantA.tenantId, buyer);
    const seen = await withUserContext(db, buyer.id, async (tx) => ({
      orders: await tx.$queryRaw<
        { order_id: string; from_subscription: boolean; can_reorder: boolean }[]
      >`
        SELECT order_id, from_subscription, can_reorder FROM app_buyer_orders()`,
      requests: await tx.$queryRaw<{ request_id: string; subscription_status: string | null }[]>`
        SELECT request_id, subscription_status FROM app_buyer_service_requests()`,
      exported: await tx.$queryRaw<
        {
          number: number;
          status: string;
          weekday: number;
          skipped_dates: Date[];
          per_delivery_total_minor: number;
        }[]
      >`SELECT number, status, weekday, skipped_dates, per_delivery_total_minor
        FROM app_buyer_delivery_subscriptions()`,
    }));
    expect(seen.orders.find((row) => row.order_id === order.id)).toMatchObject({
      from_subscription: true,
      can_reorder: false,
    });
    expect(seen.orders.find((row) => row.order_id === other.id)).toMatchObject({
      from_subscription: false,
    });
    expect(seen.requests).toEqual([{ request_id: mine.requestId, subscription_status: 'ACTIVE' }]);
    expect(seen.exported).toHaveLength(1);
    expect(seen.exported[0]).toMatchObject({
      status: 'ACTIVE',
      weekday: 4,
      per_delivery_total_minor: 65000,
    });
    // Solo i salti suoi (non quello della fioreria).
    expect(seen.exported[0]!.skipped_dates.map((date) => date.toISOString().slice(0, 10))).toEqual([
      '2027-01-14',
    ]);
    // Senza utente nel contesto niente.
    const nobody = await withTenantContext(
      db,
      ctx(tenantA.tenantId),
      (tx) => tx.$queryRaw<unknown[]>`SELECT * FROM app_buyer_delivery_subscriptions()`,
    );
    expect(nobody).toEqual([]);
  });

  it('«¿Cómo te fue?»: di un abbonamento solo la prima consegna, e mai dopo un’opinione', async () => {
    const buyer = await createTestUser(db);
    const shop = await createTestTenant(db, { displayName: 'Florería de las opiniones semanales' });
    const handedOver = new Date(Date.now() - 13 * 60 * 60 * 1000);
    const online = {
      placedOnline: true,
      buyerUserId: buyer.id,
      status: 'PICKED_UP',
      statusChangedAt: handedOver,
    };
    const asked = async () => {
      const rows = await withSystemContext(
        db,
        { reason: 'test: review asks' },
        (tx) =>
          tx.$queryRaw<{ tenant_id: string; order_id: string }[]>`
          SELECT tenant_id, order_id FROM app_orders_to_ask_review(500)`,
      );
      return rows.filter((row) => row.tenant_id === shop.tenantId).map((row) => row.order_id);
    };
    const sub = await weeklySubscription(shop.tenantId, buyer);
    const first = await deliveryOrder(sub, '2027-01-07', online);
    const second = await deliveryOrder(sub, '2027-01-14', online);
    expect(await asked()).toEqual([first.id]);
    // La prima annullata: tocca alla seconda.
    const other = await weeklySubscription(shop.tenantId, buyer);
    await deliveryOrder(other, '2027-01-07', { status: 'CANCELLED', cancelReason: 'Prueba' });
    const next = await deliveryOrder(other, '2027-01-14', online);
    expect(await asked()).toContain(next.id);
    // Con l'opinione su un ordine dell'abbonamento, nessun altro.
    await withTenantContext(db, ctx(shop.tenantId), (tx) =>
      tx.orderReview.create({
        data: { tenantId: shop.tenantId, orderId: first.id, rating: 5, buyerUserId: buyer.id },
      }),
    );
    const now = await asked();
    expect(now).not.toContain(first.id);
    expect(now).not.toContain(second.id);
  });

  it('la cancellazione della fioreria porta via abbonamenti, voci, salti, piani e ordini', async () => {
    const owner = await createTestUser(db);
    const shop = await createTestTenant(db, { displayName: 'Florería que se va' });
    const item = await createTestCatalogItem(db, shop.tenantId);
    const sub = await weeklySubscription(shop.tenantId, owner);
    await withSystemContext(db, { reason: 'test fixture: subscription data' }, async (tx) => {
      await tx.customerSubscriptionLine.create({
        data: {
          tenantId: shop.tenantId,
          subscriptionId: sub.subscriptionId,
          kind: 'CATALOG_ITEM',
          catalogItemId: item.id,
          description: 'Ramo',
          quantity: 1,
          unitPriceMinor: 65000,
          lineTotalMinor: 65000,
        },
      });
      await tx.quoteWeeklyPlan.create({
        data: {
          tenantId: shop.tenantId,
          quoteId: sub.quoteId,
          weekday: 4,
          startDate: new Date('2027-01-07T00:00:00Z'),
          duration: 'OPEN',
          fulfillmentMode: 'PICKUP',
        },
      });
    });
    await skip(sub, '2027-01-14', { reason: 'BUYER', createdById: owner.id });
    await deliveryOrder(sub, '2027-01-07');
    await pause(sub, '2027-01-21', null, { createdByKind: 'BUYER', createdById: owner.id });
    await change(sub, { status: 'PENDING' });
    await withSystemContext(db, { reason: 'test: archive shop' }, (tx) =>
      tx.tenant.update({
        where: { id: shop.tenantId },
        data: {
          status: 'ARCHIVED',
          deletionRequestedAt: new Date(Date.now() - 2 * DAY),
          deletionRequestedById: owner.id,
          deleteAfter: new Date(Date.now() - DAY),
        },
      }),
    );
    const [purged] = await withSystemContext(
      db,
      { reason: 'test: purge shop' },
      (tx) =>
        tx.$queryRaw<
          { purged: boolean }[]
        >`SELECT app_purge_tenant(${shop.tenantId}::uuid) AS purged`,
    );
    expect(purged?.purged).toBe(true);
    const left = await withSystemContext(db, { reason: 'test: purged rows' }, async (tx) => ({
      subscriptions: await tx.customerSubscription.count({ where: { tenantId: shop.tenantId } }),
      lines: await tx.customerSubscriptionLine.count({ where: { tenantId: shop.tenantId } }),
      skips: await tx.customerSubscriptionSkip.count({ where: { tenantId: shop.tenantId } }),
      plans: await tx.quoteWeeklyPlan.count({ where: { tenantId: shop.tenantId } }),
      orders: await tx.order.count({ where: { tenantId: shop.tenantId } }),
      pauses: await tx.customerSubscriptionPause.count({ where: { tenantId: shop.tenantId } }),
      changes: await tx.customerSubscriptionChange.count({ where: { tenantId: shop.tenantId } }),
    }));
    expect(left).toEqual({
      subscriptions: 0,
      lines: 0,
      skips: 0,
      plans: 0,
      orders: 0,
      pauses: 0,
      changes: 0,
    });
  });
  it('M7-2, le pause: chi l’ha messa, la fine con chi e il ritorno, vuota solo se annullata', async () => {
    const sub = await weeklySubscription(tenantA.tenantId, null);
    await expect(pause(sub, '2027-01-14', '2027-02-04')).resolves.toBeTruthy();
    await expect(pause(sub, '2027-03-04', null, { createdByKind: 'BUYER' })).resolves.toBeTruthy();
    const rejected = [
      { start: '2027-01-14', resume: null, data: { createdByKind: 'NOBODY' } },
      { start: '2027-01-14', resume: '2027-01-07', data: {} },
      // Vuota senza la fine: no.
      { start: '2027-01-14', resume: '2027-01-14', data: {} },
      // Finita senza chi l'ha finita, o senza il giorno di ritorno.
      { start: '2027-01-14', resume: '2027-01-21', data: { endedAt: new Date() } },
      { start: '2027-01-14', resume: null, data: { endedAt: new Date(), endedByKind: 'SHOP' } },
    ];
    for (const row of rejected) {
      await expect(pause(sub, row.start, row.resume, row.data)).rejects.toThrow(
        /CustomerSubscriptionPause_values_check/,
      );
    }
    await expect(
      pause(sub, '2027-04-01', '2027-04-01', { endedAt: new Date(), endedByKind: 'SHOP' }),
    ).resolves.toBeTruthy();
  });

  it('M7-2, i cambi: gli stati e i loro campi, uno in attesa per abbonamento', async () => {
    const sub = await weeklySubscription(tenantA.tenantId, null);
    const first = await change(sub);
    // Un secondo in attesa no; ritirato il primo, sì.
    await expect(change(sub)).rejects.toThrow(/CustomerSubscriptionChange_pending_key/);
    await withTenantContext(db, ctx(sub.tenantId), (tx) =>
      tx.customerSubscriptionChange.update({
        where: { id: first.id, tenantId: sub.tenantId },
        data: { status: 'WITHDRAWN' },
      }),
    );
    await expect(change(sub)).resolves.toBeTruthy();
    const rejected: Record<string, unknown>[] = [
      { status: 'MAYBE' },
      { status: 'WITHDRAWN', after: [] },
      { status: 'WITHDRAWN', fromVersion: 0 },
      { status: 'WITHDRAWN', message: ' con spazi ' },
      // Il motivo solo nel «no»; il «no» con la risposta; applicato con il giorno.
      { status: 'WITHDRAWN', declineReason: 'Muy caro' },
      { status: 'DECLINED' },
      { status: 'APPLIED', answeredAt: new Date() },
      { status: 'WITHDRAWN', appliedAt: new Date() },
      { status: 'WITHDRAWN', effectiveFrom: new Date('2027-01-14T00:00:00Z') },
      { status: 'APPLIED', appliedAt: new Date(), handledAt: new Date() },
    ];
    for (const data of rejected) {
      await expect(change(sub, data)).rejects.toThrow(/CustomerSubscriptionChange_values_check/);
    }
    await expect(
      change(sub, {
        status: 'DECLINED',
        answeredAt: new Date(),
        declineReason: 'Muy caro',
        handledAt: new Date(),
      }),
    ).resolves.toBeTruthy();
    await expect(
      change(sub, {
        status: 'APPLIED',
        appliedAt: new Date(),
        effectiveFrom: new Date('2027-01-14T00:00:00Z'),
      }),
    ).resolves.toBeTruthy();
    // L'abbonamento di un'altra fioreria no (la FK composita).
    const other = await weeklySubscription(tenantB.tenantId, null);
    await expect(
      withTenantContext(db, ctx(tenantA.tenantId), (tx) =>
        tx.customerSubscriptionPause.create({
          data: {
            tenantId: tenantA.tenantId,
            subscriptionId: other.subscriptionId,
            startDate: new Date('2027-01-14T00:00:00Z'),
            createdByKind: 'SHOP',
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it('M7-2, la guardia: chi compra vede e tocca solo pause e cambi del suo abbonamento', async () => {
    const buyer = await createTestUser(db);
    const stranger = await createTestUser(db);
    const mine = await weeklySubscription(tenantA.tenantId, buyer);
    const another = await weeklySubscription(tenantA.tenantId, stranger);
    const counter = await weeklySubscription(tenantA.tenantId, null);
    for (const sub of [mine, another, counter]) {
      await pause(sub, '2027-01-14', '2027-01-28');
      await change(sub);
    }
    const scope = { tenantId: tenantA.tenantId, userId: buyer.id, requestId: mine.requestId! };
    const seen = await withBuyerRequestContext(db, scope, async (tx) => {
      const where = { where: { tenantId: tenantA.tenantId } };
      const pauses = await tx.customerSubscriptionPause.findMany({
        ...where,
        select: { subscriptionId: true },
      });
      const changes = await tx.customerSubscriptionChange.findMany({
        ...where,
        select: { subscriptionId: true },
      });
      const touched = await tx.customerSubscriptionChange.updateMany({
        where: {
          tenantId: tenantA.tenantId,
          subscriptionId: { in: [another.subscriptionId, counter.subscriptionId] },
        },
        data: { status: 'WITHDRAWN' },
      });
      // La sua pausa la mette (e la sua risposta la scrive).
      await tx.customerSubscriptionPause.create({
        data: {
          tenantId: tenantA.tenantId,
          subscriptionId: mine.subscriptionId,
          startDate: new Date('2027-03-04T00:00:00Z'),
          createdByKind: 'BUYER',
          createdById: buyer.id,
        },
      });
      const answered = await tx.customerSubscriptionChange.updateMany({
        where: { tenantId: tenantA.tenantId, subscriptionId: mine.subscriptionId },
        data: { status: 'DECLINED', answeredAt: new Date(), answeredByUserId: buyer.id },
      });
      return {
        pauses: pauses.map((row) => row.subscriptionId),
        changes: changes.map((row) => row.subscriptionId),
        touched: touched.count,
        answered: answered.count,
      };
    });
    expect(seen).toEqual({
      pauses: [mine.subscriptionId],
      changes: [mine.subscriptionId],
      touched: 0,
      answered: 1,
    });
    // Sull'abbonamento di un altro (o del banco) non scrive niente.
    for (const sub of [another, counter]) {
      await expect(
        withBuyerRequestContext(db, scope, (tx) =>
          tx.customerSubscriptionPause.create({
            data: {
              tenantId: tenantA.tenantId,
              subscriptionId: sub.subscriptionId,
              startDate: new Date('2027-03-04T00:00:00Z'),
              createdByKind: 'BUYER',
            },
          }),
        ),
      ).rejects.toThrow();
    }
  });

  it('M7-2, «Descargar mis datos»: le pause e i cambi dei suoi abbonamenti, il motivo solo suo', async () => {
    const buyer = await createTestUser(db);
    const stranger = await createTestUser(db);
    const mine = await weeklySubscription(tenantA.tenantId, buyer);
    const another = await weeklySubscription(tenantA.tenantId, stranger);
    await pause(mine, '2027-01-14', '2027-01-28', {
      createdByKind: 'BUYER',
      createdById: buyer.id,
    });
    await pause(another, '2027-01-14', null);
    await change(mine, {
      status: 'DECLINED',
      answeredAt: new Date(),
      answeredByUserId: buyer.id,
      declineReason: 'Prefiero el precio de antes',
    });
    await change(another);
    const seen = await withUserContext(db, buyer.id, async (tx) => ({
      pauses: await tx.$queryRaw<
        { number: number; start_date: Date; resume_date: Date | null; created_by_kind: string }[]
      >`SELECT number, start_date, resume_date, created_by_kind
        FROM app_buyer_subscription_pauses()`,
      changes: await tx.$queryRaw<
        {
          status: string;
          decline_reason: string | null;
          total_before_minor: number;
          total_after_minor: number;
        }[]
      >`SELECT status, decline_reason, total_before_minor, total_after_minor
        FROM app_buyer_subscription_changes()`,
    }));
    expect(seen.pauses).toHaveLength(1);
    expect(seen.pauses[0]).toMatchObject({ created_by_kind: 'BUYER' });
    expect(seen.pauses[0]!.start_date.toISOString().slice(0, 10)).toBe('2027-01-14');
    expect(seen.changes).toEqual([
      {
        status: 'DECLINED',
        decline_reason: 'Prefiero el precio de antes',
        total_before_minor: 65000,
        total_after_minor: 70000,
      },
    ]);
    const nobody = await withTenantContext(db, ctx(tenantA.tenantId), async (tx) => [
      ...(await tx.$queryRaw<unknown[]>`SELECT * FROM app_buyer_subscription_pauses()`),
      ...(await tx.$queryRaw<unknown[]>`SELECT * FROM app_buyer_subscription_changes()`),
    ]);
    expect(nobody).toEqual([]);
  });
});

describe('V1 passo 7: il preventivo per email e il riassunto del giorno (ADR-096)', () => {
  const ctx = (tenantId: string) => ({ tenantId, userId: null });
  /** Oggi nel fuso delle fiorerie dei test, come lo calcola la funzione (mai il giorno UTC). */
  async function today(): Promise<Date> {
    const rows = await db.$queryRaw<{ day: Date }[]>`
      SELECT (now() AT TIME ZONE 'America/Mexico_City')::date AS day`;
    return rows[0]!.day;
  }
  let shopA: TestTenant;
  let shopB: TestTenant;

  /** Una fioreria LIVE (le fixture nascono DEMO, come il seed). */
  async function liveShop(): Promise<TestTenant> {
    const shop = await createTestTenant(db);
    await withSystemContext(db, { reason: 'test fixture: live shop' }, (tx) =>
      tx.tenant.update({ where: { id: shop.tenantId }, data: { mode: 'LIVE' } }),
    );
    return shop;
  }

  async function membershipOf(tenantId: string, userId: string): Promise<string> {
    const row = await withSystemContext(db, { reason: 'test fixture: membership' }, (tx) =>
      tx.membership.findFirstOrThrow({ where: { tenantId, userId }, select: { id: true } }),
    );
    return row.id;
  }

  /** Le fiorerie che il lavoro di ogni giorno riceve oggi, fra quelle date. */
  async function due(...tenantIds: string[]): Promise<string[]> {
    const rows = await db.$queryRaw<{ tenant_id: string }[]>`
      SELECT tenant_id FROM app_daily_summaries_due(1000000)`;
    const wanted = new Set(tenantIds);
    return rows.map((row) => row.tenant_id).filter((id) => wanted.has(id));
  }

  async function summaryRow(
    tenantId: string,
    membershipId: string,
    data: Partial<{
      status: 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
      attempts: number;
      sentAt: Date | null;
      updatedAt: Date;
    }> = {},
  ) {
    return withSystemContext(db, { reason: 'test fixture: daily summary' }, async (tx) =>
      tx.dailySummaryEmail.create({
        data: { tenantId, membershipId, day: await today(), ...data },
        select: { id: true },
      }),
    );
  }

  beforeAll(async () => {
    shopA = await liveShop();
    shopB = await liveShop();
  });

  it('il preventivo: al massimo 5 email, e l’ultima c’è solo con almeno una', async () => {
    const quoteId = await withSystemContext(db, { reason: 'test fixture: quote' }, async (tx) => {
      const customer = await tx.customer.create({
        data: { tenantId: shopA.tenantId, displayName: 'Lucía' },
      });
      const row = await tx.quote.create({
        data: { tenantId: shopA.tenantId, number: 1, customerId: customer.id, currency: 'MXN' },
        select: { id: true },
      });
      return row.id;
    });
    const update = (data: { emailCount: number; lastEmailedAt: Date | null }) =>
      withTenantContext(db, ctx(shopA.tenantId), (tx) =>
        tx.quote.update({ where: { id: quoteId }, data }),
      );
    await expect(update({ emailCount: 1, lastEmailedAt: new Date() })).resolves.toBeTruthy();
    await expect(update({ emailCount: 5, lastEmailedAt: new Date() })).resolves.toBeTruthy();
    await expect(update({ emailCount: 6, lastEmailedAt: new Date() })).rejects.toThrow();
    await expect(update({ emailCount: 2, lastEmailedAt: null })).rejects.toThrow();
    await expect(update({ emailCount: 0, lastEmailedAt: new Date() })).rejects.toThrow();
  });

  it('il riassunto: CHECK, una riga per persona e giorno, solo nella sua fioreria', async () => {
    const member = await membershipOf(shopA.tenantId, shopA.owner.id);
    const insert = (data: Record<string, unknown>) =>
      withTenantContext(db, ctx(shopA.tenantId), (tx) =>
        tx.dailySummaryEmail.create({
          data: {
            tenantId: shopA.tenantId,
            membershipId: member,
            day: new Date('2027-01-05T00:00:00Z'),
            ...data,
          },
        }),
      );
    await expect(insert({ attempts: 4 })).rejects.toThrow();
    await expect(insert({ attempts: 0 })).rejects.toThrow();
    await expect(insert({ status: 'SENT' })).rejects.toThrow();
    await expect(insert({ sentAt: new Date() })).rejects.toThrow();
    await expect(insert({ lastError: 'x'.repeat(61) })).rejects.toThrow();
    await expect(insert({ status: 'SENT', sentAt: new Date() })).resolves.toBeTruthy();
    // Il secondo dello stesso giorno no: è la presa in carico contro i doppi.
    await expect(insert({})).rejects.toThrow();
    // La fioreria B non lo vede e non scrive per un membro di A.
    const seenByB = await withTenantContext(db, ctx(shopB.tenantId), (tx) =>
      tx.dailySummaryEmail.findMany({ where: { membershipId: member } }),
    );
    expect(seenByB).toEqual([]);
    await expect(
      withTenantContext(db, ctx(shopB.tenantId), (tx) =>
        tx.dailySummaryEmail.create({
          data: {
            tenantId: shopB.tenantId,
            membershipId: member,
            day: new Date('2027-01-06T00:00:00Z'),
          },
        }),
      ),
    ).rejects.toSatisfy((error: unknown) => isForeignKeyViolation(error) || isRlsViolation(error));
  });

  it('a chi mandarlo oggi: le fiorerie LIVE con qualcuno acceso, verificato e non ancora servito', async () => {
    const shop = await liveShop();
    const owner = await membershipOf(shop.tenantId, shop.owner.id);
    expect(await due(shop.tenantId)).toEqual([shop.tenantId]);

    // Il proprietario lo spegne: resta solo lo staff, spento di default.
    const staffUser = await addTestMember(db, shop.tenantId, 'STAFF');
    const staff = await membershipOf(shop.tenantId, staffUser.id);
    const set = (membershipId: string, dailySummary: boolean | null) =>
      withTenantContext(db, ctx(shop.tenantId), (tx) =>
        tx.membership.update({ where: { id: membershipId }, data: { dailySummary } }),
      );
    await set(owner, false);
    expect(await due(shop.tenantId)).toEqual([]);
    await set(staff, true);
    expect(await due(shop.tenantId)).toEqual([shop.tenantId]);

    // Persona sospesa, email non verificata, appartenenza sospesa: non contano.
    const asSystem = <T>(fn: (tx: TransactionClient) => Promise<T>) =>
      withSystemContext(db, { reason: 'test fixture: daily summary people' }, fn);
    await asSystem((tx) =>
      tx.user.update({ where: { id: staffUser.id }, data: { emailVerified: false } }),
    );
    expect(await due(shop.tenantId)).toEqual([]);
    await asSystem((tx) =>
      tx.user.update({
        where: { id: staffUser.id },
        data: { emailVerified: true, status: 'SUSPENDED' },
      }),
    );
    expect(await due(shop.tenantId)).toEqual([]);
    await asSystem((tx) =>
      tx.user.update({ where: { id: staffUser.id }, data: { status: 'ACTIVE' } }),
    );
    await asSystem((tx) =>
      tx.membership.update({ where: { id: staff }, data: { status: 'SUSPENDED' } }),
    );
    expect(await due(shop.tenantId)).toEqual([]);
    await asSystem((tx) =>
      tx.membership.update({ where: { id: staff }, data: { status: 'ACTIVE' } }),
    );
    expect(await due(shop.tenantId)).toEqual([shop.tenantId]);

    // Le demo e le fiorerie sospese mai.
    await asSystem((tx) =>
      tx.tenant.update({ where: { id: shop.tenantId }, data: { mode: 'DEMO' } }),
    );
    expect(await due(shop.tenantId)).toEqual([]);
    await asSystem((tx) =>
      tx.tenant.update({
        where: { id: shop.tenantId },
        data: { mode: 'LIVE', status: 'SUSPENDED' },
      }),
    );
    expect(await due(shop.tenantId)).toEqual([]);
    await asSystem((tx) =>
      tx.tenant.update({ where: { id: shop.tenantId }, data: { status: 'ACTIVE' } }),
    );
    expect(await due(shop.tenantId)).toEqual([shop.tenantId]);
  });

  it('oggi già servito: partito, fallito 3 volte o in invio da poco no; fermo da un’ora sì', async () => {
    const shop = await liveShop();
    const owner = await membershipOf(shop.tenantId, shop.owner.id);
    const row = await summaryRow(shop.tenantId, owner, { status: 'SENT', sentAt: new Date() });
    expect(await due(shop.tenantId)).toEqual([]);
    const update = (data: Record<string, unknown>) =>
      withSystemContext(db, { reason: 'test fixture: daily summary state' }, (tx) =>
        tx.dailySummaryEmail.update({ where: { id: row.id }, data }),
      );
    await update({ status: 'FAILED', sentAt: null, attempts: 2 });
    expect(await due(shop.tenantId)).toEqual([shop.tenantId]);
    await update({ attempts: 3 });
    expect(await due(shop.tenantId)).toEqual([]);
    await update({ status: 'SENDING', attempts: 1 });
    expect(await due(shop.tenantId)).toEqual([]);
    await withSystemContext(
      db,
      { reason: 'test fixture: stale summary' },
      (tx) =>
        tx.$executeRaw`UPDATE "DailySummaryEmail"
        SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '2 hours'
        WHERE id = ${row.id}::uuid`,
    );
    expect(await due(shop.tenantId)).toEqual([shop.tenantId]);
    // Giorno vuoto per quella persona: segnato SKIPPED, la fioreria esce dal giro fino a domani.
    await update({ status: 'SKIPPED', attempts: 1 });
    expect(await due(shop.tenantId)).toEqual([]);
  });
});

describe('pannello della piattaforma: interruttori, sospensione e coda dell’IA (ADR-099)', () => {
  /** Annulla la transazione: le prove sugli interruttori non toccano le altre prove in parallelo. */
  class Rollback extends Error {}
  const inRolledBackSystemTx = async (fn: (tx: TransactionClient) => Promise<void>) => {
    await expect(
      withSystemContext(db, { reason: 'test: rolled back' }, async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  };
  const queueJob = async (tenantId: string) => {
    const requester = await createTestUser(db);
    return withSystemContext(db, { reason: 'test: accoda job' }, (tx) =>
      tx.aiJob.create({
        data: {
          tenantId,
          feature: 'BOUQUET_PREVIEW',
          requestedById: requester.id,
          inputHash: `hash-${randomUUID()}`,
          input: {},
          estimatedCostMicros: 40_000,
        },
      }),
    );
  };
  const claim = (tx: TransactionClient, tenantId: string) =>
    tx.$queryRaw<{ job_id: string }[]>`SELECT job_id FROM app_claim_ai_job(60, ${tenantId}::uuid)`;
  const setStatus = (tenantId: string, status: 'ACTIVE' | 'SUSPENDED') =>
    withSystemContext(db, { reason: 'test: stato della fioreria' }, (tx) =>
      tx.tenant.update({ where: { id: tenantId }, data: { status } }),
    );

  it('gli interruttori si leggono da ogni contesto e si scrivono solo dalla piattaforma', async () => {
    // Una riga «niente in pausa»: non cambia niente per le altre prove.
    await withSystemContext(db, { reason: 'test: interruttori' }, (tx) =>
      tx.platformSettings.upsert({
        where: { id: 1 },
        create: { id: 1 },
        update: { aiImagesPaused: false, plantAssistantPaused: false },
      }),
    );
    const person = await createTestUser(db);
    const fromShop = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      (tx) =>
        tx.platformSettings.findUnique({ where: { id: 1 }, select: { aiImagesPaused: true } }),
    );
    const fromPerson = await withUserContext(db, person.id, (tx) =>
      tx.platformSettings.findUnique({ where: { id: 1 }, select: { plantAssistantPaused: true } }),
    );
    const withoutContext = await db.platformSettings.count();
    expect(fromShop).toEqual({ aiImagesPaused: false });
    expect(fromPerson).toEqual({ plantAssistantPaused: false });
    expect(withoutContext).toBe(1);

    const tampering = await withTenantContext(
      db,
      { tenantId: tenantA.tenantId, userId: null },
      async (tx) => ({
        updated: await tx.platformSettings.updateMany({ data: { aiImagesPaused: true } }),
        deleted: await tx.platformSettings.deleteMany({}),
      }),
    );
    expect(tampering).toEqual({ updated: { count: 0 }, deleted: { count: 0 } });
    // Senza la riga, nemmeno inserirla si può fuori dalla piattaforma.
    await expect(
      withSystemContext(db, { reason: 'test: inserimento negato' }, async (tx) => {
        await tx.$executeRaw`DELETE FROM "PlatformSettings"`;
        await tx.$executeRaw`SELECT set_config('app.bypass_rls', '', true)`;
        await tx.$executeRaw`INSERT INTO "PlatformSettings" ("id", "aiImagesPaused", "updatedAt")
          VALUES (1, true, now())`;
      }),
    ).rejects.toSatisfy(isRlsViolation);
    // Una sola riga: id diverso da 1 rifiutato anche dalla piattaforma.
    await expect(
      withSystemContext(
        db,
        { reason: 'test: seconda riga' },
        (tx) =>
          tx.$executeRaw`INSERT INTO "PlatformSettings" ("id", "updatedAt") VALUES (2, now())`,
      ),
    ).rejects.toThrow(/PlatformSettings_singleton_check/);
  });

  it('una fioreria non si sospende da sola e, sospesa, non tocca la sua riga', async () => {
    const shop = await createTestTenant(db, { displayName: 'Florería Suspendida' });
    const scope = { tenantId: shop.tenantId, userId: null };
    await expect(
      withTenantContext(db, scope, (tx) =>
        tx.tenant.update({ where: { id: shop.tenantId }, data: { status: 'SUSPENDED' } }),
      ),
    ).rejects.toSatisfy(isRlsViolation);

    await setStatus(shop.tenantId, 'SUSPENDED');
    const touched = await withTenantContext(db, scope, async (tx) => ({
      renamed: await tx.tenant.updateMany({
        where: { id: shop.tenantId },
        data: { displayName: 'Otro nombre' },
      }),
      reactivated: await tx.tenant.updateMany({
        where: { id: shop.tenantId },
        data: { status: 'ACTIVE' },
      }),
    }));
    expect(touched).toEqual({ renamed: { count: 0 }, reactivated: { count: 0 } });
    // La piattaforma la riattiva.
    const back = await setStatus(shop.tenantId, 'ACTIVE');
    expect(back.status).toBe('ACTIVE');
  });

  it('la coda dell’IA salta le fiorerie sospese e si ferma con la pausa delle immagini', async () => {
    const shop = await createTestTenant(db, { displayName: 'Florería Cola' });
    const job = await queueJob(shop.tenantId);
    await setStatus(shop.tenantId, 'SUSPENDED');
    const whileSuspended = await withSystemContext(db, { reason: 'test: preleva' }, (tx) =>
      claim(tx, shop.tenantId),
    );
    expect(whileSuspended).toEqual([]);
    await setStatus(shop.tenantId, 'ACTIVE');

    // In pausa (solo in questa transazione, poi annullata): niente da prendere.
    await inRolledBackSystemTx(async (tx) => {
      await tx.platformSettings.upsert({
        where: { id: 1 },
        create: { id: 1, aiImagesPaused: true },
        update: { aiImagesPaused: true },
      });
      expect(await claim(tx, shop.tenantId)).toEqual([]);
    });

    const claimed = await withSystemContext(db, { reason: 'test: preleva' }, (tx) =>
      claim(tx, shop.tenantId),
    );
    expect(claimed).toEqual([{ job_id: job.id }]);
  });
});
