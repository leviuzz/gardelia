/**
 * Marketplace M3-1 (ADR-088) — l'ordine online visto e usato da chi l'ha fatto, dal suo conto:
 * la pagina dell'ordine, i messaggi con la fioreria, il segno di lettura, «Pedir de nuevo», le foto.
 *
 * Tutto passa da `withBuyerOrder`: la fioreria la dà `app_buyer_order_shop` (solo per gli ordini
 * della persona, utente dal contesto); poi, nel contesto della fioreria con la guardia
 * `app.buyer_order_id` (le tabelle dell'ordine danno e accettano solo le righe di quell'ordine), si
 * ricontrolla che l'ordine sia della persona e che la fioreria sia attiva. Un ordine di un altro
 * risponde 404 come uno inesistente, senza sonda fra fiorerie (la persona non è un membro).
 */
import { getDb, withBuyerOrderContext, withUserContext, type TransactionClient } from '@floral/db';
import {
  ORDER_MESSAGE_LIMITS,
  designFromOrderSnapshot,
  formatOrderNumber,
  formatSubscriptionNumber,
  isOrderClosed,
  isUuid,
  matchingSavedAddressId,
  newId,
  orderMessageDayStart,
  orderMessagePages,
  orderMessageProblem,
  orderMessageSchema,
  orderMessagesOpen,
  diffOrderChanges,
  parseOrderChangeSnapshot,
  paymentProofProblem,
  pendingOrderDeadline,
  readArrangementSnapshot,
  toFieldErrors,
  type CartArrange,
  type ColorChoice,
  type FulfillmentMode,
  type MoneyReviewStatus,
  type OrderChangeDiff,
  type OrderChangeStatus,
  type OrderStatus,
  type StoreDesign,
} from '@floral/domain';
import { snapshotColorChoices } from './services/line-internals';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import { deleteUnusedFiles, storeFilesThenCommit, type StoredImage } from './media/stored-files';
import {
  claimMessageNoticeTx,
  orderMessageSelect,
  prepareOrderMessagePhoto,
  toOrderMessageDto,
  type OrderMessageDto,
} from './order-message-internals';
import { sendOrderMails, shopMessageNoticeMails, type OrderMailDeps } from './order-mail';
import {
  createPublicLinkToken,
  publicLinkUrl,
  readCustomerOrderTx,
  readOrderLineImageSourceTx,
  readPublicShopTx,
  readStoredImageOrNull,
  type PublicOrderDto,
  type PublicShopDto,
} from './public-links';
import type { BuyerContext } from './services/buyer-account';
import { dateToParts } from './services/quote-internals';
import { readStoreDesignerStateTx } from './storefront-designer';
import { readBuyerOrderReviewTx, type BuyerOrderReviewStateDto } from './order-review-internals';

function assertBuyer(buyer: BuyerContext): void {
  if (!isUuid(buyer.userId)) throw new TypeError('BuyerContext senza un utente valido');
}

/** La fioreria dell'ordine, come la vede chi l'ha fatto. */
export interface BuyerOrderShop {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
}

interface BuyerOrderRow {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly statusChangedAt: Date;
  readonly placedOnline: boolean;
  readonly buyerUserId: string | null;
  readonly createdAt: Date;
  readonly scheduledDate: Date | null;
  /** I giorni per accettare copiati all'invio (M4); null per gli ordini di prima. */
  readonly acceptDays: number | null;
  /** M7-1: l'abbonamento di cui l'ordine è una consegna, o null. */
  readonly subscriptionId: string | null;
}

export interface BuyerOrderScope {
  readonly shop: BuyerOrderShop;
  readonly order: BuyerOrderRow;
}

const buyerOrderSelect = {
  id: true,
  number: true,
  status: true,
  statusChangedAt: true,
  placedOnline: true,
  buyerUserId: true,
  createdAt: true,
  scheduledDate: true,
  acceptDays: true,
  /** M7-1: l'ordine di una consegna di «Flores cada semana». */
  subscriptionId: true,
} as const;

/**
 * Il solo ingresso di chi compra a un suo ordine (M3, ADR-088): trova la fioreria, apre il suo
 * contesto con la guardia sull'ordine, blocca l'ordine se serve (`lock`: chi scrive aspetta chi
 * scrive) e ricontrolla proprietario e fioreria attiva. NotFoundError in ogni altro caso.
 */
export async function withBuyerOrder<T>(
  buyer: BuyerContext,
  orderId: string,
  fn: (tx: TransactionClient, scope: BuyerOrderScope) => Promise<T>,
  options: { readonly lock?: boolean } = {},
): Promise<T> {
  assertBuyer(buyer);
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const rows = await withUserContext(
    getDb(),
    buyer.userId,
    (tx) =>
      tx.$queryRaw<
        { tenant_id: string; shop_slug: string; shop_name: string; shop_active: boolean }[]
      >`SELECT * FROM app_buyer_order_shop(${orderId}::uuid)`,
  );
  const found = rows[0];
  // Una fioreria in eliminazione (ADR-074) sparisce anche da qui.
  if (!found || !found.shop_active) throw new NotFoundError('Order');
  const shop = { tenantId: found.tenant_id, slug: found.shop_slug, name: found.shop_name };
  return withBuyerOrderContext(
    getDb(),
    { tenantId: shop.tenantId, userId: buyer.userId, orderId },
    async (tx) => {
      if (options.lock) {
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId}::uuid
          AND "tenantId" = ${shop.tenantId}::uuid FOR UPDATE`;
      }
      const order = await tx.order.findFirst({
        where: { tenantId: shop.tenantId, id: orderId },
        select: buyerOrderSelect,
      });
      if (!order || !order.placedOnline || order.buyerUserId !== buyer.userId) {
        throw new NotFoundError('Order');
      }
      return fn(tx, { shop, order });
    },
  );
}

// -----------------------------------------------------------------------------
// La pagina dell'ordine
// -----------------------------------------------------------------------------

export interface BuyerOrderThreadDto {
  /** Si scrive fino a 7 giorni dopo la consegna, il ritiro o l'annullamento. */
  readonly open: boolean;
  /** Dal più vecchio al più recente (gli ultimi `pages` × 30). */
  readonly messages: readonly OrderMessageDto[];
  readonly hasOlder: boolean;
  /** Messaggi della fioreria arrivati dopo l'ultima lettura. */
  readonly unreadCount: number;
}

/**
 * I cambi della fioreria come li vede chi compra (M3-2): `ASKED` da confermare (con prima e dopo),
 * `EDITING` la fioreria lo sta rivedendo, `DECLINED` hai detto «No, gracias».
 */
export interface BuyerOrderChangeDto {
  readonly status: OrderChangeStatus;
  /** La richiesta da confermare: la risposta porta questo numero. */
  readonly round: number;
  /** Com'era → come lo propone la fioreria (solo `ASKED`). */
  readonly diff: OrderChangeDiff | null;
  /** Il messaggio della fioreria con la richiesta (solo `ASKED`). */
  readonly message: string | null;
  readonly askedAt: Date | null;
}

/** Una prova di pagamento caricata da chi compra (M3-3), con la risposta della fioreria. */
export interface BuyerPaymentProofDto {
  readonly id: string;
  /** «En revisión», «Confirmado» o «No lo encontramos» (con il motivo). */
  readonly status: MoneyReviewStatus;
  readonly amountMinor: number;
  readonly note: string | null;
  readonly rejectReason: string | null;
  readonly createdAt: Date;
  readonly reviewedAt: Date | null;
  /** La foto c'è ancora (si cancella 30 giorni dopo la chiusura dell'ordine). */
  readonly hasPhoto: boolean;
}

/** I pagamenti dell'ordine visti da chi l'ha fatto (M3-3, scheda «Pagos»). */
export interface BuyerOrderMoneyDto {
  /** Le prove, dalla più recente (al massimo 20). */
  readonly proofs: readonly BuyerPaymentProofDto[];
  /** Prove in attesa della fioreria (al massimo 3). */
  readonly pendingProofs: number;
  /** «Ya pagué»: ordine accettato e non annullato, con qualcosa da pagare, meno di 3 in attesa. */
  readonly canSubmitProof: boolean;
  /** Quanto la fioreria ha rimborsato (ordine annullato), positivo; 0 senza rimborsi. */
  readonly refundedMinor: number;
}

export interface BuyerOrderDetailDto {
  readonly orderId: string;
  readonly shop: BuyerOrderShop & PublicShopDto;
  /** L'ordine come nel link di stato (stessa lettura). */
  readonly order: PublicOrderDto;
  readonly thread: BuyerOrderThreadDto;
  /** «Annulla l'ordine» finché la fioreria non l'ha accettato. */
  readonly canCancel: boolean;
  /** «Pedir de nuevo»: ordine chiuso, prodotti del catalogo e negozio che prende ordini online. */
  readonly canReorder: boolean;
  /** Fino a quando la fioreria lo può accettare (solo da accettare). */
  readonly deadline: Date | null;
  /** I cambi della fioreria su un ordine ancora da accettare (M3-2); null senza. */
  readonly change: BuyerOrderChangeDto | null;
  /** Il link di stato da condividere, se attivo (`/pedido/<token>`). */
  readonly trackingPath: string | null;
  /** Prove di pagamento e rimborsi (M3-3). */
  readonly money: BuyerOrderMoneyDto;
  /** «¿Cómo te fue?» (M8-2): la sua opinione e se la può scrivere. */
  readonly review: BuyerOrderReviewStateDto;
  /**
   * M7-1: l'ordine di una consegna di «Flores cada semana» («Es una entrega de tu suscripción»),
   * con la richiesta dove si vede l'abbonamento («Ver mi suscripción»); null per gli altri ordini.
   */
  readonly subscription: {
    readonly numberLabel: string;
    readonly requestId: string | null;
  } | null;
}

/** Quante prove mostra la pagina dell'ordine (le più recenti). */
const BUYER_PROOF_LIMIT = 20;

/** La pagina dell'ordine nel conto di chi l'ha fatto (lettura: non segna niente come letto). */
export async function getBuyerOrder(
  buyer: BuyerContext,
  orderId: string,
  options: { readonly secret: string; readonly pages?: number },
): Promise<BuyerOrderDetailDto> {
  const take = ORDER_MESSAGE_LIMITS.page * orderMessagePages(options.pages ?? 1);
  return withBuyerOrder(buyer, orderId, async (tx, { shop, order }) => {
    const publicShop = await readPublicShopTx(tx, shop.tenantId);
    const detail = publicShop
      ? await readCustomerOrderTx(tx, shop.tenantId, order.id, publicShop)
      : null;
    if (!publicShop || !detail) throw new NotFoundError('Order');
    const [read, rows, link, store, catalogLines, builderLines, change] = await Promise.all([
      tx.orderBuyerRead.findUnique({
        where: {
          tenantId_orderId_userId: {
            tenantId: shop.tenantId,
            orderId: order.id,
            userId: buyer.userId,
          },
        },
        select: { readAt: true },
      }),
      tx.orderMessage.findMany({
        where: { tenantId: shop.tenantId, orderId: order.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        select: orderMessageSelect,
      }),
      tx.publicLink.findFirst({
        where: {
          tenantId: shop.tenantId,
          orderId: order.id,
          kind: 'ORDER',
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      }),
      tx.onlineStore.findUnique({
        where: { tenantId: shop.tenantId },
        // M4-1: i giorni per accettare, per la scadenza mostrata.
        select: { isPublished: true, ordersEnabled: true, acceptDays: true },
      }),
      tx.orderLine.count({
        where: {
          tenantId: shop.tenantId,
          orderId: order.id,
          kind: 'CATALOG_ITEM',
          catalogItemId: { not: null },
        },
      }),
      tx.orderLine.findMany({
        where: { tenantId: shop.tenantId, orderId: order.id, kind: 'BUILDER' },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { kind: true, quantity: true, snapshot: true },
      }),
      tx.orderChangeRequest.findUnique({
        where: { tenantId_orderId: { tenantId: shop.tenantId, orderId: order.id } },
      }),
    ]);
    // M3-3: le prove di pagamento e i rimborsi (filtrati sull'ordine, come le righe).
    const [proofs, pendingProofs, refunds] = await Promise.all([
      tx.orderPaymentProof.findMany({
        where: { tenantId: shop.tenantId, orderId: order.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: BUYER_PROOF_LIMIT,
        select: {
          id: true,
          status: true,
          amountMinor: true,
          note: true,
          rejectReason: true,
          createdAt: true,
          reviewedAt: true,
          photoDeletedAt: true,
        },
      }),
      tx.orderPaymentProof.count({
        where: { tenantId: shop.tenantId, orderId: order.id, status: 'PENDING' },
      }),
      tx.orderPayment.aggregate({
        where: { tenantId: shop.tenantId, orderId: order.id, kind: 'REFUND' },
        _sum: { amountMinor: true },
      }),
    ]);
    const pending = order.status === 'PENDING_ACCEPTANCE';
    const asked = pending && change?.status === 'ASKED';
    const before = asked ? parseOrderChangeSnapshot(change.before) : null;
    const after = asked && change.after !== null ? parseOrderChangeSnapshot(change.after) : null;
    const readAt = read?.readAt ?? null;
    const messages = rows
      .slice(0, take)
      .reverse()
      .map((row) => toOrderMessageDto(row, 'BUYER', readAt));
    const unreadCount = await tx.orderMessage.count({
      where: {
        tenantId: shop.tenantId,
        orderId: order.id,
        authorKind: 'SHOP',
        ...(readAt ? { createdAt: { gt: readAt } } : {}),
      },
    });
    // La tienda pubblicata è `isPublished`: ritirarla lascia `publishedAt` com'era (revisione di M8).
    const storeOpen = Boolean(store?.isPublished && store.ordersEnabled);
    // M7-1: l'ordine di una consegna dell'abbonamento (il suo legame con la richiesta).
    const subscription = order.subscriptionId
      ? await tx.customerSubscription.findFirst({
          where: { tenantId: shop.tenantId, id: order.subscriptionId, kind: 'DELIVERY' },
          select: { number: true, serviceRequestId: true },
        })
      : null;
    // «Pedir de nuevo» anche per un ordine con il solo ramo disegnato (M9-1), con le stesse regole
    // di `buyerReorderLines` e di `app_buyer_orders()` (le righe di «Mis pedidos»); mai per un
    // ordine di un abbonamento (M7-1: lo rifà l'abbonamento).
    const reorderable =
      order.subscriptionId === null &&
      isOrderClosed(order.status) &&
      storeOpen &&
      (catalogLines > 0 || (await reorderDesignTx(tx, shop.tenantId, builderLines)) !== null);
    return {
      orderId: order.id,
      shop: { ...shop, ...publicShop },
      order: detail,
      thread: {
        open: orderMessagesOpen(order),
        messages,
        hasOlder: rows.length > take,
        unreadCount,
      },
      canCancel: order.status === 'PENDING_ACCEPTANCE',
      canReorder: reorderable,
      deadline: pending
        ? pendingOrderDeadline(
            {
              createdAt: order.createdAt,
              scheduledDate: order.scheduledDate ? dateToParts(order.scheduledDate) : null,
              changeAskedAt: change?.askedAt ?? null,
              changeAnsweredAt: change?.answeredAt ?? null,
            },
            publicShop.timezone,
            order.acceptDays ?? store?.acceptDays,
          )
        : null,
      change:
        pending && change
          ? {
              status: change.status as OrderChangeStatus,
              round: change.round,
              diff: before && after ? diffOrderChanges(before, after) : null,
              message: asked ? change.message : null,
              askedAt: change.askedAt,
            }
          : null,
      trackingPath: link
        ? publicLinkUrl(
            '',
            'ORDER',
            createPublicLinkToken(options.secret, { tenantId: shop.tenantId, linkId: link.id }),
          )
        : null,
      money: {
        proofs: proofs.map((proof) => ({
          id: proof.id,
          status: proof.status as MoneyReviewStatus,
          amountMinor: proof.amountMinor,
          note: proof.note,
          rejectReason: proof.rejectReason,
          createdAt: proof.createdAt,
          reviewedAt: proof.reviewedAt,
          hasPhoto: proof.photoDeletedAt === null,
        })),
        pendingProofs,
        canSubmitProof:
          paymentProofProblem({
            status: order.status,
            balanceMinor: detail.balanceMinor,
            pendingProofs,
            amountMinor: 1,
          }) === null,
        // I rimborsi sono negativi; senza rimborsi 0 (mai «-0»).
        refundedMinor: Math.max(0, -(refunds._sum.amountMinor ?? 0)),
      },
      review: await readBuyerOrderReviewTx(tx, shop.tenantId, order),
      subscription: subscription
        ? {
            numberLabel: formatSubscriptionNumber(subscription.number),
            requestId: subscription.serviceRequestId,
          }
        : null,
    };
  });
}

// -----------------------------------------------------------------------------
// Messaggi
// -----------------------------------------------------------------------------

export interface BuyerOrderMessagePostResult {
  readonly id: string;
  readonly duplicate: boolean;
  /** È partito l'avviso per email a proprietari e gerenti. */
  readonly notified: boolean;
}

/** Quanti messaggi ha scritto oggi la persona su questo ordine (nel fuso della fioreria). */
async function todayCountTx(
  tx: TransactionClient,
  tenantId: string,
  orderId: string,
  userId: string,
): Promise<number> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return tx.orderMessage.count({
    where: {
      tenantId,
      orderId,
      authorKind: 'BUYER',
      authorUserId: userId,
      createdAt: { gte: orderMessageDayStart(tenant.timezone) },
    },
  });
}

/**
 * Chi ha fatto l'ordine scrive alla fioreria (testo e/o una foto). Proprietari e gerenti ricevono
 * l'avviso al primo messaggio da leggere (o di nuovo dopo 6 ore), dopo il commit.
 */
export async function postBuyerOrderMessage(
  buyer: BuyerContext,
  orderId: string,
  rawInput: unknown,
  photo: Uint8Array | null,
  deps: OrderMailDeps | null,
): Promise<BuyerOrderMessagePostResult> {
  assertBuyer(buyer);
  const parsed = orderMessageSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const hasPhoto = photo !== null && photo.byteLength > 0;

  // Prima un controllo veloce, così un messaggio rifiutato non elabora né carica la foto.
  const precheck = await withBuyerOrder(buyer, orderId, async (tx, { shop, order }) => {
    const existing = await tx.orderMessage.findFirst({
      where: { tenantId: shop.tenantId, orderId: order.id, submitKey: input.submitKey },
      select: { id: true },
    });
    if (existing) return { shop, duplicate: existing.id };
    const problem = orderMessageProblem({ order, body: input.body, hasPhoto });
    if (problem === 'order_message_closed') throw new ConflictError(problem);
    if (problem === 'order_message_empty') throw new ValidationError({ body: problem });
    if (
      (await todayCountTx(tx, shop.tenantId, order.id, buyer.userId)) >=
      ORDER_MESSAGE_LIMITS.perBuyerPerDay
    ) {
      throw new ConflictError('order_message_daily_limit');
    }
    return { shop, duplicate: null };
  });
  if (precheck.duplicate) return { id: precheck.duplicate, duplicate: true, notified: false };

  const prepared = hasPhoto
    ? await prepareOrderMessagePhoto(precheck.shop.tenantId, orderId, photo)
    : null;
  const id = newId();
  const commit = () =>
    withBuyerOrder(
      buyer,
      orderId,
      async (tx, { shop, order }) => {
        if (!orderMessagesOpen(order)) throw new ConflictError('order_message_closed');
        if (
          (await todayCountTx(tx, shop.tenantId, order.id, buyer.userId)) >=
          ORDER_MESSAGE_LIMITS.perBuyerPerDay
        ) {
          throw new ConflictError('order_message_daily_limit');
        }
        const created = await tx.orderMessage.createManyAndReturn({
          data: [
            {
              id,
              tenantId: shop.tenantId,
              orderId: order.id,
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
          const existing = await tx.orderMessage.findFirst({
            where: { tenantId: shop.tenantId, orderId: order.id, submitKey: input.submitKey },
            select: { id: true },
          });
          return { id: existing?.id ?? id, duplicate: true, mails: [] };
        }
        const notify = await claimMessageNoticeTx(tx, {
          tenantId: shop.tenantId,
          orderId: order.id,
          buyerUserId: buyer.userId,
          to: 'SHOP',
          messageId: id,
        });
        const mails =
          notify && deps ? await shopMessageNoticeMails(tx, shop.tenantId, order.id, deps) : [];
        return { id, duplicate: false, mails };
      },
      { lock: true },
    );
  const saved = prepared ? await storeFilesThenCommit(prepared.files, commit) : await commit();
  if (!saved) throw new NotFoundError('Order');
  if (saved.duplicate && prepared) {
    await deleteUnusedFiles(prepared.files.map((file) => file.key));
  }
  if (deps && saved.mails.length > 0) await sendOrderMails(deps.mailer, saved.mails);
  logger.info({ tenantId: precheck.shop.tenantId, orderId }, 'messaggio di chi compra');
  return { id: saved.id, duplicate: saved.duplicate, notified: saved.mails.length > 0 };
}

/** Chi ha fatto l'ordine ha letto i messaggi della fioreria (fin qui). */
export async function markBuyerOrderRead(buyer: BuyerContext, orderId: string): Promise<void> {
  await withBuyerOrder(buyer, orderId, async (tx, { shop, order }) => {
    const now = new Date();
    await tx.orderBuyerRead.upsert({
      where: {
        tenantId_orderId_userId: {
          tenantId: shop.tenantId,
          orderId: order.id,
          userId: buyer.userId,
        },
      },
      create: { tenantId: shop.tenantId, orderId: order.id, userId: buyer.userId, readAt: now },
      update: { readAt: now },
    });
  });
}

// -----------------------------------------------------------------------------
// «Pedir de nuevo»
// -----------------------------------------------------------------------------

export interface BuyerReorderDto {
  readonly shopSlug: string;
  /**
   * I prodotti del catalogo dell'ordine, con la quantità, i colori scelti allora (M2-1) e la
   * confezione (M2-2): il carrello li ricontrolla tutti.
   */
  readonly lines: readonly {
    readonly itemId: string;
    readonly quantity: number;
    readonly choices: readonly ColorChoice[];
    readonly arrange: CartArrange | null;
  }[];
  /**
   * Il ramo disegnato da chi compra (M9-1), dalla fotografia della sua riga: torna nel disegno, con
   * tanti rami quanti ne aveva l'ordine; il modulo d'ordine lo ricontrolla. Null senza ramo.
   */
  readonly design: StoreDesign | null;
  /**
   * Righe che non si ripetono online (composizioni del Designer, voci libere); la riga di una
   * confezione non conta (torna con i suoi fiori), né quella del ramo disegnato da chi compra.
   */
  readonly skipped: number;
}

/**
 * Il ramo disegnato da chi compra (M9-1) che «Pedir de nuevo» rimette nel disegno: il primo (uno per
 * ordine), solo con «Disegna il tuo ramo» acceso per chi compra (altrimenti la riga conta fra gli
 * «omitidos»). Le composizioni del Designer della fioreria non tornano.
 */
async function reorderDesignTx(
  tx: TransactionClient,
  tenantId: string,
  lines: readonly {
    readonly kind: string;
    readonly quantity: number;
    readonly snapshot: unknown;
  }[],
): Promise<StoreDesign | null> {
  const designs = lines.flatMap((line) => {
    const design =
      line.kind === 'BUILDER' ? designFromOrderSnapshot(line.snapshot, line.quantity) : null;
    return design ? [design] : [];
  });
  if (designs.length === 0) return null;
  if (!(await readStoreDesignerStateTx(tx, tenantId)).enabled) return null;
  return designs[0]!;
}

/**
 * I prodotti di un ordine chiuso da rimettere nel carrello. Il web li aggiunge al cookie della
 * fioreria; il modulo d'ordine toglie, con l'avviso di sempre, quelli non più ordinabili.
 */
export async function buyerReorderLines(
  buyer: BuyerContext,
  orderId: string,
): Promise<BuyerReorderDto> {
  return withBuyerOrder(buyer, orderId, async (tx, { shop, order }) => {
    // M7-1: l'ordine di un abbonamento lo rifà l'abbonamento (come la pagina dell'ordine).
    if (!isOrderClosed(order.status) || order.subscriptionId !== null) {
      throw new ConflictError('order_not_reorderable');
    }
    const store = await tx.onlineStore.findUnique({
      where: { tenantId: shop.tenantId },
      select: { isPublished: true, ordersEnabled: true },
    });
    if (!store?.isPublished || !store.ordersEnabled) {
      throw new ConflictError('order_not_reorderable');
    }
    const lines = await tx.orderLine.findMany({
      where: { tenantId: shop.tenantId, orderId: order.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { kind: true, catalogItemId: true, quantity: true, snapshot: true },
    });
    const catalog = lines.filter(
      (line): line is typeof line & { catalogItemId: string } =>
        line.kind === 'CATALOG_ITEM' && line.catalogItemId !== null,
    );
    // Le confezioni (M2-2) sono righe libere legate ai loro fiori: tornano su quella riga. Una
    // confezione rimasta senza i suoi fiori (la fioreria li ha tolti) conta fra gli «omitidos».
    const reordered = new Set(catalog.map((line) => line.catalogItemId));
    const arrangements = new Map<string, CartArrange>();
    let arrangementLines = 0;
    for (const line of lines) {
      if (line.kind !== 'CUSTOM') continue;
      const arrangement = readArrangementSnapshot(line.snapshot);
      if (!arrangement || !reordered.has(arrangement.forItemId)) continue;
      if (arrangements.has(arrangement.forItemId)) continue;
      arrangementLines += 1;
      arrangements.set(arrangement.forItemId, { color: arrangement.paperColor });
    }
    const design = await reorderDesignTx(tx, shop.tenantId, lines);
    // Niente da rimettere nel carrello (sole righe libere, o il ramo disegnato con «Disegna il tuo
    // ramo» spento): come la pagina dell'ordine, che allora non offre il pulsante.
    if (catalog.length === 0 && !design) throw new ConflictError('order_not_reorderable');
    return {
      shopSlug: shop.slug,
      lines: catalog.map((line) => ({
        itemId: line.catalogItemId,
        quantity: line.quantity,
        choices: snapshotColorChoices(line.snapshot),
        arrange: arrangements.get(line.catalogItemId) ?? null,
      })),
      design,
      skipped: lines.length - catalog.length - arrangementLines - (design ? 1 : 0),
    };
  });
}

/** I dati di consegna dell'ordine di prima, per il modulo d'ordine di «Pedir de nuevo» (M8-2). */
export interface BuyerReorderDeliveryDto {
  readonly shopSlug: string;
  readonly fulfillmentMode: FulfillmentMode;
  /** La dirección guardada uguale a quella dell'ordine (null: nessuna uguale, o ritiro). */
  readonly buyerAddressId: string | null;
  /** L'indirizzo dell'ordine, già scritto da confermare, se nessuna dirección guardada è uguale. */
  readonly address: {
    readonly line1: string;
    readonly line2: string | null;
    readonly neighborhood: string | null;
    readonly city: string;
    readonly region: string;
    readonly postalCode: string;
    /**
     * Il luogo di Google dell'ordine (si conserva, ADR-059). Il modulo lo rimanda e l'invio riusa le
     * coordinate di chi compra per quel luogo, se ancora valide (revisione di M8).
     */
    readonly placeId: string | null;
  } | null;
  readonly recipientName: string | null;
  /** E.164, come lo salva l'ordine. */
  readonly recipientPhone: string | null;
}

/**
 * «Pedir de nuevo» con gli stessi dati di consegna (M8-2, ADR-094): il modo, l'indirizzo (quello
 * salvato uguale, se c'è; se no quello dell'ordine, da confermare), chi riceve e il suo telefono. Il
 * giorno e il biglietto si scelgono di nuovo. Solo per un ordine chiuso di chi l'ha fatto (dall'ingresso
 * unico `withBuyerOrder`); il modulo d'ordine lo usa solo se il modo è ancora offerto.
 */
export async function getBuyerReorderDelivery(
  buyer: BuyerContext,
  orderId: string,
): Promise<BuyerReorderDeliveryDto> {
  const found = await withBuyerOrder(buyer, orderId, async (tx, { shop, order }) => {
    if (!isOrderClosed(order.status) || order.subscriptionId !== null) {
      throw new ConflictError('order_not_reorderable');
    }
    const row = await tx.order.findFirstOrThrow({
      where: { tenantId: shop.tenantId, id: order.id },
      select: {
        fulfillmentMode: true,
        deliveryAddressLine1: true,
        deliveryAddressLine2: true,
        deliveryNeighborhood: true,
        deliveryCity: true,
        deliveryRegion: true,
        deliveryPostalCode: true,
        deliveryPlaceId: true,
        recipientName: true,
        recipientPhone: true,
      },
    });
    return { shopSlug: shop.slug, row };
  });
  const { row } = found;
  const address =
    row.fulfillmentMode === 'DELIVERY' &&
    row.deliveryAddressLine1 &&
    row.deliveryCity &&
    row.deliveryRegion &&
    row.deliveryPostalCode
      ? {
          line1: row.deliveryAddressLine1,
          line2: row.deliveryAddressLine2,
          neighborhood: row.deliveryNeighborhood,
          city: row.deliveryCity,
          region: row.deliveryRegion,
          postalCode: row.deliveryPostalCode,
          placeId: row.deliveryPlaceId,
        }
      : null;
  // Le direcciones guardadas sono dati della persona: si leggono con il suo contesto.
  const saved = address
    ? await withUserContext(getDb(), buyer.userId, (tx) =>
        tx.buyerAddress.findMany({
          where: { userId: buyer.userId, status: 'ACTIVE' },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
          select: { id: true, addressLine1: true, addressLine2: true, postalCode: true },
        }),
      )
    : [];
  const buyerAddressId = address
    ? matchingSavedAddressId(
        {
          addressLine1: address.line1,
          addressLine2: address.line2,
          postalCode: address.postalCode,
        },
        saved,
      )
    : null;
  return {
    shopSlug: found.shopSlug,
    fulfillmentMode: row.fulfillmentMode,
    buyerAddressId,
    address: buyerAddressId ? null : address,
    recipientName: row.recipientName,
    recipientPhone: row.recipientPhone,
  };
}

// -----------------------------------------------------------------------------
// Immagini della pagina dell'ordine (rotte del conto: non dipendono dal link di stato)
// -----------------------------------------------------------------------------

/** La foto di un messaggio dell'ordine (`thumb` = miniatura), finché si vede. */
export async function getBuyerOrderMessagePhoto(
  buyer: BuyerContext,
  orderId: string,
  messageId: string,
  variant: 'thumb' | 'full',
): Promise<StoredImage | null> {
  if (!isUuid(messageId)) return null;
  const message = await withBuyerOrder(buyer, orderId, (tx, { shop, order }) =>
    tx.orderMessage.findFirst({
      where: {
        tenantId: shop.tenantId,
        orderId: order.id,
        id: messageId,
        photoKey: { not: null },
        photoRemovedAt: null,
        photoDeletedAt: null,
      },
      select: { photoKey: true, photoThumbKey: true },
    }),
  );
  if (!message?.photoKey) return null;
  const key = variant === 'thumb' ? (message.photoThumbKey ?? message.photoKey) : message.photoKey;
  return readStoredImageOrNull(key, 'image/jpeg', 'OrderMessage');
}

/** L'immagine del ramo di una riga dell'ordine; null se non c'è. */
export async function getBuyerOrderLineImage(
  buyer: BuyerContext,
  orderId: string,
  lineId: string,
): Promise<StoredImage | null> {
  if (!isUuid(lineId)) return null;
  const source = await withBuyerOrder(buyer, orderId, (tx, { shop, order }) =>
    readOrderLineImageSourceTx(tx, shop.tenantId, order.id, lineId),
  );
  return source ? readStoredImageOrNull(source.key, source.contentType, 'OrderLine') : null;
}

/** La foto del ramo finito (prova di consegna); null se non c'è o l'ordine è annullato. */
export async function getBuyerOrderPhoto(
  buyer: BuyerContext,
  orderId: string,
  variant: 'thumb' | 'full',
): Promise<StoredImage | null> {
  const photo = await withBuyerOrder(buyer, orderId, async (tx, { shop, order }) => {
    if (order.status === 'CANCELLED') return null;
    return tx.orderPhoto.findFirst({
      where: { tenantId: shop.tenantId, orderId: order.id, status: 'ACTIVE' },
      select: { storageKey: true, thumbKey: true, contentType: true },
    });
  });
  if (!photo) return null;
  return readStoredImageOrNull(
    variant === 'thumb' ? photo.thumbKey : photo.storageKey,
    photo.contentType,
    'OrderPhoto',
  );
}

/** Il logo della fioreria dell'ordine; null se non c'è. */
export async function getBuyerOrderShopLogo(
  buyer: BuyerContext,
  orderId: string,
): Promise<StoredImage | null> {
  const key = await withBuyerOrder(buyer, orderId, async (tx, { shop }) => {
    const store = await tx.onlineStore.findUnique({
      where: { tenantId: shop.tenantId },
      select: { logoKey: true },
    });
    return store?.logoKey ?? null;
  });
  return key ? readStoredImageOrNull(key, 'image/jpeg', 'OnlineStore') : null;
}

/** Il numero dell'ordine, per i titoli (senza leggere tutta la pagina). */
export function buyerOrderNumberLabel(order: Pick<BuyerOrderRow, 'number'>): string {
  return formatOrderNumber(order.number);
}
