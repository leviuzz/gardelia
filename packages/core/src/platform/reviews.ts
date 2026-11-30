/**
 * Le opinioni segnalate dalle fiorerie (M8-2, ADR-094): Gardelia decide se nasconderle o tenerle.
 * Solo CLI di piattaforma (ADR-021), operatore SUPER_ADMIN, mai dal web; nessuna pagina di
 * amministrazione (PROPOSTO).
 *
 *  - `reported-reviews` elenca le segnalazioni ancora da decidere: id, fioreria, giorno, motivo,
 *    stelle. Mai il testo né i nomi: i log del workflow sono pubblici, e il testo si legge nella
 *    vetrina (`/f/<fioreria>/opiniones`), dove l'opinione resta visibile finché non si decide.
 *  - `moderate-review` nasconde o tiene un'opinione, con una nota interna facoltativa (salvata
 *    sull'opinione, mai nel registro né nei log). Il registro della fioreria dice la decisione.
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  isUuid,
  orderReviewModerationSchema,
  toFieldErrors,
  type OrderReviewDecision,
  type OrderReviewReportReason,
  type OrderReviewStatus,
} from '@floral/domain';
import { ForbiddenError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';

/** Quante segnalazioni al massimo per elenco (le più vecchie prima). */
const REPORTED_LIST_LIMIT = 100;

export interface ReportedReviewRow {
  readonly reviewId: string;
  /** L'indirizzo pubblico della fioreria (`/f/<slug>`). */
  readonly tenantSlug: string;
  readonly reportedAt: Date;
  readonly reason: OrderReviewReportReason;
  readonly rating: number;
  readonly status: OrderReviewStatus;
}

async function requireOperator(
  tx: TransactionClient,
  operatorEmail: string,
): Promise<{ id: string }> {
  const operator = await tx.user.findFirst({
    where: {
      email: operatorEmail.trim().toLowerCase(),
      platformRole: 'SUPER_ADMIN',
      status: 'ACTIVE',
    },
    select: { id: true },
  });
  if (!operator) throw new ForbiddenError('platform_admin_required');
  return operator;
}

/** Le opinioni segnalate e non ancora decise, dalla più vecchia. */
export async function listReportedReviews(input: {
  readonly operatorEmail: string;
}): Promise<readonly ReportedReviewRow[]> {
  return withSystemContext(
    getDb(),
    { reason: 'platform: opinioni segnalate da decidere' },
    async (tx) => {
      await requireOperator(tx, input.operatorEmail);
      const rows = await tx.orderReview.findMany({
        where: { reportedAt: { not: null }, moderatedAt: null },
        orderBy: [{ reportedAt: 'asc' }, { id: 'asc' }],
        take: REPORTED_LIST_LIMIT,
        select: {
          id: true,
          reportedAt: true,
          reportReason: true,
          rating: true,
          status: true,
          tenant: { select: { slug: true } },
        },
      });
      return rows.map((row) => ({
        reviewId: row.id,
        tenantSlug: row.tenant.slug,
        reportedAt: row.reportedAt!,
        reason: row.reportReason as OrderReviewReportReason,
        rating: row.rating,
        status: row.status as OrderReviewStatus,
      }));
    },
  );
}

export interface ModerateReviewResult {
  readonly tenantSlug: string;
  readonly status: OrderReviewStatus;
}

/** «Nascondi» o «Tieni» un'opinione (anche una già decisa: la decisione nuova sostituisce). */
export async function moderateReview(input: {
  readonly operatorEmail: string;
  readonly reviewId: string;
  readonly decision: unknown;
  readonly note?: unknown;
}): Promise<ModerateReviewResult> {
  const parsed = orderReviewModerationSchema.safeParse({
    decision: input.decision,
    note: input.note ?? '',
  });
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const decision: OrderReviewDecision = parsed.data.decision;
  const reviewId = input.reviewId.trim();
  const status: OrderReviewStatus = decision === 'HIDE' ? 'HIDDEN' : 'VISIBLE';

  const result = await withSystemContext(
    getDb(),
    { reason: `platform: decisione su un'opinione (${decision})` },
    async (tx) => {
      const operator = await requireOperator(tx, input.operatorEmail);
      const locked = isUuid(reviewId)
        ? await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM "OrderReview" WHERE id = ${reviewId}::uuid FOR UPDATE`
        : [];
      if (locked.length === 0) throw new NotFoundError('OrderReview');
      const review = await tx.orderReview.update({
        where: { id: reviewId },
        data: { status, moderatedAt: new Date(), moderationNote: parsed.data.note },
        select: { tenantId: true, orderId: true, tenant: { select: { slug: true } } },
      });
      await tx.auditLog.create({
        data: {
          tenantId: review.tenantId,
          actorUserId: operator.id,
          action: AUDIT_ACTIONS.orderReviewModerated,
          entityType: 'Order',
          entityId: review.orderId,
          // La decisione, mai la nota.
          metadata: { decision, via: 'platform-cli' },
        },
      });
      return { tenantSlug: review.tenant.slug, status };
    },
  );
  logger.info({ reviewId, decision }, "decisione di Gardelia su un'opinione");
  return result;
}
