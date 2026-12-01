'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

export interface PlatformTab {
  readonly href: string;
  readonly label: string;
  /** Solo la corrispondenza esatta (la panoramica). */
  readonly exact?: boolean;
}

function isActive(pathname: string, tab: PlatformTab): boolean {
  if (tab.exact) return pathname === tab.href;
  return pathname === tab.href || pathname.startsWith(`${tab.href}/`);
}

/**
 * Le schede del pannello della piattaforma (ADR-099). Su un telefono stretto (320 px) scorrono in
 * orizzontale dentro la loro fascia, mai la pagina; la scheda aperta è segnata (`aria-current`).
 */
export function PlatformTabs({
  tabs,
  label,
}: {
  readonly tabs: readonly PlatformTab[];
  readonly label: string;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex w-max min-w-full gap-1 border-b">
        {tabs.map((tab) => {
          const active = isActive(pathname, tab);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  '-mb-px inline-flex items-center border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                  active
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
