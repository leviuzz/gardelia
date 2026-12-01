'use client';

import { Check, ChevronsUpDown, Plus, Store } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { tenantRoutes } from '@/lib/routes';

export interface ShopOption {
  readonly slug: string;
  readonly displayName: string;
}

export function TenantSwitcher({
  current,
  shops,
}: {
  current: ShopOption;
  shops: readonly ShopOption[];
}) {
  const t = useTranslations('nav');
  const tOnboarding = useTranslations('onboarding');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-left shadow-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground">
          <Store className="size-4" aria-hidden="true" />
        </span>
        {/* Il nome per i lettori di schermo comincia con quello che si vede (ADR-101, WCAG 2.5.3).
            `relative`: il testo nascosto (assoluto) resta dentro il nome troncato e non allarga
            la pagina con un nome lungo. */}
        <span className="relative min-w-0 flex-1 truncate text-sm font-semibold">
          {current.displayName}
          <span className="sr-only">{`, ${t('switchShop')}`}</span>
        </span>
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {t('yourShops')}
        </DropdownMenuLabel>
        {shops.map((shop) => (
          <DropdownMenuItem key={shop.slug} asChild>
            <Link href={tenantRoutes(shop.slug).home}>
              <Store />
              <span className="flex-1 truncate">{shop.displayName}</span>
              {shop.slug === current.slug ? <Check className="text-primary" /> : null}
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/onboarding">
            <Plus />
            {tOnboarding('createAnother')}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
