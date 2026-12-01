import { Eye, EyeOff, MessageSquareQuote } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { listPlatformReviews } from '@floral/core/admin';
import { ORDER_REVIEW_LIMITS } from '@floral/domain';
import { EmptyState, PageHeader } from '@/components/page-header';
import { StepUpDialog, StepUpTextarea } from '@/components/platform/step-up-dialog';
import { Stars } from '@/components/reviews/stars';
import { Button } from '@/components/ui/button';
import { getPlatformContext, platformMetadata } from '@/lib/platform';
import { platformRoutes } from '@/lib/routes';
import { moderateReviewAction } from './actions';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.reviews.title');
}

/**
 * Pannello della piattaforma (ADR-099): le opinioni segnalate dalle fiorerie e non ancora decise,
 * dalla più vecchia. Il testo, le stelle, l'autore come in vetrina («Lucía L.», mai il nome intero),
 * il motivo e la nota della segnalazione, la fioreria e il giorno; «Nascondi» o «Tieni» con una
 * nota facoltativa nel dialogo del codice.
 */
export default async function PlatformReviewsPage() {
  const pctx = await getPlatformContext();
  const [reviews, t, tAll, format] = await Promise.all([
    listPlatformReviews(pctx),
    getTranslations('platform'),
    getTranslations(),
    getFormatter(),
  ]);
  const date = (value: Date) => format.dateTime(value, { dateStyle: 'medium' });

  return (
    <div className="space-y-6">
      <PageHeader title={t('reviews.title')} description={t('reviews.subtitle')} />
      {reviews.length === 0 ? (
        <EmptyState
          icon={<MessageSquareQuote />}
          title={t('reviews.empty')}
          body={t('reviews.emptyBody')}
        />
      ) : (
        <ul className="grid gap-3" data-testid="platform-reviews">
          {reviews.map((review) => (
            <li
              key={review.reviewId}
              className="grid gap-3 rounded-2xl border bg-card p-4 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Stars
                  rating={review.rating}
                  label={t('reviews.stars', { rating: review.rating })}
                />
                <span className="text-xs text-muted-foreground">
                  {t('reviews.written', {
                    author: review.authorLabel ?? t('reviews.deletedAuthor'),
                    date: date(review.createdAt),
                  })}
                </span>
              </div>
              {review.comment ? (
                <blockquote className="border-l-2 pl-3 text-sm break-words whitespace-pre-line">
                  {review.comment}
                </blockquote>
              ) : (
                <p className="text-sm text-muted-foreground">{t('reviews.noComment')}</p>
              )}
              <div className="grid gap-1 rounded-xl bg-muted/50 p-3 text-sm">
                <p>
                  <span className="font-medium">
                    {t('reviews.reported', { date: date(review.reportedAt) })}
                  </span>{' '}
                  {tAll(`orders.review.reasons.${review.reason}`)}
                </p>
                {review.reportNote ? (
                  <p className="break-words text-muted-foreground">
                    {t('reviews.reportNote', { note: review.reportNote })}
                  </p>
                ) : null}
                <p className="text-muted-foreground">
                  {t('reviews.shop')}{' '}
                  <Link
                    href={platformRoutes.shop(review.tenantId)}
                    prefetch={false}
                    className="font-medium text-foreground hover:underline"
                  >
                    {review.tenantName}
                  </Link>
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(['HIDE', 'KEEP'] as const).map((decision) => (
                  <StepUpDialog
                    key={decision}
                    action={moderateReviewAction.bind(null, review.reviewId)}
                    hidden={{ decision }}
                    trigger={
                      <Button
                        variant={decision === 'HIDE' ? 'outline' : 'ghost'}
                        size="sm"
                        className={decision === 'HIDE' ? 'text-destructive' : undefined}
                      >
                        {decision === 'HIDE' ? (
                          <EyeOff aria-hidden="true" />
                        ) : (
                          <Eye aria-hidden="true" />
                        )}
                        {t(`reviews.actions.${decision}`)}
                      </Button>
                    }
                    title={t(`reviews.titles.${decision}`)}
                    summary={<p>{t(`reviews.summaries.${decision}`)}</p>}
                    confirmLabel={t(`reviews.actions.${decision}`)}
                    confirmVariant={decision === 'HIDE' ? 'destructive' : 'default'}
                  >
                    <StepUpTextarea
                      name="note"
                      label={t('shop.noteLabel')}
                      hint={t('reviews.noteHint')}
                      maxLength={ORDER_REVIEW_LIMITS.moderationNote}
                    />
                  </StepUpDialog>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
