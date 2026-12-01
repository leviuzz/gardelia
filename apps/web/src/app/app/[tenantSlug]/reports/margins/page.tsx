import { Coins, Package, TrendingUp } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getMarginReport, hasPermission } from '@floral/core';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { ReportPeriodNav, ReportsTabs } from '@/components/reports/report-period-nav';
import { ReportCsvLink, ReportKpi } from '@/components/reports/report-parts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports.margins');
  return { title: t('title') };
}

/**
 * Report → «Margini» (BI-01 P1, ADR-103): il profitto per prodotto e per ordine (la commessa) del
 * mese o dell'anno, solo sulle righe con il costo; un ordine con un costo mancante non mostra un
 * margine. Solo chi gestisce. I CSV hanno tutte le righe.
 */
export default async function MarginsReportPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/reports/margins'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'reports:read')) return <Forbidden />;
  const query = await searchParams;
  const report = await getMarginReport(ctx, { mes: query.mes, ano: query.ano });
  const t = await getTranslations('reports.margins');
  const tExport = await getTranslations('reports.export');
  const tFoot = await getTranslations('reports');
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const fmt = (minor: number) => money(minor, report.currency);
  const { period, summary } = report;
  const periodQuery =
    period.kind === 'year'
      ? { ano: period.param }
      : period.isCurrent
        ? undefined
        : { mes: period.param };
  const canSeeCatalog = hasPermission(ctx, 'catalog:read');
  const canSeeOrders = hasPermission(ctx, 'orders:read');
  const dayLabel = (iso: string) =>
    iso
      ? format.dateTime(new Date(`${iso}T12:00:00Z`), {
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        })
      : '';

  return (
    <div className="space-y-6">
      <ReportsTabs current="margins" period={period} routes={routes} />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <ReportPeriodNav period={period} href={routes.reportsMargins} />

      <div className="grid gap-4 sm:grid-cols-3" data-testid="margins-kpis">
        <ReportKpi
          icon={<Package />}
          label={t('kpi.sales')}
          value={fmt(summary.productSalesMinor)}
          hint={t('kpi.salesHint')}
        />
        <ReportKpi
          icon={<Coins />}
          label={t('kpi.cost')}
          value={fmt(summary.costMinor)}
          hint={t('kpi.costHint', { percent: summary.coveragePercent })}
        />
        <ReportKpi
          icon={<TrendingUp />}
          label={t('kpi.margin')}
          value={summary.marginMinor === null ? '—' : fmt(summary.marginMinor)}
          hint={
            summary.marginPercent === null
              ? t('kpi.noMargin')
              : t('kpi.marginHint', { percent: summary.marginPercent })
          }
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card data-testid="margins-products">
          <CardHeader>
            <CardTitle>{t('products.title')}</CardTitle>
            <CardDescription>{t('products.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {report.products.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('products.empty')}</p>
            ) : (
              <ul className="divide-y text-sm">
                {report.products.map((product) => {
                  const name = product.kind === 'BUILDER' ? t('products.designs') : product.name;
                  return (
                    <li
                      key={product.key}
                      className="space-y-0.5 py-2.5"
                      data-testid="margins-product"
                    >
                      <p className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 font-medium break-words">
                          {product.catalogItemId && canSeeCatalog ? (
                            <Link
                              href={routes.catalog.item(product.catalogItemId)}
                              className="underline-offset-4 hover:underline"
                            >
                              {name}
                            </Link>
                          ) : (
                            name
                          )}
                        </span>
                        <span className="shrink-0 text-muted-foreground tabular-nums">
                          {t('products.sold', { count: product.quantity })}
                        </span>
                      </p>
                      <p className="text-muted-foreground tabular-nums">
                        {t('products.sales', { amount: fmt(product.salesMinor) })}
                        {product.marginMinor !== null
                          ? ` · ${t('products.cost', { amount: fmt(product.costMinor) })}`
                          : null}
                      </p>
                      <p className="tabular-nums">
                        {product.marginMinor === null ? (
                          <span className="text-warning-foreground">{t('products.noCost')}</span>
                        ) : product.marginPercent === null ? (
                          t('products.marginNoPercent', { amount: fmt(product.marginMinor) })
                        ) : (
                          t('products.margin', {
                            amount: fmt(product.marginMinor),
                            percent: product.marginPercent,
                          })
                        )}
                        {product.marginMinor !== null &&
                        product.coveredQuantity < product.quantity ? (
                          <span className="block text-xs text-muted-foreground">
                            {t('products.partial', {
                              covered: product.coveredQuantity,
                              total: product.quantity,
                            })}
                          </span>
                        ) : null}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
            {report.productCount > report.products.length ? (
              <p className="text-xs text-muted-foreground">
                {t('products.more', { count: report.productCount - report.products.length })}
              </p>
            ) : null}
            <ReportCsvLink
              href={routes.reportsExport('products', periodQuery)}
              label={tExport('products')}
              testId="margins-products-csv"
            />
          </CardContent>
        </Card>

        <Card data-testid="margins-orders">
          <CardHeader>
            <CardTitle>{t('orders.title')}</CardTitle>
            <CardDescription>{t('orders.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {report.orders.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('orders.empty')}</p>
            ) : (
              <ul className="divide-y text-sm">
                {report.orders.map((order) => (
                  <li
                    key={order.orderId}
                    className="space-y-0.5 py-2.5"
                    data-testid="margins-order"
                  >
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      {canSeeOrders ? (
                        <Link
                          href={routes.orders.detail(order.orderId)}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          {order.number}
                        </Link>
                      ) : (
                        <span className="font-medium">{order.number}</span>
                      )}
                      <span className="min-w-0 break-words text-muted-foreground">
                        {order.customerName} · {dayLabel(order.date)}
                      </span>
                    </p>
                    <p className="text-muted-foreground tabular-nums">
                      {t('orders.total', { amount: fmt(order.totalMinor) })} ·{' '}
                      {t('orders.products', { amount: fmt(order.productSalesMinor) })} ·{' '}
                      {t('orders.cost', { amount: fmt(order.costMinor) })}
                    </p>
                    <p className="tabular-nums">
                      {order.marginMinor === null ? (
                        <span className="text-warning-foreground">
                          {order.linesWithoutCost > 0
                            ? t('orders.incomplete', { count: order.linesWithoutCost })
                            : t('products.noCost')}
                        </span>
                      ) : order.marginPercent === null ? (
                        t('products.marginNoPercent', { amount: fmt(order.marginMinor) })
                      ) : (
                        t('orders.margin', {
                          amount: fmt(order.marginMinor),
                          percent: order.marginPercent,
                        })
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {report.orderCount > report.orders.length ? (
              <p className="text-xs text-muted-foreground">
                {t('orders.more', { count: report.orderCount - report.orders.length })}
              </p>
            ) : null}
            <ReportCsvLink
              href={routes.reportsExport('orders', periodQuery)}
              label={tExport('orders')}
              testId="margins-orders-csv"
            />
          </CardContent>
        </Card>
      </div>
      <p className="text-xs text-muted-foreground">
        {tExport('hint')} {tFoot('footnote')}
      </p>
    </div>
  );
}
