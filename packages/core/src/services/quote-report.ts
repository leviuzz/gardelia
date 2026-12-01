/**
 * Report → «Preventivi» (BI-01 P1, ADR-103): dal preventivo all'ordine, sui preventivi fatti nel
 * periodo (il giorno della fioreria): fatti, inviati, accettati, diventati ordini o abbonamenti,
 * com'è andato ognuno, da dove arriva, quanto ci mette il cliente a dire sì; in più com'è andata
 * ogni richiesta della vetrina arrivata nel periodo (M5). Solo chi gestisce (`reports:read`). Regole
 * pure in `@floral/domain` (quote-report); qui le letture, nel contesto della fioreria.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  quoteDecisionSummary,
  quoteFunnel,
  reportPeriod,
  serviceRequestOutcomes,
  todayInTimeZone,
  type CalendarDate,
  type QuoteDecisionSummary,
  type QuoteFunnel,
  type ReportPeriod,
  type ReportQuote,
  type ServiceRequestOutcome,
  type ServiceRequestStatus,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { dateToParts } from './quote-internals';
import { startOfShopDay } from './report-internals';

export interface QuoteReportDto {
  readonly period: ReportPeriod;
  readonly currency: string;
  readonly funnel: QuoteFunnel;
  readonly decision: QuoteDecisionSummary;
  /** Le richieste della vetrina arrivate nel periodo e com'è andata. */
  readonly requests: {
    readonly arrived: number;
    readonly outcomes: Readonly<Record<ServiceRequestOutcome, number>>;
  };
}

/** Un preventivo del periodo, con quello che serve anche al CSV. */
export interface PeriodQuote extends ReportQuote {
  readonly id: string;
  readonly number: number;
  readonly createdAt: Date;
  readonly customerName: string;
}

export interface QuoteReportData {
  readonly today: CalendarDate;
  readonly quotes: readonly PeriodQuote[];
  readonly requests: readonly {
    readonly status: ServiceRequestStatus;
    readonly ordered: boolean;
  }[];
}

/** I preventivi e le richieste fatti nel periodo (nell'ora della fioreria). */
export async function loadQuoteReportTx(
  tx: TransactionClient,
  ctx: TenantContext,
  period: ReportPeriod,
): Promise<QuoteReportData> {
  const today = todayInTimeZone(ctx.timezone);
  const createdAt = {
    gte: startOfShopDay(period.from, ctx.timezone),
    lt: startOfShopDay(period.to, ctx.timezone),
  };
  const [quotes, requests] = await Promise.all([
    tx.quote.findMany({
      where: { tenantId: ctx.tenantId, createdAt },
      orderBy: { number: 'asc' },
      select: {
        id: true,
        number: true,
        status: true,
        validUntil: true,
        sentAt: true,
        statusChangedAt: true,
        totalMinor: true,
        createdAt: true,
        serviceRequestId: true,
        subscriptionId: true,
        customer: { select: { displayName: true } },
        order: { select: { id: true } },
        deliverySubscription: { select: { id: true } },
      },
    }),
    tx.serviceRequest.findMany({
      where: { tenantId: ctx.tenantId, createdAt },
      select: {
        status: true,
        quotes: {
          select: {
            order: { select: { id: true } },
            deliverySubscription: { select: { id: true } },
          },
        },
      },
    }),
  ]);
  return {
    today,
    quotes: quotes.map((quote) => ({
      id: quote.id,
      number: quote.number,
      createdAt: quote.createdAt,
      customerName: quote.customer.displayName,
      status: quote.status,
      validUntil: dateToParts(quote.validUntil),
      sentAt: quote.sentAt,
      statusChangedAt: quote.statusChangedAt,
      totalMinor: quote.totalMinor,
      fromRequest: quote.serviceRequestId !== null,
      fromCare: quote.subscriptionId !== null,
      ordered: quote.order !== null || quote.deliverySubscription !== null,
    })),
    requests: requests.map((request) => ({
      status: request.status as ServiceRequestStatus,
      ordered: request.quotes.some(
        (quote) => quote.order !== null || quote.deliverySubscription !== null,
      ),
    })),
  };
}

export async function getQuoteReport(
  ctx: TenantContext,
  input: { readonly mes?: unknown; readonly ano?: unknown } = {},
): Promise<QuoteReportDto> {
  requirePermission(ctx, 'reports:read');
  const period = reportPeriod(input, todayInTimeZone(ctx.timezone));
  const data = await withTenantContext(getDb(), ctx, (tx) => loadQuoteReportTx(tx, ctx, period));
  return {
    period,
    currency: ctx.currency,
    funnel: quoteFunnel(data.quotes, data.today),
    decision: quoteDecisionSummary(data.quotes, data.today),
    requests: serviceRequestOutcomes(data.requests),
  };
}
