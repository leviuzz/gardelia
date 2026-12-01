/**
 * Report → «Clienti» (BI-01 P1, ADR-103): chi ha comprato nel periodo (nuovi e che tornano), quanti
 * tornano dopo il primo ordine (le coorti dei 12 mesi), quanto vale un cliente, i migliori del
 * periodo e come hanno conosciuto la fioreria i nuovi. Contano gli ordini consegnati o ritirati
 * (Floral Care resta in Vendite). Solo chi gestisce (`reports:read`). Regole pure in
 * `@floral/domain` (customer-report); qui le letture, nel contesto della fioreria.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  channelCounts,
  customerCohorts,
  customerValue,
  newCustomerIds,
  periodCustomers,
  reportPeriod,
  toIsoDate,
  todayInTimeZone,
  topCustomers,
  type CalendarDate,
  type CustomerCohort,
  type CustomerOrderRow,
  type CustomerValue,
  type IsoRange,
  type PeriodCustomers,
  type ReportPeriod,
  type TopCustomer,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';

export interface TopCustomerRow extends TopCustomer {
  readonly name: string;
}

export interface CustomerReportDto {
  readonly period: ReportPeriod;
  readonly currency: string;
  readonly customers: PeriodCustomers;
  readonly cohorts: readonly CustomerCohort[];
  readonly value: CustomerValue;
  readonly top: readonly TopCustomerRow[];
  /** I clienti nuovi del periodo per canale («gardelia», un canale, «unknown»). */
  readonly channels: readonly { readonly channel: string; readonly customers: number }[];
}

export interface CustomerReportData {
  readonly today: CalendarDate;
  readonly range: IsoRange;
  /** Tutti gli ordini consegnati o ritirati della fioreria, per cliente e giorno. */
  readonly rows: readonly CustomerOrderRow[];
}

interface OrderDayRow {
  readonly customerId: string;
  readonly date: string;
  readonly orders: number;
  readonly total: bigint;
}

/** Il periodo come giorni «AAAA-MM-GG». */
export function isoRangeOf(period: ReportPeriod): IsoRange {
  return { from: toIsoDate(period.from), to: toIsoDate(period.to) };
}

/** Gli ordini consegnati o ritirati di sempre, per cliente e giorno di consegna. */
export async function loadCustomerReportTx(
  tx: TransactionClient,
  ctx: TenantContext,
  period: ReportPeriod,
): Promise<CustomerReportData> {
  const rows = await tx.$queryRaw<OrderDayRow[]>`
    SELECT o."customerId"::text AS "customerId",
      to_char(o."scheduledDate", 'YYYY-MM-DD') AS "date",
      count(*)::int AS "orders",
      COALESCE(sum(o."totalMinor"), 0)::bigint AS "total"
    FROM "Order" o
    WHERE o."tenantId" = ${ctx.tenantId}::uuid
      AND o."status" IN ('DELIVERED', 'PICKED_UP')
      AND o."scheduledDate" IS NOT NULL
    GROUP BY 1, 2`;
  return {
    today: todayInTimeZone(ctx.timezone),
    range: isoRangeOf(period),
    rows: rows.map((row) => ({
      customerId: row.customerId,
      date: row.date,
      orders: row.orders,
      totalMinor: Number(row.total),
    })),
  };
}

export async function getCustomerReport(
  ctx: TenantContext,
  input: { readonly mes?: unknown; readonly ano?: unknown } = {},
): Promise<CustomerReportDto> {
  requirePermission(ctx, 'reports:read');
  const period = reportPeriod(input, todayInTimeZone(ctx.timezone));
  return withTenantContext(getDb(), ctx, async (tx) => {
    const data = await loadCustomerReportTx(tx, ctx, period);
    const top = topCustomers(data.rows, data.range);
    const newIds = newCustomerIds(data.rows, data.range);
    const ids = [...new Set([...top.map((customer) => customer.customerId), ...newIds])];
    const customers = await tx.customer.findMany({
      where: { tenantId: ctx.tenantId, id: { in: ids } },
      select: { id: true, displayName: true, acquisitionSource: true, acquisitionChannel: true },
    });
    const byId = new Map(customers.map((customer) => [customer.id, customer]));
    return {
      period,
      currency: ctx.currency,
      customers: periodCustomers(data.rows, data.range),
      cohorts: customerCohorts(data.rows, data.range, data.today),
      value: customerValue(data.rows, data.range),
      top: top.map((customer) => ({
        ...customer,
        name: byId.get(customer.customerId)?.displayName ?? '',
      })),
      channels: channelCounts(
        newIds.flatMap((id) => {
          const customer = byId.get(id);
          return customer ? [customer] : [];
        }),
      ),
    };
  });
}
