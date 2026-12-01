import { ArrowLeft, Info, LogIn, TriangleExclamationPoint } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { getStoreDesignReview } from '@floral/core';
import { DesignReviewActions } from '@/components/public/design-review-actions';
import { StoreShell } from '@/components/public/store-shell';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { money } from '@/lib/format';
import { loadPublicStore, readDesignCookie, storeShellProps } from '@/lib/public-store';
import { accountRoutes, publicStoreRoutes, withQuery } from '@/lib/routes';
import { getSession } from '@/lib/session';
import { designVersion } from '@/lib/storefront-design';
import { pickClientMessages } from '@/i18n/client-messages';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * «Ver mi ramo» (M9-1, ADR-092): il disegno del cookie rifatto dal server con i prezzi di adesso,
 * il boceto (per chi ha il conto), la ricetta, l'armado e il totale per ramo; poi «Agregar al
 * pedido». Senza boceto possibile (più di 24 steli, un fiore senza foto senza sfondo) lo dice: la
 * fioreria lo arma con la ricetta.
 */
export default async function DesignReviewPage({ params }: PageProps<'/f/[slug]/disena/ramo'>) {
  const { slug } = await params;
  const store = await loadPublicStore(slug);
  if (!store) notFound();
  const routes = publicStoreRoutes(store.slug);
  const review = await getStoreDesignReview(slug, await readDesignCookie());
  if (!review) redirect(routes.home);
  const locale = store.locale;
  const t = await getTranslations({ locale, namespace: 'storeDesigner' });
  const tStore = await getTranslations({ locale, namespace: 'publicStore' });
  const tCatalog = await getTranslations({ locale, namespace: 'catalog' });
  const shell = await storeShellProps(store, tStore('whatsappHello'));
  const session = await getSession();
  const here = routes.designerReview;
  const account = session
    ? { href: accountRoutes.home, label: tStore('accountOrders') }
    : { href: withQuery('/login', { next: here }), label: tStore('accountSignIn') };
  const fmt = (minor: number) => money(minor, review.currency, locale);
  const messages = await getMessages({ locale });
  const canOrder = review.problem === null && review.pricing !== null && store.ordersEnabled;

  return (
    <StoreShell {...shell} account={account}>
      <Link
        href={routes.designer}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t('keepEditing')}
      </Link>
      <div className="mt-4 max-w-2xl">
        <h1 className="font-display text-3xl font-semibold tracking-tight">{t('reviewTitle')}</h1>
      </div>

      {review.components.length === 0 ? (
        <div className="mt-6 max-w-2xl space-y-4" data-testid="design-review-empty">
          <p className="text-muted-foreground">{t('reviewEmpty')}</p>
          <Button asChild>
            <Link href={routes.designer}>{t('startDesign')}</Link>
          </Button>
        </div>
      ) : (
        <div className="mt-6 grid max-w-4xl gap-6 lg:grid-cols-2" data-testid="design-review">
          <div className="space-y-3">
            {review.dropped > 0 ? (
              <Alert variant="info">
                <Info aria-hidden="true" />
                <AlertDescription>{t('dropped', { count: review.dropped })}</AlertDescription>
              </Alert>
            ) : null}
            {review.sketchPossible && session ? (
              <figure className="space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- boceto disegnato dall'app. */}
                <img
                  src={routes.designerSketch(designVersion(review))}
                  alt={t('sketchAlt')}
                  className="aspect-square w-full rounded-2xl border bg-white object-contain"
                  data-testid="design-sketch"
                />
                <figcaption className="text-xs text-muted-foreground">{t('sketchNote')}</figcaption>
              </figure>
            ) : review.sketchPossible ? (
              <div className="space-y-3 rounded-2xl border bg-muted/40 p-4 text-sm">
                <p>{t('sketchSignIn')}</p>
                <Button asChild variant="outline">
                  <Link href={withQuery('/login', { next: here })}>
                    <LogIn aria-hidden="true" />
                    {tStore('accountSignIn')}
                  </Link>
                </Button>
              </div>
            ) : (
              <p
                className="rounded-2xl border bg-muted/40 p-4 text-sm text-muted-foreground"
                data-testid="design-no-sketch"
              >
                {t('sketchUnavailable')}
              </p>
            )}
          </div>

          <div className="space-y-5">
            <section aria-labelledby="design-recipe" className="rounded-2xl border bg-card p-4">
              <h2 id="design-recipe" className="font-display text-xl font-semibold">
                {t('recipeTitle')}
              </h2>
              <ul className="mt-3 divide-y text-sm" data-testid="design-recipe">
                {review.components.map((component) => (
                  <li key={component.itemId} className="flex justify-between gap-4 py-2">
                    <span>
                      <span className="tabular-nums">{component.quantity} ×</span> {component.name}
                      {component.color ? (
                        <span className="text-muted-foreground">
                          {' '}
                          ({tCatalog(`colors.${component.color}`).toLocaleLowerCase(locale)})
                        </span>
                      ) : null}
                    </span>
                    <span className="tabular-nums">{fmt(component.lineTotalMinor)}</span>
                  </li>
                ))}
                {review.pricing && review.pricing.laborMinor > 0 ? (
                  <li className="flex justify-between gap-4 py-2 text-muted-foreground">
                    <span>{t('labor')}</span>
                    <span className="tabular-nums">{fmt(review.pricing.laborMinor)}</span>
                  </li>
                ) : null}
              </ul>
              {review.pricing ? (
                <p className="mt-2 flex justify-between gap-4 border-t pt-3 font-semibold">
                  <span>{t('totalPerBouquet')}</span>
                  <span className="tabular-nums" data-testid="design-total">
                    {fmt(review.pricing.totalMinor)}
                  </span>
                </p>
              ) : null}
            </section>

            {review.problem ? (
              <Alert variant="warning" data-testid="design-problem">
                <TriangleExclamationPoint aria-hidden="true" />
                <AlertDescription>{t(`problems.${review.problem}`)}</AlertDescription>
              </Alert>
            ) : null}
            {review.bouquets > 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('inOrder', { count: review.bouquets })}
              </p>
            ) : null}
            <NextIntlClientProvider
              locale={locale}
              messages={pickClientMessages(messages, 'storefront')}
            >
              <DesignReviewActions
                slug={store.slug}
                lines={review.lines}
                bouquets={review.bouquets}
                canOrder={canOrder}
                checkoutHref={routes.checkout()}
                editHref={routes.designer}
              />
            </NextIntlClientProvider>
          </div>
        </div>
      )}
    </StoreShell>
  );
}
