/**
 * I complementi di un prodotto (marketplace M2-2, ADR-091), lato fioreria: la scheda «Complementi»
 * del prodotto. Accessori e floreros da proporre con un ramo, una pianta o dei fiori, fino a 6,
 * nell'ordine della fioreria. In vetrina si vedono solo quelli nel negozio; un gruppo di tamaños usa
 * quelli del principale.
 *
 * Le regole (tipi, sé stesso, tamaño, doppione, i 6) si controllano con il prodotto bloccato; il
 * database ripete quelle di una riga (CHECK) e la coppia unica. Permesso `catalog:write`; nel
 * registro ID e nomi del catalogo, come le altre modifiche del catalogo.
 */
import { getDb, isUniqueViolation, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CATALOG_EXTRA_LIMITS,
  EXTRA_ITEM_TYPES,
  canHaveExtras,
  catalogExtraInputSchema,
  catalogExtraProblem,
  isCatalogExtraMove,
  isUuid,
  moveCatalogExtra,
  toFieldErrors,
  type Availability,
  type CatalogItemType,
  type RecordStatus,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { gridItemsTx } from '../public-store';

/** Un complemento come lo mostra la scheda «Complementi». */
export interface CatalogExtraRowDto {
  /** L'ID del prodotto che fa da complemento. */
  readonly id: string;
  readonly name: string;
  readonly type: CatalogItemType;
  readonly priceMinor: number;
  readonly availability: Availability;
  /** Nel negozio: solo così chi compra lo vede. */
  readonly isOnline: boolean;
  readonly status: RecordStatus;
  /**
   * Chi compra lo vede fra i «Complementos»: nel negozio, attivo e non esaurito (un gruppo di
   * tamaños è esaurito solo se lo sono tutti), con la stessa regola della vetrina.
   */
  readonly shownInStore: boolean;
}

export interface CatalogExtrasDto {
  /**
   * `owner`: il prodotto ha (o può avere) complementi; `size`: un tamaño, li decide il principale
   * (`owner` è il principale); `none`: il tipo non ne ha.
   */
  readonly role: 'owner' | 'size' | 'none';
  readonly owner: { readonly id: string; readonly name: string };
  readonly extras: readonly CatalogExtraRowDto[];
  /** Per «Agregar complemento»: accessori e floreros attivi, da soli o principali, non già scelti. */
  readonly candidates: readonly {
    readonly id: string;
    readonly name: string;
    readonly type: CatalogItemType;
  }[];
  readonly limit: number;
  readonly canAdd: boolean;
  readonly canWrite: boolean;
}

/** Quanti prodotti offrire nella scelta. */
const CANDIDATES = 100;

const extraSelect = {
  id: true,
  name: true,
  type: true,
  priceMinor: true,
  availability: true,
  isOnline: true,
  status: true,
} as const;

/** La scheda «Complementi» di un prodotto. Un ID di un'altra fioreria risponde 404 con l'evento. */
export async function getCatalogExtras(
  ctx: TenantContext,
  itemId: string,
): Promise<CatalogExtrasDto> {
  requirePermission(ctx, 'catalog:read');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  const canWrite = hasPermission(ctx, 'catalog:write');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const item = await tx.catalogItem.findFirst({
      where: { id: itemId, tenantId: ctx.tenantId },
      select: { id: true, name: true, type: true, status: true, sizeOfItemId: true },
    });
    if (!item) return null;
    const empty = { extras: [], candidates: [], limit: CATALOG_EXTRA_LIMITS.perItem, canWrite };
    if (item.sizeOfItemId !== null) {
      const main = await tx.catalogItem.findFirstOrThrow({
        where: { id: item.sizeOfItemId, tenantId: ctx.tenantId },
        select: { id: true, name: true },
      });
      return { ...empty, role: 'size', owner: main, canAdd: false } satisfies CatalogExtrasDto;
    }
    const owner = { id: item.id, name: item.name };
    if (!canHaveExtras(item.type)) {
      return { ...empty, role: 'none', owner, canAdd: false } satisfies CatalogExtrasDto;
    }
    const links = await tx.catalogItemExtra.findMany({
      where: { tenantId: ctx.tenantId, itemId: item.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { extra: { select: extraSelect } },
    });
    const rows = links.map((link) => link.extra);
    // Gli stessi della pagina del prodotto in vetrina (`getPublicStoreItem`).
    const shown = new Set(
      (
        await gridItemsTx(
          tx,
          ctx.tenantId,
          rows.map((row) => row.id),
        )
      )
        .filter((grid) => grid.availability !== 'OUT_OF_STOCK')
        .map((grid) => grid.id),
    );
    const extras = rows.map((row) => ({ ...row, shownInStore: shown.has(row.id) }));
    const canAdd =
      canWrite && item.status === 'ACTIVE' && extras.length < CATALOG_EXTRA_LIMITS.perItem;
    const candidates = canAdd
      ? await tx.catalogItem.findMany({
          where: {
            tenantId: ctx.tenantId,
            type: { in: [...EXTRA_ITEM_TYPES] },
            status: 'ACTIVE',
            sizeOfItemId: null,
            id: { notIn: [item.id, ...extras.map((extra) => extra.id)] },
          },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          take: CANDIDATES,
          select: { id: true, name: true, type: true },
        })
      : [];
    return {
      role: 'owner',
      owner,
      extras,
      candidates,
      limit: CATALOG_EXTRA_LIMITS.perItem,
      canAdd,
      canWrite,
    } satisfies CatalogExtrasDto;
  });
  if (!result) return notFound(ctx, 'CatalogItem', itemId);
  return result;
}

interface LockedOwner {
  readonly id: string;
  readonly type: CatalogItemType;
  readonly name: string;
  readonly status: RecordStatus;
  readonly sizeOfItemId: string | null;
}

/** Il prodotto bloccato: due «Agregar» insieme non superano i 6. */
async function lockOwnerTx(
  tx: TransactionClient,
  tenantId: string,
  itemId: string,
): Promise<LockedOwner | null> {
  const [row] = await tx.$queryRaw<LockedOwner[]>`
    SELECT "id", "type"::text AS "type", "name", "status"::text AS "status", "sizeOfItemId"
    FROM "CatalogItem"
    WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${itemId}::uuid
    FOR UPDATE`;
  return row ?? null;
}

/** I complementi del prodotto, nell'ordine. */
async function extraIdsTx(tx: TransactionClient, tenantId: string, itemId: string) {
  const links = await tx.catalogItemExtra.findMany({
    where: { tenantId, itemId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { extraItemId: true },
  });
  return links.map((link) => link.extraItemId);
}

/** Riscrive l'ordine (0, 1, 2…) dopo una freccia o un complemento tolto. */
async function writeOrderTx(
  tx: TransactionClient,
  tenantId: string,
  itemId: string,
  order: readonly string[],
): Promise<void> {
  for (const [index, extraItemId] of order.entries()) {
    await tx.catalogItemExtra.updateMany({
      where: { tenantId, itemId, extraItemId },
      data: { sortOrder: index },
    });
  }
}

/**
 * Un prodotto che diventa un tamaño («Un producto que ya tienes», M2-1) esce dai complementi: un
 * tamaño non è mai un complemento (lo è il principale del gruppo) e non ne ha di suoi (usa quelli
 * del principale). Toglie i collegamenti nei due sensi e rinumera gli elenchi degli altri prodotti;
 * restituisce quanti ne ha tolti. Da chiamare con il prodotto bloccato.
 */
export async function detachCatalogExtrasTx(
  tx: TransactionClient,
  tenantId: string,
  itemId: string,
): Promise<number> {
  const links = await tx.catalogItemExtra.findMany({
    where: { tenantId, OR: [{ itemId }, { extraItemId: itemId }] },
    select: { id: true, itemId: true },
  });
  if (links.length === 0) return 0;
  await tx.catalogItemExtra.deleteMany({
    where: { tenantId, id: { in: links.map((link) => link.id) } },
  });
  const owners = [...new Set(links.map((link) => link.itemId).filter((id) => id !== itemId))];
  for (const owner of owners) {
    await writeOrderTx(tx, tenantId, owner, await extraIdsTx(tx, tenantId, owner));
  }
  return links.length;
}

type Missing = { readonly missing: string };

/** «Agregar complemento»: in fondo all'elenco del prodotto. */
export async function addCatalogExtra(
  ctx: TenantContext,
  itemId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  const parsed = catalogExtraInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  const { extraItemId } = parsed.data;
  let outcome: Missing | null;
  try {
    outcome = await withTenantContext(getDb(), ctx, async (tx): Promise<Missing | null> => {
      const owner = await lockOwnerTx(tx, ctx.tenantId, itemId);
      if (!owner) return { missing: itemId };
      const extra = await tx.catalogItem.findFirst({
        where: { id: extraItemId, tenantId: ctx.tenantId },
        select: { id: true, name: true, type: true, status: true, sizeOfItemId: true },
      });
      if (!extra) return { missing: extraItemId };
      const existing = await extraIdsTx(tx, ctx.tenantId, owner.id);
      const problem = catalogExtraProblem(owner, extra, existing);
      if (problem) throw new ConflictError(problem);
      await tx.catalogItemExtra.create({
        data: {
          tenantId: ctx.tenantId,
          itemId: owner.id,
          extraItemId: extra.id,
          sortOrder: existing.length,
        },
      });
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.catalogItemExtraAdded,
        entityType: 'CatalogItem',
        entityId: owner.id,
        metadata: { name: owner.name, extraName: extra.name, extraItemId: extra.id },
      });
      return null;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError('catalog_extra_already');
    throw error;
  }
  if (outcome) await notFound(ctx, 'CatalogItem', outcome.missing);
}

/** «Quitar»: il complemento esce dall'elenco del prodotto (il prodotto resta com'è). */
export async function removeCatalogExtra(
  ctx: TenantContext,
  itemId: string,
  extraItemId: string,
): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(itemId) || !isUuid(extraItemId)) throw new NotFoundError('CatalogItem');
  const outcome = await withTenantContext(getDb(), ctx, async (tx): Promise<Missing | null> => {
    const owner = await lockOwnerTx(tx, ctx.tenantId, itemId);
    if (!owner) return { missing: itemId };
    const link = await tx.catalogItemExtra.findFirst({
      where: { tenantId: ctx.tenantId, itemId: owner.id, extraItemId },
      select: { id: true, extra: { select: { name: true } } },
    });
    if (!link) return { missing: extraItemId };
    await tx.catalogItemExtra.delete({ where: { id: link.id } });
    await writeOrderTx(tx, ctx.tenantId, owner.id, await extraIdsTx(tx, ctx.tenantId, owner.id));
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.catalogItemExtraRemoved,
      entityType: 'CatalogItem',
      entityId: owner.id,
      metadata: { name: owner.name, extraName: link.extra.name, extraItemId },
    });
    return null;
  });
  if (outcome) await notFound(ctx, 'CatalogItem', outcome.missing);
}

/** Le frecce ←/→: il complemento prima o dopo (ai bordi resta dov'è). */
export async function moveCatalogItemExtra(
  ctx: TenantContext,
  itemId: string,
  extraItemId: string,
  move: unknown,
): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  if (!isCatalogExtraMove(move)) throw new ValidationError({ move: 'invalid_option' });
  if (!isUuid(itemId) || !isUuid(extraItemId)) throw new NotFoundError('CatalogItem');
  const outcome = await withTenantContext(getDb(), ctx, async (tx): Promise<Missing | null> => {
    const owner = await lockOwnerTx(tx, ctx.tenantId, itemId);
    if (!owner) return { missing: itemId };
    const order = await extraIdsTx(tx, ctx.tenantId, owner.id);
    const next = moveCatalogExtra(order, extraItemId, move);
    if (!next) return { missing: extraItemId };
    if (next.join() !== order.join()) await writeOrderTx(tx, ctx.tenantId, owner.id, next);
    return null;
  });
  if (outcome) await notFound(ctx, 'CatalogItem', outcome.missing);
}
