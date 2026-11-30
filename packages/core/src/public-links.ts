/**
 * Link pubblici di preventivi, ordini e resoconti delle visite di Floral Care, lato cliente
 * (ADR-056, ADR-078). Il cliente non ha una sessione:
 * fioreria e link vengono SOLO dal token verificato (firma HMAC, `signed-ids.ts`), il link deve
 * essere attivo e non scaduto, e i dati si leggono nel contesto di quella fioreria (RLS attiva),
 * mai con un contesto di sistema. Si espone solo ciò che il cliente deve vedere: niente costi,
 * margini, note interne o dati di altri clienti.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  MARKETPLACE_ORDER_LIMITS,
  canAcceptQuoteOnline,
  effectiveQuoteStatus,
  formatOrderNumber,
  formatQuoteNumber,
  formatTimeOfDay,
  getMarket,
  isUuid,
  orderBalanceMinor,
  paymentInstructionsVisible,
  resolveLocale,
  todayInTimeZone,
  type FulfillmentMode,
  type OrderStatus,
  type PublicLinkKind,
  type QuoteStatus,
  type SaleUnit,
  type StorePaymentMethod,
  type SupportedLocale,
} from '@floral/domain';
import { orderPromoDto, type OrderPromoDto } from './online-promo-codes';
import type { RequestMeta } from './context';
import { NotFoundError } from './errors';
import { followQuoteStatusTx, lockRequestOfQuoteTx } from './service-request-thread-internals';
import { readQuoteWeeklyPlanTx, type QuoteWeeklyPlanDto } from './quote-weekly-plan-internals';
import { logger } from './logger';
import type { EmailMessage } from './mailer';
import { sendOrderMails, type OrderMailDeps } from './order-mail';
import { shopQuoteAcceptedMailsTx } from './quote-mail';
import { shopServiceQuoteAnsweredMailsTx } from './service-request-mail';
import { readStoredImage, type StoredImage } from './media/stored-files';
import { careUpsellTx, type CareUpsellDto } from './public-store';
import { loadCareVisitReportTx, type CareVisitReportDto } from './services/care-report';
import { serviceForDisplay, type LineServiceInfo } from './services/line-internals';
import { dateToParts, formatDateParts } from './services/quote-internals';
import { readIdPair, signIdPair } from './signed-ids';

const TOKEN_CONTEXT = 'gardelia:public-link:v1';

/** Token del link (64 caratteri URL-safe): fioreria + ID del link + firma. */
export function createPublicLinkToken(
  secret: string,
  ids: { readonly tenantId: string; readonly linkId: string },
): string {
  return signIdPair(secret, TOKEN_CONTEXT, ids.tenantId, ids.linkId);
}

function readPublicLinkToken(
  secret: string,
  token: unknown,
): { readonly tenantId: string; readonly linkId: string } | null {
  const ids = readIdPair(secret, TOKEN_CONTEXT, token);
  return ids ? { tenantId: ids[0], linkId: ids[1] } : null;
}

const PUBLIC_PATHS: Readonly<Record<PublicLinkKind, string>> = {
  QUOTE: 'cotizacion',
  ORDER: 'pedido',
  CARE_VISIT: 'visita',
};

/** Indirizzi pubblici: `/cotizacion/<token>`, `/pedido/<token>` e `/visita/<token>`. */
export function publicLinkUrl(appUrl: string, kind: PublicLinkKind, token: string): string {
  const base = appUrl.replace(/\/+$/, '');
  return `${base}/${PUBLIC_PATHS[kind]}/${token}`;
}

export interface PublicShopDto {
  readonly name: string;
  readonly phone: string | null;
  /** Lingua del mercato della fioreria: la pagina parla come i messaggi al cliente (ADR-042). */
  readonly locale: SupportedLocale;
  readonly timezone: string;
  /** ID del logo della fioreria (per l'URL dell'immagine del link), o null. */
  readonly logoId: string | null;
  /** M4-1: in quanti giorni la fioreria accetta un ordine online (1–3). */
  readonly acceptDays: number;
}

interface LinkScope {
  readonly tenantId: string;
  readonly quoteId: string | null;
  readonly orderId: string | null;
  readonly careVisitId: string | null;
  readonly shop: PublicShopDto;
}

async function withActiveLink<T>(
  secret: string,
  token: unknown,
  kind: PublicLinkKind,
  fn: (tx: TransactionClient, scope: LinkScope) => Promise<T | null>,
): Promise<T | null> {
  const ids = readPublicLinkToken(secret, token);
  if (!ids) return null;
  return withTenantContext(getDb(), { tenantId: ids.tenantId, userId: null }, async (tx) => {
    const link = await tx.publicLink.findFirst({
      where: {
        tenantId: ids.tenantId,
        id: ids.linkId,
        kind,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { quoteId: true, orderId: true, careVisitId: true },
    });
    if (!link) return null;
    const shop = await readPublicShopTx(tx, ids.tenantId);
    if (!shop) return null;
    return fn(tx, {
      tenantId: ids.tenantId,
      quoteId: link.quoteId,
      orderId: link.orderId,
      careVisitId: link.careVisitId,
      shop,
    });
  });
}

/**
 * La fioreria come la vede il cliente (nome, telefono, lingua del mercato, fuso, logo); null se è
 * archiviata (anche in eliminazione, ADR-074): allora non mostra più nulla a nessuno. Da chiamare
 * nel contesto della fioreria.
 */
export async function readPublicShopTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<PublicShopDto | null> {
  const tenant = await tx.tenant.findFirst({
    where: { id: tenantId, status: 'ACTIVE' },
    select: {
      displayName: true,
      contactPhone: true,
      marketCountry: true,
      timezone: true,
      locations: { where: { isPrimary: true }, select: { phone: true }, take: 1 },
      onlineStore: { select: { logoId: true, acceptDays: true } },
    },
  });
  if (!tenant) return null;
  return {
    name: tenant.displayName,
    phone: tenant.contactPhone ?? tenant.locations[0]?.phone ?? null,
    locale: resolveLocale(getMarket(tenant.marketCountry).defaultLocale),
    timezone: tenant.timezone,
    logoId: tenant.onlineStore?.logoId ?? null,
    acceptDays: tenant.onlineStore?.acceptDays ?? MARKETPLACE_ORDER_LIMITS.acceptDays,
  };
}

interface SnapshotView {
  readonly item?: { readonly saleUnit?: SaleUnit };
  readonly recipe?: readonly PublicRecipeItem[];
}

function readSnapshot(value: Prisma.JsonValue | null): SnapshotView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as unknown as SnapshotView;
}

export interface PublicRecipeItem {
  readonly name: string;
  readonly variety: string | null;
  readonly quantity: number;
  readonly color?: string | null;
}

export interface PublicLineDto {
  readonly id: string;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly saleUnit: SaleUnit | null;
  readonly lineTotalMinor: number;
  readonly recipe: readonly PublicRecipeItem[] | null;
  /** Servizi (ADR-081): durata e raggio, come nel preventivo. */
  readonly service: LineServiceInfo | null;
  readonly hasImage: boolean;
}

const lineSelect = {
  id: true,
  description: true,
  quantity: true,
  unitPriceMinor: true,
  lineTotalMinor: true,
  snapshot: true,
  bouquetPhotoId: true,
  previewJob: { select: { status: true, outputKey: true } },
} as const;

function toPublicLine(line: {
  id: string;
  description: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  snapshot: Prisma.JsonValue;
  bouquetPhotoId: string | null;
  previewJob: { status: string; outputKey: string | null } | null;
  /** Il boceto salvato del ramo disegnato da chi compra (M9-1); le righe dei preventivi non ce l'hanno. */
  sketchKey?: string | null;
}): PublicLineDto {
  const snapshot = readSnapshot(line.snapshot);
  return {
    id: line.id,
    description: line.description,
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor,
    saleUnit: snapshot?.item?.saleUnit ?? null,
    lineTotalMinor: line.lineTotalMinor,
    // Solo nomi e quantità della distinta: mai prezzi unitari dei componenti né costi.
    recipe:
      snapshot?.recipe?.map((item) => ({
        name: item.name,
        variety: item.variety,
        quantity: item.quantity,
        color: item.color ?? null,
      })) ?? null,
    service: serviceForDisplay(snapshot?.item),
    hasImage:
      line.bouquetPhotoId !== null ||
      (line.previewJob?.status === 'SUCCEEDED' && line.previewJob.outputKey !== null) ||
      Boolean(line.sketchKey),
  };
}

// -----------------------------------------------------------------------------
// Preventivo
// -----------------------------------------------------------------------------

export interface PublicQuoteDto {
  readonly shop: PublicShopDto;
  readonly numberLabel: string;
  /** Stato effettivo: un inviato oltre la validità è scaduto. */
  readonly status: QuoteStatus;
  readonly title: string | null;
  /** "Notas para el cliente". */
  readonly notes: string | null;
  readonly customerName: string;
  readonly createdAt: Date;
  /** "AAAA-MM-GG" o null. */
  readonly validUntil: string | null;
  readonly currency: string;
  readonly lines: readonly PublicLineDto[];
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
  readonly canAccept: boolean;
  /** Quando è stato accettato (dal link o dalla fioreria). */
  readonly acceptedAt: Date | null;
  /** M7-1: il piano della settimana, accettato insieme alle voci; null se vale per un ordine. */
  readonly weeklyPlan: QuoteWeeklyPlanDto | null;
}

export async function getPublicQuote(
  secret: string,
  token: unknown,
): Promise<PublicQuoteDto | null> {
  return withActiveLink(secret, token, 'QUOTE', async (tx, scope) => {
    if (!scope.quoteId) return null;
    const quote = await tx.quote.findFirst({
      where: { tenantId: scope.tenantId, id: scope.quoteId },
      include: { customer: { select: { displayName: true } } },
    });
    if (!quote) return null;
    const lines = await tx.quoteLine.findMany({
      where: { tenantId: scope.tenantId, quoteId: quote.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: lineSelect,
    });
    const weeklyPlan = await readQuoteWeeklyPlanTx(tx, scope.tenantId, quote);
    const status = effectiveQuoteStatus(
      quote.status,
      dateToParts(quote.validUntil),
      todayInTimeZone(scope.shop.timezone),
    );
    return {
      shop: scope.shop,
      numberLabel: formatQuoteNumber(quote.number),
      status,
      title: quote.title,
      notes: quote.notes,
      customerName: quote.customer.displayName,
      createdAt: quote.createdAt,
      validUntil: formatDateParts(dateToParts(quote.validUntil)),
      currency: quote.currency,
      lines: lines.map(toPublicLine),
      subtotalMinor: quote.subtotalMinor,
      discountMinor: quote.discountMinor,
      taxMinor: quote.taxMinor,
      totalMinor: quote.totalMinor,
      canAccept: canAcceptQuoteOnline(status),
      acceptedAt: quote.status === 'ACCEPTED' ? quote.statusChangedAt : null,
      weeklyPlan,
    };
  });
}

export type AcceptQuoteResult = 'accepted' | 'unavailable';

/**
 * "Aceptar cotización" dal link: solo un preventivo inviato e ancora valido. Registrato
 * nell'attività della fioreria senza utente (il cliente non ha un account). Null se il link non
 * vale più. Con `mail`, proprietari e gerenti ricevono l'email dopo il commit (ADR-096): per il
 * preventivo di una richiesta la stessa di quando chi compra accetta dal conto (M5-2), per uno del
 * banco quella nuova; il passaggio a «Accettato» avviene una volta sola sotto il lock, quindi una
 * sola email.
 */
export async function acceptPublicQuote(
  secret: string,
  token: unknown,
  request: RequestMeta = {},
  mail: OrderMailDeps | null = null,
): Promise<AcceptQuoteResult | null> {
  const result = await withActiveLink(secret, token, 'QUOTE', async (tx, scope) => {
    if (!scope.quoteId) return null;
    // M5-2: il preventivo di una richiesta blocca prima la richiesta (l'ordine dei lock), che poi
    // diventa accettata come dal conto di chi compra.
    const serviceRequest = await lockRequestOfQuoteTx(tx, scope.tenantId, scope.quoteId);
    const [quote] = await tx.$queryRaw<
      { id: string; number: number; status: QuoteStatus; validUntil: Date | null }[]
    >`SELECT "id", "number", "status", "validUntil" FROM "Quote"
      WHERE "id" = ${scope.quoteId}::uuid AND "tenantId" = ${scope.tenantId}::uuid FOR UPDATE`;
    if (!quote) return null;
    const status = effectiveQuoteStatus(
      quote.status,
      dateToParts(quote.validUntil),
      todayInTimeZone(scope.shop.timezone),
    );
    if (!canAcceptQuoteOnline(status)) return 'unavailable';
    await tx.quote.update({
      where: { id: quote.id },
      data: { status: 'ACCEPTED', statusChangedAt: new Date() },
    });
    if (serviceRequest) {
      await followQuoteStatusTx(tx, scope.tenantId, serviceRequest, 'ACCEPTED');
    }
    await tx.auditLog.create({
      data: {
        tenantId: scope.tenantId,
        actorUserId: null,
        action: AUDIT_ACTIONS.quoteAcceptedOnline,
        entityType: 'Quote',
        entityId: quote.id,
        metadata: { number: formatQuoteNumber(quote.number), from: quote.status, to: 'ACCEPTED' },
        requestId: request.requestId ?? null,
        ipAddress: request.ipAddress ?? null,
      },
    });
    logger.info({ tenantId: scope.tenantId, quoteId: quote.id }, 'preventivo accettato dal link');
    // L'accettazione del cliente vale anche se l'email per la fioreria non si prepara (solo
    // letture): l'errore va nel log, il «sì» resta.
    let messages: EmailMessage[] = [];
    if (mail) {
      try {
        messages = serviceRequest
          ? await shopServiceQuoteAnsweredMailsTx(
              tx,
              scope.tenantId,
              serviceRequest.id,
              quote.id,
              true,
              mail,
            )
          : await shopQuoteAcceptedMailsTx(tx, scope.tenantId, quote.id, mail);
      } catch (error) {
        logger.error(
          { err: error, tenantId: scope.tenantId, quoteId: quote.id },
          'email dell’accettazione del preventivo non preparata',
        );
      }
    }
    return { outcome: 'accepted' as const, messages };
  });
  if (result === null || result === 'unavailable') return result;
  if (mail && result.messages.length > 0) await sendOrderMails(mail.mailer, result.messages);
  return result.outcome;
}

// -----------------------------------------------------------------------------
// Ordine
// -----------------------------------------------------------------------------

export interface PublicOrderDto {
  readonly shop: PublicShopDto;
  readonly numberLabel: string;
  readonly status: OrderStatus;
  readonly fulfillmentMode: FulfillmentMode;
  /** "AAAA-MM-GG". */
  readonly scheduledDate: string;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  readonly deliveryAddress: {
    readonly addressLine1: string;
    readonly addressLine2: string | null;
    readonly neighborhood: string | null;
    readonly city: string;
    readonly region: string;
    readonly postalCode: string;
  } | null;
  readonly recipientName: string | null;
  readonly cardMessage: string | null;
  readonly cardSignature: string | null;
  readonly cardAnonymous: boolean;
  readonly currency: string;
  readonly lines: readonly PublicLineDto[];
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  /** M8-1: il codice della promo usato nell'ordine («Descuento (K7M-4QH)»). */
  readonly promo: OrderPromoDto | null;
  readonly deliveryFeeMinor: number;
  readonly totalMinor: number;
  readonly paidMinor: number;
  readonly balanceMinor: number;
  /** Passi già fatti, dal primo all'ultimo (senza il borrador). */
  readonly history: readonly { readonly status: OrderStatus; readonly at: Date }[];
  /** Chi ha ricevuto il ramo (dopo la consegna o il ritiro). */
  readonly receivedBy: string | null;
  /** Foto del ramo finito (ADR-058): il suo ID cambia l'URL quando la foto cambia. */
  readonly photoId: string | null;
  /**
   * Ordine fatto dalla tienda en línea (ADR-067): come si paga (pagamento diretto) e, se la
   * fioreria l'ha rifiutato o annullato, il motivo che ha scritto per chi compra. Null per gli
   * ordini del banco (il motivo lì è interno). I dati per pagare (`paymentInstructions`) solo a
   * ordine accettato e non annullato (M3-3, `paymentInstructionsVisible`).
   */
  readonly online: {
    readonly paymentMethods: readonly StorePaymentMethod[];
    readonly paymentInstructions: string | null;
    readonly cancelReason: string | null;
    /**
     * La fioreria chiede di confermare dei cambi (M3-2). Il link di stato lo dice soltanto e
     * rimanda al conto: si conferma solo da lì.
     */
    readonly changesToConfirm: boolean;
    /**
     * «¿Tienes plantas? Te las cuidamos» (M2-2): Floral Care offerto in vetrina dalla fioreria, per
     * «¡Listo!» dopo l'invio (solo se chiesto con `careUpsell`); null se non lo offre, se l'ordine
     * è annullato o se non si mostra.
     */
    readonly careUpsell: CareUpsellDto | null;
  } | null;
}

export async function getPublicOrder(
  secret: string,
  token: unknown,
  options: CustomerOrderReadOptions = {},
): Promise<PublicOrderDto | null> {
  return withActiveLink(secret, token, 'ORDER', async (tx, scope) => {
    if (!scope.orderId) return null;
    return readCustomerOrderTx(tx, scope.tenantId, scope.orderId, scope.shop, options);
  });
}

export interface CustomerOrderReadOptions {
  /**
   * «¿Tienes plantas?» (M2-2): l'invito a Floral Care si calcola solo dove si mostra, cioè in
   * «¡Listo!» appena inviato l'ordine; altrove resta null.
   */
  readonly careUpsell?: boolean;
}

/**
 * L'ordine come lo vede il cliente (link di stato e, per chi l'ha fatto online, la pagina
 * dell'ordine nel suo conto, M3): niente costi, note interne o dati di altri ordini. Null per un
 * borrador. Da chiamare nel contesto della fioreria dell'ordine.
 */
export async function readCustomerOrderTx(
  tx: TransactionClient,
  tenantId: string,
  orderId: string,
  shop: PublicShopDto,
  options: CustomerOrderReadOptions = {},
): Promise<PublicOrderDto | null> {
  const order = await tx.order.findFirst({
    where: { tenantId, id: orderId },
  });
  // Un borrador non si condivide (e uno scartato non ha data): il link non vale.
  if (!order || order.status === 'DRAFT' || !order.scheduledDate) return null;
  const lines = await tx.orderLine.findMany({
    where: { tenantId, orderId: order.id },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { ...lineSelect, sketchKey: true },
  });
  const events = await tx.orderStatusEvent.findMany({
    where: { tenantId, orderId: order.id },
    orderBy: [{ createdAt: 'asc' }],
    select: { toStatus: true, createdAt: true },
  });
  const photo = await tx.orderPhoto.findFirst({
    where: { tenantId, orderId: order.id, status: 'ACTIVE' },
    select: { id: true },
  });
  const store = order.placedOnline
    ? await tx.onlineStore.findUnique({
        where: { tenantId },
        select: { paymentMethods: true, paymentInstructions: true },
      })
    : null;
  const change =
    order.placedOnline && order.status === 'PENDING_ACCEPTANCE'
      ? await tx.orderChangeRequest.findUnique({
          where: { tenantId_orderId: { tenantId, orderId: order.id } },
          select: { status: true },
        })
      : null;
  const delivery =
    order.fulfillmentMode === 'DELIVERY' &&
    order.deliveryAddressLine1 &&
    order.deliveryCity &&
    order.deliveryRegion &&
    order.deliveryPostalCode
      ? {
          addressLine1: order.deliveryAddressLine1,
          addressLine2: order.deliveryAddressLine2,
          neighborhood: order.deliveryNeighborhood,
          city: order.deliveryCity,
          region: order.deliveryRegion,
          postalCode: order.deliveryPostalCode,
        }
      : null;
  return {
    // M4: i giorni per accettare di questo ordine (copiati all'invio), non quelli di adesso.
    shop: order.acceptDays === null ? shop : { ...shop, acceptDays: order.acceptDays },
    numberLabel: formatOrderNumber(order.number),
    status: order.status,
    fulfillmentMode: order.fulfillmentMode,
    scheduledDate: formatDateParts(dateToParts(order.scheduledDate)) ?? '',
    windowStart:
      order.windowStartMinutes === null ? null : formatTimeOfDay(order.windowStartMinutes),
    windowEnd: order.windowEndMinutes === null ? null : formatTimeOfDay(order.windowEndMinutes),
    deliveryAddress: delivery,
    recipientName: order.recipientName,
    cardMessage: order.cardMessage,
    cardSignature: order.cardAnonymous ? null : order.cardSignature,
    cardAnonymous: order.cardAnonymous,
    currency: order.currency,
    lines: lines.map(toPublicLine),
    subtotalMinor: order.subtotalMinor,
    discountMinor: order.discountMinor,
    promo: orderPromoDto(order),
    deliveryFeeMinor: order.deliveryFeeMinor,
    totalMinor: order.totalMinor,
    paidMinor: order.paidMinor,
    balanceMinor:
      order.status === 'CANCELLED' ? 0 : orderBalanceMinor(order.paidMinor, order.totalMinor),
    history: events
      .filter((event) => event.toStatus !== 'DRAFT')
      .map((event) => ({ status: event.toStatus, at: event.createdAt })),
    receivedBy:
      order.status === 'DELIVERED' || order.status === 'PICKED_UP' ? order.handoverName : null,
    photoId: order.status === 'CANCELLED' ? null : (photo?.id ?? null),
    online: order.placedOnline
      ? {
          paymentMethods: (store?.paymentMethods ?? []) as StorePaymentMethod[],
          // M3-3: i dati per pagare (CLABE, conto) solo a ordine accettato e non annullato.
          paymentInstructions: paymentInstructionsVisible(order)
            ? (store?.paymentInstructions ?? null)
            : null,
          cancelReason: order.status === 'CANCELLED' ? order.cancelReason : null,
          changesToConfirm: change?.status === 'ASKED',
          careUpsell:
            options.careUpsell && order.status !== 'CANCELLED'
              ? await careUpsellTx(tx, tenantId, { publishedStore: true })
              : null,
        }
      : null,
  };
}

// -----------------------------------------------------------------------------
// Immagine del ramo di una riga
// -----------------------------------------------------------------------------

/** Foto vera o anteprima del ramo di una riga del documento del link; null se non c'è. */
export async function getPublicLineImage(
  secret: string,
  token: unknown,
  kind: PublicLinkKind,
  lineId: string,
): Promise<StoredImage | null> {
  if (!isUuid(lineId)) return null;
  const source = await withActiveLink(secret, token, kind, async (tx, scope) => {
    const select = {
      bouquetPhoto: { select: { storageKey: true, contentType: true } },
      previewJob: { select: { status: true, outputKey: true, outputContentType: true } },
    } as const;
    if (kind === 'ORDER') {
      return scope.orderId
        ? readOrderLineImageSourceTx(tx, scope.tenantId, scope.orderId, lineId)
        : null;
    }
    const line = scope.quoteId
      ? await tx.quoteLine.findFirst({
          where: { tenantId: scope.tenantId, quoteId: scope.quoteId, id: lineId },
          select,
        })
      : null;
    return line ? lineImageSource(line) : null;
  });
  if (!source) return null;
  try {
    return await readStoredImage(
      source.key,
      source.contentType,
      kind === 'QUOTE' ? 'QuoteLine' : 'OrderLine',
    );
  } catch (error) {
    // File mancante nell'archivio (già registrato): per il cliente l'immagine semplicemente non c'è.
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

interface LineImageRow {
  readonly bouquetPhoto: { readonly storageKey: string; readonly contentType: string } | null;
  readonly previewJob: {
    readonly status: string;
    readonly outputKey: string | null;
    readonly outputContentType: string | null;
  } | null;
  /** Il boceto salvato del ramo disegnato da chi compra (M9-1), solo sulle righe dell'ordine. */
  readonly sketchKey?: string | null;
}

/**
 * La foto vera del ramo, la sua anteprima riuscita o il boceto salvato del ramo disegnato da chi
 * compra (M9-1), in quest'ordine; null se non c'è.
 */
export function lineImageSource(line: LineImageRow): { key: string; contentType: string } | null {
  if (line.bouquetPhoto) {
    return { key: line.bouquetPhoto.storageKey, contentType: line.bouquetPhoto.contentType };
  }
  const job = line.previewJob;
  if (job?.status === 'SUCCEEDED' && job.outputKey) {
    return { key: job.outputKey, contentType: job.outputContentType ?? 'image/png' };
  }
  return line.sketchKey ? { key: line.sketchKey, contentType: 'image/png' } : null;
}

/**
 * L'immagine del ramo di una riga dell'ordine (link di stato e pagina dell'ordine nel conto di chi
 * compra, M3); null se non c'è. Da chiamare nel contesto della fioreria dell'ordine.
 */
export async function readOrderLineImageSourceTx(
  tx: TransactionClient,
  tenantId: string,
  orderId: string,
  lineId: string,
): Promise<{ key: string; contentType: string } | null> {
  const line = await tx.orderLine.findFirst({
    where: { tenantId, orderId, id: lineId },
    select: {
      bouquetPhoto: { select: { storageKey: true, contentType: true } },
      previewJob: { select: { status: true, outputKey: true, outputContentType: true } },
      sketchKey: true,
    },
  });
  return line ? lineImageSource(line) : null;
}

/** Legge un file dell'archivio; null se manca (già registrato): per il cliente semplicemente non c'è. */
export async function readStoredImageOrNull(
  key: string,
  contentType: string,
  entity: string,
): Promise<StoredImage | null> {
  try {
    return await readStoredImage(key, contentType, entity);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

/** Logo della fioreria del link (lo stesso della tienda en línea); null se non c'è. */
export async function getPublicShopLogo(
  secret: string,
  token: unknown,
  kind: PublicLinkKind,
): Promise<StoredImage | null> {
  const key = await withActiveLink(secret, token, kind, async (tx, scope) => {
    const store = await tx.onlineStore.findUnique({
      where: { tenantId: scope.tenantId },
      select: { logoKey: true },
    });
    return store?.logoKey ?? null;
  });
  if (!key) return null;
  try {
    return await readStoredImage(key, 'image/jpeg', 'OnlineStore');
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

/** Foto del ramo finito dell'ordine del link (`thumb` = miniatura); null se non c'è. */
export async function getPublicOrderPhoto(
  secret: string,
  token: unknown,
  variant: 'thumb' | 'full',
): Promise<StoredImage | null> {
  const photo = await withActiveLink(secret, token, 'ORDER', async (tx, scope) => {
    if (!scope.orderId) return null;
    return tx.orderPhoto.findFirst({
      where: { tenantId: scope.tenantId, orderId: scope.orderId, status: 'ACTIVE' },
      select: { storageKey: true, thumbKey: true, contentType: true },
    });
  });
  if (!photo) return null;
  try {
    return await readStoredImage(
      variant === 'thumb' ? photo.thumbKey : photo.storageKey,
      photo.contentType,
      'OrderPhoto',
    );
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

// -----------------------------------------------------------------------------
// Resoconto di una visita di Floral Care (ADR-078)
// -----------------------------------------------------------------------------

export interface PublicCareVisitDto {
  readonly shop: PublicShopDto;
  /** Senza il nome del cliente: il link si può inoltrare. */
  readonly report: Omit<CareVisitReportDto, 'customerName'>;
}

/** Il resoconto della visita del link; null se il link non vale o la visita non è chiusa. */
export async function getPublicCareVisitReport(
  secret: string,
  token: unknown,
): Promise<PublicCareVisitDto | null> {
  return withActiveLink(secret, token, 'CARE_VISIT', async (tx, scope) => {
    if (!scope.careVisitId) return null;
    const report = await loadCareVisitReportTx(
      tx,
      scope.tenantId,
      scope.careVisitId,
      scope.shop.timezone,
    );
    if (!report) return null;
    const { customerName: _customerName, ...visible } = report;
    return { shop: scope.shop, report: visible };
  });
}

/** Una foto (o la miniatura) della visita del link; null se non è sua, è stata tolta o cancellata. */
export async function getPublicCareVisitPhoto(
  secret: string,
  token: unknown,
  photoId: string,
  variant: 'thumb' | 'full',
): Promise<StoredImage | null> {
  if (!isUuid(photoId)) return null;
  const photo = await withActiveLink(secret, token, 'CARE_VISIT', async (tx, scope) => {
    if (!scope.careVisitId) return null;
    return tx.carePhoto.findFirst({
      where: {
        tenantId: scope.tenantId,
        id: photoId,
        visitId: scope.careVisitId,
        removedAt: null,
        deletedAt: null,
      },
      select: { storageKey: true, thumbKey: true, contentType: true },
    });
  });
  if (!photo) return null;
  try {
    return await readStoredImage(
      variant === 'thumb' ? photo.thumbKey : photo.storageKey,
      photo.contentType,
      'CarePhoto',
    );
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}
