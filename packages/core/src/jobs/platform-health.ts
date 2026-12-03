/**
 * Avvisi della piattaforma (ADR-100): la manutenzione di ogni giorno guarda la spesa IA del mese
 * (immagini, contro il tetto della piattaforma) e la coda delle immagini. Oltre una
 * soglia scrive una riga `alert` del logger: con Sentry diventa un problema, raggruppato per chiave
 * (uno per soglia e mese per la spesa, uno al giorno per la coda). Senza Sentry resta nel log.
 */
import { getDb } from '@floral/db';
import {
  PLATFORM_ALERTS,
  platformQueueAlert,
  platformSpendAlert,
  type PlatformAlert,
  type PlatformAlertKind,
} from '@floral/domain';
import { aiSpendSinceTx, budgetMonthStart } from '../ai/budget';
import { aiMonthlyBudgetMicros } from '../ai/providers';
import { readAiQueueHealthTx } from '../ai/queue-health';
import { logger } from '../logger';
import { readPlatformSwitchesTx } from '../platform-switches';

const ALERT_MESSAGES: Readonly<Record<PlatformAlertKind, string>> = {
  ai_images_spend: 'spesa delle immagini con l’IA oltre una soglia del tetto del mese',
  ai_queue_stuck: 'coda delle immagini ferma',
};

export interface PlatformHealthOptions {
  readonly now?: Date;
  /** Solo per i test: il tetto al posto di quello della configurazione. */
  readonly imagesBudgetMicros?: number;
}

/** Controlla spesa e coda e scrive gli avvisi; restituisce quanti ne ha scritti. */
export async function checkPlatformHealth(options: PlatformHealthOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const db = getDb();
  const monthStart = budgetMonthStart(now);
  const images = await aiSpendSinceTx(db, monthStart);
  const switches = await readPlatformSwitchesTx(db);
  const queue = await readAiQueueHealthTx(db, PLATFORM_ALERTS.queueStaleMinutes);
  const alerts = [
    platformSpendAlert({
      kind: 'ai_images_spend',
      spentMicros: images,
      budgetMicros: options.imagesBudgetMicros ?? aiMonthlyBudgetMicros(),
      monthStart,
    }),
    platformQueueAlert({
      paused: switches.aiImagesPaused,
      oldestQueuedMinutes: queue.oldestQueuedMinutes,
      stalledRunning: queue.stalledRunning,
      day: now.toISOString().slice(0, 10),
    }),
  ].filter((alert): alert is PlatformAlert => alert !== null);
  for (const alert of alerts) {
    const fields = { alert: alert.kind, alertKey: alert.key, ...alert.fields };
    if (alert.level === 'error') logger.error(fields, ALERT_MESSAGES[alert.kind]);
    else logger.warn(fields, ALERT_MESSAGES[alert.kind]);
  }
  return alerts.length;
}
