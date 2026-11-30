/**
 * «Flores cada semana» (marketplace M7-1, ADR-095) dal conto di chi l'ha chiesto, nella pagina
 * della richiesta:
 *
 *  - **«Saltar esta entrega»** e **«Quiero recibirla»** (solo un salto suo) fino a 3 giorni prima,
 *    sulle prossime consegne che vede (le regole sono nel dominio: `subscriptionDeliveries`);
 *  - **«Cancelar suscripción»** quando vuole, senza costi: non nascono più ordini, quello già nato
 *    resta (PROPOSTO 8); proprietari e gerenti ricevono l'email (dopo il commit).
 *
 * Tutto passa da `withBuyerRequest` (la guardia sulla richiesta: l'abbonamento, le sue voci e i suoi
 * salti danno e accettano solo le righe di quella richiesta) con il lock nell'ordine di sempre:
 * richiesta → abbonamento. Un contratto di Floral Care non ha la richiesta: non si vede da qui. Il
 * registro ha chi compra come autore, con numeri e giorni: mai testi né indirizzi.
 */
import { getDb, withUserContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  isUuid,
  formatSubscriptionNumber,
  sameDate,
  subscriptionDeliveryDateSchema,
  toFieldErrors,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import type { BuyerContext } from './services/buyer-account';
import { withBuyerRequest } from './buyer-service-requests';
import {
  isDeliverySubscriptionOpen,
  lockDeliverySubscriptionTx,
  upcomingDeliveriesTx,
  type DeliverySubscriptionRow,
  type UpcomingDelivery,
} from './delivery-subscription-internals';
import { deliverySubscriptionCancelledShopEmail } from './email-templates';
import { ConflictError, NotFoundError, ValidationError, type ConflictReason } from './errors';
import { logger } from './logger';
import type { EmailMessage } from './mailer';
import { buyerNameTx, managerEmailsTx, sendOrderMails, type OrderMailDeps } from './order-mail';
import { partsToDate } from './services/quote-internals';

function parseDate(raw: unknown): CalendarDate {
  const parsed = subscriptionDeliveryDateSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return parsed.data.date;
}

/** L'abbonamento della richiesta, bloccato (dopo la richiesta), o 404. */
async function lockRequestSubscriptionTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
): Promise<DeliverySubscriptionRow> {
  const found = await tx.customerSubscription.findFirst({
    where: { tenantId, serviceRequestId: requestId, kind: 'DELIVERY' },
    select: { id: true },
  });
  const row = found ? await lockDeliverySubscriptionTx(tx, tenantId, found.id) : null;
  if (!row || row.serviceRequestId !== requestId) throw new NotFoundError('CustomerSubscription');
  return row;
}

/** Il giorno di oggi della fioreria. */
async function shopTodayTx(tx: TransactionClient, tenantId: string): Promise<CalendarDate> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return todayInTimeZone(tenant.timezone);
}

/** La consegna di quel giorno fra le prossime che chi compra vede, o il conflitto. */
async function visibleDeliveryTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  date: CalendarDate,
): Promise<UpcomingDelivery> {
  if (row.status !== 'ACTIVE') throw new ConflictError('delivery_subscription_closed');
  const today = await shopTodayTx(tx, tenantId);
  const delivery = (await upcomingDeliveriesTx(tx, tenantId, row, today)).find((candidate) =>
    sameDate(candidate.date, date),
  );
  if (!delivery) throw new ConflictError('subscription_delivery_not_scheduled');
  return delivery;
}

/** Perché chi compra non può saltare quella consegna. */
function skipConflict(delivery: UpcomingDelivery): ConflictReason {
  switch (delivery.state) {
    case 'SKIPPED':
      return 'subscription_delivery_skipped';
    case 'CLOSED':
      return 'subscription_delivery_closed_day';
    default:
      // In programma o già ordinata: è dentro i 3 giorni (l'ordine nasce 2 giorni prima).
      return 'subscription_delivery_too_late';
  }
}

/**
 * «Saltar esta entrega»: una consegna in programma, fino a 3 giorni prima. La fioreria la vede
 * saltata nella pagina dell'abbonamento (niente email: non c'è niente da fare).
 */
export async function skipBuyerSubscriptionDelivery(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
): Promise<void> {
  const date = parseDate(rawInput);
  await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      const delivery = await visibleDeliveryTx(tx, shop.tenantId, row, date);
      if (!delivery.buyerCanSkip) throw new ConflictError(skipConflict(delivery));
      await tx.customerSubscriptionSkip.create({
        data: {
          tenantId: shop.tenantId,
          subscriptionId: row.id,
          date: partsToDate(date),
          reason: 'BUYER',
          createdById: buyer.userId,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionSkipped,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: {
            number: formatSubscriptionNumber(row.number),
            date: toIsoDate(date),
            by: 'BUYER',
          },
        },
      });
    },
    { lock: true },
  );
}

/** «Quiero recibirla»: rimette una consegna saltata da sé, fino a 3 giorni prima. */
export async function undoBuyerSubscriptionSkip(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
): Promise<void> {
  const date = parseDate(rawInput);
  await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      const delivery = await visibleDeliveryTx(tx, shop.tenantId, row, date);
      if (delivery.state !== 'SKIPPED') {
        throw new ConflictError('subscription_delivery_not_skipped');
      }
      if (delivery.skipReason !== 'BUYER') throw new ConflictError('subscription_skip_not_yours');
      if (!delivery.buyerCanUndo) throw new ConflictError('subscription_delivery_too_late');
      const undone = await tx.customerSubscriptionSkip.updateMany({
        where: {
          tenantId: shop.tenantId,
          subscriptionId: row.id,
          date: partsToDate(date),
          reason: 'BUYER',
          undoneAt: null,
        },
        data: { undoneAt: new Date(), undoneById: buyer.userId },
      });
      if (undone.count === 0) throw new ConflictError('subscription_delivery_not_skipped');
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionSkipUndone,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: {
            number: formatSubscriptionNumber(row.number),
            date: toIsoDate(date),
            reason: 'BUYER',
            by: 'BUYER',
          },
        },
      });
      // La consegna è ad almeno 3 giorni: il suo ordine lo crea il lavoro di ogni giorno.
    },
    { lock: true },
  );
}

/**
 * «Cancelar suscripción»: finisce subito (motivo `BUYER`), senza costi. Non nascono più ordini;
 * quelli già nati restano (si annullano dai messaggi dell'ordine, con la fioreria).
 */
export async function cancelBuyerDeliverySubscription(
  buyer: BuyerContext,
  requestId: string,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  await endBuyerSubscription(buyer, requestId, 'BUYER', mail);
}

/**
 * Prima di cancellare il conto (`beforeDelete` dell'autenticazione, dopo i blocchi di sempre): gli
 * abbonamenti aperti della persona finiscono (`ACCOUNT_DELETED`, PROPOSTO 13) e i gestori lo
 * sanno; gli ordini già nati restano alla fioreria. Un errore su un abbonamento non ferma gli altri
 * né la cancellazione. Restituisce quanti ne ha terminati. Le richieste sono le 100 più recenti
 * della persona (`app_buyer_service_requests`).
 */
export async function endBuyerSubscriptionsForDeletion(
  buyer: Pick<BuyerContext, 'userId'>,
  mail: OrderMailDeps | null = null,
): Promise<number> {
  if (!isUuid(buyer.userId)) throw new TypeError('BuyerContext senza un utente valido');
  const requests = await withUserContext(
    getDb(),
    buyer.userId,
    (tx) =>
      tx.$queryRaw<{ request_id: string; subscription_status: string | null }[]>`
        SELECT request_id, subscription_status FROM app_buyer_service_requests()`,
  );
  let ended = 0;
  for (const request of requests) {
    if (request.subscription_status !== 'ACTIVE' && request.subscription_status !== 'PAUSED') {
      continue;
    }
    try {
      await endBuyerSubscription(buyer, request.request_id, 'ACCOUNT_DELETED', mail);
      ended += 1;
    } catch (error) {
      logger.error(
        { err: error, requestId: request.request_id },
        'abbonamento non terminato con il conto',
      );
    }
  }
  return ended;
}

/** La fine dal conto di chi compra: annullato da sé o con il conto eliminato. */
async function endBuyerSubscription(
  buyer: Pick<BuyerContext, 'userId'>,
  requestId: string,
  reason: 'BUYER' | 'ACCOUNT_DELETED',
  mail: OrderMailDeps | null,
): Promise<void> {
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      if (!isDeliverySubscriptionOpen(row.status)) {
        throw new ConflictError('delivery_subscription_closed');
      }
      await tx.customerSubscription.update({
        where: { id: row.id, tenantId: shop.tenantId },
        data: { status: 'ENDED', endedAt: new Date(), endReason: reason },
      });
      const numberLabel = formatSubscriptionNumber(row.number);
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionEnded,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: { number: numberLabel, reason },
        },
      });
      const mails = mail
        ? await endedByBuyerMailsTx(tx, shop, row, numberLabel, buyer.userId, reason, mail)
        : [];
      return { tenantId: shop.tenantId, mails };
    },
    { lock: true },
  );
  logger.info(
    { tenantId: result.tenantId, requestId, reason },
    "abbonamento di consegne terminato dal conto di chi l'ha chiesto",
  );
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

/** L'email «Se canceló la suscripción SUS-…» a proprietari e gerenti, senza testi di chi compra. */
async function endedByBuyerMailsTx(
  tx: TransactionClient,
  shop: { readonly tenantId: string; readonly slug: string; readonly name: string },
  row: DeliverySubscriptionRow,
  numberLabel: string,
  buyerUserId: string,
  reason: 'BUYER' | 'ACCOUNT_DELETED',
  deps: OrderMailDeps,
): Promise<EmailMessage[]> {
  const [emails, buyerName] = [
    await managerEmailsTx(tx, shop.tenantId),
    await buyerNameTx(tx, buyerUserId),
  ];
  const url =
    deps.links.deliverySubscription?.(shop.slug, row.id) ??
    (row.serviceRequestId && deps.links.serviceRequest
      ? deps.links.serviceRequest(shop.slug, row.serviceRequestId)
      : deps.appUrl);
  return emails.map((to) =>
    deliverySubscriptionCancelledShopEmail({
      to,
      buyerName,
      facts: { shopName: shop.name, numberLabel },
      reason,
      url,
    }),
  );
}
