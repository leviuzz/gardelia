/**
 * Il pannello della piattaforma (ADR-099): le opinioni segnalate dalle fiorerie (M8-2, ADR-094). Il
 * testo, le stelle, il motivo, la fioreria e il giorno, con l'autore come in vetrina («Lucía L.»,
 * `reviewAuthorLabel`): mai il nome intero né l'email. «Nascondi» o «Tieni» con una nota (resta
 * sull'opinione, mai nel registro).
 */
import { getDb, withSystemContext } from '@floral/db';
import {
  listReportedReviewsTx,
  logReviewModerated,
  moderateReviewTx,
  parseReviewModeration,
  type ModerateReviewResult,
  type ReportedReviewDetailRow,
} from '../platform/reviews';
import { assertPlatformContext, type PlatformContext } from './context';
import { panelOperatorTx } from './internals';

/** Le opinioni segnalate e non ancora decise, dalla più vecchia. */
export async function listPlatformReviews(
  pctx: PlatformContext,
): Promise<readonly ReportedReviewDetailRow[]> {
  assertPlatformContext(pctx);
  return withSystemContext(getDb(), { reason: 'platform: opinioni segnalate (pannello)' }, (tx) =>
    listReportedReviewsTx(tx, { withText: true }),
  );
}

/** «Nascondi» o «Tieni» un'opinione (`decision`, `note`). */
export async function moderatePlatformReview(
  pctx: PlatformContext,
  reviewId: string,
  raw: unknown,
): Promise<ModerateReviewResult> {
  assertPlatformContext(pctx);
  const input = (raw ?? {}) as { readonly decision?: unknown; readonly note?: unknown };
  const moderation = parseReviewModeration({ decision: input.decision, note: input.note });
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: decisione su un'opinione dal pannello (${moderation.decision})` },
    async (tx) => moderateReviewTx(tx, await panelOperatorTx(tx, pctx), reviewId, moderation),
  );
  logReviewModerated(reviewId, moderation.decision);
  return result;
}
