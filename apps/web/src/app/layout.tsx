import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { BRAND } from '@floral/domain';
import { NavigationProgress } from '@/components/common/navigation-progress';
import { Toaster } from '@/components/ui/toaster';
import { roboto } from './fonts';
import './globals.css';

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
  return (
    <html lang={locale} className={roboto.variable}>
      <body className="min-h-dvh">
        <NextIntlClientProvider>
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
