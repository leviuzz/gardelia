/**
 * Marketplace M8-2 (ADR-094): le opinioni nella vetrina, per chi non ha la sessione. Si leggono nel
 * contesto della fioreria pubblicata senza una persona (come i prodotti), con select attente: mai
 * l'ordine, la segnalazione o i dati di chi ha scritto, solo il nome pubblico («Lucía P.»).
 *
 *  - la testata dice media e numero dalla terza opinione visibile (`orderReviewSummary`);
 *  - la sezione «Opiniones» mostra le ultime 6 visibili con un commento, e «Ver todas» apre
 *    `/f/<slug>/opiniones` a pagine da 20; prima della terza opinione niente elenco (una sola
 *    opinione non racconta la fioreria);
 *  - una nascosta da Gardelia non si vede e non conta.
 *
 * Qui solo le letture dentro una transazione già aperta: la pagina pubblica le compone in
 * `public-store.ts` (così i due moduli non si importano a vicenda).
 */
import type { TransactionClient } from '@floral/db';
import { ORDER_REVIEW_LIMITS, reviewAuthorLabel, type OrderReviewSummary } from '@floral/domain';

/** Un'opinione come la legge chi visita la vetrina. */
export interface PublicReviewDto {
  readonly id: string;
  readonly rating: number;
  readonly comment: string;
  /** Il nome pubblico; null se il conto non c'è più (la pagina scrive «Cliente»). */
  readonly authorLabel: string | null;
  readonly createdAt: Date;
  /** La risposta pubblica della fioreria. */
  readonly reply: string | null;
}

const publicReviewWhere = (tenantId: string) => ({
  tenantId,
  status: 'VISIBLE',
  comment: { not: null },
});

const publicReviewSelect = {
  id: true,
  rating: true,
  comment: true,
  createdAt: true,
  reply: true,
  buyer: { select: { name: true } },
} as const;

function toPublicReview(row: {
  readonly id: string;
  readonly rating: number;
  readonly comment: string | null;
  readonly createdAt: Date;
  readonly reply: string | null;
  readonly buyer: { readonly name: string } | null;
}): PublicReviewDto {
  return {
    id: row.id,
    rating: row.rating,
    comment: row.comment ?? '',
    authorLabel: reviewAuthorLabel(row.buyer?.name),
    createdAt: row.createdAt,
    reply: row.reply,
  };
}

/** Le ultime opinioni con un commento per la sezione «Opiniones» (vuota prima della terza). */
export async function latestStoreReviewsTx(
  tx: TransactionClient,
  tenantId: string,
  summary: OrderReviewSummary | null,
): Promise<readonly PublicReviewDto[]> {
  if (!summary) return [];
  const rows = await tx.orderReview.findMany({
    where: publicReviewWhere(tenantId),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: ORDER_REVIEW_LIMITS.storefrontLatest,
    select: publicReviewSelect,
  });
  return rows.map(toPublicReview);
}

export interface PublicReviewsPage {
  readonly items: readonly PublicReviewDto[];
  readonly page: number;
  readonly pageCount: number;
  /** Quante con un commento (l'elenco; 0 prima della terza opinione). */
  readonly total: number;
}

/** Una pagina di `/f/<slug>/opiniones`: le visibili con un commento, dalla più recente. */
export async function readPublicReviewsPageTx(
  tx: TransactionClient,
  tenantId: string,
  summary: OrderReviewSummary | null,
  pagina: unknown,
): Promise<PublicReviewsPage> {
  const requested = typeof pagina === 'string' ? Number.parseInt(pagina, 10) : 1;
  const total = summary ? await tx.orderReview.count({ where: publicReviewWhere(tenantId) }) : 0;
  const pageCount = Math.max(1, Math.ceil(total / ORDER_REVIEW_LIMITS.page));
  const page = Number.isSafeInteger(requested) ? Math.min(Math.max(requested, 1), pageCount) : 1;
  const rows =
    total > 0
      ? await tx.orderReview.findMany({
          where: publicReviewWhere(tenantId),
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * ORDER_REVIEW_LIMITS.page,
          take: ORDER_REVIEW_LIMITS.page,
          select: publicReviewSelect,
        })
      : [];
  return { items: rows.map(toPublicReview), page, pageCount, total };
}
