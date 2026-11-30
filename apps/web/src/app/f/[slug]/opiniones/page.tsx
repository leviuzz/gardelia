import { ArrowLeft, ChevronLeft, ChevronRight, MessageSquareQuote } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { getPublicStoreReviews } from '@floral/core';
import { BRAND } from '@floral/domain';
import { StoreShell } from '@/components/public/store-shell';
import { PublicReviewList, StoreRating } from '@/components/public/store-reviews';
import { Button } from '@/components/ui/button';
import { serverEnv } from '@/lib/env';
import { publicPageIndexing } from '@/lib/indexing';
import { storeShellProps } from '@/lib/public-store';
import { accountRoutes, publicStoreLinks, publicStoreRoutes, withQuery } from '@/lib/routes';
import { getSession } from '@/lib/session';

/** Una lettura per richiesta, condivisa fra i metadati e la pagina. */
const loadReviews = cache((slug: string, pagina: string | undefined) =>
  getPublicStoreReviews(slug, { pagina }),
);

function pageParam(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export async function generateMetadata({
  params,
  searchParams,
}: PageProps<'/f/[slug]/opiniones'>): Promise<Metadata> {
  const { slug } = await params;
  const view = await loadReviews(slug, pageParam((await searchParams).pagina));
  if (!view) return { title: BRAND.productName };
  const t = await getTranslations({ locale: view.store.locale, namespace: 'publicStore.reviews' });
  const env = serverEnv();
  return {
    title: t('pageTitle', { shop: view.store.name }),
    // Google (M1-2): la prima pagina, e solo con le opinioni da mostrare.
    ...publicPageIndexing({
      enabled: env.PUBLIC_INDEXING === 'on',
      appUrl: env.APP_URL,
      canonicalPath: publicStoreRoutes(view.store.slug).reviews(),
      indexable: view.page === 1 && view.total > 0,
    }),
  };
}

/**
 * `/f/<slug>/opiniones` (M8-2, ADR-094): le opinioni con un commento della fioreria, dalla più
 * recente, a pagine da 20, con la risposta della fioreria. Prima della terza opinione visibile la
 * pagina dice che non ce ne sono ancora. Nella lingua del mercato della fioreria.
 */
export default async function PublicStoreReviewsPage({
  params,
  searchParams,
}: PageProps<'/f/[slug]/opiniones'>) {
  const { slug } = await params;
  const view = await loadReviews(slug, pageParam((await searchParams).pagina));
  if (!view) notFound();
  const { store } = view;
  const locale = store.locale;
  const links = publicStoreLinks(store.slug);
  const routes = publicStoreRoutes(store.slug);
  const t = await getTranslations({ locale, namespace: 'publicStore' });
  const shell = await storeShellProps(store, t('whatsappHello'), links);
  const session = await getSession();
  const here = routes.reviews();
  const account = session
    ? { href: accountRoutes.home, label: t('accountOrders') }
    : { href: withQuery('/login', { next: here }), label: t('accountSignIn') };
  const pageHref = (page: number) =>
    routes.reviews(page > 1 ? { pagina: String(page) } : undefined);

  return (
    <StoreShell {...shell} account={account}>
      <Link
        href={links.home}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t('reviews.back', { shop: store.name })}
      </Link>
      <section className="mt-4 space-y-2">
        <h1 className="font-display text-3xl font-semibold tracking-tight break-words">
          {t('reviews.pageTitle', { shop: store.name })}
        </h1>
        {store.reviews ? <StoreRating summary={store.reviews} locale={locale} /> : null}
        <p className="text-sm text-muted-foreground">{t('reviews.pageSubtitle')}</p>
      </section>

      <div className="mt-6">
        {view.items.length === 0 ? (
          <div
            className="flex flex-col items-center gap-3 rounded-2xl border border-dashed bg-card/60 px-6 py-14 text-center"
            data-testid="store-reviews-empty"
          >
            <MessageSquareQuote className="size-8 text-muted-foreground" aria-hidden="true" />
            <p className="font-medium">{t('reviews.empty')}</p>
          </div>
        ) : (
          <PublicReviewList
            reviews={view.items}
            shopName={store.name}
            locale={locale}
            timeZone={store.timezone}
            testId="store-reviews-page"
          />
        )}
        {view.pageCount > 1 ? (
          <nav
            aria-label={t('pagination')}
            className="mt-6 flex items-center justify-between gap-2"
          >
            {view.page > 1 ? (
              <Button asChild variant="outline" size="sm">
                <Link href={pageHref(view.page - 1)} rel="prev">
                  <ChevronLeft />
                  {t('previous')}
                </Link>
              </Button>
            ) : (
              <span />
            )}
            <span className="text-sm text-muted-foreground tabular-nums">
              {t('pageOf', { page: view.page, pages: view.pageCount })}
            </span>
            {view.page < view.pageCount ? (
              <Button asChild variant="outline" size="sm">
                <Link href={pageHref(view.page + 1)} rel="next">
                  {t('next')}
                  <ChevronRight />
                </Link>
              </Button>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </div>
    </StoreShell>
  );
}
