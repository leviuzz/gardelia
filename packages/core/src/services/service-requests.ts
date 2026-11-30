/**
 * Marketplace M5 (ADR-089) — le richieste dei servizi della vetrina nell'app della fioreria: la voce
 * «Richieste» (elenco e pagina), «Rifiuta» con un motivo pronto, le foto di ispirazione (rotte
 * private) e i numeri per il menu e «Da gestire». Tutta la squadra le legge (`requests:read`);
 * proprietario e gerente rispondono (`requests:write`). Nel registro tipi e ID, mai i testi.
 */
import { getDb, withTenantContext, type Prisma } from '@floral/db';
import {
  AUDIT_ACTIONS,
  SERVICE_REQUEST_FILTER_STATUSES,
  SERVICE_REQUEST_LIMITS,
  SERVICE_REQUEST_PAGE_SIZE,
  SERVICE_REQUEST_TODO_STATUSES,
  canPrepareServiceQuote,
  canShopCloseServiceRequest,
  canShopDeclineServiceRequest,
  effectiveQuoteStatus,
  formatOrderNumber,
  formatQuoteNumber,
  formatServiceRequestNumber,
  formatSubscriptionNumber,
  isUuid,
  serviceDeclineReasonText,
  serviceDeclineSchema,
  serviceRequestListFiltersSchema,
  toFieldErrors,
  todayInTimeZone,
  type QuoteStatus,
  type ServiceRequestFilter,
  type ServiceRequestStatus,
  type StorefrontServiceKind,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { getObjectStorage } from '../ai/storage';
import { readStoredImage, type StoredImage } from '../media/stored-files';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import {
  isoDate,
  serviceRequestSelect,
  toServiceRequestDto,
  type ServiceRequestDetailDto,
} from '../service-request-internals';
import { buyerServiceRequestMailTx } from '../service-request-mail';
import {
  cancelOpenServiceQuoteTx,
  lockServiceRequestTx,
} from '../service-request-thread-internals';
import { getEntitlements } from './billing';
import { readShopCareBookingTx, type ShopCareBookingDto } from './care-bookings';
import { dateToParts } from './quote-internals';

export interface ServiceRequestListItemDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly kind: StorefrontServiceKind;
  /** Solo i servizi della fioreria; i predefiniti hanno il nome dalla lingua. */
  readonly serviceName: string | null;
  readonly status: ServiceRequestStatus;
  readonly customerName: string | null;
  readonly preferredDate: string | null;
  readonly city: string | null;
  readonly createdAt: Date;
  readonly photoCount: number;
  /** M5-2: messaggi di chi compra ancora da leggere. */
  readonly unreadMessages: number;
  /** M5-2: chi compra ha detto «No, gracias» all'ultimo preventivo (torna fra le nuove). */
  readonly quoteDeclined: boolean;
}

export interface ServiceRequestListResult {
  readonly filter: ServiceRequestFilter;
  readonly items: readonly ServiceRequestListItemDto[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  /** Le nuove e le accettate: gli stessi numeri del menu e di «Da gestire». */
  readonly newCount: number;
  readonly quotedCount: number;
  readonly acceptedCount: number;
}

/** Le richieste nuove (ancora senza risposta, o col «No, gracias»): «Da gestire», filtro «Nuove». */
const NEW_WHERE = { status: 'NEW' } as const;
/** M5-2: preventivo accettato, l'ordine ancora da fare: «Da gestire», filtro «Accettate». */
const ACCEPTED_WHERE = { status: 'ACCEPTED' } as const;

/** «Richieste»: l'elenco con i filtri «Aperte», «Nuove», «Con preventivo», «Chiuse», «Tutte». */
export async function listServiceRequests(
  ctx: TenantContext,
  rawFilters: unknown,
): Promise<ServiceRequestListResult> {
  requirePermission(ctx, 'requests:read');
  const filters = serviceRequestListFiltersSchema.parse(rawFilters ?? {});
  const where: Prisma.ServiceRequestWhereInput = {
    tenantId: ctx.tenantId,
    status: { in: [...SERVICE_REQUEST_FILTER_STATUSES[filters.filter]] },
  };
  return withTenantContext(getDb(), ctx, async (tx) => {
    const [total, newCount, quotedCount, acceptedCount] = await Promise.all([
      tx.serviceRequest.count({ where }),
      tx.serviceRequest.count({ where: { tenantId: ctx.tenantId, ...NEW_WHERE } }),
      tx.serviceRequest.count({ where: { tenantId: ctx.tenantId, status: 'QUOTED' } }),
      tx.serviceRequest.count({ where: { tenantId: ctx.tenantId, ...ACCEPTED_WHERE } }),
    ]);
    const pageCount = Math.max(1, Math.ceil(total / SERVICE_REQUEST_PAGE_SIZE));
    const page = Math.min(filters.page, pageCount);
    const rows = await tx.serviceRequest.findMany({
      where,
      // Le più vecchie da gestire prima tra le aperte; le chiuse dalla più recente.
      orderBy:
        filters.filter === 'closed' || filters.filter === 'all'
          ? [{ createdAt: 'desc' }, { id: 'desc' }]
          : [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * SERVICE_REQUEST_PAGE_SIZE,
      take: SERVICE_REQUEST_PAGE_SIZE,
      select: {
        id: true,
        number: true,
        kind: true,
        status: true,
        preferredDate: true,
        city: true,
        createdAt: true,
        quoteDeclinedAt: true,
        service: { select: { name: true } },
        customer: { select: { displayName: true } },
        _count: {
          select: {
            photos: true,
            messages: { where: { authorKind: 'BUYER', readByShopAt: null } },
          },
        },
      },
    });
    return {
      filter: filters.filter,
      items: rows.map((row) => ({
        id: row.id,
        numberLabel: formatServiceRequestNumber(row.number),
        kind: row.kind as StorefrontServiceKind,
        serviceName: row.service.name,
        status: row.status as ServiceRequestStatus,
        customerName: row.customer?.displayName ?? null,
        preferredDate: isoDate(row.preferredDate),
        city: row.city,
        createdAt: row.createdAt,
        photoCount: row._count.photos,
        unreadMessages: row._count.messages,
        quoteDeclined: row.status === 'NEW' && row.quoteDeclinedAt !== null,
      })),
      total,
      page,
      pageCount,
      newCount,
      quotedCount,
      acceptedCount,
    };
  });
}

export interface ShopServiceRequestDto {
  readonly request: ServiceRequestDetailDto;
  /** Il cliente del CRM collegato (creato se mancava), con i contatti. */
  readonly customer: {
    readonly id: string;
    readonly displayName: string;
    readonly email: string | null;
    readonly phone: string | null;
  } | null;
  /** Chi l'ha fatta ha eliminato il conto: non riceve più le email. */
  readonly buyerDeleted: boolean;
  readonly canDecline: boolean;
  /**
   * M5-2: il preventivo della richiesta da mostrare (quello aperto, se no l'ultimo), con lo stato
   * effettivo (un inviato oltre la validità è scaduto).
   */
  readonly quote: {
    readonly id: string;
    readonly numberLabel: string;
    readonly status: QuoteStatus;
    readonly totalMinor: number;
    readonly currency: string;
    readonly validUntil: string | null;
    /** M7-1: si ripete ogni settimana (accettato diventa un abbonamento, non un ordine). */
    readonly weekly: boolean;
  } | null;
  /** M5-2: il «No, gracias» di chi compra all'ultimo preventivo, con il motivo facoltativo. */
  readonly quoteDeclined: { readonly at: Date; readonly reason: string | null } | null;
  /** M5-2: l'ordine nato dal preventivo della richiesta. */
  readonly order: { readonly id: string; readonly numberLabel: string } | null;
  /** «Prepara preventivo» (o «Prepara un altro preventivo» dopo un no o una scadenza). */
  readonly canPrepareQuote: boolean;
  /** «Crea l'ordine»: preventivo accettato (senza il piano della settimana) e ordine ancora da fare. */
  readonly canCreateOrder: boolean;
  /** M7-1: l'abbonamento «Fiori ogni settimana» nato dal preventivo della richiesta. */
  readonly subscription: { readonly id: string; readonly numberLabel: string } | null;
  /** M7-1 «Crea l'abbonamento»: preventivo accettato con il piano e abbonamento ancora da fare. */
  readonly canCreateSubscription: boolean;
  /** «Crea il contratto» per una richiesta di Floral Care. */
  readonly canCreateContract: boolean;
  /** «Chiudi la richiesta». */
  readonly canClose: boolean;
  /** M6-1: la prenotazione di Floral Care (al posto di preventivo e «Crea il contratto»). */
  readonly booking: ShopCareBookingDto | null;
}

/** La pagina della richiesta. Un ID di un'altra fioreria è un 404 con l'evento di sicurezza. */
export async function getServiceRequest(
  ctx: TenantContext,
  requestId: string,
): Promise<ShopServiceRequestDto> {
  requirePermission(ctx, 'requests:read');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await tx.serviceRequest.findFirst({
      where: { tenantId: ctx.tenantId, id: requestId },
      select: {
        ...serviceRequestSelect,
        quoteDeclinedAt: true,
        quoteDeclineReason: true,
        customer: { select: { id: true, displayName: true, email: true, phone: true } },
      },
    });
    if (!row) return null;
    // Il preventivo aperto se c'è, se no l'ultimo; e l'ordine nato da un preventivo della richiesta.
    const quotes = await tx.quote.findMany({
      where: { tenantId: ctx.tenantId, serviceRequestId: requestId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
      select: {
        id: true,
        number: true,
        status: true,
        totalMinor: true,
        currency: true,
        validUntil: true,
        order: { select: { id: true, number: true } },
        weeklyPlan: { select: { quoteId: true } },
        deliverySubscription: { select: { id: true, number: true } },
      },
    });
    // «Crea il contratto» solo se Floral Care è nel piano (il servizio lo richiede comunque).
    const careIncluded = row.kind === 'CARE' && (await getEntitlements(ctx, tx)).floralCare;
    const booking =
      row.kind === 'CARE'
        ? await readShopCareBookingTx(tx, ctx, {
            id: row.id,
            status: row.status,
            customerId: row.customerId,
          })
        : null;
    return { row, quotes, careIncluded, booking };
  });
  if (!found) return notFound(ctx, 'ServiceRequest', requestId);
  const { row, quotes, careIncluded, booking } = found;
  const request = toServiceRequestDto(row);
  const today = todayInTimeZone(ctx.timezone);
  const shown =
    quotes.find((quote) => ['DRAFT', 'SENT', 'ACCEPTED'].includes(quote.status)) ?? quotes[0];
  const quote = shown
    ? {
        id: shown.id,
        numberLabel: formatQuoteNumber(shown.number),
        status: effectiveQuoteStatus(shown.status, dateToParts(shown.validUntil), today),
        totalMinor: shown.totalMinor,
        currency: shown.currency,
        validUntil: isoDate(shown.validUntil),
        weekly: shown.weeklyPlan !== null,
      }
    : null;
  const ordered = quotes.find((candidate) => candidate.order !== null)?.order ?? null;
  const subscribed =
    quotes.find((candidate) => candidate.deliverySubscription !== null)?.deliverySubscription ??
    null;
  const canWrite = hasPermission(ctx, 'requests:write');
  const openQuote = quote && ['DRAFT', 'SENT', 'ACCEPTED'].includes(quote.status);
  return {
    request,
    customer: row.customer,
    buyerDeleted: row.buyerUserId === null,
    canDecline: canWrite && canShopDeclineServiceRequest(request.status),
    quote,
    quoteDeclined:
      request.status === 'NEW' && row.quoteDeclinedAt
        ? { at: row.quoteDeclinedAt, reason: row.quoteDeclineReason }
        : null,
    order: ordered ? { id: ordered.id, numberLabel: formatOrderNumber(ordered.number) } : null,
    canPrepareQuote:
      canWrite &&
      hasPermission(ctx, 'quotes:write') &&
      canPrepareServiceQuote(request.status) &&
      !openQuote &&
      row.customer !== null &&
      booking === null,
    canCreateOrder:
      hasPermission(ctx, 'orders:write') &&
      request.status === 'ACCEPTED' &&
      quote?.status === 'ACCEPTED' &&
      !quote.weekly &&
      ordered === null,
    subscription: subscribed
      ? { id: subscribed.id, numberLabel: formatSubscriptionNumber(subscribed.number) }
      : null,
    canCreateSubscription:
      hasPermission(ctx, 'subscriptions:write') &&
      hasPermission(ctx, 'orders:write') &&
      request.status === 'ACCEPTED' &&
      quote?.status === 'ACCEPTED' &&
      quote.weekly &&
      subscribed === null,
    canCreateContract:
      canWrite &&
      hasPermission(ctx, 'subscriptions:write') &&
      careIncluded &&
      booking === null &&
      canShopCloseServiceRequest(request.status) &&
      row.customer !== null,
    canClose: canWrite && canShopCloseServiceRequest(request.status),
    booking,
  };
}

/** «Rifiuta»: un motivo pronto (con «Altro motivo» il testo); chi compra riceve un'email. */
export async function declineServiceRequest(
  ctx: TenantContext,
  requestId: string,
  rawInput: unknown,
  deps: OrderMailDeps | null,
): Promise<void> {
  requirePermission(ctx, 'requests:write');
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const parsed = serviceDeclineSchema.safeParse(rawInput ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const request = await lockServiceRequestTx(tx, ctx.tenantId, requestId);
    if (!request) return null;
    if (!canShopDeclineServiceRequest(request.status)) {
      throw new ConflictError('service_request_closed');
    }
    // M5-2: il preventivo ancora in bozza o inviato non si accetta più.
    const cancelledQuote = await cancelOpenServiceQuoteTx(tx, ctx.tenantId, request.id);
    await tx.serviceRequest.update({
      where: { id: request.id, tenantId: ctx.tenantId },
      data: {
        status: 'DECLINED',
        statusChangedAt: new Date(),
        declineReasonCode: input.reasonCode,
        declineReason: serviceDeclineReasonText(input.reasonCode, input.detail),
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.serviceRequestDeclined,
      entityType: 'ServiceRequest',
      entityId: request.id,
      metadata: {
        number: formatServiceRequestNumber(request.number),
        reasonCode: input.reasonCode,
        withDetail: input.detail !== null,
        ...(cancelledQuote !== null ? { quoteCancelled: true } : {}),
      },
    });
    const mail = deps
      ? await buyerServiceRequestMailTx(tx, ctx.tenantId, request.id, 'declined', deps)
      : null;
    return { mails: mail ? [mail] : [] };
  });
  if (!result) return notFound(ctx, 'ServiceRequest', requestId);
  logger.info({ tenantId: ctx.tenantId, requestId }, 'richiesta rifiutata dalla fioreria');
  if (deps && result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
}

/** Una foto di ispirazione di una richiesta (rotta privata dell'app). */
export async function getServiceRequestPhotoImage(
  ctx: TenantContext,
  requestId: string,
  photoId: string,
  variant: 'full' | 'thumb',
): Promise<StoredImage> {
  requirePermission(ctx, 'requests:read');
  if (!isUuid(requestId) || !isUuid(photoId)) throw new NotFoundError('ServiceRequestPhoto');
  const photo = await withTenantContext(getDb(), ctx, (tx) =>
    tx.serviceRequestPhoto.findFirst({
      where: { tenantId: ctx.tenantId, requestId, id: photoId, photoDeletedAt: null },
      select: { photoKey: true, photoThumbKey: true },
    }),
  );
  if (!photo) return notFound(ctx, 'ServiceRequestPhoto', photoId);
  return readStoredImage(
    variant === 'thumb' ? photo.photoThumbKey : photo.photoKey,
    'image/jpeg',
    'ServiceRequestPhoto',
  );
}

/** Le richieste nuove per «Da gestire»: tutta la squadra le vede. */
export async function countNewServiceRequests(ctx: TenantContext): Promise<number> {
  requirePermission(ctx, 'requests:read');
  return withTenantContext(getDb(), ctx, (tx) =>
    tx.serviceRequest.count({ where: { tenantId: ctx.tenantId, ...NEW_WHERE } }),
  );
}

/** «Da gestire» (M5-2): nuove e accettate (l'ordine da fare), gli stessi numeri dei filtri. */
export async function getServiceRequestInbox(
  ctx: TenantContext,
): Promise<{ readonly newCount: number; readonly acceptedCount: number }> {
  requirePermission(ctx, 'requests:read');
  return withTenantContext(getDb(), ctx, async (tx) => {
    const [newCount, acceptedCount] = await Promise.all([
      tx.serviceRequest.count({ where: { tenantId: ctx.tenantId, ...NEW_WHERE } }),
      tx.serviceRequest.count({ where: { tenantId: ctx.tenantId, ...ACCEPTED_WHERE } }),
    ]);
    return { newCount, acceptedCount };
  });
}

/**
 * Il numero sulla voce «Richieste» del menu: le nuove e le accettate (M5-2: aspettano la
 * fioreria), solo per chi può rispondere (proprietario e gerente); lo staff vede 0, come per gli
 * ordini online da accettare.
 */
export async function serviceRequestsMenuCount(ctx: TenantContext): Promise<number> {
  requirePermission(ctx, 'requests:read');
  if (!hasPermission(ctx, 'requests:write')) return 0;
  return withTenantContext(getDb(), ctx, (tx) =>
    tx.serviceRequest.count({
      where: { tenantId: ctx.tenantId, status: { in: [...SERVICE_REQUEST_TODO_STATUSES] } },
    }),
  );
}

/** Foto per giro del lavoro giornaliero (il resto al giro dopo). */
const PURGE_BATCH = 200;

/**
 * Lavoro giornaliero (M5): cancella i file delle foto di ispirazione 30 giorni dopo la chiusura della
 * richiesta (rifiutata, annullata o chiusa). La richiesta e le chiavi restano; `photoDeletedAt` dice
 * che i file non ci sono più. La funzione SQL dà solo gli ID; ogni foto si ricontrolla nella sua
 * fioreria.
 */
export async function purgeServiceRequestPhotos(): Promise<number> {
  const candidates = await getDb().$queryRaw<{ tenant_id: string; photo_id: string }[]>`
    SELECT tenant_id, photo_id
    FROM app_service_request_photos_to_purge(
      ${SERVICE_REQUEST_LIMITS.photoRetentionDays}::int,
      ${PURGE_BATCH}::int
    )`;
  const storage = getObjectStorage();
  let deleted = 0;
  for (const candidate of candidates) {
    try {
      const scope = { tenantId: candidate.tenant_id, userId: null };
      const photo = await withTenantContext(getDb(), scope, (tx) =>
        tx.serviceRequestPhoto.findFirst({
          where: { tenantId: candidate.tenant_id, id: candidate.photo_id, photoDeletedAt: null },
          select: { id: true, photoKey: true, photoThumbKey: true },
        }),
      );
      if (!photo) continue;
      await storage.delete(photo.photoKey);
      await storage.delete(photo.photoThumbKey);
      await withTenantContext(getDb(), scope, (tx) =>
        tx.serviceRequestPhoto.updateMany({
          where: { tenantId: candidate.tenant_id, id: photo.id, photoDeletedAt: null },
          data: { photoDeletedAt: new Date() },
        }),
      );
      deleted += 1;
    } catch (error) {
      logger.error(
        { err: error, photoId: candidate.photo_id },
        'foto di una richiesta non cancellata',
      );
    }
  }
  return deleted;
}
