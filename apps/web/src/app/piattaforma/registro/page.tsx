import { ScrollText } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listPlatformLog } from '@floral/core/admin';
import { PLATFORM_LOG_KINDS, parsePlatformLogQuery } from '@floral/domain';
import { ListPagination } from '@/components/common/list/list-pagination';
import { EmptyState, PageHeader } from '@/components/page-header';
import { getPlatformContext, platformMetadata } from '@/lib/platform';
import { platformRoutes } from '@/lib/routes';
import { cn } from '@/lib/utils';
import { PlatformLogRows } from '../log-rows';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.log.title');
}

/**
 * Pannello della piattaforma (ADR-099): il registro. Gli eventi di sicurezza e le operazioni della
 * piattaforma, dal pannello o da GitHub, dal più nuovo; filtri Tutto, Sicurezza, Modifiche e
 * pagine da 25. Per ogni riga quando, cosa, chi, da dove e quale fioreria.
 */
export default async function PlatformLogPage({
  searchParams,
}: PageProps<'/piattaforma/registro'>) {
  const pctx = await getPlatformContext();
  const query = parsePlatformLogQuery(await searchParams);
  const [result, t] = await Promise.all([
    listPlatformLog(pctx, query),
    getTranslations('platform.log'),
  ]);
  const kindHref = (kind: (typeof PLATFORM_LOG_KINDS)[number]) =>
    platformRoutes.log({ tipo: kind === 'all' ? undefined : kind });
  const pageHref = (page: number) =>
    platformRoutes.log({
      tipo: query.kind === 'all' ? undefined : query.kind,
      pagina: page > 1 ? page : undefined,
    });

  return (
    <div className="space-y-6">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <nav aria-label={t('kindsLabel')} className="flex flex-wrap gap-2">
        {PLATFORM_LOG_KINDS.map((kind) => {
          const active = kind === query.kind;
          return (
            <Link
              key={kind}
              href={kindHref(kind)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'rounded-full border px-3 py-1.5 text-sm font-medium transition-colors',
                active
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'bg-card text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`kinds.${kind}`)}
            </Link>
          );
        })}
      </nav>
      {result.items.length === 0 ? (
        <EmptyState icon={<ScrollText />} title={t('empty')} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {t('count', { count: result.total })}
          </p>
          <PlatformLogRows rows={result.items} testId="platform-log" />
          <ListPagination page={result.page} pageCount={result.pageCount} href={pageHref} />
        </>
      )}
    </div>
  );
}
