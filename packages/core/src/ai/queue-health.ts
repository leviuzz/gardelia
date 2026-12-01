import type { TransactionClient } from '@floral/db';

/**
 * La salute della coda delle immagini (ADR-100), da `app_ai_queue_health`: solo numeri, di tutte le
 * fiorerie attive (quelle sospese aspettano apposta). La usano la manutenzione di ogni giorno (gli
 * avvisi) e la «Panoramica» del pannello della piattaforma.
 */
export interface AiQueueHealth {
  /** Immagini pronte che aspettano di partire. */
  readonly queued: number;
  readonly running: number;
  /** In corso con il turno scaduto da almeno `staleMinutes`: nessuno le ha riprese. */
  readonly stalledRunning: number;
  /** Minuti dall'immagine in attesa più vecchia; null se nessuna aspetta. */
  readonly oldestQueuedMinutes: number | null;
}

export async function readAiQueueHealthTx(
  tx: TransactionClient,
  staleMinutes: number,
): Promise<AiQueueHealth> {
  const rows = await tx.$queryRaw<
    {
      queued: number;
      running: number;
      stalled_running: number;
      oldest_queued_minutes: number | null;
    }[]
  >`SELECT * FROM app_ai_queue_health(${staleMinutes}::integer)`;
  const row = rows[0];
  return {
    queued: Number(row?.queued ?? 0),
    running: Number(row?.running ?? 0),
    stalledRunning: Number(row?.stalled_running ?? 0),
    oldestQueuedMinutes:
      row?.oldest_queued_minutes === null || row?.oldest_queued_minutes === undefined
        ? null
        : Number(row.oldest_queued_minutes),
  };
}
