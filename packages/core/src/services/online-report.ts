/**
 * Report → «Negozio online» (M8-2, ADR-094): nello stesso mese o anno dei Report,
 *
 *  - le vendite consegnate o ritirate per canale (banco, negozio online, dalle richieste dei
 *    servizi) e quelle dei clienti arrivati da Gardelia (l'origine dell'ordine `MARKETPLACE_B2C`);
 *  - gli ordini dal negozio online arrivati nel periodo (giorno della fioreria) e com'è andata:
 *    accettati, rifiutati, scaduti, annullati da chi compra, ancora da accettare, annullati dopo;
 *  - il tempo della prima risposta della fioreria (mediana e quanti entro 24 ore), anche per gli
 *    ordini di prima (`Order.firstResponseAt` ricostruito dalla migrazione);
 *  - i codici delle promo usati online (ordini accettati con il codice e lo sconto);
 *  - le opinioni visibili scritte nel periodo (quante, media, per stelle).
 *
 * Niente commissione (domanda al founder). Solo chi gestisce (`reports:read`). Regole pure in
 * `@floral/domain` (online-report, order-reviews); qui le letture, nel contesto della fioreria.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  ONLINE_ORDER_OUTCOMES,
  SALES_CHANNELS,
  onlineOrderOutcome,
  ratingDistribution,
  reportPeriod,
  responseMinutes,
  responseTimeSummary,
  salesChannel,
  toIsoDate,
  todayInTimeZone,
  zonedStartOfDay,
  type CalendarDate,
  type OnlineOrderOutcome,
  type OrderStatus,
  type ReportPeriod,
  type ResponseTimeSummary,
  type SalesChannel,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';

export interface ChannelSales {
  readonly totalMinor: number;
  readonly orders: number;
}

export interface OnlineReportDto {
  readonly period: ReportPeriod;
  readonly currency: string;
  /** Consegnati o ritirati nel periodo (giorno di consegna), per canale. */
  readonly channels: Readonly<Record<SalesChannel, ChannelSales>>;
  /** Delle stesse vendite, quelle dei clienti arrivati da Gardelia. */
  readonly fromGardelia: ChannelSales;
  /** Ordini dal negozio online arrivati nel periodo. */
  readonly arrived: number;
  readonly outcomes: Readonly<Record<OnlineOrderOutcome, number>>;
  /** La prima risposta della fioreria agli ordini arrivati nel periodo. */
  readonly response: ResponseTimeSummary;
  /** Ordini arrivati nel periodo, accettati, con il codice di una promo, e lo sconto dato. */
  readonly promoCodes: { readonly orders: number; readonly discountMinor: number };
  /** Le opinioni visibili scritte nel periodo. */
  readonly reviews: {
    readonly count: number;
    /** Con un decimale; null senza opinioni. */
    readonly average: number | null;
    readonly distribution: Readonly<Record<1 | 2 | 3 | 4 | 5, number>>;
  };
}

interface ChannelRow {
  readonly placedOnline: boolean;
  readonly quoted: boolean;
  /** M7-1: nato da un abbonamento di consegne (canale «Abbonamenti»). */
  readonly subscribed: boolean;
  readonly gardelia: boolean;
  readonly orders: number;
  readonly total: bigint;
}

interface ArrivedRow {
  readonly status: OrderStatus;
  readonly cancelReason: string | null;
  readonly createdAt: Date;
  readonly firstResponseAt: Date | null;
  readonly withCode: boolean;
  readonly discountMinor: number;
  readonly accepted: boolean;
}

/** L'istante UTC della mezzanotte di un giorno della fioreria. */
function startOf(day: CalendarDate, timeZone: string): Date {
  return zonedStartOfDay(day.year, day.month, day.day, timeZone);
}

export async function getOnlineReport(
  ctx: TenantContext,
  input: { readonly mes?: unknown; readonly ano?: unknown } = {},
): Promise<OnlineReportDto> {
  requirePermission(ctx, 'reports:read');
  const today = todayInTimeZone(ctx.timezone);
  const period = reportPeriod(input, today);
  const tenantId = ctx.tenantId;
  const fromIso = toIsoDate(period.from);
  const toIso = toIsoDate(period.to);
  const arrivedFrom = startOf(period.from, ctx.timezone);
  const arrivedTo = startOf(period.to, ctx.timezone);

  const data = await withTenantContext(getDb(), ctx, async (tx) => {
    const [channelRows, arrivedRows, reviewRows] = await Promise.all([
      tx.$queryRaw<ChannelRow[]>`
        SELECT o."placedOnline" AS "placedOnline", (o."quoteId" IS NOT NULL) AS "quoted",
          (o."subscriptionId" IS NOT NULL) AS "subscribed",
          (o."acquisitionSource" = 'MARKETPLACE_B2C') AS "gardelia",
          count(*)::int AS "orders", COALESCE(sum(o."totalMinor"), 0)::bigint AS "total"
        FROM "Order" o
        WHERE o."tenantId" = ${tenantId}::uuid
          AND o."status" IN ('DELIVERED', 'PICKED_UP')
          AND o."scheduledDate" >= ${fromIso}::date AND o."scheduledDate" < ${toIso}::date
        GROUP BY 1, 2, 3, 4`,
      // Accettato: è uscito da «Da accettare» verso un passo che non è l'annullamento (dalla
      // fioreria, o dalla conferma dei cambi di chi compra). Gli ordini degli abbonamenti (M7-1)
      // non arrivano da accettare: nascono già confermati, e restano fuori.
      tx.$queryRaw<ArrivedRow[]>`
        SELECT o."status" AS "status", o."cancelReason" AS "cancelReason",
          o."createdAt" AS "createdAt", o."firstResponseAt" AS "firstResponseAt",
          (o."promoCode" IS NOT NULL) AS "withCode", o."discountMinor" AS "discountMinor",
          EXISTS (
            SELECT 1 FROM "OrderStatusEvent" e
            WHERE e."tenantId" = o."tenantId" AND e."orderId" = o."id"
              AND e."fromStatus" = 'PENDING_ACCEPTANCE' AND e."toStatus" <> 'CANCELLED'
          ) AS "accepted"
        FROM "Order" o
        WHERE o."tenantId" = ${tenantId}::uuid
          AND o."placedOnline" AND o."quoteId" IS NULL AND o."subscriptionId" IS NULL
          AND o."createdAt" >= (${arrivedFrom}::timestamptz AT TIME ZONE 'UTC')
          AND o."createdAt" < (${arrivedTo}::timestamptz AT TIME ZONE 'UTC')`,
      tx.orderReview.groupBy({
        by: ['rating'],
        where: {
          tenantId,
          status: 'VISIBLE',
          createdAt: { gte: arrivedFrom, lt: arrivedTo },
        },
        _count: { _all: true },
      }),
    ]);
    return { channelRows, arrivedRows, reviewRows };
  });

  const channels = Object.fromEntries(
    SALES_CHANNELS.map((channel) => [channel, { totalMinor: 0, orders: 0 }]),
  ) as Record<SalesChannel, { totalMinor: number; orders: number }>;
  const fromGardelia = { totalMinor: 0, orders: 0 };
  for (const row of data.channelRows) {
    const bucket =
      channels[
        salesChannel({
          placedOnline: row.placedOnline,
          quoteId: row.quoted ? 'q' : null,
          subscriptionId: row.subscribed ? 's' : null,
        })
      ];
    bucket.totalMinor += Number(row.total);
    bucket.orders += row.orders;
    if (row.gardelia) {
      fromGardelia.totalMinor += Number(row.total);
      fromGardelia.orders += row.orders;
    }
  }

  const outcomes = Object.fromEntries(ONLINE_ORDER_OUTCOMES.map((key) => [key, 0])) as Record<
    OnlineOrderOutcome,
    number
  >;
  const minutes: number[] = [];
  const promoCodes = { orders: 0, discountMinor: 0 };
  for (const row of data.arrivedRows) {
    const outcome = onlineOrderOutcome({
      status: row.status,
      cancelReason: row.cancelReason,
      wasAccepted: row.accepted,
    });
    outcomes[outcome] += 1;
    const waited = responseMinutes(row.createdAt, row.firstResponseAt);
    if (waited !== null) minutes.push(waited);
    if (row.withCode && outcome === 'ACCEPTED') {
      promoCodes.orders += 1;
      promoCodes.discountMinor += row.discountMinor;
    }
  }

  const ratings = data.reviewRows.flatMap((row) =>
    Array.from({ length: row._count._all }, () => row.rating),
  );
  const count = ratings.length;
  const sum = ratings.reduce((total, rating) => total + rating, 0);

  return {
    period,
    currency: ctx.currency,
    channels,
    fromGardelia,
    arrived: data.arrivedRows.length,
    outcomes,
    response: responseTimeSummary(minutes),
    promoCodes,
    reviews: {
      count,
      average: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
      distribution: ratingDistribution(ratings),
    },
  };
}
