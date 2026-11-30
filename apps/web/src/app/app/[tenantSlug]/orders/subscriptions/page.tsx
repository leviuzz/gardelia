import { Repeat } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { hasPermission, listDeliverySubscriptions } from '@floral/core';
import { DELIVERY_SUBSCRIPTION_FILTERS } from '@floral/domain';
import { FilterBar } from '@/components/common/list/filter-bar';
import { ListPagination } from '@/components/common/list/list-pagination';
import { Forbidden } from '@/components/forbidden';
import { EmptyState, PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { money } from '@/lib/format';
import { calendarDate } from '@/lib/quote-ui';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { cn } from '@/lib/utils';
import { endReasonKey, weekdayName } from '@/lib/weekly-ui';
import { OrdersTabs } from '../orders-tabs';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('orders.subscriptions');
  return { title: t('title') };
}

/**
 * Ordini → «Abbonamenti» (M7-1, ADR-095): gli abbonamenti «Fiori ogni settimana» della fioreria,
 * «Attivi» (dal più recente, con la prossima consegna) e «Finiti» (dall'ultimo finito, con il
 * motivo), con la ricerca per cliente o numero (SUS-0012). M7-2: i segni della pausa e del cambio
 * e il filtro «No al cambio» (`change=declined`, il link di «Da gestire»). Tutta la squadra li vede.
 */
export default async function DeliverySubscriptionsPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/orders/subscriptions'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'subscriptions:read')) return <Forbidden />;
  const query = await searchParams;
  const result = await listDeliverySubscriptions(ctx, query);
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  const t = await getTranslations();
  const format = await getFormatter();
  const locale = await getLocale();
  const routes = tenantRoutes(ctx.tenantSlug);
  const shortDate = (value: string) =>
    format.dateTime(calendarDate(value), {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  const filterHref = (filter: string, page?: number) =>
    routes.orders.subscriptions({
      filter: filter === 'active' ? undefined : filter,
      // M7-2: «No al cambio» (da «Da gestire») resta sulle pagine dell'elenco.
      change: result.declinedOnly && filter === 'active' ? 'declined' : undefined,
      q: q || undefined,
      page: page && page > 1 ? page : undefined,
    });

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <OrdersTabs routes={routes} current="subscriptions" />
      <PageHeader
        title={t('orders.subscriptions.title')}
        description={t('orders.subscriptions.subtitle')}
      />

      <nav
        aria-label={t('orders.subscriptions.filtersLabel')}
        className="flex flex-wrap gap-2 text-sm"
      >
        {DELIVERY_SUBSCRIPTION_FILTERS.map((filter) => (
          <Link
            key={filter}
            href={filterHref(filter)}
            aria-current={result.filter === filter ? 'page' : undefined}
            className={cn(
              'rounded-full border px-3 py-1 font-medium transition-colors hover:bg-muted',
              result.filter === filter && 'border-foreground/30 bg-muted',
            )}
            data-testid={`subscriptions-filter-${filter}`}
          >
            {t('orders.subscriptions.filterCount', {
              label: t(`orders.subscriptions.filters.${filter}`),
              count: result.counts[filter],
            })}
          </Link>
        ))}
      </nav>

      {result.declinedOnly ? (
        <p
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground"
          data-testid="subscriptions-declined-only"
        >
          {t('orders.subscriptions.declinedOnly')}
          <Link
            href={routes.orders.subscriptions()}
            className="font-medium text-foreground hover:underline"
          >
            {t('orders.subscriptions.showAll')}
          </Link>
        </p>
      ) : null}

      <FilterBar
        action={routes.orders.subscriptions()}
        search={{ defaultValue: q, placeholder: t('orders.subscriptions.searchPlaceholder') }}
        hasFilters={q !== ''}
        className="sm:grid-cols-[1fr_auto_auto]"
      >
        {result.filter === 'active' ? null : (
          <input type="hidden" name="filter" value={result.filter} />
        )}
        {result.declinedOnly ? <input type="hidden" name="change" value="declined" /> : null}
      </FilterBar>

      {result.items.length === 0 ? (
        <EmptyState
          icon={<Repeat />}
          title={
            q
              ? t('orders.subscriptions.noResults')
              : t(`orders.subscriptions.empty.${result.filter}`)
          }
          body={t('orders.subscriptions.emptyBody')}
        />
      ) : (
        <>
          <ul className="divide-y rounded-2xl border bg-card" data-testid="subscriptions-list">
            {result.items.map((item) => (
              <li key={item.id}>
                <Link
                  href={routes.orders.subscription(item.id)}
                  className="flex flex-col gap-2 p-4 transition-colors hover:bg-muted/30 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium break-words">
                      <span className="tabular-nums">{item.numberLabel}</span> ·{' '}
                      {item.customer.displayName}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {[
                        t('orders.subscriptions.every', {
                          weekday: weekdayName(item.weekday, locale),
                        }),
                        item.windowStart && item.windowEnd
                          ? t('orders.window', { start: item.windowStart, end: item.windowEnd })
                          : t('orders.allDay'),
                        t(`orders.modes.${item.fulfillmentMode}`),
                      ].join(' · ')}
                    </p>
                    {item.pause || item.changeSign ? (
                      <p className="flex flex-wrap gap-1.5">
                        {item.pause ? (
                          <Badge variant="muted" data-testid="subscription-paused-badge">
                            {item.pause.running
                              ? t('orders.subscriptions.pause.badgeRunning')
                              : t('orders.subscriptions.pause.badgeScheduled')}
                          </Badge>
                        ) : null}
                        {item.changeSign ? (
                          <Badge
                            variant={item.changeSign === 'DECLINED' ? 'warning' : 'secondary'}
                            data-testid="subscription-change-badge"
                          >
                            {item.changeSign === 'DECLINED'
                              ? t('orders.subscriptions.change.badgeDeclined')
                              : t('orders.subscriptions.change.badgePending')}
                          </Badge>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end sm:gap-1">
                    <span className="text-sm font-medium tabular-nums">
                      {t('orders.subscriptions.perDelivery', {
                        amount: money(item.perDeliveryTotalMinor, item.currency),
                      })}
                    </span>
                    {result.filter === 'active' ? (
                      item.nextDelivery ? (
                        <span className="text-xs text-muted-foreground">
                          {t('orders.subscriptions.next', { date: shortDate(item.nextDelivery) })}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {t('orders.subscriptions.noNext')}
                        </span>
                      )
                    ) : (
                      <Badge variant="muted">
                        {t(`orders.subscriptions.endReasons.${endReasonKey(item.endReason)}`)}
                      </Badge>
                    )}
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
