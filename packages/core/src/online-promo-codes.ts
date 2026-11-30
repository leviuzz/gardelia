/**
 * I codici personali delle promo usati nel negozio online (M8-1, ADR-094). Il codice si lega
 * all'ordine (`Order.promoEmailId` con la sua fotografia) e il suo stato si deduce dall'ordine:
 * da accettare = «nell'ordine», accettato = «usato», annullato = di nuovo libero. Così chi compra
 * non scrive mai sulla riga del codice (la guardia di chi compra non cambia) e un indice unico
 * parziale tiene il codice in un solo ordine non annullato.
 *
 * Da chiamare nel contesto della fioreria. Il blocco della riga del codice (`FOR UPDATE`) mette in
 * fila due invii con lo stesso codice e «Segna come usato» al banco.
 */
import type { TransactionClient } from '@floral/db';
import {
  formatPromoCode,
  onlinePromoCodeProblem,
  promoCodeDiscountMinor,
  type CalendarDate,
  type Discount,
  type OnlinePromoCode,
  type OnlinePromoCodeProblem,
} from '@floral/domain';

/** Gli ordini che tengono il codice: tutti, tranne gli annullati. */
export const LIVE_PROMO_ORDER = { status: { not: 'CANCELLED' } } as const;

/** Il codice trovato nella fioreria, con quello che serve per decidere e per l'ordine. */
export interface OnlinePromoCodeRow {
  readonly id: string;
  readonly code: string;
  readonly customerId: string;
  readonly discount: Discount;
  readonly candidate: OnlinePromoCode;
}

function calendarDate(value: Date): CalendarDate {
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

/**
 * Legge il codice della fioreria (null se non c'è). Con `lock` blocca prima la riga, così il
 * controllo e il legame all'ordine reggono a due invii contemporanei.
 */
export async function findOnlinePromoCodeTx(
  tx: TransactionClient,
  tenantId: string,
  code: string,
  options: { readonly lock: boolean },
): Promise<OnlinePromoCodeRow | null> {
  if (options.lock) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "OccasionPromoEmail"
      WHERE "tenantId" = ${tenantId}::uuid AND code = ${code}
      FOR UPDATE`;
    if (locked.length === 0) return null;
  }
  const row = await tx.occasionPromoEmail.findFirst({
    where: { tenantId, code },
    select: {
      id: true,
      code: true,
      customerId: true,
      status: true,
      occurrenceDate: true,
      discountKind: true,
      discountValue: true,
      currency: true,
      redeemedAt: true,
      customer: { select: { email: true, status: true } },
      orders: {
        where: { tenantId, ...LIVE_PROMO_ORDER },
        select: { id: true, status: true },
        take: 1,
      },
    },
  });
  if (!row) return null;
  const order = row.orders[0];
  return {
    id: row.id,
    code: row.code,
    customerId: row.customerId,
    discount: { kind: row.discountKind, value: row.discountValue },
    candidate: {
      sent: row.status === 'SENT',
      customerActive: row.customer.status === 'ACTIVE',
      customerEmail: row.customer.email,
      currency: row.currency,
      validUntil: calendarDate(row.occurrenceDate),
      redeemed: row.redeemedAt !== null,
      order: order ? { id: order.id, pending: order.status === 'PENDING_ACCEPTANCE' } : null,
    },
  };
}

export type OnlinePromoCodeCheck =
  | { readonly ok: true; readonly row: OnlinePromoCodeRow }
  | { readonly ok: false; readonly problem: OnlinePromoCodeProblem };

/** Il codice vale per chi compra? (le regole del dominio; un codice che non c'è = non valido). */
export async function checkOnlinePromoCodeTx(
  tx: TransactionClient,
  input: {
    readonly tenantId: string;
    readonly code: string;
    readonly buyerEmail: string;
    readonly currency: string;
    readonly today: CalendarDate;
    readonly lock: boolean;
  },
): Promise<OnlinePromoCodeCheck> {
  const row = await findOnlinePromoCodeTx(tx, input.tenantId, input.code, { lock: input.lock });
  const problem = onlinePromoCodeProblem(row?.candidate ?? null, input);
  if (problem || !row) return { ok: false, problem: problem ?? 'checkout_promo_invalid' };
  return { ok: true, row };
}

/** La fotografia del codice sull'ordine e lo sconto sui prodotti di adesso. */
export function promoOrderFields(row: OnlinePromoCodeRow, subtotalMinor: number) {
  return {
    promoEmailId: row.id,
    promoCode: row.code,
    promoDiscountKind: row.discount.kind,
    promoDiscountValue: row.discount.value,
    discountMinor: promoCodeDiscountMinor(row.discount, subtotalMinor),
  };
}

/** Il codice usato in un ordine, per le pagine e le email (la fotografia sull'ordine). */
export interface OrderPromoDto {
  /** "K7M-4QH", come nell'email della promo. */
  readonly code: string;
  readonly discount: Discount;
}

export function orderPromoDto(order: {
  readonly promoCode: string | null;
  readonly promoDiscountKind: Discount['kind'] | null;
  readonly promoDiscountValue: number | null;
}): OrderPromoDto | null {
  if (!order.promoCode || !order.promoDiscountKind || !order.promoDiscountValue) return null;
  return {
    code: formatPromoCode(order.promoCode),
    discount: { kind: order.promoDiscountKind, value: order.promoDiscountValue },
  };
}
