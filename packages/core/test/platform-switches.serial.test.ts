import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import { AUDIT_ACTIONS, type BouquetPreviewSpec } from '@floral/domain';
import {
  getPlatformOverview,
  getPlatformSwitchesForPanel,
  setPlatformSwitch,
  type PlatformContext,
} from '../src/admin';
import {
  MemoryStorage,
  createCatalogItem,
  getAiQuota,
  getBouquetPreview,
  getPlatformPauses,
  requestBouquetPreview,
  saveBouquetConfiguration,
  setAiProvider,
  setObjectStorage,
  type AiImageProvider,
  type GeneratedImage,
  type TenantContext,
} from '../src/index';
import { processNextAiJob } from '../src/ai/worker';
import { assignTenantPlan, changePlatformSwitch } from '../src/platform';
import { createTestShop, itemInput } from '../src/testing';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * Gli interruttori del pannello della piattaforma (ADR-099). Cambiano lo stato di TUTTA la
 * piattaforma: questo file gira da solo, dopo gli altri progetti (`core-serial`), e rimette sempre
 * tutto in funzione (cancella la riga degli interruttori dopo ogni test).
 *
 *  - Immagini in pausa: niente richieste nuove (`ai_paused`, anche «Genera un'altra versione»), ma le
 *    immagini già fatte o in corso si mostrano senza crediti; i lavori in coda aspettano la ripresa.
 *  - L'interruttore dell'assistente delle piante non c'è più (ADR-104).
 */

const db = getDb();
const STAMP = Date.now().toString(36);

async function resetSwitches(): Promise<void> {
  await withSystemContext(db, { reason: 'test: interruttori di nuovo in funzione' }, (tx) =>
    tx.platformSettings.deleteMany({}),
  );
}

let admin: TestUser;
let ctx: PlatformContext;

beforeAll(async () => {
  await resetSwitches();
  admin = await createPanelAdmin('Admin Interruptores');
  ctx = await panelContext(admin);
  setObjectStorage(new MemoryStorage());
});

afterEach(async () => {
  await resetSwitches();
});

afterAll(async () => {
  await resetSwitches();
  setAiProvider(undefined);
  setObjectStorage(null);
  await disconnectDb();
});

describe('gli interruttori', () => {
  it('nessuna riga = tutto in funzione; il cambio va nel registro, una volta sola', async () => {
    expect(await getPlatformSwitchesForPanel(ctx)).toEqual({
      aiImagesPaused: false,
      updatedAt: null,
    });
    await expect(
      setPlatformSwitch(ctx, { switchName: 'NOPE', paused: 'on' }),
    ).rejects.toMatchObject({ fieldErrors: { switchName: 'invalid_option' } });
    expect(await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'on' })).toEqual({
      switchName: 'AI_IMAGES',
      paused: true,
      changed: true,
    });
    expect(await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'true' })).toMatchObject(
      {
        changed: false,
      },
    );
    expect(await getPlatformSwitchesForPanel(ctx)).toMatchObject({
      aiImagesPaused: true,
      updatedAt: expect.any(Date),
    });
    expect((await getPlatformOverview(ctx)).switches.aiImagesPaused).toBe(true);
    // Dalla riserva su GitHub, con l'email dell'operatore.
    expect(
      await changePlatformSwitch({
        operatorEmail: admin.email,
        switchName: 'AI_IMAGES',
        paused: false,
      }),
    ).toMatchObject({ paused: false, changed: true });
    await expect(
      changePlatformSwitch({
        operatorEmail: (await createTestUser(db)).email,
        switchName: 'AI_IMAGES',
        paused: true,
      }),
    ).rejects.toMatchObject({ reason: 'platform_admin_required' });

    const rows = await auditRows({
      tenantId: null,
      actorUserId: admin.id,
      action: AUDIT_ACTIONS.platformSwitchChanged,
    });
    expect(rows.map((row) => row.metadata)).toEqual([
      { switch: 'AI_IMAGES', paused: true, via: 'platform-panel' },
      { switch: 'AI_IMAGES', paused: false, via: 'platform-cli' },
    ]);
    expect(rows[0]).toMatchObject({ entityType: 'PlatformSettings', entityId: null });
  });

  it('la fioreria vede le pause, staff compreso; il permesso si controlla per primo', async () => {
    const shop = await createTestShop('Florería Ve Pausas');
    expect(await getPlatformPauses(shop.staff)).toEqual({ aiImagesPaused: false });
    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'true' });
    expect(await getPlatformPauses(shop.owner)).toEqual({ aiImagesPaused: true });
    expect(await getPlatformPauses(shop.staff)).toEqual({ aiImagesPaused: true });
    // L'interruttore dell'assistente delle piante non c'è più (ADR-104).
    await expect(
      setPlatformSwitch(ctx, { switchName: 'PLANT_ASSISTANT', paused: 'true' }),
    ).rejects.toMatchObject({ fieldErrors: { switchName: 'invalid_option' } });
    // Un ruolo senza `tenant:read` non arriva alla lettura.
    await expect(
      getPlatformPauses({ ...shop.staff, role: 'NONE' } as unknown as TenantContext),
    ).rejects.toMatchObject({ reason: 'tenant:read' });
  });
});

// -----------------------------------------------------------------------------
// Immagini con l'IA
// -----------------------------------------------------------------------------

class StubProvider implements AiImageProvider {
  readonly id = 'stub';
  readonly model = `stub-switches-${STAMP}`;
  readonly simulated = false;
  readonly acceptsImages = false;
  readonly estimatedCostMicros = 40_000;
  calls = 0;

  async generate(_request: { readonly spec: BouquetPreviewSpec }): Promise<GeneratedImage> {
    this.calls += 1;
    return { bytes: new Uint8Array([137, 80, 78, 71, 1]), contentType: 'image/png', costMicros: 1 };
  }
}

describe('la pausa delle immagini con l’IA', () => {
  it('niente di nuovo, nemmeno un’altra versione; il già fatto si mostra; la coda aspetta', async () => {
    const provider = new StubProvider();
    setAiProvider(provider);
    const shop = await createTestShop('Florería Pausa IA');
    await assignTenantPlan({
      operatorEmail: admin.email,
      tenantSlug: shop.tenant.slug,
      planCode: 'PROFESSIONAL',
      status: 'PILOT',
    });
    const rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja' }));
    const design = (roses: number) =>
      saveBouquetConfiguration(shop.owner, {
        name: `Ramo ${roses}`,
        style: 'ROMANTIC',
        size: 'MEDIUM',
        budget: '',
        notes: '',
        lines: [{ catalogItemId: rose.id, quantity: roses }],
      });
    const done = await design(5);
    const waiting = await design(7);
    const fresh = await design(9);
    const ready = await requestBouquetPreview(shop.owner, done.id);
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('succeeded');
    const queued = await requestBouquetPreview(shop.owner, waiting.id);
    expect(queued.status).toBe('QUEUED');
    const used = (await getAiQuota(shop.owner)).includedUsed;

    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'on' });
    // Il già fatto e il in corso si mostrano, senza crediti.
    expect(await getBouquetPreview(shop.owner, done.id)).toMatchObject({
      paused: true,
      preview: { jobId: ready.jobId, status: 'SUCCEEDED' },
    });
    expect(await requestBouquetPreview(shop.owner, done.id)).toMatchObject({
      jobId: ready.jobId,
      reused: true,
    });
    expect(await requestBouquetPreview(shop.owner, waiting.id)).toMatchObject({
      jobId: queued.jobId,
      reused: true,
    });
    // Niente di nuovo.
    await expect(requestBouquetPreview(shop.owner, fresh.id)).rejects.toMatchObject({
      reason: 'ai_paused',
    });
    await expect(
      requestBouquetPreview(shop.owner, done.id, new Date(), { anotherVersion: true }),
    ).rejects.toMatchObject({ reason: 'ai_paused' });
    expect((await getAiQuota(shop.owner)).includedUsed).toBe(used);
    // La coda aspetta: il lavoro non parte.
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('idle');
    expect((await getBouquetPreview(shop.owner, waiting.id)).preview?.status).toBe('QUEUED');
    expect(provider.calls).toBe(1);

    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: '' });
    expect((await getBouquetPreview(shop.owner, done.id)).paused).toBe(false);
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('succeeded');
    expect((await getBouquetPreview(shop.owner, waiting.id)).preview?.status).toBe('SUCCEEDED');
    expect((await requestBouquetPreview(shop.owner, fresh.id)).status).toBe('QUEUED');
    setAiProvider(undefined);
  });
});
