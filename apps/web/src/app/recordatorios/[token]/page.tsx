import { BellOff, CircleCheck, Flower2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { describeBuyerReminderOff } from '@floral/core';
import { BRAND } from '@floral/domain';
import { SubmitButton } from '@/components/form/submit-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { serverEnv } from '@/lib/env';
import { accountRoutes } from '@/lib/routes';
import { turnOffReminderAction } from './actions';
import { Main } from '@/components/common/main';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/**
 * Pagina del link «Ya no quiero este recordatorio» dei promemoria delle date speciali di chi compra
 * (M8-1, ADR-094). Spegne il promemoria solo dopo un clic sul pulsante (un'anteprima automatica del
 * link non deve spegnerlo); la data resta in «Mis fechas especiales». Mostra solo il tipo e il
 * giorno della data, mai l'email. Lingua: quella scelta da chi la apre (le pagine di chi compra).
 */
export default async function ReminderOffPage({ params }: PageProps<'/recordatorios/[token]'>) {
  const { token } = await params;
  const info = await describeBuyerReminderOff(serverEnv().BETTER_AUTH_SECRET, token);
  const t = await getTranslations('reminderOff');
  const tDates = await getTranslations('account.dates');
  const format = await getFormatter();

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
  } else {
    const { occasion } = info;
    const title =
      occasion.type === 'CUSTOM' && occasion.label
        ? occasion.label
        : tDates(`types.${occasion.type}`);
    const what = occasion.personName
      ? `${title} · ${tDates('of', { name: occasion.personName })}`
      : title;
    const day = format.dateTime(new Date(Date.UTC(2024, occasion.month - 1, occasion.day)), {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
    content = info.remind ? (
      <>
        <BellOff className="size-10 text-primary" aria-hidden="true" />
        <h1 className="font-display text-2xl font-semibold tracking-tight">{t('question')}</h1>
        <p className="text-sm">
          <span className="font-medium">{what}</span> · {day}
        </p>
        <p className="text-sm text-muted-foreground">{t('explanation')}</p>
        <form action={turnOffReminderAction.bind(null, token)}>
          <SubmitButton className="w-full">{t('confirm')}</SubmitButton>
        </form>
      </>
    ) : (
      <>
        <CircleCheck className="size-10 text-primary" aria-hidden="true" />
        <h1 className="font-display text-2xl font-semibold tracking-tight">{t('doneTitle')}</h1>
        <p className="text-sm">
          <span className="font-medium">{what}</span> · {day}
        </p>
        <p className="text-sm text-muted-foreground">{t('done')}</p>
        <Link
          href={accountRoutes.dates}
          className="text-sm font-medium text-primary hover:underline"
        >
          {t('openDates')}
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
