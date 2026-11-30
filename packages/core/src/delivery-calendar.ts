/**
 * Le regole dei giorni degli ordini online di una fioreria (marketplace M4-1, ADR-093), lette in un
 * posto solo, dentro la transazione di chi le usa: modulo d'ordine, invio, vetrina, ricerca, pagina
 * dell'ordine, lavoro di ogni giorno. Le regole vere sono nel dominio (`marketplaceDateProblem`,
 * `pendingOrderDeadline`); qui si leggono i dati della fioreria che servono.
 */
import type { TransactionClient } from '@floral/db';
import { MARKETPLACE_ORDER_LIMITS } from '@floral/domain';

/**
 * I giorni per accettare un ordine online della fioreria (1–3, `OnlineStore.acceptDays`): 3 se la
 * fioreria non ha ancora salvato il negozio online. Le funzioni SQL della scadenza leggono la stessa
 * colonna con lo stesso valore di riserva.
 */
export async function shopAcceptDaysTx(tx: TransactionClient, tenantId: string): Promise<number> {
  const store = await tx.onlineStore.findUnique({
    where: { tenantId },
    select: { acceptDays: true },
  });
  return store?.acceptDays ?? MARKETPLACE_ORDER_LIMITS.acceptDays;
}
