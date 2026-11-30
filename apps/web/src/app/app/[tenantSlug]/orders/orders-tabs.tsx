import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { TenantRoutes } from '@/lib/routes';
import { cn } from '@/lib/utils';

/**
 * Le viste dei Pedidos (ADR-057, ADR-058): elenco, giorno ("Hoy salen"), ruta, mese, (M8-2) le
 * opinioni dei clienti e (M7-1) gli abbonamenti «Fiori ogni settimana». A 320 px le schede vanno a
 * capo.
 */
export async function OrdersTabs({
  routes,
  current,
}: {
  readonly routes: TenantRoutes;
  readonly current: 'list' | 'day' | 'route' | 'calendar' | 'reviews' | 'subscriptions';
}) {
  const t = await getTranslations('orders.tabs');
  const tabs = [
    { key: 'list', href: routes.orders.list() },
    { key: 'day', href: routes.orders.day() },
    { key: 'route', href: routes.orders.route() },
    { key: 'calendar', href: routes.orders.calendar() },
    { key: 'reviews', href: routes.orders.reviews() },
    { key: 'subscriptions', href: routes.orders.subscriptions() },
  ] as const;
  return (
    <nav
      aria-label={t('label')}
      className="flex flex-wrap gap-1 rounded-xl bg-muted p-1 sm:w-fit print:hidden"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={current === tab.key ? 'page' : undefined}
          className={cn(
            'grow rounded-lg px-3 py-1.5 text-center text-sm font-medium whitespace-nowrap transition-colors sm:grow-0 sm:px-4',
            current === tab.key
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {t(tab.key)}
        </Link>
      ))}
    </nav>
  );
}
