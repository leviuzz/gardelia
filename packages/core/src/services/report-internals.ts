/**
 * Letture comuni dei Report (ADR-080, ADR-103): gli ordini consegnati o ritirati di un periodo con
 * le loro righe (col nome di oggi del prodotto), usati da Vendite, Margini e dai CSV. Nessun
 * permesso qui: lo controlla il servizio che chiama, sempre nel contesto della fioreria.
 */
import type { TransactionClient } from '@floral/db';
import {
  catalogItemDisplayName,
  zonedStartOfDay,
  type CalendarDate,
  type ReportLine,
  type ReportOrderTotals,
} from '@floral/domain';
import { partsToDate } from './quote-internals';

/** Pedidos chiusi bene: contano nelle vendite. */
export const COMPLETED_ORDER_STATUSES = ['DELIVERED', 'PICKED_UP'] as const;

/** Il periodo come giorni del calendario per le colonne `@db.Date`: `gte` e `lt`. */
export function dateRange(from: CalendarDate, to: CalendarDate) {
  return { gte: partsToDate(from), lt: partsToDate(to) };
}

/** L'istante UTC della mezzanotte di un giorno della fioreria (per le colonne con l'ora). */
export function startOfShopDay(day: CalendarDate, timeZone: string): Date {
  return zonedStartOfDay(day.year, day.month, day.day, timeZone);
}

export interface CompletedSalesOrder extends ReportOrderTotals {
  readonly id: string;
  readonly number: number;
  readonly scheduledDate: Date | null;
  readonly totalMinor: number;
  readonly deliveryFeeMinor: number;
  readonly customerId: string;
}

export interface CompletedSales {
  readonly orders: readonly CompletedSalesOrder[];
  /** Le righe di quei pedidos, con il nome di oggi del prodotto (o la descrizione della riga). */
  readonly lines: readonly ReportLine[];
  /** Subtotale e sconto di ogni pedido, per ripartire lo sconto sulle righe. */
  readonly totals: ReadonlyMap<string, ReportOrderTotals>;
}

/** I pedidos consegnati o ritirati con il giorno di consegna nel periodo, e le loro righe. */
export async function loadCompletedSalesTx(
  tx: TransactionClient,
  tenantId: string,
  period: { readonly from: CalendarDate; readonly to: CalendarDate },
): Promise<CompletedSales> {
  const orders = await tx.order.findMany({
    where: {
      tenantId,
      status: { in: [...COMPLETED_ORDER_STATUSES] },
      scheduledDate: dateRange(period.from, period.to),
    },
    select: {
      id: true,
      number: true,
      scheduledDate: true,
      totalMinor: true,
      subtotalMinor: true,
      discountMinor: true,
      deliveryFeeMinor: true,
      customerId: true,
    },
  });
  const lines = await tx.orderLine.findMany({
    where: { tenantId, orderId: { in: orders.map((order) => order.id) } },
    select: {
      orderId: true,
      catalogItemId: true,
      kind: true,
      description: true,
      quantity: true,
      lineTotalMinor: true,
      unitCostMinor: true,
    },
  });
  const itemIds = [
    ...new Set(lines.map((line) => line.catalogItemId).filter((id): id is string => !!id)),
  ];
  const items = await tx.catalogItem.findMany({
    where: { tenantId, id: { in: itemIds } },
    // Con il tamaño (M2-1): il principale di un gruppo con tamaños attivi si chiama «Ramo
    // Clásico · Chico».
    select: {
      id: true,
      name: true,
      sizeLabel: true,
      sizeOfItemId: true,
      _count: { select: { sizes: { where: { status: 'ACTIVE' } } } },
    },
  });
  const names = new Map(
    items.map((item) => [
      item.id,
      catalogItemDisplayName({ ...item, activeSizes: item._count.sizes }),
    ]),
  );
  return {
    orders,
    lines: lines.map((line) => ({
      ...line,
      // Il nome attuale del prodotto; per i concetti liberi e i disegni, la descrizione della riga.
      description: (line.catalogItemId && names.get(line.catalogItemId)) || line.description,
    })),
    totals: new Map(
      orders.map((order) => [
        order.id,
        { subtotalMinor: order.subtotalMinor, discountMinor: order.discountMinor },
      ]),
    ),
  };
}
