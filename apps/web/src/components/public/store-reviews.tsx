import { Star } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { PublicReviewDto } from '@floral/core';
import type { OrderReviewSummary } from '@floral/domain';
import { Stars } from '@/components/reviews/stars';

/**
 * «★ 4,8 · 23 opiniones» nella testata della vetrina e della pagina delle opinioni (M8-2, ADR-094):
 * solo dalla terza opinione visibile (prima `summary` è null e non si mostra niente). Nella lingua
 * del mercato della fioreria, come tutta la vetrina.
 */
export async function StoreRating({
  summary,
  locale,
  href,
}: {
  readonly summary: OrderReviewSummary;
  readonly locale: string;
  /** Dove porta (le opinioni); senza, solo il testo. */
  readonly href?: string;
}) {
  const t = await getTranslations({ locale, namespace: 'publicStore.reviews' });
  const format = await getFormatter({ locale });
  const average = format.number(summary.average, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const content = (
    <>
      <Star className="size-4 shrink-0 fill-warning text-warning" aria-hidden="true" />
      <span className="font-medium tabular-nums">{average}</span>
      <span className="text-muted-foreground">· {t('count', { count: summary.count })}</span>
    </>
  );
  const label = t('summaryLabel', { average, count: summary.count });
  return href ? (
    <Link
      href={href}
      aria-label={label}
      className="inline-flex items-center gap-1.5 text-sm hover:underline"
      data-testid="store-rating"
    >
      {content}
    </Link>
  ) : (
    <p
      role="img"
      aria-label={label}
      className="inline-flex items-center gap-1.5 text-sm"
      data-testid="store-rating"
    >
      {content}
    </p>
  );
}

/**
 * Le opinioni con un commento (M8-2): stelle, testo, nome pubblico («Lucía P.», «Cliente» se il
 * conto non c'è più), il mese nell'ora della fioreria e la risposta pubblica della fioreria.
 */
export async function PublicReviewList({
  reviews,
  shopName,
  locale,
  timeZone,
  testId,
}: {
  readonly reviews: readonly PublicReviewDto[];
  readonly shopName: string;
  readonly locale: string;
  readonly timeZone: string;
  readonly testId: string;
}) {
  const t = await getTranslations({ locale, namespace: 'publicStore.reviews' });
  const format = await getFormatter({ locale });
  return (
    <ul className="grid gap-4 sm:grid-cols-2" data-testid={testId}>
      {reviews.map((review) => (
        <li key={review.id} className="min-w-0 space-y-2 rounded-2xl border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Stars rating={review.rating} label={t('starsLabel', { rating: review.rating })} />
            <span className="text-xs text-muted-foreground first-letter:uppercase">
              {format.dateTime(review.createdAt, { month: 'long', year: 'numeric', timeZone })}
            </span>
          </div>
          <p className="text-sm break-words whitespace-pre-line">{review.comment}</p>
          <p className="text-sm font-medium">{review.authorLabel ?? t('anonymous')}</p>
          {review.reply ? (
            <div className="space-y-1 border-l-2 border-primary/40 pl-3">
              <p className="text-xs font-medium">{t('replyFrom', { shop: shopName })}</p>
              <p className="text-sm break-words whitespace-pre-line text-muted-foreground">
                {review.reply}
              </p>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
