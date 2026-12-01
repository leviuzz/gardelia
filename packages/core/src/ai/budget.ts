import type { TransactionClient } from '@floral/db';
import { aiMonthlyBudgetMicros } from './providers';

/** Il primo istante del mese in UTC: da qui contano i tetti mensili (immagini e assistente). */
export function budgetMonthStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Spesa delle immagini di tutte le fiorerie da `since` (micro-USD): stimata per i job in corso, reale
 * per quelli finiti (anteprime, descrizioni di stile e scontorni).
 */
export async function aiSpendSinceTx(tx: TransactionClient, since: Date): Promise<number> {
  const spent = await tx.$queryRaw<{ total: bigint }[]>`
    SELECT app_ai_spend_since(${since}::timestamptz) AS total`;
  return Number(spent[0]?.total ?? 0);
}

/**
 * Tetto di spesa mensile della piattaforma (ADR-024): la spesa del mese di tutte le fiorerie più il
 * nuovo costo resta entro il tetto?
 */
export async function fitsMonthlyAiBudget(
  tx: TransactionClient,
  extraMicros: number,
  now: Date,
): Promise<boolean> {
  return (await aiSpendSinceTx(tx, budgetMonthStart(now))) + extraMicros <= aiMonthlyBudgetMicros();
}
