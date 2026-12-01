import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { BRAND } from '@floral/domain';
import { MAIN_CONTENT_ID } from '@/components/common/main';
import { NavigationProgress } from '@/components/common/navigation-progress';
import { Toaster } from '@/components/ui/toaster';
import { roboto } from './fonts';
import './globals.css';
import { pickClientMessages } from '@/i18n/client-messages';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('meta');
  return {
    title: { default: BRAND.productName, template: `%s · ${BRAND.productName}` },
    description: t('description'),
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f5ef',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Leggere gli header rende il rendering dinamico: necessario per il nonce del CSP (proxy.ts).
  await headers();
  const locale = await getLocale();
  const t = await getTranslations('common');
  // Le pagine senza un'area loro (home, ricerca, link pubblici, vetrina fuori dai suoi testi):
  // solo i testi che usano i loro componenti del browser (R3, ADR-101).
  const messages = pickClientMessages(await getMessages(), 'root');
  return (
    <html lang={locale} className={roboto.variable}>
      <body className="min-h-dvh">
        {/* Il primo tasto Tab porta qui: chi usa la tastiera salta menu e intestazione (ADR-101). */}
        <a
          href={`#${MAIN_CONTENT_ID}`}
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[110] focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus:ring-2 focus:ring-ring focus:outline-none"
        >
          {t('skipToContent')}
        </a>
        <NextIntlClientProvider messages={messages}>
          {/* Il confine contiene solo la barra (legge l'indirizzo), mai la pagina: un notFound()
              della pagina risponde sempre 404 (ADR-101). */}
          <Suspense fallback={null}>
            <NavigationProgress />
          </Suspense>
          {children}
          <Toaster />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
