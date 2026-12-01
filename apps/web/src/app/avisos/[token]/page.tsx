import { BellOff, CircleCheck, Flower2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { describeDailySummaryOff } from '@floral/core';
import { BRAND } from '@floral/domain';
import { SubmitButton } from '@/components/form/submit-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { serverEnv } from '@/lib/env';
import { tenantRoutes } from '@/lib/routes';
import { turnOffDailySummaryAction } from './actions';
import { Main } from '@/components/common/main';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/**
 * Pagina del link «Ya no quiero este resumen» del riassunto del giorno della squadra (ADR-096).
 * Spegne il riassunto solo dopo un clic sul pulsante (un'anteprima automatica del link non deve
 * spegnerlo); si riaccende da «Le mie notifiche». Mostra solo il nome della fioreria, mai l'email.
 * Lingua: quella scelta da chi la apre (è una persona della squadra, come nell'app).
 */
export default async function DailySummaryOffPage({ params }: PageProps<'/avisos/[token]'>) {
  const { token } = await params;
  const info = await describeDailySummaryOff(serverEnv().BETTER_AUTH_SECRET, token);
  const t = await getTranslations('dailySummaryOff');

  let content: React.ReactNode;
  if (!info) {
    content = (
      <>
        <h1 className="font-display text-2xl font-semibold tracking-tight">{t('invalidTitle')}</h1>
        <Alert variant="warning">
          <AlertDescription>{t('invalid')}</AlertDescription>
        </Alert>
      </>
    );
  } else if (info.on) {
    content = (
      <>
        <BellOff className="size-10 text-primary" aria-hidden="true" />
        <h1 className="font-display text-2xl font-semibold tracking-tight">
          {t('question', { shop: info.shopName })}
        </h1>
        <p className="text-sm text-muted-foreground">{t('explanation')}</p>
        <form action={turnOffDailySummaryAction.bind(null, token)}>
          <SubmitButton className="w-full">{t('confirm')}</SubmitButton>
        </form>
      </>
    );
  } else {
    content = (
      <>
        <CircleCheck className="size-10 text-primary" aria-hidden="true" />
        <h1 className="font-display text-2xl font-semibold tracking-tight">{t('doneTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('done', { shop: info.shopName })}</p>
        <Link
          href={tenantRoutes(info.tenantSlug).notifications}
          className="text-sm font-medium text-primary hover:underline"
        >
          {t('openSettings')}
        </Link>
      </>
    );
  }

  return (
    <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,oklch(0.95_0.025_150),transparent_60%)]">
      <Main className="mx-auto w-full max-w-md px-4 pt-12 pb-16">
        <p className="mb-6 flex items-center gap-2 text-sm font-medium tracking-wide text-primary uppercase">
          <Flower2 className="size-4" aria-hidden="true" />
          {BRAND.productName}
        </p>
        <div className="space-y-5 rounded-2xl border bg-card p-6 shadow-sm sm:p-8">{content}</div>
      </Main>
    </div>
  );
}
