/**
 * Marketplace M5-2 (ADR-089) — quello che chi ha fatto una richiesta fa dal suo conto dopo l'invio:
 * risponde al preventivo («Aceptar cotización», «No, gracias») e scrive alla fioreria. Sempre
 * dall'ingresso unico `withBuyerRequest` (la guardia della richiesta vale anche su `Quote` e
 * `QuoteLine`), con il lock della richiesta prima di quello del preventivo (l'ordine di tutto M5-2).
 * Le email partono dopo il commit; nel registro numeri e ID, mai i testi.
 */
import type { TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  ORDER_MESSAGE_LIMITS,
  effectiveQuoteStatus,
  formatQuoteNumber,
  formatServiceRequestNumber,
  isUuid,
  newId,
  orderMessageDayStart,
  orderMessageSchema,
  serviceQuoteAcceptSchema,
  serviceQuoteAnswerProblem,
  serviceQuoteDeclineSchema,
  serviceRequestMessageProblem,
  serviceRequestMessagesOpen,
  toFieldErrors,
  todayInTimeZone,
  type QuoteStatus,
} from '@floral/domain';
import { withBuyerRequest } from './buyer-service-requests';
import type { RequestMeta } from './context';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import type { EmailMessage } from './mailer';
import {
  deleteUnusedFiles,
  readStoredImage,
  storeFilesThenCommit,
  type StoredImage,
} from './media/stored-files';
import { sendOrderMails, type OrderMailDeps } from './order-mail';
import {
  shopServiceQuoteAnsweredMailsTx,
  shopServiceRequestMessageMailsTx,
} from './service-request-mail';
import {
  claimRequestMessageNoticeTx,
  followQuoteStatusTx,
  prepareRequestMessagePhoto,
  type LockedServiceRequest,
} from './service-request-thread-internals';
import type { BuyerContext } from './services/buyer-account';
import { dateToParts } from './services/quote-internals';

/** Il preventivo della richiesta, bloccato dopo la richiesta, con lo stato effettivo. */
async function lockRequestQuoteTx(
  tx: TransactionClient,
  tenantId: string,
  request: LockedServiceRequest,
  quoteId: string,
): Promise<{
  readonly id: string;
  readonly number: number;
  readonly status: QuoteStatus;
  readonly version: Date;
} | null> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      number: number;
      status: QuoteStatus;
      validUntil: Date | null;
      statusChangedAt: Date | null;
      createdAt: Date;
    }[]
  >`
    SELECT "id", "number", "status"::text AS status, "validUntil", "statusChangedAt", "createdAt"
    FROM "Quote"
    WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${quoteId}::uuid
      AND "serviceRequestId" = ${request.id}::uuid
    FOR UPDATE`;
  const quote = rows[0];
  if (!quote) return null;
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return {
    id: quote.id,
    number: quote.number,
    status: effectiveQuoteStatus(
      quote.status,
      dateToParts(quote.validUntil),
      todayInTimeZone(tenant.timezone),
    ),
    version: quote.statusChangedAt ?? quote.createdAt,
  };
}

/**
 * «Aceptar cotización»: la versione vista, ancora inviata e valida, diventa accettata; la richiesta
 * diventa «Aceptada» e proprietari e gerenti ricevono l'email per fare l'ordine.
 */
export async function acceptBuyerServiceQuote(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  deps: OrderMailDeps | null,
  meta: RequestMeta = {},
): Promise<void> {
  const parsed = serviceQuoteAcceptSchema.safeParse(rawInput ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const quote = await lockRequestQuoteTx(tx, shop.tenantId, request, input.quoteId);
      const problem = serviceQuoteAnswerProblem({
        requestStatus: request.status,
        quote,
        seenVersion: input.version,
      });
      if (problem || !quote) throw new ConflictError(problem ?? 'service_quote_unavailable');
      await tx.quote.update({
        where: { id: quote.id, tenantId: shop.tenantId },
        data: { status: 'ACCEPTED', statusChangedAt: new Date() },
      });
      await followQuoteStatusTx(tx, shop.tenantId, request, 'ACCEPTED');
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.serviceRequestQuoteAccepted,
          entityType: 'ServiceRequest',
          entityId: request.id,
          metadata: {
            number: formatServiceRequestNumber(request.number),
            quote: formatQuoteNumber(quote.number),
          },
          requestId: meta.requestId ?? null,
          ipAddress: meta.ipAddress ?? null,
        },
      });
      const mails = deps
        ? await shopServiceQuoteAnsweredMailsTx(tx, shop.tenantId, request.id, quote.id, true, deps)
        : [];
      return { tenantId: shop.tenantId, mails };
    },
    { lock: true },
  );
  logger.info({ tenantId: result.tenantId, requestId }, 'preventivo accettato dal conto');
  if (deps && result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
}

/**
 * «No, gracias» con un motivo facoltativo: il preventivo è rifiutato e la richiesta torna fra le
 * nuove della fioreria, che può mandarne un altro o rifiutarla. L'email ai gestori non ha il motivo.
 */
export async function declineBuyerServiceQuote(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  deps: OrderMailDeps | null,
  meta: RequestMeta = {},
): Promise<void> {
  const parsed = serviceQuoteDeclineSchema.safeParse(rawInput ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      const quote = await lockRequestQuoteTx(tx, shop.tenantId, request, input.quoteId);
      const problem = serviceQuoteAnswerProblem({
        requestStatus: request.status,
        quote,
        seenVersion: input.version,
      });
      if (problem || !quote) throw new ConflictError(problem ?? 'service_quote_unavailable');
      const now = new Date();
      await tx.quote.update({
        where: { id: quote.id, tenantId: shop.tenantId },
        data: { status: 'REJECTED', statusChangedAt: now },
      });
      await followQuoteStatusTx(tx, shop.tenantId, request, 'REJECTED');
      await tx.serviceRequest.update({
        where: { id: request.id, tenantId: shop.tenantId },
        data: { quoteDeclinedAt: now, quoteDeclineReason: input.reason },
      });
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.serviceRequestQuoteDeclined,
          entityType: 'ServiceRequest',
          entityId: request.id,
          metadata: {
            number: formatServiceRequestNumber(request.number),
            quote: formatQuoteNumber(quote.number),
            withReason: input.reason !== null,
          },
          requestId: meta.requestId ?? null,
          ipAddress: meta.ipAddress ?? null,
        },
      });
      const mails = deps
        ? await shopServiceQuoteAnsweredMailsTx(
            tx,
            shop.tenantId,
            request.id,
            quote.id,
            false,
            deps,
          )
        : [];
      return { tenantId: shop.tenantId, mails };
    },
    { lock: true },
  );
  logger.info({ tenantId: result.tenantId, requestId }, 'preventivo rifiutato dal conto');
  if (deps && result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
}

// -----------------------------------------------------------------------------
// Messaggi
// -----------------------------------------------------------------------------

/** I messaggi di oggi (ora della fioreria) di chi compra sulla richiesta: il tetto di 30. */
async function todayCountTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  userId: string,
): Promise<number> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return tx.serviceRequestMessage.count({
    where: {
      tenantId,
      requestId,
      authorKind: 'BUYER',
      authorUserId: userId,
      createdAt: { gte: orderMessageDayStart(tenant.timezone) },
    },
  });
}

export interface BuyerRequestMessagePostResult {
  readonly id: string;
  readonly duplicate: boolean;
  /** È partito l'avviso per email a proprietari e gerenti. */
  readonly notified: boolean;
}

/**
 * Chi ha fatto la richiesta scrive alla fioreria (testo e/o una foto). Proprietari e gerenti
 * ricevono l'avviso al primo messaggio da leggere (o di nuovo dopo 6 ore), dopo il commit.
 */
export async function postBuyerServiceRequestMessage(
  buyer: BuyerContext,
  requestId: string,
  rawInput: unknown,
  photo: Uint8Array | null,
  deps: OrderMailDeps | null,
): Promise<BuyerRequestMessagePostResult> {
  const parsed = orderMessageSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const hasPhoto = photo !== null && photo.byteLength > 0;

  // Prima un controllo veloce, così un messaggio rifiutato non elabora né carica la foto.
  const precheck = await withBuyerRequest(buyer, requestId, async (tx, { shop, request }) => {
    const existing = await tx.serviceRequestMessage.findFirst({
      where: { tenantId: shop.tenantId, requestId: request.id, submitKey: input.submitKey },
      select: { id: true },
    });
    if (existing) return { shop, duplicate: existing.id };
    const problem = serviceRequestMessageProblem({ request, body: input.body, hasPhoto });
    if (problem === 'service_request_message_closed') throw new ConflictError(problem);
    if (problem) throw new ValidationError({ body: problem });
    if (
      (await todayCountTx(tx, shop.tenantId, request.id, buyer.userId)) >=
      ORDER_MESSAGE_LIMITS.perBuyerPerDay
    ) {
      throw new ConflictError('service_request_message_daily_limit');
    }
    return { shop, duplicate: null };
  });
  if (precheck.duplicate) return { id: precheck.duplicate, duplicate: true, notified: false };

  const prepared = hasPhoto
    ? await prepareRequestMessagePhoto(precheck.shop.tenantId, requestId, photo)
    : null;
  const id = newId();
  const commit = () =>
    withBuyerRequest(
      buyer,
      requestId,
      async (tx, { shop, request }) => {
        if (!serviceRequestMessagesOpen(request)) {
          throw new ConflictError('service_request_message_closed');
        }
        if (
          (await todayCountTx(tx, shop.tenantId, request.id, buyer.userId)) >=
          ORDER_MESSAGE_LIMITS.perBuyerPerDay
        ) {
          throw new ConflictError('service_request_message_daily_limit');
        }
        const created = await tx.serviceRequestMessage.createManyAndReturn({
          data: [
            {
              id,
              tenantId: shop.tenantId,
              requestId: request.id,
              authorKind: 'BUYER',
              authorUserId: buyer.userId,
              body: input.body,
              ...(prepared?.row ?? {}),
              submitKey: input.submitKey,
            },
          ],
          skipDuplicates: true,
          select: { id: true },
        });
        if (created.length === 0) {
          const existing = await tx.serviceRequestMessage.findFirst({
            where: { tenantId: shop.tenantId, requestId: request.id, submitKey: input.submitKey },
            select: { id: true },
          });
          return { id: existing?.id ?? id, duplicate: true, mails: [] as EmailMessage[] };
        }
        const notify = await claimRequestMessageNoticeTx(tx, {
          tenantId: shop.tenantId,
          requestId: request.id,
          buyerUserId: buyer.userId,
          to: 'SHOP',
          messageId: id,
        });
        const mails =
          notify && deps
            ? await shopServiceRequestMessageMailsTx(tx, shop.tenantId, request.id, deps)
            : [];
        return { id, duplicate: false, mails };
      },
      { lock: true },
    );
  const saved = prepared ? await storeFilesThenCommit(prepared.files, commit) : await commit();
  if (!saved) throw new NotFoundError('ServiceRequest');
  if (saved.duplicate && prepared) {
    await deleteUnusedFiles(prepared.files.map((file) => file.key));
  }
  if (deps && saved.mails.length > 0) await sendOrderMails(deps.mailer, saved.mails);
  logger.info(
    { tenantId: precheck.shop.tenantId, requestId },
    'messaggio di chi ha fatto la richiesta',
  );
  return { id: saved.id, duplicate: saved.duplicate, notified: saved.mails.length > 0 };
}

/** Chi ha fatto la richiesta ha letto i messaggi della fioreria (fin qui). */
export async function markBuyerServiceRequestRead(
  buyer: BuyerContext,
  requestId: string,
): Promise<void> {
  await withBuyerRequest(buyer, requestId, async (tx, { shop, request }) => {
    const now = new Date();
    await tx.serviceRequestBuyerRead.upsert({
      where: {
        tenantId_requestId_userId: {
          tenantId: shop.tenantId,
          requestId: request.id,
          userId: buyer.userId,
        },
      },
      create: { tenantId: shop.tenantId, requestId: request.id, userId: buyer.userId, readAt: now },
      update: { readAt: now },
    });
  });
}

/** La foto di un messaggio della propria richiesta, finché si vede. */
export async function getBuyerServiceRequestMessagePhoto(
  buyer: BuyerContext,
  requestId: string,
  messageId: string,
  size: 'full' | 'thumb',
): Promise<StoredImage> {
  if (!isUuid(messageId)) throw new NotFoundError('ServiceRequestMessage');
  const message = await withBuyerRequest(buyer, requestId, (tx, { shop, request }) =>
    tx.serviceRequestMessage.findFirst({
      where: {
        tenantId: shop.tenantId,
        requestId: request.id,
        id: messageId,
        photoKey: { not: null },
        photoRemovedAt: null,
        photoDeletedAt: null,
      },
      select: { photoKey: true, photoThumbKey: true },
    }),
  );
  if (!message?.photoKey) throw new NotFoundError('ServiceRequestMessage');
  const key = size === 'thumb' ? (message.photoThumbKey ?? message.photoKey) : message.photoKey;
  return readStoredImage(key, 'image/jpeg', 'ServiceRequestMessage');
}
