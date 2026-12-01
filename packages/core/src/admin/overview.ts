/**
 * Il pannello della piattaforma (ADR-099): la panoramica. Le fiorerie per stato e per modo e quelle
 * nuove degli ultimi 30 giorni; la spesa del mese di immagini e assistente contro i tetti (gli stessi
 * dei controlli di spesa, dal primo del mese in UTC); gli interruttori; la coda delle immagini
 * (ADR-100); le opinioni segnalate da decidere e gli eventi di sicurezza degli ultimi 7 giorni.
 */
import { getDb, withSystemContext } from '@floral/db';
import {
  PLATFORM_ALERTS,
  PLATFORM_TENANT_MODES,
  PLATFORM_TENANT_STATUSES,
  type PlatformTenantMode,
  type PlatformTenantStatus,
} from '@floral/domain';
import { aiSpendSinceTx, budgetMonthStart } from '../ai/budget';
import { assistantMonthlyBudgetMicros } from '../ai/plant-assistant';
import { aiMonthlyBudgetMicros } from '../ai/providers';
import { readAiQueueHealthTx, type AiQueueHealth } from '../ai/queue-health';
import { readPlatformSwitchesTx, type PlatformSwitchesDto } from '../platform-switches';
import { assistantSpendSinceTx } from '../services/plant-assistant-internals';
import { assertPlatformContext, type PlatformContext } from './context';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PlatformSpendDto {
  /** Spesa del mese in micro-USD (stimata per i lavori in corso, vera per quelli finiti). */
  readonly spentMicros: number;
  /** Il tetto del mese (`AI_MONTHLY_BUDGET_USD`, `ASSISTANT_MONTHLY_BUDGET_USD`). */
  readonly budgetMicros: number;
}

export interface PlatformOverviewDto {
  readonly shops: {
    readonly total: number;
    readonly byStatus: Readonly<Record<PlatformTenantStatus, number>>;
    /** Vere e demo, di ogni stato. */
    readonly byMode: Readonly<Record<PlatformTenantMode, number>>;
    /** «Eliminar florería» in corso (archiviate con la data della cancellazione). */
    readonly deletionPending: number;
    readonly newLast30Days: number;
  };
  readonly spend: {
    readonly monthStart: Date;
    readonly images: PlatformSpendDto;
    readonly assistant: PlatformSpendDto;
  };
  readonly switches: PlatformSwitchesDto;
  /**
   * La coda delle immagini di tutte le fiorerie attive (ADR-100): in attesa, in corso, ferme da
   * almeno `PLATFORM_ALERTS.queueStaleMinutes` minuti, e da quanto aspetta la più vecchia.
   */
  readonly queue: AiQueueHealth;
  /** Opinioni segnalate dalle fiorerie e non ancora decise. */
  readonly reportedReviews: number;
  readonly securityEventsLast7Days: number;
}

export async function getPlatformOverview(
  pctx: PlatformContext,
  now: Date = new Date(),
): Promise<PlatformOverviewDto> {
  assertPlatformContext(pctx);
  const monthStart = budgetMonthStart(now);
  return withSystemContext(getDb(), { reason: 'platform: panoramica (pannello)' }, async (tx) => {
    const groups = await tx.tenant.groupBy({
      by: ['status', 'mode'],
      _count: { _all: true },
    });
    const byStatus = Object.fromEntries(PLATFORM_TENANT_STATUSES.map((s) => [s, 0])) as Record<
      PlatformTenantStatus,
      number
    >;
    const byMode = Object.fromEntries(PLATFORM_TENANT_MODES.map((m) => [m, 0])) as Record<
      PlatformTenantMode,
      number
    >;
    for (const group of groups) {
      byStatus[group.status] += group._count._all;
      byMode[group.mode] += group._count._all;
    }
    const deletionPending = await tx.tenant.count({
      where: { status: 'ARCHIVED', deleteAfter: { not: null } },
    });
    const newLast30Days = await tx.tenant.count({
      where: { createdAt: { gte: new Date(now.getTime() - 30 * DAY_MS) } },
    });
    const images = await aiSpendSinceTx(tx, monthStart);
    const assistant = await assistantSpendSinceTx(tx, monthStart);
    const switches = await readPlatformSwitchesTx(tx);
    const queue = await readAiQueueHealthTx(tx, PLATFORM_ALERTS.queueStaleMinutes);
    const reportedReviews = await tx.orderReview.count({
      where: { reportedAt: { not: null }, moderatedAt: null },
    });
    const securityEventsLast7Days = await tx.auditLog.count({
      where: {
        action: { startsWith: 'security.' },
        createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) },
      },
    });
    return {
      shops: {
        total: groups.reduce((sum, group) => sum + group._count._all, 0),
        byStatus,
        byMode,
        deletionPending,
        newLast30Days,
      },
      spend: {
        monthStart,
        images: { spentMicros: images, budgetMicros: aiMonthlyBudgetMicros() },
        assistant: { spentMicros: assistant, budgetMicros: assistantMonthlyBudgetMicros() },
      },
      switches,
      queue,
      reportedReviews,
      securityEventsLast7Days,
    };
  });
}
