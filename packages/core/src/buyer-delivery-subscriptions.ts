/**
 * «Flores cada semana» (marketplace M7-1, ADR-095) dal conto di chi l'ha chiesto, nella pagina
 * della richiesta:
 *
 *  - **«Saltar esta entrega»** e **«Quiero recibirla»** (solo un salto suo) fino a 3 giorni prima,
 *    sulle prossime consegne che vede (le regole sono nel dominio: `subscriptionDeliveries`);
 *  - **«Cancelar suscripción»** quando vuole, senza costi: non nascono più ordini, quello già nato
 *    resta (PROPOSTO 8); proprietari e gerenti ricevono l'email (dopo il commit).
 *  - **M7-2:** «Pausar mis entregas» e «Reanudar»; il cambio proposto dalla fioreria con «Aceptar
 *    cambio» (vale subito, dalla prima consegna senza ordine) e «No, gracias» con un motivo
 *    facoltativo (lo legge solo la fioreria; le email ai gestori non lo portano).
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
  nextWeeklyDeliveries,
  parseSubscriptionTerms,
  pauseResumeDate,
  sameDate,
  subscriptionChangeAcceptSchema,
  subscriptionChangeDeclineSchema,
  subscriptionDeliveryDateSchema,
  subscriptionPauseProblem,
  subscriptionPauseSchema,
  toFieldErrors,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import type { ZodType } from 'zod';
import type { BuyerContext } from './services/buyer-account';
import { withBuyerRequest } from './buyer-service-requests';
import {
  applySubscriptionChangeTx,
  buyerCanResume,
  readBuyerDeliverySubscriptionTx,
  type BuyerDeliverySubscriptionDto,
  currentPauseTx,
  deliveryDateLabelEs,
  deliveryScheduleOf,
  isDeliverySubscriptionOpen,
  loadDeliveryStateTx,
  lockDeliverySubscriptionTx,
  upcomingDeliveriesTx,
  withdrawPendingSubscriptionChangeTx,
  type DeliverySubscriptionRow,
  type UpcomingDelivery,
} from './delivery-subscription-internals';
import {
  deliverySubscriptionCancelledShopEmail,
  deliverySubscriptionChangeAnsweredShopEmail,
  deliverySubscriptionPauseShopEmail,
} from './email-templates';
import { ConflictError, NotFoundError, ValidationError, type ConflictReason } from './errors';
import { logger } from './logger';
import type { EmailMessage } from './mailer';
import { buyerNameTx, managerEmailsTx, sendOrderMails, type OrderMailDeps } from './order-mail';
import { partsToDate } from './services/quote-internals';

function parse<T>(schema: ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return parsed.data;
}

function parseDate(raw: unknown): CalendarDate {
  return parse(subscriptionDeliveryDateSchema, raw).date;
}

/** La pagina dell'abbonamento per proprietari e gerenti (nelle loro email). */
function shopSubscriptionUrl(
  shop: { readonly slug: string },
  row: DeliverySubscriptionRow,
  deps: OrderMailDeps,
): string {
  return (
    deps.links.deliverySubscription?.(shop.slug, row.id) ??
    (row.serviceRequestId && deps.links.serviceRequest
      ? deps.links.serviceRequest(shop.slug, row.serviceRequestId)
      : deps.appUrl)
  );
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
    case 'PAUSED':
      return 'subscription_delivery_paused';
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
 * né la cancellazione. Restituisce quanti ne ha terminati. Le richieste vengono da
 * `app_buyer_open_delivery_subscriptions()`: tutte quelle con un abbonamento aperto, senza il tetto
 * delle 100 più recenti di «Mis solicitudes» (revisione di M7).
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
      tx.$queryRaw<{ request_id: string }[]>`
        SELECT request_id FROM app_buyer_open_delivery_subscriptions()`,
  );
  let ended = 0;
  for (const request of requests) {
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
      // M7-2: un cambio che aspettava la sua risposta non vale più.
      const changeWithdrawn = await withdrawPendingSubscriptionChangeTx(tx, shop.tenantId, row.id);
      const numberLabel = formatSubscriptionNumber(row.number);
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionEnded,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: {
            number: numberLabel,
            reason,
            ...(changeWithdrawn ? { changeWithdrawn } : {}),
          },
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
  const url = shopSubscriptionUrl(shop, row, deps);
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

// -----------------------------------------------------------------------------
// La pausa (M7-2)
// -----------------------------------------------------------------------------

/**
 * «Pausar mis entregas»: dalla consegna del… (una che può ancora cambiare: fino a 3 giorni prima)
 * fino alla consegna del… o finché non la riprende; una pausa alla volta. I gestori ricevono
 * l'email (dopo il commit). In pausa non nascono ordini; la fine dell'abbonamento non si sposta.
 */
export async function pauseBuyerSubscription(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  const input = parse(subscriptionPauseSchema, rawInput);
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      if (row.status !== 'ACTIVE') throw new ConflictError('delivery_subscription_closed');
      const today = await shopTodayTx(tx, shop.tenantId);
      if (await currentPauseTx(tx, shop.tenantId, row.id, today)) {
        throw new ConflictError('subscription_pause_exists');
      }
      const state = await loadDeliveryStateTx(
        tx,
        shop.tenantId,
        row.id,
        input.startDate,
        input.startDate,
      );
      const problem = subscriptionPauseProblem(input, {
        schedule: deliveryScheduleOf(row),
        today,
        actor: 'BUYER',
        orderedDates: state.orderedDates,
      });
      if (problem) throw new ValidationError({ [problem.field]: problem.code });
      await tx.customerSubscriptionPause.create({
        data: {
          tenantId: shop.tenantId,
          subscriptionId: row.id,
          startDate: partsToDate(input.startDate),
          resumeDate: input.resumeDate ? partsToDate(input.resumeDate) : null,
          createdByKind: 'BUYER',
          createdById: buyer.userId,
        },
      });
      const numberLabel = formatSubscriptionNumber(row.number);
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionPaused,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: {
            number: numberLabel,
            from: toIsoDate(input.startDate),
            until: input.resumeDate ? toIsoDate(input.resumeDate) : null,
            by: 'BUYER',
          },
        },
      });
      const back = input.resumeDate
        ? nextWeeklyDeliveries(deliveryScheduleOf(row), input.resumeDate, 1)[0]
        : undefined;
      const mails = mail
        ? await pauseShopMailsTx(tx, shop, row, numberLabel, buyer.userId, mail, {
            kind: 'PAUSED',
            dateLabel: deliveryDateLabelEs(input.startDate),
            backLabel: back ? deliveryDateLabelEs(back) : null,
          })
        : [];
      return { mails };
    },
    { lock: true },
  );
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

/**
 * «Reanudar» (o, prima che cominci, «Cancelar la pausa»): solo una pausa sua. Tornano le consegne
 * che può ancora cambiare (da 3 giorni in poi); le più vicine restano in pausa. I gestori ricevono
 * l'email.
 */
export async function resumeBuyerSubscription(
  buyer: BuyerContext,
  requestId: string,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      if (row.status !== 'ACTIVE') throw new ConflictError('delivery_subscription_closed');
      const today = await shopTodayTx(tx, shop.tenantId);
      const pause = await currentPauseTx(tx, shop.tenantId, row.id, today);
      if (!pause || pause.createdByKind !== 'BUYER') {
        throw new ConflictError('subscription_pause_none');
      }
      // Torna già entro 3 giorni: niente da cambiare.
      if (!buyerCanResume(pause, today)) throw new ConflictError('subscription_delivery_too_late');
      const resumeDate = pauseResumeDate(pause, 'BUYER', today);
      await tx.customerSubscriptionPause.update({
        where: { id: pause.id, tenantId: shop.tenantId },
        data: {
          resumeDate: partsToDate(resumeDate),
          endedAt: new Date(),
          endedByKind: 'BUYER',
          endedById: buyer.userId,
        },
      });
      const numberLabel = formatSubscriptionNumber(row.number);
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionResumed,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: {
            number: numberLabel,
            from: toIsoDate(resumeDate),
            cancelled: sameDate(resumeDate, pause.startDate),
            pausedBy: 'BUYER',
            by: 'BUYER',
          },
        },
      });
      const next = nextWeeklyDeliveries(deliveryScheduleOf(row), resumeDate, 1)[0];
      const mails =
        mail && next
          ? await pauseShopMailsTx(tx, shop, row, numberLabel, buyer.userId, mail, {
              kind: 'RESUMED',
              dateLabel: deliveryDateLabelEs(next),
              backLabel: null,
            })
          : [];
      return { mails };
    },
    { lock: true },
  );
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

/** Le email della pausa (o della ripresa) di chi compra a proprietari e gerenti. */
async function pauseShopMailsTx(
  tx: TransactionClient,
  shop: { readonly tenantId: string; readonly slug: string; readonly name: string },
  row: DeliverySubscriptionRow,
  numberLabel: string,
  buyerUserId: string,
  deps: OrderMailDeps,
  facts: {
    readonly kind: 'PAUSED' | 'RESUMED';
    readonly dateLabel: string;
    readonly backLabel: string | null;
  },
): Promise<EmailMessage[]> {
  const [emails, buyerName] = [
    await managerEmailsTx(tx, shop.tenantId),
    await buyerNameTx(tx, buyerUserId),
  ];
  const url = shopSubscriptionUrl(shop, row, deps);
  return emails.map((to) =>
    deliverySubscriptionPauseShopEmail({
      to,
      buyerName,
      facts: { shopName: shop.name, numberLabel },
      ...facts,
      url,
    }),
  );
}

// -----------------------------------------------------------------------------
// Il cambio proposto dalla fioreria (M7-2)
// -----------------------------------------------------------------------------

/** Il cambio visto, ancora in attesa sull'abbonamento attivo della richiesta, o il conflitto. */
async function pendingChangeTx(
  tx: TransactionClient,
  tenantId: string,
  row: DeliverySubscriptionRow,
  changeId: string,
) {
  if (row.status !== 'ACTIVE') throw new ConflictError('delivery_subscription_closed');
  const change = await tx.customerSubscriptionChange.findFirst({
    where: { tenantId, subscriptionId: row.id, id: changeId },
    select: { id: true, status: true, fromVersion: true, after: true },
  });
  // Ritirato, già risposto o un altro: «Esta propuesta ya no está vigente».
  if (!change || change.status !== 'PENDING') {
    throw new ConflictError('subscription_change_not_pending');
  }
  return change;
}

/**
 * «Aceptar cambio»: le condizioni nuove valgono subito, dalla prima consegna che non ha ancora il
 * suo ordine (gli ordini già nati restano come erano). Solo il cambio visto e ancora in attesa,
 * partito dalla versione di adesso. I gestori ricevono l'email.
 */
export async function acceptBuyerSubscriptionChange(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  const input = parse(subscriptionChangeAcceptSchema, rawInput);
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      const change = await pendingChangeTx(tx, shop.tenantId, row, input.changeId);
      const after = parseSubscriptionTerms(change.after);
      if (!after || change.fromVersion !== row.priceVersion) {
        throw new ConflictError('subscription_change_outdated');
      }
      const today = await shopTodayTx(tx, shop.tenantId);
      const applied = await applySubscriptionChangeTx(
        tx,
        shop.tenantId,
        row,
        { id: change.id, after },
        today,
        buyer.userId,
      );
      const numberLabel = formatSubscriptionNumber(row.number);
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionChangeAccepted,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: {
            number: numberLabel,
            totalBefore: row.perDeliveryTotalMinor,
            totalAfter: after.totalMinor,
            effectiveFrom: applied.effectiveFrom ? toIsoDate(applied.effectiveFrom) : null,
          },
        },
      });
      const mails = mail
        ? await changeAnsweredShopMailsTx(tx, shop, row, numberLabel, buyer.userId, mail, {
            accepted: true,
            effectiveLabel: applied.effectiveFrom
              ? deliveryDateLabelEs(applied.effectiveFrom)
              : null,
          })
        : [];
      return { mails };
    },
    { lock: true },
  );
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

/**
 * «No, gracias»: l'abbonamento resta com'era; il motivo (facoltativo) lo legge solo la fioreria,
 * che vede il «no» in «Da gestire». I gestori ricevono l'email, senza il motivo.
 */
export async function declineBuyerSubscriptionChange(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  mail: OrderMailDeps | null = null,
): Promise<void> {
  const input = parse(subscriptionChangeDeclineSchema, rawInput);
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const row = await lockRequestSubscriptionTx(tx, shop.tenantId, request.id);
      const change = await pendingChangeTx(tx, shop.tenantId, row, input.changeId);
      await tx.customerSubscriptionChange.update({
        where: { id: change.id, tenantId: shop.tenantId },
        data: {
          status: 'DECLINED',
          answeredAt: new Date(),
          answeredByUserId: buyer.userId,
          declineReason: input.reason ?? null,
        },
      });
      const numberLabel = formatSubscriptionNumber(row.number);
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.deliverySubscriptionChangeDeclined,
          entityType: 'CustomerSubscription',
          entityId: row.id,
          metadata: { number: numberLabel, withReason: Boolean(input.reason) },
        },
      });
      const mails = mail
        ? await changeAnsweredShopMailsTx(tx, shop, row, numberLabel, buyer.userId, mail, {
            accepted: false,
            effectiveLabel: null,
          })
        : [];
      return { mails };
    },
    { lock: true },
  );
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
}

/** Le email del sì (o del no) al cambio a proprietari e gerenti, senza il motivo. */
async function changeAnsweredShopMailsTx(
  tx: TransactionClient,
  shop: { readonly tenantId: string; readonly slug: string; readonly name: string },
  row: DeliverySubscriptionRow,
  numberLabel: string,
  buyerUserId: string,
  deps: OrderMailDeps,
  facts: { readonly accepted: boolean; readonly effectiveLabel: string | null },
): Promise<EmailMessage[]> {
  const [emails, buyerName] = [
    await managerEmailsTx(tx, shop.tenantId),
    await buyerNameTx(tx, buyerUserId),
  ];
  const url = shopSubscriptionUrl(shop, row, deps);
  return emails.map((to) =>
    deliverySubscriptionChangeAnsweredShopEmail({
      to,
      buyerName,
      facts: { shopName: shop.name, numberLabel },
      ...facts,
      url,
    }),
  );
}

// -----------------------------------------------------------------------------
// «Mi cuenta → Flores cada semana» (M7-2)
// -----------------------------------------------------------------------------

/** Gli abbonamenti mostrati in «Mi cuenta» (gli aperti prima). */
export const BUYER_SUBSCRIPTIONS_SHOWN = 10;

export interface BuyerSubscriptionSummaryDto {
  /** La richiesta della vetrina: la pagina «Tu suscripción». */
  readonly requestId: string;
  readonly shopName: string;
  readonly numberLabel: string;
  readonly status: BuyerDeliverySubscriptionDto['status'];
  /** Una pausa in corso oggi. */
  readonly paused: boolean;
  /** 0 = domenica … 6 = sabato. */
  readonly weekday: number;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly fulfillmentMode: BuyerDeliverySubscriptionDto['fulfillmentMode'];
  readonly currency: string;
  readonly perDeliveryTotalMinor: number;
  /** "AAAA-MM-GG": la prossima consegna (né saltata, né in pausa, né chiusa, né annullata). */
  readonly nextDelivery: string | null;
  /** «Cambio por revisar»: un cambio della fioreria aspetta la sua risposta. */
  readonly changePending: boolean;
}

/**
 * «Mi cuenta → Flores cada semana»: gli abbonamenti della persona in tutte le fiorerie (gli aperti
 * prima, al massimo 10), ognuno letto dalla sua richiesta con la guardia di sempre. Le regole della
 * prossima consegna sono quelle della pagina «Tu suscripción». Una fioreria che non c'è più (o in
 * eliminazione) sparisce anche da qui.
 */
export async function listBuyerDeliverySubscriptions(
  buyer: Pick<BuyerContext, 'userId'>,
): Promise<BuyerSubscriptionSummaryDto[]> {
  if (!isUuid(buyer.userId)) throw new TypeError('BuyerContext senza un utente valido');
  const requests = await withUserContext(
    getDb(),
    buyer.userId,
    (tx) =>
      tx.$queryRaw<{ request_id: string; shop_active: boolean; subscription_status: string }[]>`
        SELECT request_id, shop_active, subscription_status
        FROM app_buyer_service_requests()
        WHERE subscription_status IS NOT NULL`,
  );
  const open = (status: string) => status === 'ACTIVE' || status === 'PAUSED';
  const chosen = [
    ...requests.filter((row) => row.shop_active && open(row.subscription_status)),
    ...requests.filter((row) => row.shop_active && !open(row.subscription_status)),
  ].slice(0, BUYER_SUBSCRIPTIONS_SHOWN);
  const summaries: BuyerSubscriptionSummaryDto[] = [];
  for (const row of chosen) {
    try {
      const summary = await withBuyerRequest(buyer, row.request_id, async (tx, scope) => {
        const today = await shopTodayTx(tx, scope.shop.tenantId);
        const subscription = await readBuyerDeliverySubscriptionTx(
          tx,
          scope.shop.tenantId,
          scope.request.id,
          buyer.userId,
          today,
        );
        if (!subscription) return null;
        const next = subscription.upcoming.find(
          (delivery) =>
            delivery.state === 'SCHEDULED' ||
            (delivery.state === 'ORDERED' && delivery.order?.status !== 'CANCELLED'),
        );
        return {
          requestId: scope.request.id,
          shopName: scope.shop.name,
          numberLabel: subscription.numberLabel,
          status: subscription.status,
          paused: subscription.pause?.running ?? false,
          weekday: subscription.weekday,
          windowStart: subscription.windowStart,
          windowEnd: subscription.windowEnd,
          fulfillmentMode: subscription.fulfillmentMode,
          currency: subscription.currency,
          perDeliveryTotalMinor: subscription.perDelivery.totalMinor,
          nextDelivery: next?.date ?? null,
          changePending: subscription.change?.status === 'PENDING',
        } satisfies BuyerSubscriptionSummaryDto;
      });
      if (summary) summaries.push(summary);
    } catch (error) {
      // Una fioreria appena tolta (o la richiesta di un'altra persona): non si mostra.
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  return summaries;
}
