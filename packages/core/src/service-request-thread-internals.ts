/**
 * Pezzi comuni di M5-2 (ADR-089) per la fioreria e per chi compra: il lock della richiesta, il
 * preventivo legato (stato della richiesta che lo segue, annullamento del preventivo aperto quando
 * la richiesta si chiude) e i messaggi sulla richiesta (forma per chi guarda, foto, avvisi).
 *
 * L'ordine dei lock è sempre lo stesso: prima la richiesta, poi il preventivo. Chi parte dal
 * preventivo (`changeQuoteStatus`, il link pubblico, «Convertir en pedido») legge prima la sua
 * richiesta (che non cambia mai) e la blocca, così due operazioni insieme non si aspettano a
 * vicenda.
 */
import type { TransactionClient } from '@floral/db';
import {
  OPEN_SERVICE_QUOTE_STATUSES,
  ORDER_MESSAGE_LIMITS,
  effectiveQuoteStatus,
  formatQuoteNumber,
  newId,
  orderMessagePages,
  serviceRequestMessagesOpen,
  serviceRequestStatusForQuote,
  shouldSendMessageNotice,
  todayInTimeZone,
  type OrderMessageAuthor,
  type QuoteStatus,
  type ServiceRequestNoticeKind,
  type ServiceRequestStatus,
} from '@floral/domain';
import { normalizeUploadedPhoto } from './media/images';
import type { FileToStore } from './media/stored-files';
import type { OrderMessageDto } from './order-message-internals';
import { readQuoteWeeklyPlanTx, type QuoteWeeklyPlanDto } from './quote-weekly-plan-internals';
import { dateToParts, formatDateParts } from './services/quote-internals';

export interface LockedServiceRequest {
  readonly id: string;
  readonly number: number;
  readonly status: ServiceRequestStatus;
  readonly statusChangedAt: Date;
  readonly buyerUserId: string | null;
  readonly customerId: string | null;
}

/** La richiesta bloccata (FOR UPDATE) nella fioreria; null se non c'è. */
export async function lockServiceRequestTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
): Promise<LockedServiceRequest | null> {
  const rows = await tx.$queryRaw<LockedServiceRequest[]>`
    SELECT "id", "number", "status", "statusChangedAt", "buyerUserId", "customerId"
    FROM "ServiceRequest"
    WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${requestId}::uuid
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Prima del lock del preventivo: se il preventivo è di una richiesta, blocca la richiesta (l'ordine
 * dei lock di tutto M5-2). Null se il preventivo non è di una richiesta (o non esiste).
 */
export async function lockRequestOfQuoteTx(
  tx: TransactionClient,
  tenantId: string,
  quoteId: string,
): Promise<LockedServiceRequest | null> {
  const link = await tx.quote.findFirst({
    where: { tenantId, id: quoteId },
    select: { serviceRequestId: true },
  });
  if (!link?.serviceRequestId) return null;
  return lockServiceRequestTx(tx, tenantId, link.serviceRequestId);
}

/**
 * Dopo un cambio di stato del preventivo (stato effettivo `quoteStatus`): la richiesta aperta lo
 * segue (inviato → con preventivo, accettato → accettata, il resto → nuova). Un preventivo nuovo
 * inviato cancella il «No, gracias» precedente. Una richiesta chiusa non si riapre. Restituisce il
 * nuovo stato, o null se non cambia.
 */
export async function followQuoteStatusTx(
  tx: TransactionClient,
  tenantId: string,
  request: LockedServiceRequest,
  quoteStatus: QuoteStatus,
): Promise<ServiceRequestStatus | null> {
  if (request.status !== 'NEW' && request.status !== 'QUOTED' && request.status !== 'ACCEPTED') {
    return null;
  }
  const next = serviceRequestStatusForQuote(quoteStatus);
  if (next === request.status) return null;
  await tx.serviceRequest.update({
    where: { id: request.id, tenantId },
    data: {
      status: next,
      statusChangedAt: new Date(),
      ...(next === 'QUOTED' ? { quoteDeclinedAt: null, quoteDeclineReason: null } : {}),
    },
  });
  return next;
}

/** Il preventivo aperto (bozza, inviato, accettato) della richiesta, con lo stato effettivo. */
export async function openServiceQuoteTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  timeZone: string,
): Promise<{
  readonly id: string;
  readonly number: number;
  readonly storedStatus: QuoteStatus;
  readonly status: QuoteStatus;
  readonly statusChangedAt: Date | null;
} | null> {
  const quote = await tx.quote.findFirst({
    where: {
      tenantId,
      serviceRequestId: requestId,
      status: { in: [...OPEN_SERVICE_QUOTE_STATUSES] },
    },
    select: { id: true, number: true, status: true, statusChangedAt: true, validUntil: true },
  });
  if (!quote) return null;
  return {
    id: quote.id,
    number: quote.number,
    storedStatus: quote.status,
    status: effectiveQuoteStatus(
      quote.status,
      dateToParts(quote.validUntil),
      todayInTimeZone(timeZone),
    ),
    statusChangedAt: quote.statusChangedAt,
  };
}

/**
 * La richiesta si chiude (rifiutata, annullata, chiusa a mano): il preventivo ancora in bozza o
 * inviato si annulla, così chi compra non lo accetta più. Uno accettato resta com'è. Restituisce il
 * numero del preventivo annullato, per il registro.
 */
export async function cancelOpenServiceQuoteTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
): Promise<number | null> {
  const quote = await tx.quote.findFirst({
    where: { tenantId, serviceRequestId: requestId, status: { in: ['DRAFT', 'SENT'] } },
    select: { id: true, number: true },
  });
  if (!quote) return null;
  await tx.quote.update({
    where: { id: quote.id, tenantId },
    data: { status: 'CANCELLED', statusChangedAt: new Date() },
  });
  return quote.number;
}

// -----------------------------------------------------------------------------
// Messaggi sulla richiesta
// -----------------------------------------------------------------------------

export const requestMessageSelect = {
  id: true,
  authorKind: true,
  body: true,
  photoKey: true,
  photoRemovedAt: true,
  photoDeletedAt: true,
  createdAt: true,
  readByShopAt: true,
  author: { select: { name: true } },
} as const;

interface RequestMessageRow {
  readonly id: string;
  readonly authorKind: OrderMessageAuthor;
  readonly body: string;
  readonly photoKey: string | null;
  readonly photoRemovedAt: Date | null;
  readonly photoDeletedAt: Date | null;
  readonly createdAt: Date;
  readonly readByShopAt: Date | null;
  readonly author: { readonly name: string } | null;
}

/**
 * Un messaggio della richiesta come lo vede la fioreria o chi l'ha fatta: la stessa forma dei
 * messaggi degli ordini (il filo dell'interfaccia è lo stesso), sempre un messaggio semplice.
 */
export function toRequestMessageDto(
  row: RequestMessageRow,
  viewer: OrderMessageAuthor,
  buyerReadAt: Date | null = null,
): OrderMessageDto {
  const hasPhoto = row.photoKey !== null && !row.photoRemovedAt && !row.photoDeletedAt;
  const unread =
    viewer === 'SHOP'
      ? row.authorKind === 'BUYER' && row.readByShopAt === null
      : row.authorKind === 'SHOP' && (buyerReadAt === null || row.createdAt > buyerReadAt);
  return {
    id: row.id,
    authorKind: row.authorKind,
    authorName: row.author?.name ?? null,
    body: row.body,
    hasPhoto,
    photoGone: row.photoKey !== null && !hasPhoto,
    createdAt: row.createdAt,
    unread,
    kind: 'MESSAGE',
    answer: null,
    reply: null,
  };
}

export interface PreparedRequestMessagePhoto {
  readonly files: readonly FileToStore[];
  readonly row: {
    readonly photoKey: string;
    readonly photoThumbKey: string;
    readonly photoWidth: number;
    readonly photoHeight: number;
  };
}

/**
 * La foto di un messaggio, pronta da salvare: ridotta e senza EXIF, nella cartella della fioreria
 * (`tenants/<id>/service-request-messages/`, CHECK nel database).
 */
export async function prepareRequestMessagePhoto(
  tenantId: string,
  requestId: string,
  bytes: Uint8Array,
): Promise<PreparedRequestMessagePhoto> {
  const image = await normalizeUploadedPhoto(bytes);
  const id = newId();
  const photoKey = `tenants/${tenantId}/service-request-messages/${requestId}-${id}.jpg`;
  const photoThumbKey = `tenants/${tenantId}/service-request-messages/${requestId}-${id}-thumb.jpg`;
  return {
    files: [
      { key: photoKey, bytes: image.full.bytes, contentType: image.full.contentType },
      { key: photoThumbKey, bytes: image.thumb.bytes, contentType: image.thumb.contentType },
    ],
    row: {
      photoKey,
      photoThumbKey,
      photoWidth: image.full.width,
      photoHeight: image.full.height,
    },
  };
}

/**
 * L'avviso per email all'altra parte quando arriva il messaggio `messageId` (nella stessa
 * transazione, con la richiesta bloccata): al primo da leggere, o di nuovo dopo 6 ore se è ancora
 * da leggere (la regola dei messaggi degli ordini). Se tocca, segna l'ora e restituisce true.
 */
export async function claimRequestMessageNoticeTx(
  tx: TransactionClient,
  input: {
    readonly tenantId: string;
    readonly requestId: string;
    readonly buyerUserId: string | null;
    readonly to: OrderMessageAuthor;
    readonly messageId: string;
  },
): Promise<boolean> {
  const { tenantId, requestId } = input;
  let unreadBefore: number;
  if (input.to === 'SHOP') {
    unreadBefore = await tx.serviceRequestMessage.count({
      where: {
        tenantId,
        requestId,
        authorKind: 'BUYER',
        readByShopAt: null,
        id: { not: input.messageId },
      },
    });
  } else {
    if (!input.buyerUserId) return false;
    const read = await tx.serviceRequestBuyerRead.findUnique({
      where: {
        tenantId_requestId_userId: { tenantId, requestId, userId: input.buyerUserId },
      },
      select: { readAt: true },
    });
    unreadBefore = await tx.serviceRequestMessage.count({
      where: {
        tenantId,
        requestId,
        authorKind: 'SHOP',
        id: { not: input.messageId },
        ...(read ? { createdAt: { gt: read.readAt } } : {}),
      },
    });
  }
  const kind: ServiceRequestNoticeKind =
    input.to === 'SHOP' ? 'MESSAGE_TO_SHOP' : 'MESSAGE_TO_BUYER';
  const last = await tx.serviceRequestNotice.findUnique({
    where: { tenantId_requestId_kind: { tenantId, requestId, kind } },
    select: { sentAt: true },
  });
  if (!shouldSendMessageNotice({ unreadBefore, lastNoticeAt: last?.sentAt ?? null })) return false;
  const now = new Date();
  await tx.serviceRequestNotice.upsert({
    where: { tenantId_requestId_kind: { tenantId, requestId, kind } },
    create: { tenantId, requestId, kind, sentAt: now },
    update: { sentAt: now },
  });
  return true;
}

// -----------------------------------------------------------------------------
// Cosa vede chi ha fatto la richiesta (lette nel contesto con la guardia)
// -----------------------------------------------------------------------------

export interface BuyerServiceQuoteDto {
  readonly id: string;
  readonly numberLabel: string;
  /** Stato effettivo: inviato, accettato o scaduto (un inviato oltre la validità). */
  readonly status: QuoteStatus;
  /**
   * La versione vista (ISO di `statusChangedAt`): «Aceptar» e «No, gracias» la rimandano, così una
   * versione ritirata o cambiata nel frattempo non si accetta.
   */
  readonly version: string;
  readonly title: string | null;
  /** Le note per il cliente. */
  readonly notes: string | null;
  /** `YYYY-MM-DD`, o null. */
  readonly validUntil: string | null;
  readonly currency: string;
  readonly lines: readonly {
    readonly id: string;
    readonly description: string;
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly lineTotalMinor: number;
  }[];
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly totalMinor: number;
  /** Si può accettare o dire di no adesso. */
  readonly canAnswer: boolean;
  /**
   * M7-1 «Flores cada semana»: il piano della settimana, accettato insieme alle voci (la cotización
   * vale per una consegna e si ripete); null se vale per un ordine solo.
   */
  readonly weeklyPlan: QuoteWeeklyPlanDto | null;
}

/**
 * Il preventivo che chi compra vede: quello inviato o accettato della richiesta (una bozza, uno
 * ritirato, annullato o già sostituito no). Se il lavoro giornaliero l'ha salvato scaduto e la
 * richiesta è tornata fra le nuove, si vede ancora l'ultimo, scaduto («Venció el …»), finché la
 * fioreria non ne prepara un altro. La guardia della richiesta lascia leggere solo i suoi.
 */
export async function readBuyerServiceQuoteTx(
  tx: TransactionClient,
  tenantId: string,
  request: LockedServiceRequest,
  timeZone: string,
): Promise<BuyerServiceQuoteDto | null> {
  const select = {
    id: true,
    number: true,
    status: true,
    statusChangedAt: true,
    title: true,
    notes: true,
    validUntil: true,
    currency: true,
    subtotalMinor: true,
    discountMinor: true,
    totalMinor: true,
    createdAt: true,
  } as const;
  const open = await tx.quote.findFirst({
    where: {
      tenantId,
      serviceRequestId: request.id,
      status: { in: [...OPEN_SERVICE_QUOTE_STATUSES] },
    },
    select,
  });
  let quote = open && open.status !== 'DRAFT' ? open : null;
  if (!open && request.status === 'NEW') {
    // L'ultimo preventivo uscito dalla bozza: si mostra solo se è scaduto (un «No, gracias» o uno
    // ritirato più recenti no).
    const last = await tx.quote.findFirst({
      where: { tenantId, serviceRequestId: request.id, status: { not: 'DRAFT' } },
      orderBy: [{ statusChangedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      select,
    });
    if (last?.status === 'EXPIRED') quote = last;
  }
  if (!quote) return null;
  const lines = await tx.quoteLine.findMany({
    where: { tenantId, quoteId: quote.id },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      description: true,
      quantity: true,
      unitPriceMinor: true,
      lineTotalMinor: true,
    },
  });
  const status = effectiveQuoteStatus(
    quote.status,
    dateToParts(quote.validUntil),
    todayInTimeZone(timeZone),
  );
  const weeklyPlan = await readQuoteWeeklyPlanTx(tx, tenantId, quote);
  return {
    id: quote.id,
    numberLabel: formatQuoteNumber(quote.number),
    status,
    version: (quote.statusChangedAt ?? quote.createdAt).toISOString(),
    title: quote.title,
    notes: quote.notes,
    validUntil: formatDateParts(dateToParts(quote.validUntil)),
    currency: quote.currency,
    lines,
    subtotalMinor: quote.subtotalMinor,
    discountMinor: quote.discountMinor,
    totalMinor: quote.totalMinor,
    canAnswer: request.status === 'QUOTED' && status === 'SENT',
    weeklyPlan,
  };
}

export interface BuyerRequestThreadDto {
  /** Si scrive finché è aperta e fino a 7 giorni dopo la chiusura. */
  readonly open: boolean;
  readonly messages: readonly OrderMessageDto[];
  readonly hasOlder: boolean;
  /** Messaggi della fioreria arrivati dopo l'ultima lettura. */
  readonly unreadCount: number;
}

/** I messaggi della richiesta come li vede chi l'ha fatta (gli ultimi `pages` × 30). */
export async function readBuyerRequestThreadTx(
  tx: TransactionClient,
  tenantId: string,
  request: LockedServiceRequest,
  userId: string,
  pages: number,
): Promise<BuyerRequestThreadDto> {
  const take = ORDER_MESSAGE_LIMITS.page * orderMessagePages(pages);
  const [rows, read] = await Promise.all([
    tx.serviceRequestMessage.findMany({
      where: { tenantId, requestId: request.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      select: requestMessageSelect,
    }),
    tx.serviceRequestBuyerRead.findUnique({
      where: { tenantId_requestId_userId: { tenantId, requestId: request.id, userId } },
      select: { readAt: true },
    }),
  ]);
  const readAt = read?.readAt ?? null;
  const messages = rows
    .slice(0, take)
    .reverse()
    .map((row) => toRequestMessageDto(row, 'BUYER', readAt));
  return {
    open: serviceRequestMessagesOpen(request),
    messages,
    hasOlder: rows.length > take,
    unreadCount: messages.filter((message) => message.unread).length,
  };
}
