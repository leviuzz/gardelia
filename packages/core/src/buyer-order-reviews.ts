/**
 * Marketplace M8-2 (ADR-094) — l'opinione di chi ha fatto l'ordine online, dal suo conto: «¿Cómo te
 * fue?» con le stelle e il commento facoltativo, dopo la consegna o il ritiro e fino a 30 giorni
 * dopo, una per ordine. «Eliminar mi opinión» la cancella davvero (un dato della persona); entro i 30
 * giorni se ne scrive un'altra. Una nascosta da Gardelia non si cancella dall'app: così non si
 * ripubblica la stessa (PROPOSTO).
 *
 * Sempre dall'ingresso unico `withBuyerOrder`: la fioreria dell'ordine solo per chi l'ha fatto, il
 * lock dell'ordine (due invii insieme: una opinione sola) e la guardia del database su
 * `OrderReview`. Il registro scrive chi compra come autore, con le stelle e mai il testo; proprietari
 * e gerenti ricevono l'avviso per email dopo il commit, senza il testo.
 */
import {
  AUDIT_ACTIONS,
  formatOrderNumber,
  orderReviewProblem,
  orderReviewSchema,
  reviewAuthorLabel,
  toFieldErrors,
  type OrderReviewStatus,
} from '@floral/domain';
import { withBuyerOrder } from './buyer-orders';
import type { RequestMeta } from './context';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import type { EmailMessage } from './mailer';
import { newOrderReviewMailsForShop, sendOrderMails, type OrderMailDeps } from './order-mail';
import { laterSubscriptionDeliveryTx } from './order-review-internals';
import type { BuyerContext } from './services/buyer-account';

/**
 * «Publicar opinión»: le stelle (obbligatorie) e il commento facoltativo. Si vede subito nella
 * tienda con il nome e l'iniziale del cognome.
 */
export async function publishBuyerOrderReview(
  buyer: BuyerContext,
  orderId: string,
  rawInput: unknown,
  deps: OrderMailDeps | null,
  options: { readonly request?: RequestMeta; readonly now?: Date } = {},
): Promise<void> {
  const parsed = orderReviewSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const now = options.now ?? new Date();
  const result = await withBuyerOrder(
    buyer,
    orderId,
    async (tx, { shop, order }) => {
      const tenantId = shop.tenantId;
      const existing = await tx.orderReview.findFirst({
        where: { tenantId, orderId: order.id },
        select: { id: true },
      });
      const problem = orderReviewProblem({
        status: order.status,
        handedOverAt: order.statusChangedAt,
        hasReview: existing !== null,
        now,
        // M7-1: di un abbonamento si dà un'opinione sola, sulla prima consegna.
        laterSubscriptionDelivery: await laterSubscriptionDeliveryTx(tx, order),
      });
      if (problem) throw new ConflictError(problem);
      await tx.orderReview.create({
        data: {
          tenantId,
          orderId: order.id,
          buyerUserId: buyer.userId,
          rating: input.rating,
          comment: input.comment,
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.orderReviewPublished,
          entityType: 'Order',
          entityId: order.id,
          // Le stelle e se c'è un commento, mai il testo.
          metadata: {
            number: formatOrderNumber(order.number),
            rating: input.rating,
            withComment: input.comment !== null,
          },
          requestId: options.request?.requestId ?? null,
          ipAddress: options.request?.ipAddress ?? null,
        },
      });
      if (!deps) return { tenantId, mails: [] as EmailMessage[] };
      const user = await tx.user.findUnique({
        where: { id: buyer.userId },
        select: { name: true },
      });
      const mails = await newOrderReviewMailsForShop(
        tx,
        tenantId,
        order.id,
        { authorLabel: reviewAuthorLabel(user?.name) ?? 'Cliente', rating: input.rating },
        deps,
      );
      return { tenantId, mails };
    },
    { lock: true },
  );
  if (deps && result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
  logger.info({ tenantId: result.tenantId, orderId }, 'opinione di chi compra');
}

/** «Eliminar mi opinión»: la cancella davvero, con la risposta della fioreria. */
export async function deleteBuyerOrderReview(
  buyer: BuyerContext,
  orderId: string,
  options: { readonly request?: RequestMeta } = {},
): Promise<void> {
  await withBuyerOrder(
    buyer,
    orderId,
    async (tx, { shop, order }) => {
      const tenantId = shop.tenantId;
      const review = await tx.orderReview.findFirst({
        where: { tenantId, orderId: order.id, buyerUserId: buyer.userId },
        select: { id: true, status: true },
      });
      if (!review) throw new NotFoundError('OrderReview');
      // Una nascosta da Gardelia resta (invisibile): così non si ripubblica la stessa.
      if ((review.status as OrderReviewStatus) === 'HIDDEN') {
        throw new ConflictError('review_hidden');
      }
      await tx.orderReview.deleteMany({ where: { tenantId, id: review.id } });
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.orderReviewDeleted,
          entityType: 'Order',
          entityId: order.id,
          metadata: { number: formatOrderNumber(order.number) },
          requestId: options.request?.requestId ?? null,
          ipAddress: options.request?.ipAddress ?? null,
        },
      });
    },
    { lock: true },
  );
}
