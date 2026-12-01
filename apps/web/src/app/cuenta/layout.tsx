import Link from 'next/link';
import { Logo } from '@/components/brand/logo';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { LegalLinks } from '@/components/legal/legal-links';
import { Main } from '@/components/common/main';
import { getMessages } from 'next-intl/server';
import { NextIntlClientProvider } from 'next-intl';
import { pickClientMessages } from '@/i18n/client-messages';

/** Cornice del conto cliente (blocco C1): come l'onboarding, senza il menu della fioreria. */
export default async function AccountLayout({ children }: LayoutProps<'/cuenta'>) {
  // I testi che servono al browser in questa zona, non tutto il catalogo (R3, ADR-101).
  const messages = pickClientMessages(await getMessages(), 'account');
  return (
    <NextIntlClientProvider messages={messages}>
      <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,oklch(0.95_0.025_150),transparent_60%)]">
        <header className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-2 px-4 pt-8 pb-2">
          <Link href="/" className="inline-flex">
            <Logo />
          </Link>
          <LanguageSwitcher />
        </header>
        <Main className="mx-auto max-w-2xl px-4 pt-6 pb-10">{children}</Main>
        <footer className="pb-8">
          <LegalLinks audience="buyer" />
        </footer>
      </div>
    </NextIntlClientProvider>
  );
}
