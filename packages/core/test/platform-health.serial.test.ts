import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { logger, setErrorReporter, type ErrorReport } from '../src/index';
import {
  PLATFORM_TEST_ERROR_MESSAGE,
  getPlatformOverview,
  sendPlatformTestError,
  type PlatformContext,
} from '../src/admin';
import { aiSpendSinceTx, budgetMonthStart } from '../src/ai/budget';
import { readAiQueueHealthTx, type AiQueueHealth } from '../src/ai/queue-health';
import { checkPlatformHealth } from '../src/jobs/platform-health';
import { createTestShop, type TestShop } from '../src/testing';
import { createPanelAdmin, panelContext } from './support/platform';

/**
 * Avvisi della piattaforma (ADR-100): la spesa IA del mese contro i tetti e la coda delle immagini.
 * Gira in `core-serial`, dopo gli altri progetti: mette in coda lavori vecchi (un altro test che
 * svuota la coda li prenderebbe) e accende l'interruttore delle immagini. Il database dei test non
 * si ricrea a ogni giro: i conteggi si confrontano con quelli di prima.
 */

const db = getDb();
const HOUR_MS = 60 * 60 * 1000;
const STALE_MINUTES = 60;

let active: TestShop;
let suspended: TestShop;
let ctx: PlatformContext;
const reports: ErrorReport[] = [];
const created: string[] = [];
let previousLevel = logger.level;

async function addJob(
  shop: TestShop,
  data: {
    readonly status: 'QUEUED' | 'RUNNING';
    readonly runAfter: Date;
    readonly lockedUntil?: Date;
    readonly estimatedCostMicros?: number;
  },
): Promise<void> {
  const job = await withSystemContext(db, { reason: 'test: lavoro in coda' }, (tx) =>
    tx.aiJob.create({
      data: {
        tenantId: shop.tenant.tenantId,
        feature: 'BOUQUET_PREVIEW',
        status: data.status,
        requestedById: shop.tenant.owner.id,
        inputHash: `test-health-${randomUUID()}`,
        input: {},
        runAfter: data.runAfter,
        lockedUntil: data.lockedUntil ?? null,
        estimatedCostMicros: data.estimatedCostMicros ?? 0,
      },
      select: { id: true },
    }),
  );
  created.push(job.id);
}

async function queue(): Promise<AiQueueHealth> {
  return readAiQueueHealthTx(db, STALE_MINUTES);
}

async function setImagesPaused(paused: boolean): Promise<void> {
  await withSystemContext(db, { reason: 'test: interruttore delle immagini' }, (tx) =>
    tx.platformSettings.upsert({
      where: { id: 1 },
      create: { id: 1, aiImagesPaused: paused },
      update: { aiImagesPaused: paused },
    }),
  );
}

beforeAll(async () => {
  active = await createTestShop('Salud de la cola');
  suspended = await createTestShop('Salud suspendida');
  await withSystemContext(db, { reason: 'test: fioreria sospesa' }, (tx) =>
    tx.tenant.update({ where: { id: suspended.tenant.tenantId }, data: { status: 'SUSPENDED' } }),
  );
  ctx = await panelContext(await createPanelAdmin('Admin Salud'));
  // Nei test i log sono spenti e pino non chiamerebbe il reporter: qui si accendono.
  previousLevel = logger.level;
  logger.level = 'info';
  setErrorReporter((report) => reports.push(report));
});

afterEach(async () => {
  reports.length = 0;
  await withSystemContext(db, { reason: 'test: pulizia della coda' }, async (tx) => {
    await tx.aiJob.deleteMany({ where: { id: { in: created } } });
    await tx.platformSettings.deleteMany({});
  });
  created.length = 0;
});

afterAll(async () => {
  setErrorReporter(null);
  logger.level = previousLevel;
  await disconnectDb();
});

describe('la salute della coda delle immagini', () => {
  it('conta solo i lavori pronti delle fiorerie attive, e quelli fermi', async () => {
    const before = await queue();
    const now = Date.now();
    await addJob(active, { status: 'QUEUED', runAfter: new Date(now - 2 * HOUR_MS) });
    await addJob(active, { status: 'QUEUED', runAfter: new Date(now + HOUR_MS) });
    await addJob(active, {
      status: 'RUNNING',
      runAfter: new Date(now - 3 * HOUR_MS),
      lockedUntil: new Date(now - 2 * HOUR_MS),
    });
    await addJob(active, {
      status: 'RUNNING',
      runAfter: new Date(now - 60_000),
      lockedUntil: new Date(now + 5 * 60_000),
    });
    // La fioreria sospesa aspetta apposta: i suoi lavori non contano.
    await addJob(suspended, { status: 'QUEUED', runAfter: new Date(now - 5 * HOUR_MS) });
    await addJob(suspended, {
      status: 'RUNNING',
      runAfter: new Date(now - 5 * HOUR_MS),
      lockedUntil: new Date(now - 4 * HOUR_MS),
    });

    const after = await queue();
    expect(after.queued - before.queued).toBe(1);
    expect(after.running - before.running).toBe(2);
    expect(after.stalledRunning - before.stalledRunning).toBe(1);
    expect(after.oldestQueuedMinutes).toBeGreaterThanOrEqual(119);
    // La «Panoramica» del pannello mostra gli stessi numeri.
    expect((await getPlatformOverview(ctx)).queue).toEqual(after);
  });

  it('il ruolo dell’app legge solo numeri, senza vedere le righe delle fiorerie', async () => {
    await addJob(active, { status: 'QUEUED', runAfter: new Date(Date.now() - 2 * HOUR_MS) });
    const rows = await db.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM app_ai_queue_health(${STALE_MINUTES}::integer)`;
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
      'oldest_queued_minutes',
      'queued',
      'running',
      'stalled_running',
    ]);
    // Fuori dalla funzione la RLS nasconde i lavori a chi non è nella fioreria.
    expect(await db.aiJob.count({ where: { id: { in: created } } })).toBe(0);
  });
});

describe('gli avvisi della manutenzione', () => {
  const day = () => new Date().toISOString().slice(0, 10);
  const keys = () => reports.flatMap((report) => report.fingerprint?.slice(1) ?? []);

  it('una coda ferma fa un avviso al giorno, come errore raggruppato per chiave', async () => {
    await addJob(active, { status: 'QUEUED', runAfter: new Date(Date.now() - 2 * HOUR_MS) });
    const alerts = await checkPlatformHealth({
      imagesBudgetMicros: Number.MAX_SAFE_INTEGER,
      assistantBudgetMicros: Number.MAX_SAFE_INTEGER,
    });
    expect(alerts).toBe(1);
    expect(keys()).toEqual([`ai_queue_stuck:${day()}`]);
    expect(reports[0]).toMatchObject({
      level: 'error',
      message: 'coda delle immagini ferma',
      fields: { alert: 'ai_queue_stuck', alertKey: `ai_queue_stuck:${day()}` },
    });
    expect(reports[0]?.error).toBeUndefined();
  });

  it('con le immagini in pausa la coda aspetta apposta: nessun avviso', async () => {
    await addJob(active, { status: 'QUEUED', runAfter: new Date(Date.now() - 2 * HOUR_MS) });
    await setImagesPaused(true);
    await checkPlatformHealth({
      imagesBudgetMicros: Number.MAX_SAFE_INTEGER,
      assistantBudgetMicros: Number.MAX_SAFE_INTEGER,
    });
    expect(keys().some((key) => key.startsWith('ai_queue_stuck'))).toBe(false);
  });

  it('la spesa delle immagini oltre l’80% e oltre il tetto, una chiave per soglia e mese', async () => {
    await setImagesPaused(true);
    await addJob(active, {
      status: 'QUEUED',
      runAfter: new Date(),
      estimatedCostMicros: 50_000,
    });
    const monthStart = budgetMonthStart(new Date());
    const month = monthStart.toISOString().slice(0, 7);
    const spent = await aiSpendSinceTx(db, monthStart);
    expect(spent).toBeGreaterThanOrEqual(50_000);

    // Tetto poco sopra la spesa: fra l'80% e il 100%.
    await checkPlatformHealth({
      imagesBudgetMicros: Math.ceil(spent / 0.9),
      assistantBudgetMicros: Number.MAX_SAFE_INTEGER,
    });
    expect(keys()).toEqual([`ai_images_spend:80:${month}`]);
    expect(reports[0]).toMatchObject({ level: 'warning', fields: { threshold: 80 } });

    reports.length = 0;
    await checkPlatformHealth({
      imagesBudgetMicros: spent,
      assistantBudgetMicros: Number.MAX_SAFE_INTEGER,
    });
    expect(keys()).toEqual([`ai_images_spend:100:${month}`]);
    expect(reports[0]).toMatchObject({ level: 'error', fields: { threshold: 100 } });

    reports.length = 0;
    expect(
      await checkPlatformHealth({
        imagesBudgetMicros: Number.MAX_SAFE_INTEGER,
        assistantBudgetMicros: Number.MAX_SAFE_INTEGER,
      }),
    ).toBe(0);
    expect(reports).toEqual([]);
  });
});

describe('l’errore di prova del pannello', () => {
  it('con il reporter arriva come eccezione; senza, resta nel log e il pannello lo dice', () => {
    expect(sendPlatformTestError(ctx)).toEqual({ reported: true });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      level: 'error',
      message: 'errore di prova dal pannello della piattaforma',
      fields: { userId: ctx.userId },
    });
    expect(reports[0]?.error).toBeInstanceOf(Error);
    expect((reports[0]?.error as Error).message).toBe(PLATFORM_TEST_ERROR_MESSAGE);

    setErrorReporter(null);
    try {
      expect(sendPlatformTestError(ctx)).toEqual({ reported: false });
      expect(reports).toHaveLength(1);
    } finally {
      setErrorReporter((report) => reports.push(report));
    }
  });
});
