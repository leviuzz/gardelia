import Link from 'next/link';
import { Logo } from '@/components/brand/logo';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';
import { Main } from '@/components/common/main';
import { getMessages } from 'next-intl/server';
import { NextIntlClientProvider } from 'next-intl';
import { pickClientMessages } from '@/i18n/client-messages';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  // I testi che servono al browser in questa zona, non tutto il catalogo (R3, ADR-101).
  const messages = pickClientMessages(await getMessages(), 'auth');
  return (
    <NextIntlClientProvider messages={messages}>
      <div className="flex min-h-dvh flex-col bg-[radial-gradient(ellipse_at_top,oklch(0.95_0.025_150),transparent_60%)]">
        <header className="mx-auto flex w-full max-w-md flex-wrap items-center justify-between gap-2 px-4 pt-8 pb-4">
          <Link href="/" className="inline-flex">
            <Logo />
          </Link>
          <LanguageSwitcher />
        </header>
        <Main className="mx-auto w-full max-w-md flex-1 px-4 pb-16">{children}</Main>
      </div>
    </NextIntlClientProvider>
  );
}
