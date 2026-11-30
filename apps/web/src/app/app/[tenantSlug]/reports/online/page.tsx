import { Clock, Globe, Inbox, Star, Ticket } from 'lucide-react';
import type { Metadata } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getOnlineReport, hasPermission } from '@floral/core';
import { ONLINE_ORDER_OUTCOMES, RESPONSE_FAST_HOURS, SALES_CHANNELS } from '@floral/domain';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { ReportPeriodNav, ReportsTabs } from '@/components/reports/report-period-nav';
import { Stars } from '@/components/reviews/stars';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports.online');
  return { title: t('title') };
}

/**
 * Report → «Negozio online» (M8-2, ADR-094), nello stesso mese o anno dei Report: le vendite per
 * canale e quelle dei clienti arrivati da Gardelia, gli ordini online arrivati e com'è andata, il
 * tempo della prima risposta, i codici delle promo usati online e le opinioni. Niente commissione.
 * Solo chi gestisce.
 */
export default async function OnlineReportPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/reports/online'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'reports:read')) return <Forbidden />;
  const query = await searchParams;
  const report = await getOnlineReport(ctx, { mes: query.mes, ano: query.ano });
  const t = await getTranslations('reports.online');
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const fmt = (minor: number) => money(minor, report.currency);
  const number = (value: number) => format.number(value);
  /** «35 min», «2 h 15 min», «1 d 3 h». */
  const duration = (minutes: number) => {
    if (minutes < 60) return t('duration.minutes', { minutes });
    if (minutes < 24 * 60) {
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return rest === 0
        ? t('duration.hours', { hours })
        : t('duration.hoursMinutes', { hours, minutes: rest });
    }
    const days = Math.floor(minutes / (24 * 60));
    const hours = Math.floor((minutes % (24 * 60)) / 60);
    return hours === 0 ? t('duration.days', { days }) : t('duration.daysHours', { days, hours });
  };
  const { reviews, response } = report;
  const maxRatingCount = Math.max(1, ...Object.values(reviews.distribution));

  return (
    <div className="space-y-6">
      <ReportsTabs current="online" period={report.period} routes={routes} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReportPeriodNav period={report.period} href={routes.reportsOnline} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="online-kpis">
        <Kpi
          icon={<Globe />}
          label={t('kpi.onlineSales')}
          value={fmt(report.channels.ONLINE.totalMinor)}
          hint={t('kpi.orders', { count: report.channels.ONLINE.orders })}
        />
        <Kpi
          icon={<Inbox />}
          label={t('kpi.arrived')}
          value={number(report.arrived)}
          hint={t('kpi.accepted', { count: report.outcomes.ACCEPTED })}
        />
        <Kpi
          icon={<Clock />}
          label={t('kpi.response')}
          value={response.medianMinutes === null ? '—' : duration(response.medianMinutes)}
          hint={
            response.answered > 0
              ? t('kpi.withinDay', {
                  count: response.withinDay,
                  answered: response.answered,
                  hours: RESPONSE_FAST_HOURS,
                })
              : t('kpi.noResponse')
          }
        />
        <Kpi
          icon={<Star />}
          label={t('kpi.reviews')}
          value={
            reviews.average === null
              ? '—'
              : format.number(reviews.average, {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                })
          }
          hint={t('kpi.reviewsCount', { count: reviews.count })}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t('channels.title')}</CardTitle>
            <CardDescription>{t('channels.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-2 text-sm" data-testid="online-channels">
              {SALES_CHANNELS.map((channel) => (
                <div key={channel} className="flex items-baseline justify-between gap-4">
                  <dt>
                    {t(`channels.${channel}`)}
                    <span className="ml-1 text-muted-foreground">
                      {t('channels.orders', { count: report.channels[channel].orders })}
                    </span>
                  </dt>
                  <dd className="tabular-nums">{fmt(report.channels[channel].totalMinor)}</dd>
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-4 border-t pt-2">
                <dt>
                  {t('channels.fromGardelia')}
                  <span className="ml-1 text-muted-foreground">
                    {t('channels.orders', { count: report.fromGardelia.orders })}
                  </span>
                </dt>
                <dd className="tabular-nums">{fmt(report.fromGardelia.totalMinor)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">{t('channels.fromGardeliaHint')}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('outcomes.title')}</CardTitle>
            <CardDescription>{t('outcomes.subtitle', { count: report.arrived })}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-2 text-sm" data-testid="online-outcomes">
              {ONLINE_ORDER_OUTCOMES.map((outcome) => (
                <div key={outcome} className="flex items-baseline justify-between gap-4">
                  <dt>{t(`outcomes.${outcome}`)}</dt>
                  <dd className="tabular-nums">{number(report.outcomes[outcome])}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Ticket className="size-4 text-primary" aria-hidden="true" />
              {t('promo.title')}
            </CardTitle>
            <CardDescription>{t('promo.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-2 text-sm" data-testid="online-promo">
              <div className="flex items-baseline justify-between gap-4">
                <dt>{t('promo.orders')}</dt>
                <dd className="tabular-nums">{number(report.promoCodes.orders)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt>{t('promo.discount')}</dt>
                <dd className="tabular-nums">{fmt(report.promoCodes.discountMinor)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('reviewsCard.title')}</CardTitle>
            <CardDescription>{t('reviewsCard.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {reviews.count === 0 ? (
              <p className="text-sm text-muted-foreground">{t('reviewsCard.none')}</p>
            ) : (
              <>
                {reviews.average !== null ? (
                  <Stars
                    rating={reviews.average}
                    label={t('reviewsCard.averageLabel', {
                      average: format.number(reviews.average, {
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      }),
                    })}
                    size="md"
                  />
                ) : null}
                <ul className="grid gap-1.5 text-sm" data-testid="online-reviews">
                  {([5, 4, 3, 2, 1] as const).map((rating) => (
                    <li
                      key={rating}
                      className="grid grid-cols-[4.5rem_1fr_2rem] items-center gap-2"
                    >
                      <span>{t('reviewsCard.stars', { rating })}</span>
                      <span
                        className="h-2 overflow-hidden rounded-full bg-muted"
                        aria-hidden="true"
                      >
                        <span
                          className="block h-full rounded-full bg-warning"
                          style={{
                            width: `${Math.round((reviews.distribution[rating] / maxRatingCount) * 100)}%`,
                          }}
                        />
                      </span>
                      <span className="text-right tabular-nums">
                        {number(reviews.distribution[rating])}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Kpi({
  icon,
  label,
  value,
  hint,
}: {
  readonly icon: React.ReactNode;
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
