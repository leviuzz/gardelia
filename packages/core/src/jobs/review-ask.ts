/**
 * Marketplace M8-2 (ADR-094): l'email «¿Cómo te fue con tu pedido PED-…?» a chi ha fatto l'ordine
 * online, il giorno dopo la consegna o il ritiro (fra 12 ore e 7 giorni dopo), una volta per ordine
 * e solo se non ha già scritto la sua opinione. Porta alla pagina dell'ordine nel conto («Dar mi
 * opinión», «Pedir de nuevo») e, se la fioreria offre Floral Care in vetrina, «¿Tienes plantas?».
 *
 * Gira nel lavoro di ogni giorno: la funzione SQL `app_orders_to_ask_review` dà solo gli ID (tutte le
 * fiorerie attive), poi ogni ordine si ricontrolla nel contesto della sua fioreria, con il lock, e si
 * prende in carico con `OrderNotice` (`REVIEW_ASK`, unico per ordine): due giri insieme non mandano
 * due email. L'email parte dopo il commit.
 */
import { getDb, withTenantContext } from '@floral/db';
import { isOrderHandedOver, orderReviewAskDue, type OrderStatus } from '@floral/domain';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import { orderReviewAskMailTx, sendOrderMails, type OrderMailDeps } from '../order-mail';
import { claimOnceNoticeTx } from '../order-message-internals';

/** Quanti ordini per giro (la funzione SQL non ne dà più di 500). */
const ASK_BATCH = 200;

/**
 * Le email «¿Cómo te fue?» del giro; restituisce quante sono partite. Senza le email (`deps` null)
 * non prende in carico niente: l'avviso preso senza mandarlo andrebbe perso, e partirà al giro con
 * le email.
 */
export async function askForOrderReviews(deps: OrderMailDeps | null): Promise<number> {
  if (!deps) return 0;
  const candidates = await getDb().$queryRaw<{ tenant_id: string; order_id: string }[]>`
    SELECT tenant_id, order_id FROM app_orders_to_ask_review(${ASK_BATCH}::int)`;
  let asked = 0;
  for (const candidate of candidates) {
    try {
      const result = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx): Promise<{ done: boolean; mails: EmailMessage[] }> => {
          await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${candidate.order_id}::uuid
            AND "tenantId" = ${candidate.tenant_id}::uuid FOR UPDATE`;
          const order = await tx.order.findFirst({
            where: { tenantId: candidate.tenant_id, id: candidate.order_id },
            select: {
              id: true,
              status: true,
              placedOnline: true,
              buyerUserId: true,
              statusChangedAt: true,
              review: { select: { id: true } },
            },
          });
          // Ricontrollato sotto il lock: nel frattempo può essere arrivata l'opinione.
          if (
            !order?.placedOnline ||
            !order.buyerUserId ||
            order.review ||
            !isOrderHandedOver(order.status as OrderStatus) ||
            !orderReviewAskDue(order.statusChangedAt)
          ) {
            return { done: false, mails: [] };
          }
          const claimed = await claimOnceNoticeTx(tx, {
            tenantId: candidate.tenant_id,
            orderId: order.id,
            kind: 'REVIEW_ASK',
          });
          if (!claimed) return { done: false, mails: [] };
          const mail = await orderReviewAskMailTx(tx, candidate.tenant_id, order.id, deps);
          return { done: true, mails: mail ? [mail] : [] };
        },
      );
      if (result.done) asked += 1;
      if (result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
    } catch (error) {
      logger.error(
        { err: error, orderId: candidate.order_id },
        'email «¿Cómo te fue?» non mandata',
      );
    }
  }
  return asked;
}
