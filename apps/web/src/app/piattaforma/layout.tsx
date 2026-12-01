import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { getMessages, getTranslations } from 'next-intl/server';
import { Logo } from '@/components/brand/logo';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { PlatformTabs } from '@/components/platform/platform-tabs';
import { getPlatformAccess } from '@/lib/platform';
import { appRoutes, platformRoutes } from '@/lib/routes';
import { Main } from '@/components/common/main';
import { NextIntlClientProvider } from 'next-intl';
import { pickClientMessages } from '@/i18n/client-messages';

/**
 * Cornice del pannello della piattaforma (ADR-099), come quella di «Seguridad» ma larga. NON
 * protegge: ogni pagina e ogni server action chiama `getPlatformContext()` (la panoramica
 * `getPlatformAccess()`), perché il layout non si rifà a ogni cambio di pagina e non copre le
 * azioni. Qui l'accesso (uno per richiesta) decide solo se mostrare le schede: all'amministratore
 * con la verifica in due passaggi attiva.
 */
export default async function PlatformLayout({ children }: LayoutProps<'/piattaforma'>) {
  const [access, t] = await Promise.all([getPlatformAccess(), getTranslations('platform')]);
  const tabs = [
    { href: platformRoutes.home, label: t('tabs.overview'), exact: true },
    { href: platformRoutes.shops(), label: t('tabs.shops') },
    { href: platformRoutes.people, label: t('tabs.people') },
    { href: platformRoutes.reviews, label: t('tabs.reviews') },
    { href: platformRoutes.log(), label: t('tabs.log') },
  ];
  // I testi che servono al browser in questa zona, non tutto il catalogo (R3, ADR-101).
  const messages = pickClientMessages(await getMessages(), 'platform');
  return (
    <NextIntlClientProvider messages={messages}>
      <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,oklch(0.95_0.025_150),transparent_60%)]">
        <header className="mx-auto max-w-5xl space-y-4 px-4 pt-6 pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link href={appRoutes.home} className="inline-flex">
              <Logo />
            </Link>
            <LanguageSwitcher />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="text-sm font-semibold tracking-wide text-primary uppercase">
              {t('title')}
            </p>
            <Link
              href={appRoutes.home}
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              {t('backToApp')}
            </Link>
          </div>
          {access.kind === 'admin' ? <PlatformTabs tabs={tabs} label={t('tabs.label')} /> : null}
        </header>
        <Main className="mx-auto max-w-5xl px-4 pt-6 pb-16">{children}</Main>
      </div>
    </NextIntlClientProvider>
  );
}
