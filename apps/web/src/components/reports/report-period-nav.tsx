import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReportPeriod } from '@floral/domain';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type PeriodQuery = { readonly mes?: string; readonly ano?: string };

/** Il nome del mese («noviembre de 2026», «nov.») dal parametro «AAAA-MM». */
export async function reportMonthName(param: string, style: 'long' | 'short'): Promise<string> {
  const format = await getFormatter();
  const [year, month] = param.split('-').map(Number);
  return format.dateTime(new Date(Date.UTC(year!, month! - 1, 15)), {
    month: style,
    ...(style === 'long' ? { year: 'numeric' } : {}),
    timeZone: 'UTC',
  });
}

/**
 * Il periodo dei Report (ADR-080): mese o anno prima e dopo (mai il futuro), e «Mese» / «Anno».
 * Lo stesso nelle schede «Vendite» e «Negozio online» (M8-2): `href` dice dove portano i link.
 */
export async function ReportPeriodNav({
  period,
  href,
}: {
  readonly period: ReportPeriod;
  readonly href: (query?: PeriodQuery) => string;
}) {
  const t = await getTranslations('reports');
  const periodLabel =
    period.kind === 'year' ? period.param : await reportMonthName(period.param, 'long');
  const previousLabel =
    period.kind === 'year'
      ? period.previousParam
      : await reportMonthName(period.previousParam, 'long');
  const linkTo = (param: string) =>
    period.kind === 'year' ? href({ ano: param }) : href({ mes: param });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <nav className="flex items-center gap-1" aria-label={t('periodNav')}>
        <Button
          asChild
          variant="ghost"
          size="icon"
          aria-label={t('previous', { period: previousLabel })}
        >
          <Link href={linkTo(period.previousParam)}>
            <ChevronLeft />
          </Link>
        </Button>
        <h2 className="min-w-40 text-center font-display text-lg font-semibold first-letter:uppercase">
          {periodLabel}
        </h2>
        {period.nextParam ? (
          <Button asChild variant="ghost" size="icon" aria-label={t('next')}>
            <Link href={linkTo(period.nextParam)}>
              <ChevronRight />
            </Link>
          </Button>
        ) : (
          <span className="size-10" aria-hidden="true" />
        )}
      </nav>
      <div className="flex rounded-xl border p-1 text-sm" role="group" aria-label={t('viewBy')}>
        <Link
          href={href()}
          aria-current={period.kind === 'month' ? 'page' : undefined}
          className={cn(
            'rounded-lg px-3 py-1.5',
            period.kind === 'month' ? 'bg-secondary font-medium' : 'text-muted-foreground',
          )}
        >
          {t('month')}
        </Link>
        <Link
          href={href({ ano: period.from.year.toString() })}
          aria-current={period.kind === 'year' ? 'page' : undefined}
          className={cn(
            'rounded-lg px-3 py-1.5',
            period.kind === 'year' ? 'bg-secondary font-medium' : 'text-muted-foreground',
          )}
        >
          {t('year')}
        </Link>
      </div>
    </div>
  );
}

/**
 * Le schede dei Report (M8-2, M7-2, ADR-103): Vendite, Margini, Preventivi, Clienti, Negozio online
 * e Abbonamenti, sullo stesso periodo (il mese o l'anno scelto resta passando da una all'altra). A
 * 320 px vanno a capo, come le schede di Ordini.
 */
export async function ReportsTabs({
  current,
  period,
  routes,
}: {
  readonly current: 'sales' | 'margins' | 'quotes' | 'customers' | 'online' | 'subscriptions';
  readonly period: ReportPeriod;
  readonly routes: {
    readonly reports: (query?: PeriodQuery) => string;
    readonly reportsMargins: (query?: PeriodQuery) => string;
    readonly reportsQuotes: (query?: PeriodQuery) => string;
    readonly reportsCustomers: (query?: PeriodQuery) => string;
    readonly reportsOnline: (query?: PeriodQuery) => string;
    readonly reportsSubscriptions: (query?: PeriodQuery) => string;
  };
}) {
  const t = await getTranslations('reports.tabs');
  // Il periodo di oggi (mese) non va nell'indirizzo, come nella navigazione.
  const query: PeriodQuery | undefined =
    period.kind === 'year'
      ? { ano: period.param }
      : period.isCurrent
        ? undefined
        : { mes: period.param };
  const tabs = [
    { key: 'sales', href: routes.reports(query) },
    { key: 'margins', href: routes.reportsMargins(query) },
    { key: 'quotes', href: routes.reportsQuotes(query) },
    { key: 'customers', href: routes.reportsCustomers(query) },
    { key: 'online', href: routes.reportsOnline(query) },
    { key: 'subscriptions', href: routes.reportsSubscriptions(query) },
  ] as const;
  return (
    <nav
      aria-label={t('label')}
      className="flex flex-wrap gap-1 rounded-xl bg-muted p-1 sm:w-fit sm:flex-nowrap"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={current === tab.key ? 'page' : undefined}
          data-testid={`reports-tab-${tab.key}`}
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
