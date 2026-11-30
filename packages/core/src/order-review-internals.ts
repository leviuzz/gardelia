/**
 * Marketplace M8-2 (ADR-094): la scheda «¿Cómo te fue?» della pagina dell'ordine di chi compra. A
 * parte da `buyer-order-reviews.ts` perché la legge anche `getBuyerOrder` (niente import circolari).
 */
import type { TransactionClient } from '@floral/db';
import {
  isOrderHandedOver,
  orderReviewDeadline,
  orderReviewProblem,
  type OrderReviewStatus,
  type OrderStatus,
} from '@floral/domain';

/** L'opinione di chi compra come la vede lui, con la risposta della fioreria. */
export interface BuyerOrderReviewDto {
  readonly rating: number;
  readonly comment: string | null;
  readonly createdAt: Date;
  readonly reply: string | null;
  readonly repliedAt: Date | null;
  /** Nascosta da Gardelia dopo una segnalazione: non si vede nella tienda. */
  readonly hidden: boolean;
}

/** La scheda «¿Cómo te fue?» della pagina dell'ordine. */
export interface BuyerOrderReviewStateDto {
  readonly mine: BuyerOrderReviewDto | null;
  /**
   * Fino a quando si scrive (o si riscrive); null se l'ordine non è consegnato né ritirato o se il
   * giorno è passato (il dialogo di «Eliminar mi opinión» dice allora che non se ne scrive un'altra).
   */
  readonly until: Date | null;
  /** «Publicar opinión» adesso. */
  readonly canWrite: boolean;
  /** «Eliminar mi opinión»: la sua, visibile. */
  readonly canDelete: boolean;
}

/**
 * M7-1: un ordine di un abbonamento riceve l'opinione solo se è la prima consegna (nessun altro
 * ordine dello stesso abbonamento consegnato prima, nessun'altra opinione). Dentro `withBuyerOrder`
 * la guardia vede solo questo ordine: decide la funzione del database, per la persona del contesto.
 */
export async function laterSubscriptionDeliveryTx(
  tx: TransactionClient,
  order: { readonly id: string; readonly subscriptionId: string | null },
): Promise<boolean> {
  if (!order.subscriptionId) return false;
  const rows = await tx.$queryRaw<{ later: boolean }[]>`
    SELECT app_buyer_review_subscription_later(${order.id}::uuid) AS later`;
  return rows[0]?.later === true;
}

/** La scheda dell'opinione per la pagina dell'ordine (dentro `withBuyerOrder`). */
export async function readBuyerOrderReviewTx(
  tx: TransactionClient,
  tenantId: string,
  order: {
    readonly id: string;
    readonly status: OrderStatus;
    readonly statusChangedAt: Date;
    readonly subscriptionId: string | null;
  },
  now: Date = new Date(),
): Promise<BuyerOrderReviewStateDto> {
  const row = await tx.orderReview.findFirst({
    where: { tenantId, orderId: order.id },
    select: {
      rating: true,
      comment: true,
      createdAt: true,
      reply: true,
      repliedAt: true,
      status: true,
    },
  });
  const handedOver = isOrderHandedOver(order.status);
  const mine: BuyerOrderReviewDto | null = row
    ? {
        rating: row.rating,
        comment: row.comment,
        createdAt: row.createdAt,
        reply: row.reply,
        repliedAt: row.repliedAt,
        hidden: (row.status as OrderReviewStatus) === 'HIDDEN',
      }
    : null;
  const deadline = handedOver ? orderReviewDeadline(order.statusChangedAt) : null;
  return {
    mine,
    until: deadline && now.getTime() <= deadline.getTime() ? deadline : null,
    canWrite:
      orderReviewProblem({
        status: order.status,
        handedOverAt: order.statusChangedAt,
        hasReview: row !== null,
        now,
        laterSubscriptionDelivery: await laterSubscriptionDeliveryTx(tx, order),
      }) === null,
    canDelete: mine !== null && !mine.hidden,
  };
}
