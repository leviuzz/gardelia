/**
 * «Scarica CSV» dei Report (BI-01 P1, ADR-103): la tabella principale di ogni scheda per Excel,
 * con le intestazioni nella lingua del mercato come lo ZIP della fioreria (ADR-079): UTF-8 con BOM,
 * le formule disinnescate (`toCsv`). Solo chi gestisce (`reports:read`): proprietario e gerente.
 *
 *  - `sales`: le vendite per giorno (mese) o per mese (anno), con i pedidos;
 *  - `products` e `orders`: i margini per prodotto e per ordine (tutti, non solo quelli della
 *    pagina);
 *  - `quotes`: i preventivi fatti nel periodo, con l'invio e com'è andata;
 *  - `customers`: i clienti che hanno comprato nel periodo, nuovi e che tornano.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  bucketOf,
  customerChannel,
  formatQuoteNumber,
  minorToDecimalString,
  quoteOrigin,
  quoteOutcome,
  reportBuckets,
  reportPeriod,
  toCsv,
  toIsoDate,
  todayInTimeZone,
  topCustomers,
  wasQuoteSent,
  type CsvColumn,
  type CurrencyCode,
  type ReportPeriod,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { LABELS, NO, YES } from '../export/labels-es';
import { loadCustomerReportTx } from './customer-report';
import { loadMarginReportTx } from './margin-report';
import { dateToParts } from './quote-internals';
import { loadQuoteReportTx } from './quote-report';
import { loadCompletedSalesTx } from './report-internals';

export const REPORT_EXPORT_KINDS = ['sales', 'products', 'orders', 'quotes', 'customers'] as const;
export type ReportExportKind = (typeof REPORT_EXPORT_KINDS)[number];

export function isReportExportKind(value: unknown): value is ReportExportKind {
  return typeof value === 'string' && (REPORT_EXPORT_KINDS as readonly string[]).includes(value);
}

/** Il nome del file (dal server: solo lettere, numeri, trattini e il punto). */
const FILE_NAMES: Record<ReportExportKind, string> = {
  sales: 'ventas',
  products: 'margenes-productos',
  orders: 'margenes-pedidos',
  quotes: 'cotizaciones',
  customers: 'clientes',
};

export interface ReportExportFile {
  readonly fileName: string;
  readonly csv: string;
}

export async function exportReport(
  ctx: TenantContext,
  kind: ReportExportKind,
  input: { readonly mes?: unknown; readonly ano?: unknown } = {},
): Promise<ReportExportFile> {
  requirePermission(ctx, 'reports:read');
  const period = reportPeriod(input, todayInTimeZone(ctx.timezone));
  const csv = await withTenantContext(getDb(), ctx, (tx) => buildCsv(tx, ctx, kind, period));
  return { fileName: `${FILE_NAMES[kind]}-${period.param}.csv`, csv };
}

async function buildCsv(
  tx: TransactionClient,
  ctx: TenantContext,
  kind: ReportExportKind,
  period: ReportPeriod,
): Promise<string> {
  const money = (minor: number | null) =>
    minor === null ? null : minorToDecimalString(minor, ctx.currency as CurrencyCode);
  // Date e ore nel fuso della fioreria: il giorno della fioreria.
  const dayFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: ctx.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const shopDay = (value: Date | null) => (value ? dayFormat.format(value) : null);

  switch (kind) {
    case 'sales': {
      const sales = await loadCompletedSalesTx(tx, ctx.tenantId, period);
      const buckets = new Map(
        reportBuckets(period).map((key) => [key, { orders: 0, totalMinor: 0 }]),
      );
      for (const order of sales.orders) {
        const date = dateToParts(order.scheduledDate);
        if (!date) continue;
        const bucket = buckets.get(bucketOf(period, toIsoDate(date)));
        if (!bucket) continue;
        bucket.orders += 1;
        bucket.totalMinor += order.totalMinor;
      }
      const columns: CsvColumn<[string, { orders: number; totalMinor: number }]>[] = [
        { header: period.kind === 'year' ? 'Mes' : 'Día', value: ([key]) => key },
        { header: 'Pedidos entregados', value: ([, row]) => row.orders, numeric: true },
        { header: 'Ventas', value: ([, row]) => money(row.totalMinor), numeric: true },
      ];
      return toCsv(columns, [...buckets]);
    }
    case 'products': {
      const data = await loadMarginReportTx(tx, ctx, period);
      return toCsv(
        [
          // I disegni del Diseñador sono un gruppo solo: il nome del gruppo, non del primo disegno.
          {
            header: 'Producto',
            value: (row) => (row.kind === 'BUILDER' ? LABELS.builderProducts : row.name),
          },
          { header: 'Tipo', value: (row) => LABELS.lineKind[row.kind] },
          { header: 'Cantidad', value: (row) => row.quantity, numeric: true },
          {
            header: 'Ventas (con descuento)',
            value: (row) => money(row.salesMinor),
            numeric: true,
          },
          { header: 'Cantidad con costo', value: (row) => row.coveredQuantity, numeric: true },
          { header: 'Costo', value: (row) => money(row.costMinor), numeric: true },
          { header: 'Margen', value: (row) => money(row.marginMinor), numeric: true },
          { header: 'Margen %', value: (row) => row.marginPercent, numeric: true },
        ],
        data.products,
      );
    }
    case 'orders': {
      const data = await loadMarginReportTx(tx, ctx, period);
      return toCsv(
        [
          { header: 'Pedido', value: (row) => row.number },
          { header: 'Fecha de entrega', value: (row) => row.date },
          { header: 'Cliente', value: (row) => row.customerName },
          { header: 'Total', value: (row) => money(row.totalMinor), numeric: true },
          { header: 'Envío', value: (row) => money(row.deliveryFeeMinor), numeric: true },
          {
            header: 'Productos (con descuento)',
            value: (row) => money(row.productSalesMinor),
            numeric: true,
          },
          { header: 'Costo', value: (row) => money(row.costMinor), numeric: true },
          { header: 'Partidas sin costo', value: (row) => row.linesWithoutCost, numeric: true },
          { header: 'Margen', value: (row) => money(row.marginMinor), numeric: true },
          { header: 'Margen %', value: (row) => row.marginPercent, numeric: true },
        ],
        data.orders,
      );
    }
    case 'quotes': {
      const data = await loadQuoteReportTx(tx, ctx, period);
      return toCsv(
        [
          { header: 'Cotización', value: (row) => formatQuoteNumber(row.number) },
          { header: 'Creada', value: (row) => shopDay(row.createdAt) },
          {
            header: 'Enviada',
            value: (row) =>
              wasQuoteSent(row, quoteOutcome(row, data.today)) ? shopDay(row.sentAt) : null,
          },
          { header: 'Cliente', value: (row) => row.customerName },
          { header: 'Origen', value: (row) => LABELS.quoteOrigin[quoteOrigin(row)] },
          {
            header: 'Resultado',
            value: (row) => LABELS.quoteOutcome[quoteOutcome(row, data.today)],
          },
          { header: 'Total', value: (row) => money(row.totalMinor), numeric: true },
        ],
        data.quotes,
      );
    }
    case 'customers': {
      const data = await loadCustomerReportTx(tx, ctx, period);
      // Tutti i clienti che hanno comprato nel periodo, nello stesso ordine dei migliori.
      const all = topCustomers(data.rows, data.range, Number.POSITIVE_INFINITY);
      const customers = await tx.customer.findMany({
        where: { tenantId: ctx.tenantId, id: { in: all.map((row) => row.customerId) } },
        select: { id: true, displayName: true, acquisitionSource: true, acquisitionChannel: true },
      });
      const byId = new Map(customers.map((customer) => [customer.id, customer]));
      const rows = all.map((row) => ({ ...row, customer: byId.get(row.customerId) }));
      const channelLabel = (row: (typeof rows)[number]) => {
        if (!row.customer) return null;
        const channel = customerChannel(row.customer);
        return channel in LABELS.customerChannel
          ? LABELS.customerChannel[channel as keyof typeof LABELS.customerChannel]
          : channel;
      };
      return toCsv(
        [
          { header: 'Cliente', value: (row) => row.customer?.displayName ?? '' },
          { header: 'Pedidos del periodo', value: (row) => row.orders, numeric: true },
          { header: 'Compras del periodo', value: (row) => money(row.salesMinor), numeric: true },
          {
            header: 'Compras desde siempre',
            value: (row) => money(row.lifetimeMinor),
            numeric: true,
          },
          { header: 'Primer pedido', value: (row) => row.firstDate },
          {
            header: 'Nuevo en el periodo',
            value: (row) => (row.firstDate >= data.range.from ? YES : NO),
          },
          { header: 'Cómo nos conoció', value: channelLabel },
        ],
        rows,
      );
    }
  }
}
