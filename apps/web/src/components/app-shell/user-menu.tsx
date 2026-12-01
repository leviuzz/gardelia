'use client';

import { Bell, Check, LogOut, ShieldCheck, ShieldUser } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useTransition } from 'react';
import { ENABLED_LOCALES, LOCALE_NAMES, type SupportedLocale } from '@floral/domain';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { changeLocaleAction } from '@/i18n/actions';
import { authClient } from '@/lib/auth-client';
import { initials } from '@/lib/format';
import { securityRoutes } from '@/lib/routes';
import { cn } from '@/lib/utils';

export function UserMenu({
  name,
  email,
  roleLabel,
  notificationsHref = null,
  platformHref = null,
  compact = false,
}: {
  name: string;
  email: string;
  roleLabel: string;
  /** ADR-096: «Le mie notifiche» della fioreria aperta (null fuori da una fioreria). */
  notificationsHref?: string | null;
  /**
   * ADR-099: «Pannello della piattaforma», solo per l'amministratore della piattaforma (null per
   * tutti gli altri). Mostrarla non dà accesso a nulla: il pannello ricontrolla chi entra.
   */
  platformHref?: string | null;
  compact?: boolean;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  // Lingua dell'interfaccia di questo browser (ADR-042): l'azione salva il cookie e ricarica.
  const changeLocale = (code: SupportedLocale) =>
    startTransition(async () => {
      const form = new FormData();
      form.set('locale', code);
      await changeLocaleAction(form);
      router.refresh();
    });

  const signOut = () =>
    startTransition(async () => {
      await authClient.signOut();
      router.replace('/login');
      router.refresh();
    });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          'flex items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
          compact ? 'p-1' : 'w-full p-2 hover:bg-sidebar-accent/60',
        )}
      >
        {/* Il nome per i lettori di schermo comincia con quello che si vede (ADR-101, WCAG 2.5.3):
            nel menu compatto le iniziali non dicono niente, quindi il nome intero. */}
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground"
          aria-hidden="true"
        >
          {initials(name)}
        </span>
        {compact ? (
          <span className="sr-only">{`${name}, ${t('nav.account')}`}</span>
        ) : (
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{name}</span>
            {/* `relative`: il testo nascosto resta dentro la riga troncata (niente scorrimento). */}
            <span className="relative block truncate text-xs text-muted-foreground">
              {roleLabel}
              <span className="sr-only">{`, ${t('nav.account')}`}</span>
            </span>
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? 'end' : 'start'} className="w-60">
        <DropdownMenuLabel>
          <span className="block truncate font-medium">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            {t('common.language')}
          </DropdownMenuLabel>
          {ENABLED_LOCALES.map((code) => (
            <DropdownMenuItem
              key={code}
              lang={code}
              disabled={pending}
              aria-current={code === locale ? 'true' : undefined}
              onSelect={() => {
                if (code !== locale) changeLocale(code);
              }}
            >
              <Check className={code === locale ? undefined : 'invisible'} aria-hidden="true" />
              {LOCALE_NAMES[code]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {notificationsHref ? (
          <DropdownMenuItem asChild>
            <Link href={notificationsHref}>
              <Bell />
              {t('nav.notifications')}
            </Link>
          </DropdownMenuItem>
        ) : null}
        {platformHref ? (
          <DropdownMenuItem asChild>
            <Link href={platformHref}>
              <ShieldUser />
              {t('platform.menu')}
            </Link>
          </DropdownMenuItem>
        ) : null}
        {/* Verifica in due passaggi e dispositivi collegati (ADR-077). */}
        <DropdownMenuItem asChild>
          <Link href={securityRoutes.home({ volver: pathname })}>
            <ShieldCheck />
            {t('security.menu')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={signOut} disabled={pending}>
          <LogOut />
          {t('auth.signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
