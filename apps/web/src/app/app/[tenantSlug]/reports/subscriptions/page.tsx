import { CalendarClock, PauseCircle, Repeat, TrendingUp } from 'lucide-react';
import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SUBSCRIPTION_FORECAST_DAYS, getSubscriptionReport, hasPermission } from '@floral/core';
import { DELIVERY_SUBSCRIPTION_END_REASONS, SUBSCRIPTION_SKIP_REASONS } from '@floral/domain';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { ReportPeriodNav, ReportsTabs } from '@/components/reports/report-period-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports.subscriptions');
  return { title: t('title') };
}

/**
 * Report → «Abbonamenti» (M7-2, ADR-095), nello stesso mese o anno dei Report: gli attivi adesso
 * (in pausa, che finiscono), i nuovi e i finiti per motivo, i cambi, le consegne del periodo per
 * esito con le vendite, e la stima dei prossimi 30 giorni al prezzo di oggi. Solo chi gestisce.
 */
export default async function SubscriptionReportPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/reports/subscriptions'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'reports:read')) return <Forbidden />;
  const query = await searchParams;
  const report = await getSubscriptionReport(ctx, { mes: query.mes, ano: query.ano });
  const t = await getTranslations('reports.subscriptions');
  const tSub = await getTranslations('orders.subscriptions');
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const fmt = (minor: number) => money(minor, report.currency);
  const number = (value: number) => format.number(value);
  const endedTotal = Object.values(report.ended).reduce((sum, count) => sum + count, 0);
  const skippedTotal = Object.values(report.deliveries.skipped).reduce(
    (sum, count) => sum + count,
    0,
  );

  return (
    <div className="space-y-6">
      <ReportsTabs current="subscriptions" period={report.period} routes={routes} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReportPeriodNav period={report.period} href={routes.reportsSubscriptions} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="subscription-kpis">
        <Kpi
          icon={<Repeat />}
          label={t('kpi.active')}
          value={number(report.now.active)}
          hint={t('kpi.paused', { count: report.now.paused })}
        />
        <Kpi
          icon={<CalendarClock />}
          label={t('kpi.endingSoon')}
          value={number(report.now.endingSoon)}
          hint={t('kpi.endingSoonHint', { days: SUBSCRIPTION_FORECAST_DAYS })}
        />
        <Kpi
          icon={<TrendingUp />}
          label={t('kpi.sales')}
          value={fmt(report.salesMinor)}
          hint={t('kpi.delivered', { count: report.deliveries.delivered })}
        />
        <Kpi
          icon={<PauseCircle />}
          label={t('kpi.forecast', { days: SUBSCRIPTION_FORECAST_DAYS })}
          value={fmt(report.forecast.valueMinor)}
          hint={t('kpi.forecastDeliveries', { count: report.forecast.deliveries })}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('period.title')}</CardTitle>
            <CardDescription>{t('period.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-2 text-sm" data-testid="subscription-period">
              <Row label={t('period.started')} value={number(report.started)} />
              <Row label={t('period.ended')} value={number(endedTotal)} />
              {DELIVERY_SUBSCRIPTION_END_REASONS.map((reason) => (
                <Row
                  key={reason}
                  label={tSub(`endReasons.${reason}`)}
                  value={number(report.ended[reason])}
                  nested
                />
              ))}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('changes.title')}</CardTitle>
            <CardDescription>{t('changes.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-2 text-sm" data-testid="subscription-changes">
              <Row label={t('changes.sent')} value={number(report.changes.sent)} />
              <Row label={t('changes.accepted')} value={number(report.changes.accepted)} />
              <Row label={t('changes.declined')} value={number(report.changes.declined)} />
              <Row label={t('changes.applied')} value={number(report.changes.applied)} />
            </dl>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t('deliveries.title')}</CardTitle>
            <CardDescription>{t('deliveries.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl
              className="grid gap-2 text-sm sm:grid-cols-2 sm:gap-x-8"
              data-testid="subscription-deliveries-report"
            >
              <Row label={t('deliveries.delivered')} value={number(report.deliveries.delivered)} />
              <Row label={t('deliveries.cancelled')} value={number(report.deliveries.cancelled)} />
              <Row label={t('deliveries.skipped')} value={number(skippedTotal)} />
              {SUBSCRIPTION_SKIP_REASONS.map((reason) => (
                <Row
                  key={reason}
                  label={t(`deliveries.skippedBy.${reason}`)}
                  value={number(report.deliveries.skipped[reason])}
                  nested
                />
              ))}
              <Row label={t('deliveries.paused')} value={number(report.deliveries.paused)} />
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">{t('deliveries.hint')}</p>
          </CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">
        {t('forecastHint', { days: SUBSCRIPTION_FORECAST_DAYS })}
      </p>
    </div>
  );
}

function Row({
  label,
  value,
  nested = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly nested?: boolean;
}) {
  return (
    <div
      className={
        nested
          ? 'flex items-baseline justify-between gap-4 pl-4 text-muted-foreground'
          : 'flex items-baseline justify-between gap-4'
      }
    >
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function Kpi({
  icon,
  label,
  value,
  hint,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}) {
  return (
    <Card>
      <CardContent className="space-y-1 pt-6">
        <p className="flex items-center gap-2 text-sm text-muted-foreground [&>svg]:size-4">
          {icon}
          {label}
        </p>
        <p className="font-display text-2xl font-semibold tabular-nums">{value}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );
}
