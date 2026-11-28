/**
 * Marketplace M5-2 (ADR-089) — i messaggi sulle richieste dei servizi, lato fioreria. Le stesse
 * regole dei messaggi degli ordini (M3-1), senza domande «sì / no»:
 *
 *  - un filo per richiesta, con chi l'ha fatta; lo legge chi vede le richieste (`requests:read`), ci
 *    scrive tutta la squadra (`requests:messages`); un messaggio di chi compra è "letto" quando
 *    qualcuno della squadra apre la richiesta;
 *  - una foto facoltativa per messaggio, nella riga (ridotta, senza EXIF, file privati sotto
 *    `tenants/<id>/service-request-messages/`); proprietario e gerente la possono togliere;
 *  - avviso per email a chi compra al primo da leggere e poi al massimo ogni 6 ore, mai il testo,
 *    dopo il commit;
 *  - la stessa chiave d'invio (`submitKey`) non scrive due messaggi; il testo mai nel registro.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  ORDER_MESSAGE_LIMITS,
  SERVICE_REQUEST_LIMITS,
  formatServiceRequestNumber,
  isUuid,
  newId,
  orderMessagePages,
  orderMessageSchema,
  serviceRequestMessageProblem,
  serviceRequestMessagesOpen,
  toFieldErrors,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import {
  deleteUnusedFiles,
  readStoredImage,
  storeFilesThenCommit,
  type StoredImage,
} from '../media/stored-files';
import { deleteOrderMessagePhotoFiles, type OrderMessageDto } from '../order-message-internals';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import { buyerServiceRequestMessageMailTx } from '../service-request-mail';
import {
  claimRequestMessageNoticeTx,
  lockServiceRequestTx,
  prepareRequestMessagePhoto,
  requestMessageSelect,
  toRequestMessageDto,
  type LockedServiceRequest,
} from '../service-request-thread-internals';
import type { PhotoVariant } from './catalog-photos';

export interface ServiceRequestThreadDto {
  readonly requestId: string;
  /** Si scrive finché è aperta e fino a 7 giorni dopo la chiusura; mai senza chi l'ha fatta. */
  readonly open: boolean;
  /** Chi vede la richiesta ma non può scrivere (nessun ruolo oggi: tutti hanno il permesso). */
  readonly canWrite: boolean;
  /** Dal più vecchio al più recente (gli ultimi `pages` × 30). */
  readonly messages: readonly OrderMessageDto[];
  readonly hasOlder: boolean;
  readonly unreadCount: number;
  /** Proprietario e gerente tolgono la foto di un messaggio. */
  readonly canRemovePhotos: boolean;
}

export interface ServiceRequestMessagePostResult {
  readonly id: string;
  readonly duplicate: boolean;
  /** È partito l'avviso per email a chi ha fatto la richiesta. */
  readonly notified: boolean;
}

/** Il filo di una richiesta: gli ultimi messaggi (`pages` × 30). */
export async function getServiceRequestThread(
  ctx: TenantContext,
  requestId: string,
  pages = 1,
): Promise<ServiceRequestThreadDto> {
  requirePermission(ctx, 'requests:read');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const take = ORDER_MESSAGE_LIMITS.page * orderMessagePages(pages);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await tx.serviceRequest.findFirst({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: { id: true, status: true, statusChangedAt: true, buyerUserId: true },
    });
    if (!request) return null;
    const [rows, unreadCount] = await Promise.all([
      tx.serviceRequestMessage.findMany({
        where: { tenantId: ctx.tenantId, requestId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        select: requestMessageSelect,
      }),
      tx.serviceRequestMessage.count({
        where: { tenantId: ctx.tenantId, requestId, authorKind: 'BUYER', readByShopAt: null },
      }),
    ]);
    return { request, rows, unreadCount };
  });
  if (!found) return notFound(ctx, 'ServiceRequest', requestId);
  const { request, rows } = found;
  return {
    requestId: request.id,
    open: serviceRequestMessagesOpen({
      status: request.status as LockedServiceRequest['status'],
      statusChangedAt: request.statusChangedAt,
      buyerUserId: request.buyerUserId,
    }),
    canWrite: hasPermission(ctx, 'requests:messages'),
    messages: rows
      .slice(0, take)
      .reverse()
      .map((row) => toRequestMessageDto(row, 'SHOP')),
    hasOlder: rows.length > take,
    unreadCount: found.unreadCount,
    canRemovePhotos: hasPermission(ctx, 'requests:write'),
  };
}

/** Segna come letti i messaggi di chi compra della richiesta (per tutta la squadra). */
export async function markServiceRequestThreadRead(
  ctx: TenantContext,
  requestId: string,
): Promise<number> {
  requirePermission(ctx, 'requests:read');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const marked = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await tx.serviceRequest.findFirst({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: { id: true },
    });
    if (!request) return null;
    const updated = await tx.serviceRequestMessage.updateMany({
      where: { tenantId: ctx.tenantId, requestId, authorKind: 'BUYER', readByShopAt: null },
      data: { readByShopAt: new Date() },
    });
    return updated.count;
  });
  if (marked === null) return notFound(ctx, 'ServiceRequest', requestId);
  return marked;
}

/** Scrive il messaggio della fioreria sotto il lock della richiesta e prepara l'avviso. */
async function insertShopRequestMessageTx(
  tx: TransactionClient,
  ctx: TenantContext,
  request: LockedServiceRequest,
  row: {
    readonly id: string;
    readonly body: string;
    readonly submitKey: string;
    readonly photo: Awaited<ReturnType<typeof prepareRequestMessagePhoto>>['row'] | null;
  },
  mail: OrderMailDeps | null,
): Promise<{ id: string; duplicate: boolean; mail: EmailMessage | null }> {
  const created = await tx.serviceRequestMessage.createManyAndReturn({
    data: [
      {
        id: row.id,
        tenantId: ctx.tenantId,
        requestId: request.id,
        authorKind: 'SHOP',
        authorUserId: ctx.userId,
        body: row.body,
        ...(row.photo ?? {}),
        submitKey: row.submitKey,
      },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  if (created.length === 0) {
    const existing = await tx.serviceRequestMessage.findFirst({
      where: { tenantId: ctx.tenantId, submitKey: row.submitKey },
      select: { id: true },
    });
    return { id: existing?.id ?? row.id, duplicate: true, mail: null };
  }
  const notify = await claimRequestMessageNoticeTx(tx, {
    tenantId: ctx.tenantId,
    requestId: request.id,
    buyerUserId: request.buyerUserId,
    to: 'BUYER',
    messageId: row.id,
  });
  const notice =
    notify && mail
      ? await buyerServiceRequestMessageMailTx(tx, ctx.tenantId, request.id, mail)
      : null;
  return { id: row.id, duplicate: false, mail: notice };
}

/**
 * Un messaggio della fioreria (testo e/o una foto). Chi ha fatto la richiesta riceve l'avviso per
 * email al primo da leggere (o di nuovo dopo 6 ore), dopo il commit.
 */
export async function postServiceRequestMessage(
  ctx: TenantContext,
  requestId: string,
  rawInput: unknown,
  photo: Uint8Array | null,
  mail: OrderMailDeps | null,
): Promise<ServiceRequestMessagePostResult> {
  requirePermission(ctx, 'requests:messages');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const parsed = orderMessageSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const hasPhoto = photo !== null && photo.byteLength > 0;

  // Prima un controllo veloce, così un messaggio rifiutato non elabora né carica la foto.
  const precheck = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await tx.serviceRequest.findFirst({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: { status: true, statusChangedAt: true, buyerUserId: true },
    });
    if (!request) return null;
    const existing = await tx.serviceRequestMessage.findFirst({
      where: { tenantId: ctx.tenantId, submitKey: input.submitKey },
      select: { id: true },
    });
    if (existing) return { duplicate: existing.id };
    const problem = serviceRequestMessageProblem({
      request: { ...request, status: request.status as LockedServiceRequest['status'] },
      body: input.body,
      hasPhoto,
    });
    if (problem === 'service_request_message_closed') throw new ConflictError(problem);
    if (problem) throw new ValidationError({ body: problem });
    return { duplicate: null };
  });
  if (!precheck) return notFound(ctx, 'ServiceRequest', requestId);
  if (precheck.duplicate) return { id: precheck.duplicate, duplicate: true, notified: false };

  const prepared = hasPhoto
    ? await prepareRequestMessagePhoto(ctx.tenantId, requestId, photo)
    : null;
  const id = newId();
  const commit = () =>
    withTenantContext(getDb(), ctx, async (tx) => {
      const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
      if (!request) return null;
      if (!serviceRequestMessagesOpen(request)) {
        throw new ConflictError('service_request_message_closed');
      }
      return insertShopRequestMessageTx(
        tx,
        ctx,
        request,
        { id, body: input.body, submitKey: input.submitKey, photo: prepared?.row ?? null },
        mail,
      );
    });
  const saved = prepared ? await storeFilesThenCommit(prepared.files, commit) : await commit();
  if (!saved) return notFound(ctx, 'ServiceRequest', requestId);
  if (saved.duplicate && prepared) {
    await deleteUnusedFiles(prepared.files.map((file) => file.key));
  }
  if (mail && saved.mail) await sendOrderMails(mail.mailer, [saved.mail]);
  return { id: saved.id, duplicate: saved.duplicate, notified: saved.mail !== null };
}

/** Proprietario e gerente tolgono la foto di un messaggio: i file si cancellano subito, il testo resta. */
export async function removeServiceRequestMessagePhoto(
  ctx: TenantContext,
  requestId: string,
  messageId: string,
): Promise<void> {
  requirePermission(ctx, 'requests:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  if (!isUuid(messageId)) throw new NotFoundError('ServiceRequestMessage');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const message = await tx.serviceRequestMessage.findFirst({
      where: { tenantId: ctx.tenantId, id: messageId, requestId },
      select: {
        id: true,
        photoKey: true,
        photoThumbKey: true,
        photoRemovedAt: true,
        request: { select: { number: true } },
      },
    });
    if (!message) return { kind: 'missing' } as const;
    if (!message.photoKey || message.photoRemovedAt) return { kind: 'already' } as const;
    await tx.serviceRequestMessage.update({
      where: { id: message.id, tenantId: ctx.tenantId },
      data: { photoRemovedAt: new Date() },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.serviceRequestMessagePhotoRemoved,
      entityType: 'ServiceRequestMessage',
      entityId: message.id,
      metadata: { number: formatServiceRequestNumber(message.request.number) },
    });
    return {
      kind: 'removed',
      files: { id: message.id, photoKey: message.photoKey, photoThumbKey: message.photoThumbKey },
    } as const;
  });
  if (result.kind === 'missing') return notFound(ctx, 'ServiceRequestMessage', messageId);
  if (result.kind === 'already') return;
  if (await deleteOrderMessagePhotoFiles(result.files)) {
    await withTenantContext(getDb(), ctx, (tx) =>
      tx.serviceRequestMessage.updateMany({
        where: { tenantId: ctx.tenantId, id: result.files.id, photoDeletedAt: null },
        data: { photoDeletedAt: new Date() },
      }),
    );
  }
}

/** La foto di un messaggio della richiesta (`thumb` = miniatura), finché si vede. */
export async function getServiceRequestMessagePhotoImage(
  ctx: TenantContext,
  requestId: string,
  messageId: string,
  variant: PhotoVariant,
): Promise<StoredImage> {
  requirePermission(ctx, 'requests:read');
  if (!isUuid(requestId) || !isUuid(messageId)) throw new NotFoundError('ServiceRequestMessage');
  const message = await withTenantContext(getDb(), ctx, (tx) =>
    tx.serviceRequestMessage.findFirst({
      where: {
        tenantId: ctx.tenantId,
        id: messageId,
        requestId,
        photoKey: { not: null },
        photoRemovedAt: null,
        photoDeletedAt: null,
      },
      select: { photoKey: true, photoThumbKey: true },
    }),
  );
  if (!message?.photoKey) return notFound(ctx, 'ServiceRequestMessage', messageId);
  const key = variant === 'thumb' ? (message.photoThumbKey ?? message.photoKey) : message.photoKey;
  return readStoredImage(key, 'image/jpeg', 'ServiceRequestMessage');
}

/** I messaggi di chi compra da leggere, e in quante richieste: per «Da gestire». */
export async function countUnreadServiceRequestMessages(
  ctx: TenantContext,
): Promise<{ readonly messages: number; readonly requests: number }> {
  requirePermission(ctx, 'requests:read');
  const rows = await withTenantContext(
    getDb(),
    ctx,
    (tx) =>
      tx.$queryRaw<{ unread: number; requests: number }[]>`
      SELECT count(*)::int AS unread, count(DISTINCT m."requestId")::int AS requests
      FROM "ServiceRequestMessage" m
      WHERE m."tenantId" = ${ctx.tenantId}::uuid
        AND m."authorKind" = 'BUYER'
        AND m."readByShopAt" IS NULL`,
  );
  return { messages: rows[0]?.unread ?? 0, requests: rows[0]?.requests ?? 0 };
}

/** Messaggi per giro del lavoro giornaliero (il resto al giro dopo). */
const PURGE_BATCH = 200;

/**
 * Lavoro giornaliero (M5-2): cancella i file delle foto dei messaggi 30 giorni dopo la chiusura
 * della richiesta, come quelle di ispirazione. Il testo e le chiavi restano.
 */
export async function purgeServiceRequestMessagePhotos(): Promise<number> {
  const candidates = await getDb().$queryRaw<{ tenant_id: string; message_id: string }[]>`
    SELECT tenant_id, message_id
    FROM app_service_request_message_photos_to_purge(
      ${SERVICE_REQUEST_LIMITS.photoRetentionDays}::int,
      ${PURGE_BATCH}::int
    )`;
  let deleted = 0;
  for (const candidate of candidates) {
    try {
      const scope = { tenantId: candidate.tenant_id, userId: null };
      const message = await withTenantContext(getDb(), scope, (tx) =>
        tx.serviceRequestMessage.findFirst({
          where: {
            tenantId: candidate.tenant_id,
            id: candidate.message_id,
            photoKey: { not: null },
            photoDeletedAt: null,
          },
          select: { id: true, photoKey: true, photoThumbKey: true },
        }),
      );
      if (!message?.photoKey) continue;
      const removed = await deleteOrderMessagePhotoFiles({
        id: message.id,
        photoKey: message.photoKey,
        photoThumbKey: message.photoThumbKey,
      });
      if (!removed) continue;
      await withTenantContext(getDb(), scope, (tx) =>
        tx.serviceRequestMessage.updateMany({
          where: { tenantId: candidate.tenant_id, id: message.id, photoDeletedAt: null },
          data: { photoDeletedAt: new Date() },
        }),
      );
      deleted += 1;
    } catch (error) {
      logger.error(
        { err: error, messageId: candidate.message_id },
        'foto di un messaggio di una richiesta non cancellata',
      );
    }
  }
  return deleted;
}
