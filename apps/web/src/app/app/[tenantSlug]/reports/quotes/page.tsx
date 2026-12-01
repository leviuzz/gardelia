import { CheckCircle2, FileText, Send, ShoppingBag } from 'lucide-react';
import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getQuoteReport, hasPermission } from '@floral/core';
import {
  QUOTE_FAST_DECISION_DAYS,
  QUOTE_ORIGINS,
  QUOTE_OUTCOMES,
  SERVICE_REQUEST_OUTCOMES,
} from '@floral/domain';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { ReportPeriodNav, ReportsTabs } from '@/components/reports/report-period-nav';
import { ReportCsvLink, ReportKpi } from '@/components/reports/report-parts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports.quotes');
  return { title: t('title') };
}

/**
 * Report → «Preventivi» (BI-01 P1, ADR-103): dal preventivo all'ordine sui preventivi fatti nel
 * periodo (fatti, inviati, accettati, diventati ordini), com'è andato ognuno, da dove arrivano,
 * quanto ci mette il cliente a dire sì e le richieste del negozio online. Solo chi gestisce.
 */
export default async function QuotesReportPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/reports/quotes'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'reports:read')) return <Forbidden />;
  const query = await searchParams;
  const report = await getQuoteReport(ctx, { mes: query.mes, ano: query.ano });
  const t = await getTranslations('reports.quotes');
  const tExport = await getTranslations('reports.export');
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const fmt = (minor: number) => money(minor, report.currency);
  const number = (value: number) => format.number(value);
  const { period, funnel, decision, requests } = report;
  const periodQuery =
    period.kind === 'year'
      ? { ano: period.param }
      : period.isCurrent
        ? undefined
        : { mes: period.param };
  const decisionValue =
    decision.medianHours === null
      ? '—'
      : decision.medianHours < 24
        ? t('decision.hours', { count: decision.medianHours })
        : t('decision.days', { count: Math.round(decision.medianHours / 24) });

  return (
    <div className="space-y-6">
      <ReportsTabs current="quotes" period={period} routes={routes} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReportPeriodNav period={period} href={routes.reportsQuotes} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="quotes-kpis">
        <ReportKpi
          icon={<FileText />}
          label={t('kpi.created')}
          value={number(funnel.created.count)}
          hint={t('kpi.value', { amount: fmt(funnel.created.valueMinor) })}
        />
        <ReportKpi
          icon={<Send />}
          label={t('kpi.sent')}
          value={number(funnel.sent.count)}
          hint={t('kpi.value', { amount: fmt(funnel.sent.valueMinor) })}
        />
        <ReportKpi
          icon={<CheckCircle2 />}
          label={t('kpi.accepted')}
          value={number(funnel.accepted.count)}
          hint={
            funnel.acceptRate === null
              ? t('kpi.noSent')
              : t('kpi.acceptRate', { rate: funnel.acceptRate })
          }
        />
        <ReportKpi
          icon={<ShoppingBag />}
          label={t('kpi.ordered')}
          value={number(funnel.ordered.count)}
          hint={t('kpi.value', { amount: fmt(funnel.ordered.valueMinor) })}
        />
      </div>

      {funnel.created.count === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="quotes-empty">
          {t('empty')}
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('outcomes.title')}</CardTitle>
            <CardDescription>{t('outcomes.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <dl className="grid gap-2 text-sm" data-testid="quotes-outcomes">
              {QUOTE_OUTCOMES.map((outcome) => (
                <div key={outcome} className="flex items-baseline justify-between gap-4">
                  <dt>{t(`outcomes.${outcome}`)}</dt>
                  <dd className="text-right tabular-nums">
                    {number(funnel.outcomes[outcome].count)}
                    <span className="block text-xs text-muted-foreground">
                      {fmt(funnel.outcomes[outcome].valueMinor)}
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            <ReportCsvLink
              href={routes.reportsExport('quotes', periodQuery)}
              label={tExport('quotes')}
              testId="quotes-csv"
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('decision.title')}</CardTitle>
            <CardDescription>{t('decision.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1" data-testid="quotes-decision">
            {decision.decided === 0 ? (
              <p className="text-sm text-muted-foreground">{t('decision.none')}</p>
            ) : (
              <>
                <p className="font-display text-2xl font-semibold tabular-nums">{decisionValue}</p>
                <p className="text-xs text-muted-foreground">
                  {t('decision.within', {
                    count: decision.withinFastDays,
                    decided: decision.decided,
                    days: QUOTE_FAST_DECISION_DAYS,
                  })}
                </p>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('origins.title')}</CardTitle>
            <CardDescription>{t('origins.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm" data-testid="quotes-origins">
              {QUOTE_ORIGINS.map((origin) => {
                const steps = funnel.byOrigin[origin];
                return (
                  <div key={origin}>
                    <dt className="font-medium">{t(`origins.${origin}`)}</dt>
                    <dd className="text-muted-foreground tabular-nums">
                      {t('origins.line', {
                        created: steps.created.count,
                        sent: steps.sent.count,
                        accepted: steps.accepted.count,
                        ordered: steps.ordered.count,
                      })}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('requests.title')}</CardTitle>
            <CardDescription>{t('requests.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-2 text-sm" data-testid="quotes-requests">
              <div className="flex items-baseline justify-between gap-4 font-medium">
                <dt>{t('requests.arrived')}</dt>
                <dd className="tabular-nums">{number(requests.arrived)}</dd>
              </div>
              {SERVICE_REQUEST_OUTCOMES.map((outcome) => (
                <div key={outcome} className="flex items-baseline justify-between gap-4">
                  <dt>{t(`requests.${outcome}`)}</dt>
                  <dd className="tabular-nums">{number(requests.outcomes[outcome])}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">{tExport('hint')}</p>
    </div>
  );
}
