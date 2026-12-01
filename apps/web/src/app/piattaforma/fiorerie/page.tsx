import { Store } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { listPlatformShops } from '@floral/core/admin';
import {
  PLATFORM_TENANT_MODES,
  PLATFORM_TENANT_STATUSES,
  parsePlatformShopQuery,
} from '@floral/domain';
import { FilterBar } from '@/components/common/list/filter-bar';
import { ListPagination } from '@/components/common/list/list-pagination';
import { ListResults } from '@/components/common/list/list-results';
import { EmptyState, PageHeader } from '@/components/page-header';
import { PlatformShopBadges } from '@/components/platform/platform-badges';
import { NativeSelect } from '@/components/ui/input';
import { getPlatformContext, platformMetadata } from '@/lib/platform';
import { platformRoutes } from '@/lib/routes';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.shops.title');
}

/**
 * Pannello della piattaforma (ADR-099): le fiorerie. Ricerca per nome o indirizzo (GET, `q`),
 * filtri per stato e modo, 25 per pagina, dalla più nuova. La scheda si apre senza prefetch:
 * aprirla va nel registro, e un link che passa sotto il dito non deve scriverci.
 */
export default async function PlatformShopsPage({
  searchParams,
}: PageProps<'/piattaforma/fiorerie'>) {
  const pctx = await getPlatformContext();
  const query = parsePlatformShopQuery(await searchParams);
  const [result, t, tAll, format] = await Promise.all([
    listPlatformShops(pctx, query),
    getTranslations('platform'),
    getTranslations(),
    getFormatter(),
  ]);
  const hasFilters = Boolean(query.q || query.status || query.mode);
  const pageHref = (page: number) =>
    platformRoutes.shops({
      q: query.q,
      stato: query.status ?? undefined,
      modo: query.mode ?? undefined,
      pagina: page > 1 ? page : undefined,
    });

  return (
    <div className="space-y-6">
      <PageHeader title={t('shops.title')} description={t('shops.subtitle')} />

      <FilterBar
        action={platformRoutes.shops()}
        search={{ defaultValue: query.q, placeholder: t('shops.searchPlaceholder') }}
        hasFilters={hasFilters}
        className="sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))_auto]"
        searchClassName="sm:col-span-2 lg:col-span-1"
        submitClassName="lg:flex-none"
      >
        <NativeSelect
          name="stato"
          defaultValue={query.status ?? ''}
          aria-label={t('shops.filterStatus')}
        >
          <option value="">{t('shops.allStatuses')}</option>
          {PLATFORM_TENANT_STATUSES.map((status) => (
            <option key={status} value={status}>
              {t(`statuses.${status}`)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          name="modo"
          defaultValue={query.mode ?? ''}
          aria-label={t('shops.filterMode')}
        >
          <option value="">{t('shops.allModes')}</option>
          {PLATFORM_TENANT_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {t(`modes.${mode}`)}
            </option>
          ))}
        </NativeSelect>
      </FilterBar>

      <ListResults
        isEmpty={result.items.length === 0}
        hasFilters={hasFilters}
        noResults={{ title: t('shops.noResults'), body: t('shops.noResultsBody') }}
        empty={<EmptyState icon={<Store />} title={t('shops.empty')} />}
        count={t('shops.count', { count: result.total })}
      >
        <ul className="grid gap-3" data-testid="platform-shops">
          {result.items.map((shop) => (
            <li key={shop.id} className="rounded-2xl border bg-card p-4 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link
                    href={platformRoutes.shop(shop.id)}
                    prefetch={false}
                    className="font-medium break-words text-foreground hover:underline"
                  >
                    {shop.name}
                  </Link>
                  <p className="font-mono text-xs break-all text-muted-foreground">{shop.slug}</p>
                </div>
                <PlatformShopBadges
                  status={shop.status}
                  mode={shop.mode}
                  deletionPending={shop.deletionPending}
                />
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{t('shops.plan')}</dt>
                  <dd className="break-words">
                    {shop.plan
                      ? `${tAll(`plans.names.${shop.plan.code}`)} · ${tAll(`plans.statuses.${shop.plan.status}`)}`
                      : t('shops.noPlan')}
                    {shop.plan?.until ? (
                      <span className="block text-xs text-muted-foreground">
                        {t('shops.until', {
                          date: format.dateTime(shop.plan.until, { dateStyle: 'medium' }),
                        })}
                      </span>
                    ) : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('shops.members')}</dt>
                  <dd className="tabular-nums">{shop.members}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('shops.store')}</dt>
                  <dd>
                    {shop.storePublished ? t('shops.storePublished') : t('shops.storeHidden')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('shops.created')}</dt>
                  <dd>{format.dateTime(shop.createdAt, { dateStyle: 'medium' })}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
        <ListPagination page={result.page} pageCount={result.pageCount} href={pageHref} />
      </ListResults>
    </div>
  );
}
