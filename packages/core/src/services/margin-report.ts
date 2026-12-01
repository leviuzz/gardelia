/**
 * Report → «Margini» (BI-01 P1, ADR-103): il profitto per prodotto e per ordine (la «commessa»)
 * dei pedidos consegnati o ritirati nel periodo. Solo sulle righe con il costo fotografato
 * all'ordine (come il margine di Vendite, ADR-080): un prodotto dice su quanti pezzi, un ordine con
 * un costo mancante non mostra un margine. Solo chi gestisce (`reports:read`). Regole pure in
 * `@floral/domain` (reports); qui le letture, nel contesto della fioreria.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  formatOrderNumber,
  marginByOrder,
  marginByProduct,
  marginSummary,
  reportPeriod,
  toIsoDate,
  todayInTimeZone,
  type MarginSummary,
  type OrderMargin,
  type ProductMargin,
  type ReportPeriod,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { dateToParts } from './quote-internals';
import { loadCompletedSalesTx } from './report-internals';

/** Quanti prodotti e quanti ordini nella pagina: il resto nel CSV. */
export const MARGIN_REPORT_LIMITS = { products: 50, orders: 20 } as const;

export interface OrderMarginRow extends OrderMargin {
  /** «PED-0042». */
  readonly number: string;
  readonly customerName: string;
  /** Il giorno di consegna, «AAAA-MM-GG». */
  readonly date: string;
  /** Il totale del pedido (con la consegna e lo sconto). */
  readonly totalMinor: number;
  readonly deliveryFeeMinor: number;
}

export interface MarginReportDto {
  readonly period: ReportPeriod;
  readonly currency: string;
  /** Lo stesso margine del periodo della scheda Vendite. */
  readonly summary: MarginSummary;
  /** I prodotti per vendite, i primi `MARGIN_REPORT_LIMITS.products`. */
  readonly products: readonly ProductMargin[];
  readonly productCount: number;
  /** Gli ordini dal totale più alto, i primi `MARGIN_REPORT_LIMITS.orders`. */
  readonly orders: readonly OrderMarginRow[];
  readonly orderCount: number;
}

export interface MarginReportData {
  readonly period: ReportPeriod;
  readonly summary: MarginSummary;
  readonly products: readonly ProductMargin[];
  readonly orders: readonly OrderMarginRow[];
}

/** Tutti i prodotti e tutti gli ordini del periodo (anche per i CSV). */
export async function loadMarginReportTx(
  tx: TransactionClient,
  ctx: TenantContext,
  period: ReportPeriod,
): Promise<MarginReportData> {
  const sales = await loadCompletedSalesTx(tx, ctx.tenantId, period);
  const customerIds = [...new Set(sales.orders.map((order) => order.customerId))];
  const customers = await tx.customer.findMany({
    where: { tenantId: ctx.tenantId, id: { in: customerIds } },
    select: { id: true, displayName: true },
  });
  const names = new Map(customers.map((customer) => [customer.id, customer.displayName]));
  const margins = marginByOrder(sales.lines, sales.totals);
  // Dal totale più alto; a parità il pedido più recente (il numero, non il testo «PED-…»: dopo
  // PED-9999 viene PED-10000).
  const orders = [...sales.orders]
    .sort((a, b) => b.totalMinor - a.totalMinor || b.number - a.number)
    .map((order): OrderMarginRow => {
      const margin = margins.get(order.id) ?? {
        orderId: order.id,
        productSalesMinor: 0,
        costMinor: 0,
        linesWithoutCost: 0,
        marginMinor: null,
        marginPercent: null,
      };
      const date = dateToParts(order.scheduledDate);
      return {
        ...margin,
        number: formatOrderNumber(order.number),
        customerName: names.get(order.customerId) ?? '',
        date: date ? toIsoDate(date) : '',
        totalMinor: order.totalMinor,
        deliveryFeeMinor: order.deliveryFeeMinor,
      };
    });
  return {
    period,
    summary: marginSummary(sales.lines, sales.totals),
    products: marginByProduct(sales.lines, sales.totals),
    orders,
  };
}

export async function getMarginReport(
  ctx: TenantContext,
  input: { readonly mes?: unknown; readonly ano?: unknown } = {},
): Promise<MarginReportDto> {
  requirePermission(ctx, 'reports:read');
  const period = reportPeriod(input, todayInTimeZone(ctx.timezone));
  const data = await withTenantContext(getDb(), ctx, (tx) => loadMarginReportTx(tx, ctx, period));
  return {
    period,
    currency: ctx.currency,
    summary: data.summary,
    products: data.products.slice(0, MARGIN_REPORT_LIMITS.products),
    productCount: data.products.length,
    orders: data.orders.slice(0, MARGIN_REPORT_LIMITS.orders),
    orderCount: data.orders.length,
  };
}
