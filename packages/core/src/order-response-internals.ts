/**
 * Marketplace M8-2 (ADR-094): il primo passo della fioreria su un ordine online da accettare
 * («Accetta», «Rifiuta», «Chiedi conferma al cliente», «Proponi un'altra data»), per il tempo di
 * risposta di Report → «Negozio online». Si scrive una volta sola, e solo sugli ordini online; chi
 * compra che annulla e il lavoro che li fa scadere non contano come risposta.
 */
import type { TransactionClient } from '@floral/db';

/**
 * Segna la prima risposta (adesso), se manca. Con SQL diretto, così non cambia `Order.updatedAt`
 * (chiedere conferma non tocca la riga dell'ordine, M3-2). Da chiamare sotto il lock dell'ordine.
 */
export async function markOrderFirstResponseTx(
  tx: TransactionClient,
  tenantId: string,
  orderId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "Order" SET "firstResponseAt" = (now() AT TIME ZONE 'UTC')
    WHERE "tenantId" = ${tenantId}::uuid AND id = ${orderId}::uuid
      AND "placedOnline" AND "firstResponseAt" IS NULL`;
}
