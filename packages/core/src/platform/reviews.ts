/**
 * Le opinioni segnalate dalle fiorerie (M8-2, ADR-094): Gardelia decide se nasconderle o tenerle.
 * Operatore SUPER_ADMIN, dalla CLI di piattaforma (ADR-021) o dal pannello (ADR-099).
 *
 *  - `reported-reviews` (CLI) elenca le segnalazioni ancora da decidere: id, fioreria, giorno,
 *    motivo, stelle. Mai il testo né i nomi: i log del workflow sono pubblici, e il testo si legge
 *    nella vetrina (`/f/<fioreria>/opiniones`), dove l'opinione resta visibile finché non si decide.
 *    Il pannello legge anche il testo, con l'autore come in vetrina («Lucía L.», mai il nome intero).
 *  - `moderate-review` nasconde o tiene un'opinione, con una nota interna facoltativa (salvata
 *    sull'opinione, mai nel registro né nei log). Il registro della fioreria dice la decisione.
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  isUuid,
  orderReviewModerationSchema,
  reviewAuthorLabel,
  toFieldErrors,
  type OrderReviewDecision,
  type OrderReviewReportReason,
  type OrderReviewStatus,
} from '@floral/domain';
import { NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { cliActor, operatorByEmailTx, recordPlatformAuditTx, type PlatformActor } from './operator';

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

/** Il pannello: in più il testo, la nota della segnalazione, la fioreria e l'autore come in vetrina. */
export interface ReportedReviewDetailRow extends ReportedReviewRow {
  readonly tenantId: string;
  readonly tenantName: string;
  readonly comment: string | null;
  /** La nota della fioreria quando l'ha segnalata. */
  readonly reportNote: string | null;
  /** «Lucía L.» (`reviewAuthorLabel`); null se chi l'ha scritta ha eliminato il conto. */
  readonly authorLabel: string | null;
  readonly createdAt: Date;
}

const WHERE_PENDING = { reportedAt: { not: null }, moderatedAt: null } as const;
const ORDER_OLDEST = [{ reportedAt: 'asc' as const }, { id: 'asc' as const }];

/** Le opinioni segnalate e non ancora decise, dalla più vecchia (contesto di sistema). */
export async function listReportedReviewsTx(
  tx: TransactionClient,
  options: { readonly withText: true },
): Promise<readonly ReportedReviewDetailRow[]>;
export async function listReportedReviewsTx(
  tx: TransactionClient,
  options?: { readonly withText?: false },
): Promise<readonly ReportedReviewRow[]>;
export async function listReportedReviewsTx(
  tx: TransactionClient,
  options: { readonly withText?: boolean } = {},
): Promise<readonly ReportedReviewRow[]> {
  if (!options.withText) {
    const rows = await tx.orderReview.findMany({
      where: WHERE_PENDING,
      orderBy: ORDER_OLDEST,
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
  }
  const rows = await tx.orderReview.findMany({
    where: WHERE_PENDING,
    orderBy: ORDER_OLDEST,
    take: REPORTED_LIST_LIMIT,
    select: {
      id: true,
      reportedAt: true,
      reportReason: true,
      reportNote: true,
      rating: true,
      status: true,
      comment: true,
      createdAt: true,
      tenant: { select: { id: true, slug: true, displayName: true } },
      // Solo per l'etichetta «Lucía L.»: il nome intero non esce da qui.
      buyer: { select: { name: true } },
    },
  });
  return rows.map((row): ReportedReviewDetailRow => ({
    reviewId: row.id,
    tenantId: row.tenant.id,
    tenantSlug: row.tenant.slug,
    tenantName: row.tenant.displayName,
    reportedAt: row.reportedAt!,
    reason: row.reportReason as OrderReviewReportReason,
    reportNote: row.reportNote,
    rating: row.rating,
    status: row.status as OrderReviewStatus,
    comment: row.comment,
    authorLabel: reviewAuthorLabel(row.buyer?.name),
    createdAt: row.createdAt,
  }));
}

/** Le opinioni segnalate e non ancora decise, dalla più vecchia (CLI: mai il testo). */
export async function listReportedReviews(input: {
  readonly operatorEmail: string;
}): Promise<readonly ReportedReviewRow[]> {
  return withSystemContext(
    getDb(),
    { reason: 'platform: opinioni segnalate da decidere' },
    async (tx) => {
      await operatorByEmailTx(tx, input.operatorEmail);
      return listReportedReviewsTx(tx);
    },
  );
}

export interface ModerateReviewResult {
  readonly tenantSlug: string;
  readonly status: OrderReviewStatus;
}

/** La decisione già validata. */
export interface ReviewModeration {
  readonly decision: OrderReviewDecision;
  readonly note: string | null;
}

/** «Nascondi» o «Tieni» con una nota facoltativa (`orderReviewModerationSchema`). */
export function parseReviewModeration(input: {
  readonly decision: unknown;
  readonly note?: unknown;
}): ReviewModeration {
  const parsed = orderReviewModerationSchema.safeParse({
    decision: input.decision,
    note: input.note ?? '',
  });
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return { decision: parsed.data.decision, note: parsed.data.note };
}

/** «Nascondi» o «Tieni» un'opinione (anche una già decisa: la decisione nuova sostituisce). */
export async function moderateReviewTx(
  tx: TransactionClient,
  actor: PlatformActor,
  reviewId: string,
  moderation: ReviewModeration,
): Promise<ModerateReviewResult> {
  const status: OrderReviewStatus = moderation.decision === 'HIDE' ? 'HIDDEN' : 'VISIBLE';
  const locked = isUuid(reviewId)
    ? await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "OrderReview" WHERE id = ${reviewId}::uuid FOR UPDATE`
    : [];
  if (locked.length === 0) throw new NotFoundError('OrderReview');
  const review = await tx.orderReview.update({
    where: { id: reviewId },
    data: { status, moderatedAt: new Date(), moderationNote: moderation.note },
    select: { tenantId: true, orderId: true, tenant: { select: { slug: true } } },
  });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: review.tenantId,
    action: AUDIT_ACTIONS.orderReviewModerated,
    entityType: 'Order',
    entityId: review.orderId,
    // La decisione, mai la nota.
    metadata: { decision: moderation.decision },
  });
  return { tenantSlug: review.tenant.slug, status };
}

/** «Nascondi» o «Tieni» un'opinione dalla CLI. */
export async function moderateReview(input: {
  readonly operatorEmail: string;
  readonly reviewId: string;
  readonly decision: unknown;
  readonly note?: unknown;
}): Promise<ModerateReviewResult> {
  const moderation = parseReviewModeration(input);
  const reviewId = input.reviewId.trim();

  const result = await withSystemContext(
    getDb(),
    { reason: `platform: decisione su un'opinione (${moderation.decision})` },
    async (tx) => {
      const actor = cliActor(await operatorByEmailTx(tx, input.operatorEmail));
      return moderateReviewTx(tx, actor, reviewId, moderation);
    },
  );
  logReviewModerated(reviewId, moderation.decision);
  return result;
}

/** Il log di una decisione su un'opinione (CLI e pannello): solo ID e decisione. */
export function logReviewModerated(reviewId: string, decision: OrderReviewDecision): void {
  logger.info({ reviewId, decision }, "decisione di Gardelia su un'opinione");
}
