/**
 * Un ordine online da accettare oltre la sua scadenza (M3-1; M4-1 con i giorni della fioreria): si
 * annulla con il motivo giusto («nessuno l'ha accettato» o, se aspettava chi compra, «No
 * confirmaste los cambios») e lo sanno chi compra e la fioreria. È lo stesso passo per il lavoro di
 * ogni giorno, per «Accetta l'ordine» arrivato tardi e per la risposta di chi compra arrivata tardi:
 * sempre dentro la transazione, con l'ordine già bloccato da chi chiama. Le email partono dopo il
 * commit, da chi chiama.
 */
import type { TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  MARKETPLACE_EXPIRED_REASON,
  MARKETPLACE_UNCONFIRMED_REASON,
  formatOrderNumber,
  isPendingOrderExpired,
  orderWaitsForBuyer,
  type OrderChangeStatus,
} from '@floral/domain';
import { shopAcceptDaysTx } from './delivery-calendar';
import type { EmailMessage } from './mailer';
import { buyerOrderMail, expiredOrderMailsForShop, type OrderMailDeps } from './order-mail';
import { dateToParts } from './services/quote-internals';

/** Chi ha trovato l'ordine scaduto: il lavoro, la fioreria che accetta, chi compra che risponde. */
export type OrderExpiryTrigger = 'job' | 'accept' | 'buyer_answer';

/**
 * Se l'ordine è ancora da accettare e la sua scadenza è passata, lo annulla e restituisce le email
 * da mandare; altrimenti non tocca niente. Il registro ha l'autore vuoto (la regola, non una
 * persona) e, se non è il lavoro, chi l'ha trovato.
 */
export async function expirePendingOrderIfDueTx(
  tx: TransactionClient,
  input: {
    readonly tenantId: string;
    readonly orderId: string;
    readonly trigger: OrderExpiryTrigger;
  },
  deps: OrderMailDeps | null,
  now: Date = new Date(),
): Promise<{ readonly expired: boolean; readonly mails: EmailMessage[] }> {
  const { tenantId, orderId } = input;
  const [order, tenant, change, acceptDays] = await Promise.all([
    tx.order.findFirst({ where: { tenantId, id: orderId } }),
    tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } }),
    tx.orderChangeRequest.findUnique({
      where: { tenantId_orderId: { tenantId, orderId } },
      select: { status: true, askedAt: true, answeredAt: true },
    }),
    // M4-1: i giorni per accettare della fioreria, come le funzioni SQL.
    shopAcceptDaysTx(tx, tenantId),
  ]);
  if (!order || order.status !== 'PENDING_ACCEPTANCE') return { expired: false, mails: [] };
  const due = isPendingOrderExpired(
    {
      createdAt: order.createdAt,
      scheduledDate: order.scheduledDate ? dateToParts(order.scheduledDate) : null,
      changeAskedAt: change?.askedAt ?? null,
      changeAnsweredAt: change?.answeredAt ?? null,
    },
    now,
    tenant.timezone,
    // M4: quelli copiati all'invio; se mancano (ordini di prima), quelli della fioreria.
    order.acceptDays ?? acceptDays,
  );
  if (!due) return { expired: false, mails: [] };
  // M3-2: mentre aspettava la conferma di chi compra, il motivo è suo, non della fioreria.
  const unconfirmed = orderWaitsForBuyer((change?.status ?? null) as OrderChangeStatus | null);
  await tx.order.update({
    where: { tenantId_id: { tenantId, id: order.id } },
    data: {
      status: 'CANCELLED',
      statusChangedAt: now,
      cancelReason: unconfirmed ? MARKETPLACE_UNCONFIRMED_REASON : MARKETPLACE_EXPIRED_REASON,
    },
  });
  await tx.orderStatusEvent.create({
    data: { tenantId, orderId: order.id, fromStatus: order.status, toStatus: 'CANCELLED' },
  });
  await tx.auditLog.create({
    data: {
      tenantId,
      actorUserId: null,
      action: AUDIT_ACTIONS.orderExpired,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(order.number),
        ...(unconfirmed ? { unconfirmed: true } : {}),
        ...(input.trigger === 'job' ? {} : { foundOn: input.trigger }),
      },
    },
  });
  if (!deps) return { expired: true, mails: [] };
  const mails = [
    await buyerOrderMail(tx, tenantId, order.id, unconfirmed ? 'unconfirmed' : 'expired', deps),
    // M3: lo sa anche la fioreria, non solo chi compra.
    ...(await expiredOrderMailsForShop(tx, tenantId, order.id, deps, { unconfirmed })),
  ].filter((mail) => mail !== null);
  return { expired: true, mails };
}
