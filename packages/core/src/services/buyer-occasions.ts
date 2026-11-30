/**
 * «Mis fechas especiales» (M8-1, ADR-094): le date speciali di chi compra, dati della persona come
 * gli indirizzi (ADR-064). Ogni funzione lavora dentro `withUserContext` (RLS per utente) e filtra
 * comunque per `userId`. Le modifiche passano una alla volta per persona (blocco del profilo),
 * così il limite delle 30 date regge a due invii insieme.
 *
 * «Eliminar» cancella davvero la data con i suoi promemoria: è un dato personale, non un dato
 * commerciale della fioreria (CLAUDE.md §5 vale per i dati commerciali; come l'eliminazione del
 * conto, ADR-068). Una copia condivisa con la fioreria resta della fioreria.
 */
import { getDb, withUserContext, type TransactionClient } from '@floral/db';
import {
  BUYER_OCCASION_LIMITS,
  buyerOccasionSchema,
  isSameOccasion,
  isUuid,
  toFieldErrors,
  type OccasionIdentity,
  type OccasionType,
} from '@floral/domain';
import { NotFoundError, ValidationError } from '../errors';
import { lockBuyerProfileTx, type BuyerContext } from './buyer-account';

export interface BuyerOccasionDto {
  readonly id: string;
  readonly type: OccasionType;
  readonly label: string | null;
  readonly personName: string | null;
  readonly month: number;
  readonly day: number;
  readonly year: number | null;
  readonly remind: boolean;
  readonly remindDaysBefore: number;
  /**
   * La fioreria dell'ordine da cui è nata, se è ancora attiva: nome, vetrina e se prende ordini
   * online («Pedir en {florería}»). Da `app_buyer_occasion_shops()`: chi compra non legge "Tenant".
   */
  readonly shop: {
    readonly name: string;
    readonly slug: string;
    readonly ordersOpen: boolean;
  } | null;
}

const occasionSelect = {
  id: true,
  type: true,
  label: true,
  personName: true,
  month: true,
  day: true,
  year: true,
  remind: true,
  remindDaysBefore: true,
} as const;

interface OccasionShopRow {
  readonly occasion_id: string;
  readonly shop_slug: string;
  readonly shop_name: string;
  readonly orders_open: boolean;
}

/** Nome, vetrina e ordini online della fioreria di ogni data della persona del contesto. */
async function occasionShopsTx(
  tx: TransactionClient,
): Promise<ReadonlyMap<string, NonNullable<BuyerOccasionDto['shop']>>> {
  const rows = await tx.$queryRaw<OccasionShopRow[]>`
    SELECT occasion_id, shop_slug, shop_name, orders_open FROM app_buyer_occasion_shops()`;
  return new Map(
    rows.map((row) => [
      row.occasion_id,
      { name: row.shop_name, slug: row.shop_slug, ordersOpen: row.orders_open },
    ]),
  );
}

function assertBuyer(ctx: BuyerContext): void {
  if (!isUuid(ctx.userId)) throw new TypeError('BuyerContext senza un utente valido');
}

function parse(rawInput: unknown) {
  const parsed = buyerOccasionSchema.safeParse(rawInput ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  // Il nome vale solo per le date personalizzate (come nel CRM della fioreria).
  return { ...parsed.data, label: parsed.data.type === 'CUSTOM' ? parsed.data.label : null };
}

/** Le date della persona, nell'ordine del calendario (mese, giorno). */
export async function listBuyerOccasions(ctx: BuyerContext): Promise<readonly BuyerOccasionDto[]> {
  assertBuyer(ctx);
  return withUserContext(getDb(), ctx.userId, async (tx) => {
    const [rows, shops] = await Promise.all([
      tx.buyerOccasion.findMany({
        where: { userId: ctx.userId },
        select: occasionSelect,
        orderBy: [{ month: 'asc' }, { day: 'asc' }, { createdAt: 'asc' }],
        take: BUYER_OCCASION_LIMITS.perBuyer,
      }),
      occasionShopsTx(tx),
    ]);
    return rows.map((row) => ({ ...row, shop: shops.get(row.id) ?? null }));
  });
}

async function addOccasionTx(
  tx: TransactionClient,
  userId: string,
  data: OccasionIdentity & {
    readonly year: number | null;
    readonly remind: boolean;
    readonly remindDaysBefore: number;
    readonly shopTenantId: string | null;
  },
): Promise<{ id: string } | 'duplicate' | 'full'> {
  await lockBuyerProfileTx(tx, userId);
  const existing = await tx.buyerOccasion.findMany({
    where: { userId },
    select: { id: true, type: true, label: true, personName: true, month: true, day: true },
  });
  const twin = existing.find((occasion) => isSameOccasion(occasion, data));
  if (twin) return 'duplicate';
  if (existing.length >= BUYER_OCCASION_LIMITS.perBuyer) return 'full';
  return tx.buyerOccasion.create({ data: { userId, ...data }, select: { id: true } });
}

/** «Agregar fecha»: la stessa data due volte o la trentunesima sono un errore del modulo (testi in `validation.buyer_occasion_*`). */
export async function addBuyerOccasion(
  ctx: BuyerContext,
  rawInput: unknown,
): Promise<{ id: string }> {
  assertBuyer(ctx);
  const input = parse(rawInput);
  const result = await withUserContext(getDb(), ctx.userId, (tx) =>
    addOccasionTx(tx, ctx.userId, { ...input, shopTenantId: null }),
  );
  if (result === 'duplicate') throw new ValidationError({ _form: 'buyer_occasion_duplicate' });
  if (result === 'full') throw new ValidationError({ _form: 'buyer_occasion_limit' });
  return result;
}

/** «Editar»: tipo, nome, di chi, giorno, anno e promemoria; la fioreria d'origine resta. */
export async function updateBuyerOccasion(
  ctx: BuyerContext,
  occasionId: string,
  rawInput: unknown,
): Promise<void> {
  assertBuyer(ctx);
  if (!isUuid(occasionId)) throw new NotFoundError('BuyerOccasion');
  const input = parse(rawInput);
  await withUserContext(getDb(), ctx.userId, async (tx) => {
    await lockBuyerProfileTx(tx, ctx.userId);
    const others = await tx.buyerOccasion.findMany({
      where: { userId: ctx.userId, id: { not: occasionId } },
      select: { type: true, label: true, personName: true, month: true, day: true },
    });
    if (others.some((occasion) => isSameOccasion(occasion, input))) {
      throw new ValidationError({ _form: 'buyer_occasion_duplicate' });
    }
    const updated = await tx.buyerOccasion.updateMany({
      where: { id: occasionId, userId: ctx.userId },
      data: input,
    });
    // L'ID di un'altra persona risponde come uno che non esiste (nessuna sonda: dati personali).
    if (updated.count === 0) throw new NotFoundError('BuyerOccasion');
  });
}

/** «Eliminar»: la data se ne va davvero, con i suoi promemoria (cascata). */
export async function removeBuyerOccasion(ctx: BuyerContext, occasionId: string): Promise<void> {
  assertBuyer(ctx);
  if (!isUuid(occasionId)) throw new NotFoundError('BuyerOccasion');
  await withUserContext(getDb(), ctx.userId, async (tx) => {
    const removed = await tx.buyerOccasion.deleteMany({
      where: { id: occasionId, userId: ctx.userId },
    });
    if (removed.count === 0) throw new NotFoundError('BuyerOccasion');
  });
}

/**
 * «Recordármela cada año» dal modulo d'ordine (dopo il commit dell'ordine): la data entra in «Mis
 * fechas especiales» con la fioreria dell'ordine e il promemoria acceso. La stessa data già salvata
 * o la lista piena non sono errori: l'ordine è partito, la data no (si dice `false`).
 */
export async function rememberCheckoutOccasion(
  userId: string,
  occasion: OccasionIdentity,
  shopTenantId: string,
): Promise<boolean> {
  if (!isUuid(userId)) throw new TypeError('utente non valido');
  // Solo i campi della data: quello che arriva dal modulo d'ordine porta anche altro (`share`).
  const result = await withUserContext(getDb(), userId, (tx) =>
    addOccasionTx(tx, userId, {
      type: occasion.type,
      label: occasion.type === 'CUSTOM' ? occasion.label : null,
      personName: occasion.personName,
      month: occasion.month,
      day: occasion.day,
      year: null,
      remind: true,
      remindDaysBefore: BUYER_OCCASION_LIMITS.remindDaysDefault,
      shopTenantId,
    }),
  );
  return typeof result === 'object';
}
