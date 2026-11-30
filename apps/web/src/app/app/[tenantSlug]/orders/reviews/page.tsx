import { EyeOff, Flag, MessageSquareQuote, Star } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { hasPermission, listOrderReviews } from '@floral/core';
import {
  ORDER_REVIEW_FILTERS,
  ORDER_REVIEW_LIMITS,
  orderReviewsToAnswerSince,
} from '@floral/domain';
import { ListPagination } from '@/components/common/list/list-pagination';
import { Forbidden } from '@/components/forbidden';
import { EmptyState, PageHeader } from '@/components/page-header';
import { Stars } from '@/components/reviews/stars';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { cn } from '@/lib/utils';
import { OrdersTabs } from '../orders-tabs';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('orders.reviews');
  return { title: t('title') };
}

/**
 * Ordini → «Opinioni» (M8-2, ADR-094): le opinioni dei clienti sugli ordini online, dalla più
 * recente, con i filtri «Da rispondere» (lo stesso conto di «Da gestire»), «Segnalate» e «Tutte»,
 * la media e il numero delle visibili (dalla terza, come nella vetrina). Ogni riga porta
 * all'opinione nella pagina dell'ordine. Tutta la squadra la vede.
 */
export default async function OrderReviewsPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/orders/reviews'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'orders:read')) return <Forbidden />;
  const query = await searchParams;
  const result = await listOrderReviews(ctx, { filtro: query.filtro, pagina: query.pagina });
  const t = await getTranslations();
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  // «Da rispondere» come il filtro e «Da gestire»: con un commento, senza risposta, recente.
  const answerSince = orderReviewsToAnswerSince();
  const filterHref = (filter: string, page?: number) =>
    routes.orders.reviews({
      filtro: filter === 'all' ? undefined : filter,
      pagina: page && page > 1 ? String(page) : undefined,
    });

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <OrdersTabs routes={routes} current="reviews" />
      <PageHeader title={t('orders.reviews.title')} description={t('orders.reviews.subtitle')} />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-6">
          {result.summary ? (
            <>
              <Stars
                rating={result.summary.average}
                label={t('orders.reviews.averageLabel', {
                  average: format.number(result.summary.average, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }),
                })}
                size="md"
              />
              <p className="text-sm" data-testid="reviews-summary">
                {t('orders.reviews.summary', {
                  average: format.number(result.summary.average, {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }),
                  count: result.summary.count,
                })}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="reviews-summary">
              {t('orders.reviews.summaryFew', { from: ORDER_REVIEW_LIMITS.publicFrom })}
            </p>
          )}
        </CardContent>
      </Card>

      <nav aria-label={t('orders.reviews.filtersLabel')} className="flex flex-wrap gap-2 text-sm">
        {ORDER_REVIEW_FILTERS.map((filter) => (
          <Link
            key={filter}
            href={filterHref(filter)}
            aria-current={result.filter === filter ? 'page' : undefined}
            className={cn(
              'rounded-full border px-3 py-1 font-medium transition-colors hover:bg-muted',
              result.filter === filter && 'border-foreground/30 bg-muted',
            )}
            data-testid={`reviews-filter-${filter}`}
          >
            {t('orders.reviews.filterCount', {
              label: t(`orders.reviews.filters.${filter}`),
              count: result.counts[filter],
            })}
          </Link>
        ))}
      </nav>

      {result.items.length === 0 ? (
        <EmptyState
          icon={<MessageSquareQuote />}
          title={t(`orders.reviews.empty.${result.filter}`)}
          body={t('orders.reviews.emptyBody')}
        />
      ) : (
        <>
          <ul className="divide-y rounded-2xl border bg-card" data-testid="reviews-list">
            {result.items.map((review) => (
              <li key={review.id}>
                <Link
                  href={routes.orders.review(review.orderId)}
                  className="flex flex-col gap-2 p-4 transition-colors hover:bg-muted/30 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Stars
                        rating={review.rating}
                        label={t('orders.review.starsLabel', { rating: review.rating })}
                        size="sm"
                      />
                      <span className="text-sm font-medium">
                        {review.authorLabel ?? t('orders.review.anonymous')}
                      </span>
                      <span className="text-sm text-muted-foreground tabular-nums">
                        {review.orderNumberLabel}
                      </span>
                    </p>
                    {review.comment ? (
                      <p className="line-clamp-2 text-sm break-words">{review.comment}</p>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {t('orders.review.noComment')}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end sm:gap-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      {review.status === 'HIDDEN' ? (
                        <Badge variant="secondary">
                          <EyeOff aria-hidden="true" />
                          {t('orders.reviews.hiddenBadge')}
                        </Badge>
                      ) : review.report && !review.moderatedAt ? (
                        <Badge variant="warning">
                          <Flag aria-hidden="true" />
                          {t('orders.reviews.reportedBadge')}
                        </Badge>
                      ) : null}
                      {review.reply ? (
                        <Badge variant="secondary">{t('orders.reviews.repliedBadge')}</Badge>
                      ) : review.comment &&
                        review.status === 'VISIBLE' &&
                        review.createdAt >= answerSince ? (
                        <Badge variant="info">
                          <Star aria-hidden="true" />
                          {t('orders.reviews.toAnswerBadge')}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {format.dateTime(review.createdAt, {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                        timeZone: ctx.timezone,
                      })}
                    </span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          <ListPagination
            page={result.page}
            pageCount={result.pageCount}
            href={(page) => filterHref(result.filter, page)}
          />
        </>
      )}
    </div>
  );
}
