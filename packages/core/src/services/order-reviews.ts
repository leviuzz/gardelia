/**
 * Marketplace M8-2 (ADR-094) — le opinioni dalla parte della fioreria: l'opinione nella pagina
 * dell'ordine, Ordini → «Opinioni» con i filtri, la risposta pubblica, «Segnala a Gardelia» e il
 * conto di «Da gestire». Leggere: tutta la squadra (`orders:read`); rispondere e segnalare:
 * proprietario e gerente (`reviews:manage`).
 *
 * La segnalazione non nasconde niente: l'opinione resta visibile finché Gardelia non decide
 * (operazione di piattaforma `moderate-review`). Un'opinione si segnala una volta sola.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  ORDER_REVIEW_LIMITS,
  formatOrderNumber,
  isUuid,
  orderReviewReplySchema,
  orderReviewReportSchema,
  orderReviewSummary,
  orderReviewsToAnswerSince,
  parseOrderReviewFilter,
  reviewAuthorLabel,
  toFieldErrors,
  type OrderReviewFilter,
  type OrderReviewReportReason,
  type OrderReviewStatus,
  type OrderReviewSummary,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';

export interface OrderReviewReportDto {
  readonly reason: OrderReviewReportReason;
  readonly note: string | null;
  readonly reportedAt: Date;
}

export interface OrderReviewDto {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumberLabel: string;
  readonly rating: number;
  readonly comment: string | null;
  /** Il nome pubblico («Lucía P.»); null se il conto non c'è più («Cliente»). */
  readonly authorLabel: string | null;
  readonly createdAt: Date;
  readonly reply: string | null;
  readonly repliedAt: Date | null;
  /** «Segnala a Gardelia», se fatta. */
  readonly report: OrderReviewReportDto | null;
  readonly status: OrderReviewStatus;
  /** Quando Gardelia ha deciso (nascosta, o vista e tenuta). */
  readonly moderatedAt: Date | null;
}

const reviewSelect = {
  id: true,
  orderId: true,
  rating: true,
  comment: true,
  createdAt: true,
  reply: true,
  repliedAt: true,
  reportReason: true,
  reportNote: true,
  reportedAt: true,
  status: true,
  moderatedAt: true,
  order: { select: { number: true } },
  buyer: { select: { name: true } },
} as const satisfies Prisma.OrderReviewSelect;

type ReviewRow = Prisma.OrderReviewGetPayload<{ select: typeof reviewSelect }>;

function toDto(row: ReviewRow): OrderReviewDto {
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumberLabel: formatOrderNumber(row.order.number),
    rating: row.rating,
    comment: row.comment,
    authorLabel: reviewAuthorLabel(row.buyer?.name),
    createdAt: row.createdAt,
    reply: row.reply,
    repliedAt: row.repliedAt,
    report:
      row.reportReason && row.reportedAt
        ? {
            reason: row.reportReason as OrderReviewReportReason,
            note: row.reportNote,
            reportedAt: row.reportedAt,
          }
        : null,
    status: row.status as OrderReviewStatus,
    moderatedAt: row.moderatedAt,
  };
}

/**
 * «Da rispondere»: con un commento, senza la risposta, degli ultimi 30 giorni, visibili. Lo stesso
 * conto del filtro dell'elenco e di «Da gestire».
 */
export function reviewsToAnswerWhere(tenantId: string, now: Date): Prisma.OrderReviewWhereInput {
  return {
    tenantId,
    status: 'VISIBLE',
    comment: { not: null },
    reply: null,
    createdAt: { gte: orderReviewsToAnswerSince(now) },
  };
}

/** I filtri dell'elenco: «Da rispondere» è lo stesso conto di «Da gestire». */
function filterWhere(
  ctx: TenantContext,
  filter: OrderReviewFilter,
  now: Date,
): Prisma.OrderReviewWhereInput {
  const base = { tenantId: ctx.tenantId };
  switch (filter) {
    case 'to_answer':
      return reviewsToAnswerWhere(ctx.tenantId, now);
    case 'reported':
      return { ...base, reportedAt: { not: null } };
    case 'all':
      return base;
  }
}

/** Media e numero delle opinioni visibili della fioreria (dalla terza, come nella vetrina). */
export async function visibleReviewSummaryTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<OrderReviewSummary | null> {
  const aggregate = await tx.orderReview.aggregate({
    where: { tenantId, status: 'VISIBLE' },
    _count: { _all: true },
    _sum: { rating: true },
  });
  return orderReviewSummary({
    count: aggregate._count._all,
    ratingSum: aggregate._sum.rating ?? 0,
  });
}

/** L'opinione di un ordine, per la sua pagina (null senza). */
export async function getOrderReview(
  ctx: TenantContext,
  orderId: string,
): Promise<OrderReviewDto | null> {
  requirePermission(ctx, 'orders:read');
  if (!isUuid(orderId)) return null;
  return withTenantContext(getDb(), ctx, async (tx) => {
    const row = await tx.orderReview.findFirst({
      where: { tenantId: ctx.tenantId, orderId },
      select: reviewSelect,
    });
    return row ? toDto(row) : null;
  });
}

export interface OrderReviewListResult {
  readonly filter: OrderReviewFilter;
  readonly items: readonly OrderReviewDto[];
  readonly page: number;
  readonly pageCount: number;
  readonly total: number;
  /** Media e numero delle visibili (null prima della terza). */
  readonly summary: OrderReviewSummary | null;
  /** Quante per filtro. */
  readonly counts: Readonly<Record<OrderReviewFilter, number>>;
}

/** Ordini → «Opinioni»: le opinioni della fioreria, dalla più recente, a pagine. */
export async function listOrderReviews(
  ctx: TenantContext,
  query: { readonly filtro?: unknown; readonly pagina?: unknown } = {},
  now: Date = new Date(),
): Promise<OrderReviewListResult> {
  requirePermission(ctx, 'orders:read');
  const filter = parseOrderReviewFilter(query.filtro);
  const requested = typeof query.pagina === 'string' ? Number.parseInt(query.pagina, 10) : 1;
  return withTenantContext(getDb(), ctx, async (tx) => {
    const where = filterWhere(ctx, filter, now);
    const [total, all, toAnswer, reported, summary] = await Promise.all([
      tx.orderReview.count({ where }),
      tx.orderReview.count({ where: filterWhere(ctx, 'all', now) }),
      tx.orderReview.count({ where: filterWhere(ctx, 'to_answer', now) }),
      tx.orderReview.count({ where: filterWhere(ctx, 'reported', now) }),
      visibleReviewSummaryTx(tx, ctx.tenantId),
    ]);
    const pageCount = Math.max(1, Math.ceil(total / ORDER_REVIEW_LIMITS.page));
    const page = Number.isSafeInteger(requested) ? Math.min(Math.max(requested, 1), pageCount) : 1;
    const rows = await tx.orderReview.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * ORDER_REVIEW_LIMITS.page,
      take: ORDER_REVIEW_LIMITS.page,
      select: reviewSelect,
    });
    return {
      filter,
      items: rows.map(toDto),
      page,
      pageCount,
      total,
      summary,
      counts: { all, to_answer: toAnswer, reported },
    };
  });
}

/** «Da gestire»: le opinioni con un commento e senza risposta degli ultimi 30 giorni. */
export async function countOrderReviewsToAnswer(
  ctx: TenantContext,
  now: Date = new Date(),
): Promise<number> {
  requirePermission(ctx, 'orders:read');
  return withTenantContext(getDb(), ctx, (tx) =>
    tx.orderReview.count({ where: filterWhere(ctx, 'to_answer', now) }),
  );
}

/** L'opinione dell'ordine bloccata, o null (e prima l'ordine: un ID di un'altra fioreria è 404). */
async function lockReviewTx(tx: TransactionClient, ctx: TenantContext, orderId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "OrderReview"
    WHERE "tenantId" = ${ctx.tenantId}::uuid AND "orderId" = ${orderId}::uuid
    FOR UPDATE`;
  const id = rows[0]?.id;
  if (!id) return null;
  return tx.orderReview.findFirstOrThrow({
    where: { tenantId: ctx.tenantId, id },
    select: {
      id: true,
      reply: true,
      reportedAt: true,
      status: true,
      order: { select: { number: true } },
    },
  });
}

/** Senza opinione: 404 sull'ordine (con l'evento se è di un'altra fioreria) o sull'opinione. */
async function missingReview(ctx: TenantContext, orderId: string): Promise<never> {
  const order = await withTenantContext(getDb(), ctx, (tx) =>
    tx.order.findFirst({ where: { tenantId: ctx.tenantId, id: orderId }, select: { id: true } }),
  );
  if (!order) return notFound(ctx, 'Order', orderId);
  throw new NotFoundError('OrderReview');
}

/**
 * «Rispondi»: la risposta pubblica della fioreria (si vede nella tienda sotto l'opinione). Vuota
 * toglie quella che c'era.
 */
export async function replyToOrderReview(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
): Promise<{ readonly removed: boolean }> {
  requirePermission(ctx, 'reviews:manage');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = orderReviewReplySchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const reply = parsed.data.reply;
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const review = await lockReviewTx(tx, ctx, orderId);
    if (!review) return null;
    if (reply === null && review.reply === null) return { removed: true };
    // Una nascosta da Gardelia non si vede nella tienda: non si risponde (togliere la risposta sì).
    if (reply !== null && (review.status as OrderReviewStatus) === 'HIDDEN') {
      throw new ConflictError('review_hidden_reply');
    }
    await tx.orderReview.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: review.id } },
      data:
        reply === null
          ? { reply: null, repliedAt: null, repliedById: null }
          : { reply, repliedAt: new Date(), repliedById: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action:
        reply === null ? AUDIT_ACTIONS.orderReviewReplyRemoved : AUDIT_ACTIONS.orderReviewReplied,
      entityType: 'Order',
      entityId: orderId,
      // Il numero dell'ordine, mai il testo.
      metadata: { number: formatOrderNumber(review.order.number) },
    });
    return { removed: reply === null };
  });
  if (!result) return missingReview(ctx, orderId);
  return result;
}

/**
 * «Segnala a Gardelia»: un motivo pronto (con «Altro motivo» la nota). L'opinione resta visibile
 * finché Gardelia non decide; si segnala una volta sola.
 */
export async function reportOrderReview(
  ctx: TenantContext,
  orderId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'reviews:manage');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const parsed = orderReviewReportSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const review = await lockReviewTx(tx, ctx, orderId);
    if (!review) return false;
    if (review.reportedAt) throw new ConflictError('review_already_reported');
    await tx.orderReview.update({
      where: { tenantId_id: { tenantId: ctx.tenantId, id: review.id } },
      data: {
        reportReason: input.reason,
        reportNote: input.note,
        reportedAt: new Date(),
        reportedById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderReviewReported,
      entityType: 'Order',
      entityId: orderId,
      // Il motivo pronto sì, mai la nota.
      metadata: { number: formatOrderNumber(review.order.number), reason: input.reason },
    });
    return true;
  });
  if (!found) await missingReview(ctx, orderId);
}
