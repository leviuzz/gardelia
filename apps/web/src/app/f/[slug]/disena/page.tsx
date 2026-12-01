import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { getStoreDesigner } from '@floral/core';
import { DesignerBuilder } from '@/components/public/designer-builder';
import { StoreShell } from '@/components/public/store-shell';
import { loadPublicStore, readDesignCookie, storeShellProps } from '@/lib/public-store';
import { accountRoutes, publicStoreRoutes, withQuery } from '@/lib/routes';
import { getSession } from '@/lib/session';
import { pickClientMessages } from '@/i18n/client-messages';

// Dipende dal cookie del disegno: fuori da Google, come il modulo d'ordine.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * «Diseña tu ramo» (marketplace M9-1, ADR-092): chi compra compone il suo ramo con gli articoli
 * che la fioreria offre, vede il prezzo e poi «Ver mi ramo». Senza «Disegna il tuo ramo» acceso (o
 * senza un fiore offerto) si torna alla vetrina. Testi nella lingua del mercato della fioreria.
 */
export default async function StoreDesignerPage({ params }: PageProps<'/f/[slug]/disena'>) {
  const { slug } = await params;
  const store = await loadPublicStore(slug);
  if (!store) notFound();
  const routes = publicStoreRoutes(store.slug);
  const designer = await getStoreDesigner(slug);
  if (!designer) redirect(routes.home);
  const locale = store.locale;
  const t = await getTranslations({ locale, namespace: 'storeDesigner' });
  const tStore = await getTranslations({ locale, namespace: 'publicStore' });
  const tCatalog = await getTranslations({ locale, namespace: 'catalog' });
  const shell = await storeShellProps(store, tStore('whatsappHello'));
  const session = await getSession();
  const account = session
    ? { href: accountRoutes.home, label: tStore('accountOrders') }
    : { href: withQuery('/login', { next: routes.designer }), label: tStore('accountSignIn') };
  const messages = await getMessages({ locale });

  return (
    <StoreShell {...shell} account={account}>
      <Link
        href={routes.home}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {tStore('backToStore')}
      </Link>
      <div className="mt-4 max-w-2xl">
        <h1 className="font-display text-3xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-2 text-muted-foreground">{t('intro', { shop: store.name })}</p>
      </div>
      <NextIntlClientProvider locale={locale} messages={pickClientMessages(messages, 'storefront')}>
        <DesignerBuilder
          slug={store.slug}
          locale={locale}
          currency={designer.currency}
          laborFeeMinor={designer.laborFeeMinor}
          items={designer.items.map((item) => ({
            id: item.id,
            name: item.name,
            variety: item.variety,
            step: item.step,
            saleUnit: item.saleUnit,
            priceMinor: item.priceMinor,
            availability: item.availability,
            colors: item.colors.map((color) => ({ color, label: tCatalog(`colors.${color}`) })),
            photoSrc: item.photoId
              ? routes.designerPhoto(item.id, item.photoId, { thumb: true })
              : null,
          }))}
          initialDesign={await readDesignCookie()}
          reviewHref={routes.designerReview}
        />
      </NextIntlClientProvider>
    </StoreShell>
  );
}
