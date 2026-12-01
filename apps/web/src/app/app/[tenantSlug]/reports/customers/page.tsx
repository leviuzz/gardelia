import { Repeat, UserPlus, Users, Wallet } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getCustomerReport, hasPermission } from '@floral/core';
import { ACQUISITION_CHANNELS, COHORT_WINDOWS } from '@floral/domain';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { ReportPeriodNav, ReportsTabs } from '@/components/reports/report-period-nav';
import { ReportCsvLink, ReportKpi } from '@/components/reports/report-parts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { cn } from '@/lib/utils';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports.customers');
  return { title: t('title') };
}

const KNOWN_CHANNELS = new Set<string>(ACQUISITION_CHANNELS);

/**
 * Report → «Clienti» (BI-01 P1, ADR-103): chi ha comprato nel periodo (nuovi e che tornano), quanti
 * tornano dopo il primo acquisto (le coorti dei 12 mesi), il valore di un cliente, i migliori del
 * periodo e come hanno conosciuto la fioreria i nuovi. Solo chi gestisce.
 */
export default async function CustomersReportPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/reports/customers'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'reports:read')) return <Forbidden />;
  const query = await searchParams;
  const report = await getCustomerReport(ctx, { mes: query.mes, ano: query.ano });
  const t = await getTranslations('reports.customers');
  const tExport = await getTranslations('reports.export');
  const tChannels = await getTranslations('customers.channels');
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const fmt = (minor: number) => money(minor, report.currency);
  const number = (value: number) => format.number(value);
  const { period, customers, value } = report;
  const periodQuery =
    period.kind === 'year'
      ? { ano: period.param }
      : period.isCurrent
        ? undefined
        : { mes: period.param };
  const canSeeCustomers = hasPermission(ctx, 'customers:read');
  const dayLabel = (iso: string) =>
    format.dateTime(new Date(`${iso}T12:00:00Z`), {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  // «nov 2026»: corto, così la tabella sta quasi tutta anche sul telefono.
  const monthLabel = (month: string) => {
    const [year, monthNumber] = month.split('-').map(Number);
    return format.dateTime(new Date(Date.UTC(year!, monthNumber! - 1, 15)), {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  };
  const channelLabel = (channel: string) =>
    channel === 'gardelia'
      ? t('channels.gardelia')
      : KNOWN_CHANNELS.has(channel)
        ? tChannels(channel as (typeof ACQUISITION_CHANNELS)[number])
        : t('channels.unknown');

  return (
    <div className="space-y-6">
      <ReportsTabs current="customers" period={period} routes={routes} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReportPeriodNav period={period} href={routes.reportsCustomers} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="customers-kpis">
        <ReportKpi
          icon={<Users />}
          label={t('kpi.customers')}
          value={number(customers.customers)}
          hint={t('kpi.split', {
            new: customers.newCustomers,
            returning: customers.returningCustomers,
          })}
        />
        <ReportKpi
          icon={<UserPlus />}
          label={t('kpi.new')}
          value={number(customers.newCustomers)}
          hint={t('kpi.bought', { amount: fmt(customers.newSalesMinor) })}
        />
        <ReportKpi
          icon={<Repeat />}
          label={t('kpi.returning')}
          value={number(customers.returningCustomers)}
          hint={t('kpi.bought', { amount: fmt(customers.returningSalesMinor) })}
        />
        <ReportKpi
          icon={<Wallet />}
          label={t('kpi.average')}
          value={
            customers.averagePerCustomerMinor === null
              ? '—'
              : fmt(customers.averagePerCustomerMinor)
          }
          hint={t('kpi.averageHint')}
        />
      </div>

      {customers.customers === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="customers-empty">
          {t('empty')}
        </p>
      ) : null}

      <Card data-testid="customers-cohorts">
        <CardHeader>
          <CardTitle>{t('cohorts.title')}</CardTitle>
          <CardDescription>{t('cohorts.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {/* La tabella scorre dentro la scheda sul telefono (la pagina non si allarga); la zona
              che scorre si raggiunge anche da tastiera. `relative`: il testo nascosto «finora»
              (sr-only, assoluto) resta dentro la zona che scorre e non allarga la pagina. */}
          <div
            role="region"
            aria-label={t('cohorts.caption')}
            tabIndex={0}
            className="relative overflow-x-auto rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <table className="w-full min-w-[20rem] text-sm">
              <caption className="sr-only">{t('cohorts.caption')}</caption>
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-2 pr-3 font-medium">
                    {t('cohorts.month')}
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    {t('cohorts.customers')}
                  </th>
                  {COHORT_WINDOWS.map((days) => (
                    <th key={days} scope="col" className="py-2 pr-3 text-right font-medium">
                      {t('cohorts.days', { days })}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.cohorts.map((cohort) => (
                  <tr key={cohort.month} className="border-b last:border-0">
                    <th scope="row" className="py-2 pr-3 text-left font-normal capitalize">
                      {monthLabel(cohort.month)}
                    </th>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {number(cohort.customers)}
                    </td>
                    {cohort.windows.map((window) => (
                      <td
                        key={window.days}
                        className={cn(
                          'py-2 pr-3 text-right tabular-nums',
                          !window.complete && 'text-muted-foreground',
                        )}
                      >
                        {window.percent === null ? (
                          '—'
                        ) : (
                          <>
                            {window.percent}%
                            {window.complete ? null : (
                              <span className="sr-only"> ({t('cohorts.soFar')})</span>
                            )}
                          </>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">{t('cohorts.soFarLegend')}</p>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card data-testid="customers-top">
          <CardHeader>
            <CardTitle>{t('top.title')}</CardTitle>
            <CardDescription>{t('top.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {report.top.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('empty')}</p>
            ) : (
              <ol className="divide-y text-sm">
                {report.top.map((customer) => (
                  <li key={customer.customerId} className="space-y-0.5 py-2.5">
                    <p className="font-medium break-words">
                      {canSeeCustomers ? (
                        <Link
                          href={routes.customers.detail(customer.customerId)}
                          className="underline-offset-4 hover:underline"
                        >
                          {customer.name}
                        </Link>
                      ) : (
                        customer.name
                      )}
                    </p>
                    <p className="text-muted-foreground tabular-nums">
                      {t('top.orders', { count: customer.orders })} ·{' '}
                      {t('top.period', { amount: fmt(customer.salesMinor) })} ·{' '}
                      {t('top.lifetime', { amount: fmt(customer.lifetimeMinor) })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t('top.since', { date: dayLabel(customer.firstDate) })}
                    </p>
                  </li>
                ))}
              </ol>
            )}
            <ReportCsvLink
              href={routes.reportsExport('customers', periodQuery)}
              label={tExport('customers')}
              testId="customers-csv"
            />
          </CardContent>
        </Card>

        <div className="grid gap-6">
          <Card>
            <CardHeader>
              <CardTitle>{t('value.title')}</CardTitle>
              <CardDescription>{t('value.subtitle')}</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid gap-2 text-sm" data-testid="customers-value">
                <div className="flex items-baseline justify-between gap-4">
                  <dt>{t('value.average')}</dt>
                  <dd className="tabular-nums">
                    {value.averageValueMinor === null ? '—' : fmt(value.averageValueMinor)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt>{t('value.orders')}</dt>
                  <dd className="tabular-nums">
                    {value.averageOrders === null
                      ? '—'
                      : format.number(value.averageOrders, { maximumFractionDigits: 1 })}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt>{t('value.customers')}</dt>
                  <dd className="tabular-nums">{number(value.customers)}</dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('channels.title')}</CardTitle>
              <CardDescription>{t('channels.subtitle')}</CardDescription>
            </CardHeader>
            <CardContent>
              {report.channels.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('channels.empty')}</p>
              ) : (
                <dl className="grid gap-2 text-sm" data-testid="customers-channels">
                  {report.channels.map((row) => (
                    <div key={row.channel} className="flex items-baseline justify-between gap-4">
                      <dt>{channelLabel(row.channel)}</dt>
                      <dd className="tabular-nums">{number(row.customers)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t('note')} {tExport('hint')}
      </p>
    </div>
  );
}
