/**
 * I tamaños di un prodotto (marketplace M2-1, ADR-091), lato fioreria: la scheda «Tamaños» del
 * prodotto. Un tamaño è un prodotto del catalogo collegato al principale, con il suo prezzo, la sua
 * ricetta e il suo costo; si chiama «Principale · Tamaño» e non va nel negozio da solo.
 *
 * Le regole del gruppo (al massimo 5, niente tamaños di un tamaño, un nome per gruppo) si
 * controllano con il principale bloccato; il database ripete quelle di una riga (CHECK) e il nome
 * unico (indice parziale). Permesso `catalog:write`; nel registro ID e nomi del catalogo.
 */
import { getDb, isUniqueViolation, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CATALOG_SIZE_LIMITS,
  catalogSizeInputSchema,
  catalogSizeLabelInputSchema,
  isSizeItemType,
  isUuid,
  orderSizeOptions,
  sizeGroupFull,
  sizeItemName,
  sizeLabelTaken,
  toFieldErrors,
  type Availability,
  type CatalogItemType,
  type CatalogSizeInput,
  type RecordStatus,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { detachCatalogExtrasTx } from './catalog-extras';

/** Un prodotto del gruppo come lo mostra la scheda «Tamaños». */
export interface CatalogSizeRowDto {
  readonly id: string;
  readonly name: string;
  readonly sizeLabel: string | null;
  readonly priceMinor: number;
  readonly availability: Availability;
  readonly status: RecordStatus;
}

export interface CatalogSizesDto {
  /** `main`: il principale di un gruppo; `size`: un tamaño; `standalone`: un prodotto da solo. */
  readonly role: 'standalone' | 'main' | 'size';
  /** Il tipo ha tamaños (ramos, piante, accessori). */
  readonly typeAllowed: boolean;
  /** Il principale del gruppo (per un tamaño, quello a cui appartiene; altrimenti il prodotto). */
  readonly main: CatalogSizeRowDto;
  /** I tamaños attivi, in ordine di prezzo (il principale escluso). */
  readonly sizes: readonly CatalogSizeRowDto[];
  /** I tamaños archiviati del gruppo (si ripristinano con il principale attivo). */
  readonly archivedSizes: readonly CatalogSizeRowDto[];
  /** Prodotti attivi del gruppo, il principale compreso (al massimo `CATALOG_SIZE_LIMITS.group`). */
  readonly members: number;
  readonly limit: number;
  /** «Aggiungi un tamaño»: chi può scrivere, sul principale attivo con posto nel gruppo. */
  readonly canAdd: boolean;
  /** Per «Usa un prodotto che hai già»: prodotti attivi dello stesso tipo, da soli. */
  readonly linkCandidates: readonly { readonly id: string; readonly name: string }[];
  readonly canWrite: boolean;
}

const rowSelect = {
  id: true,
  name: true,
  sizeLabel: true,
  priceMinor: true,
  availability: true,
  status: true,
} as const;

/** Quanti prodotti offrire per «Usa un prodotto che hai già». */
const LINK_CANDIDATES = 100;

/**
 * La scheda «Tamaños» di un prodotto (anche di un tamaño: mostra il suo gruppo). Un ID di un'altra
 * fioreria risponde 404 con l'evento.
 */
export async function getCatalogSizes(
  ctx: TenantContext,
  itemId: string,
): Promise<CatalogSizesDto> {
  requirePermission(ctx, 'catalog:read');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  const canWrite = hasPermission(ctx, 'catalog:write');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const item = await tx.catalogItem.findFirst({
      where: { id: itemId, tenantId: ctx.tenantId },
      select: { ...rowSelect, type: true, sizeOfItemId: true },
    });
    if (!item) return null;
    const mainId = item.sizeOfItemId ?? item.id;
    const main =
      item.sizeOfItemId === null
        ? item
        : await tx.catalogItem.findFirstOrThrow({
            where: { id: mainId, tenantId: ctx.tenantId },
            select: { ...rowSelect, type: true, sizeOfItemId: true },
          });
    const sizes = await tx.catalogItem.findMany({
      where: { tenantId: ctx.tenantId, sizeOfItemId: mainId },
      select: rowSelect,
    });
    const active = orderSizeOptions(sizes.filter((size) => size.status === 'ACTIVE'));
    const members = (main.status === 'ACTIVE' ? 1 : 0) + active.length;
    const typeAllowed = isSizeItemType(main.type);
    const canAdd = canWrite && typeAllowed && main.status === 'ACTIVE' && !sizeGroupFull(members);
    const linkCandidates = canAdd
      ? await tx.catalogItem.findMany({
          where: {
            tenantId: ctx.tenantId,
            type: main.type,
            status: 'ACTIVE',
            sizeOfItemId: null,
            sizeLabel: null,
            id: { not: mainId },
          },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          take: LINK_CANDIDATES,
          select: { id: true, name: true },
        })
      : [];
    return {
      role: item.sizeOfItemId !== null ? 'size' : sizes.length > 0 ? 'main' : 'standalone',
      typeAllowed,
      main: pickRow(main),
      sizes: active.map(pickRow),
      archivedSizes: sizes.filter((size) => size.status === 'ARCHIVED').map(pickRow),
      members,
      limit: CATALOG_SIZE_LIMITS.group,
      canAdd,
      linkCandidates,
      canWrite,
    } satisfies CatalogSizesDto;
  });
  if (!result) return notFound(ctx, 'CatalogItem', itemId);
  return result;
}

function pickRow(row: CatalogSizeRowDto): CatalogSizeRowDto {
  return {
    id: row.id,
    name: row.name,
    sizeLabel: row.sizeLabel,
    priceMinor: row.priceMinor,
    availability: row.availability,
    status: row.status,
  };
}

interface LockedItem {
  readonly id: string;
  readonly type: CatalogItemType;
  readonly name: string;
  readonly status: RecordStatus;
  readonly sizeOfItemId: string | null;
  readonly sizeLabel: string | null;
}

/** Blocca i prodotti dati (in ordine di ID, così due operazioni non si aspettano a vicenda). */
async function lockItemsTx(
  tx: TransactionClient,
  tenantId: string,
  ids: readonly string[],
): Promise<LockedItem[]> {
  const rows: LockedItem[] = [];
  for (const id of [...new Set(ids)].sort()) {
    const [row] = await tx.$queryRaw<LockedItem[]>`
      SELECT "id", "type"::text AS "type", "name", "status"::text AS "status", "sizeOfItemId",
             "sizeLabel"
      FROM "CatalogItem"
      WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${id}::uuid
      FOR UPDATE`;
    if (row) rows.push(row);
  }
  return rows;
}

/** I nomi del gruppo attivo (il principale compreso) e quanti sono. */
async function activeGroupTx(
  tx: TransactionClient,
  tenantId: string,
  main: LockedItem,
): Promise<{ readonly labels: (string | null)[]; readonly members: number }> {
  const sizes = await tx.catalogItem.findMany({
    where: { tenantId, sizeOfItemId: main.id, status: 'ACTIVE' },
    select: { sizeLabel: true },
  });
  return {
    labels: [main.sizeLabel, ...sizes.map((size) => size.sizeLabel)],
    members: (main.status === 'ACTIVE' ? 1 : 0) + sizes.length,
  };
}

/** Il principale di un gruppo nuovo o esistente: attivo, da solo o principale, del tipo giusto. */
function assertCanBeMain(main: LockedItem): void {
  if (main.sizeOfItemId !== null || !isSizeItemType(main.type)) {
    throw new ConflictError('catalog_size_not_allowed');
  }
  if (main.status !== 'ACTIVE') throw new ConflictError('catalog_size_main_archived');
}

type Missing = { readonly missing: string };

/**
 * «Aggiungi un tamaño» al prodotto `mainId`: una copia del prodotto con il prezzo nuovo (ricetta
 * con le sue caselle e la manodopera, colori, specie, etichette, fornitore; niente foto, SKU, costo,
 * misure né inventario) oppure un prodotto che la fioreria ha già, dello stesso tipo e da solo, che
 * esce dal negozio, dall'evidenza e dalle occasioni. Il principale riceve il suo nome di tamaño se
 * non l'ha ancora.
 */
export async function addCatalogSize(
  ctx: TenantContext,
  mainId: string,
  rawInput: unknown,
): Promise<{ readonly sizeId: string }> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(mainId)) throw new NotFoundError('CatalogItem');
  const parsed = catalogSizeInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input: CatalogSizeInput = parsed.data;

  let result: { readonly sizeId: string } | Missing;
  try {
    result = await withTenantContext(getDb(), ctx, async (tx) => {
      const ids = input.mode === 'link' ? [mainId, input.existingItemId] : [mainId];
      const locked = await lockItemsTx(tx, ctx.tenantId, ids);
      const main = locked.find((row) => row.id === mainId);
      if (!main) return { missing: mainId };
      assertCanBeMain(main);
      const group = await activeGroupTx(tx, ctx.tenantId, main);
      if (sizeGroupFull(group.members)) throw new ConflictError('catalog_size_group_full');
      const mainLabel = main.sizeLabel ?? input.mainLabel;
      if (mainLabel === null) throw new ValidationError({ mainLabel: 'required' });
      const labels = main.sizeLabel === null ? [mainLabel, ...group.labels.slice(1)] : group.labels;
      if (sizeLabelTaken(labels, input.label)) {
        throw new ValidationError({ label: 'size_label_taken' });
      }
      // Il prodotto da collegare, controllato prima di scrivere qualsiasi cosa.
      const existing =
        input.mode === 'link' ? locked.find((row) => row.id === input.existingItemId) : null;
      if (input.mode === 'link') {
        if (!existing) return { missing: input.existingItemId };
        const hasSizes = await tx.catalogItem.count({
          where: { tenantId: ctx.tenantId, sizeOfItemId: existing.id },
        });
        if (
          existing.id === main.id ||
          existing.type !== main.type ||
          existing.status !== 'ACTIVE' ||
          existing.sizeOfItemId !== null ||
          existing.sizeLabel !== null ||
          hasSizes > 0
        ) {
          throw new ConflictError('catalog_size_not_linkable');
        }
      }

      if (main.sizeLabel === null) {
        await tx.catalogItem.update({ where: { id: main.id }, data: { sizeLabel: mainLabel } });
      }
      let sizeId: string;
      let extrasRemoved = 0;
      if (existing) {
        // Un tamaño non è un complemento né ne ha di suoi (M2-2): esce dagli elenchi.
        extrasRemoved = await detachCatalogExtrasTx(tx, ctx.tenantId, existing.id);
        await tx.catalogItem.update({
          where: { id: existing.id },
          // Un tamaño non decide il negozio: fuori da vetrina, evidenza, occasioni e «Disegna il
          // tuo ramo» (CHECK).
          data: {
            sizeOfItemId: main.id,
            sizeLabel: input.label,
            name: sizeItemName(main.name, input.label),
            isOnline: false,
            featuredAt: null,
            occasions: [],
            isDesignerOnline: false,
          },
        });
        sizeId = existing.id;
      } else if (input.mode === 'copy') {
        sizeId = await copyAsSizeTx(tx, ctx, main.id, input.label, input.priceMinor);
      } else {
        return { missing: input.existingItemId };
      }
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.catalogItemSizeAdded,
        entityType: 'CatalogItem',
        entityId: main.id,
        metadata: {
          name: main.name,
          sizeId,
          mode: input.mode,
          ...(main.sizeLabel === null ? { mainLabelSet: true } : {}),
          ...(extrasRemoved > 0 ? { extrasRemoved } : {}),
        },
      });
      return { sizeId };
    });
  } catch (error) {
    // Il nome è già nel gruppo (due aggiunte insieme): lo ripete l'indice unico.
    if (isUniqueViolation(error)) throw new ValidationError({ label: 'size_label_taken' });
    throw error;
  }
  if ('missing' in result) return notFound(ctx, 'CatalogItem', result.missing);
  return result;
}

/** La copia del principale come tamaño nuovo, con la sua ricetta. */
async function copyAsSizeTx(
  tx: TransactionClient,
  ctx: TenantContext,
  mainId: string,
  label: string,
  priceMinor: number,
): Promise<string> {
  const main = await tx.catalogItem.findFirstOrThrow({
    where: { id: mainId, tenantId: ctx.tenantId },
    include: {
      recipe: { include: { lines: { where: { tenantId: ctx.tenantId } } } },
    },
  });
  const created = await tx.catalogItem.create({
    data: {
      tenantId: ctx.tenantId,
      type: main.type,
      currency: main.currency,
      name: sizeItemName(main.name, label),
      description: main.description,
      canonicalFlowerId: main.canonicalFlowerId,
      variety: main.variety,
      colors: main.colors,
      saleUnit: main.saleUnit,
      priceMinor,
      // Il costo di un tamaño non è quello del principale: si compila (o lo dà la ricetta).
      costMinor: null,
      prepMinutes: main.prepMinutes,
      supplierId: main.supplierId,
      tags: main.tags,
      isBuilderEnabled: main.isBuilderEnabled,
      isOnline: false,
      sizeOfItemId: main.id,
      sizeLabel: label,
    },
    select: { id: true },
  });
  if (main.type === 'BOUQUET') {
    const recipe = await tx.bouquetRecipe.create({
      data: {
        tenantId: ctx.tenantId,
        catalogItemId: created.id,
        laborCostMinor: main.recipe?.laborCostMinor ?? null,
        styleTags: main.recipe?.styleTags ?? [],
        notes: main.recipe?.notes ?? null,
        substitutionPolicy: main.recipe?.substitutionPolicy ?? 'ASK_CUSTOMER',
      },
      select: { id: true },
    });
    const lines = main.recipe?.lines ?? [];
    if (lines.length > 0) {
      await tx.bouquetRecipeLine.createMany({
        data: lines.map((line) => ({
          tenantId: ctx.tenantId,
          recipeId: recipe.id,
          ingredientItemId: line.ingredientItemId,
          quantity: line.quantity,
          sortOrder: line.sortOrder,
          customerPicksColor: line.customerPicksColor,
          showOnline: line.showOnline,
        })),
      });
    }
  }
  return created.id;
}

/**
 * «Cambia il nome» di un tamaño o del principale del gruppo. Il nome di un tamaño nel catalogo
 * segue: «Principale · Tamaño».
 */
export async function renameCatalogSize(
  ctx: TenantContext,
  itemId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  const parsed = catalogSizeLabelInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { label } = parsed.data;

  let found: boolean;
  try {
    found = await withTenantContext(getDb(), ctx, async (tx) => {
      const item = await tx.catalogItem.findFirst({
        where: { id: itemId, tenantId: ctx.tenantId },
        select: { id: true, sizeOfItemId: true, sizeLabel: true },
      });
      if (!item) return false;
      if (item.sizeLabel === null) throw new ConflictError('catalog_size_not_allowed');
      const [main] = await lockItemsTx(tx, ctx.tenantId, [item.sizeOfItemId ?? item.id]);
      if (!main) return false;
      const sizes = await tx.catalogItem.findMany({
        where: { tenantId: ctx.tenantId, sizeOfItemId: main.id, status: 'ACTIVE' },
        select: { id: true, sizeLabel: true },
      });
      const others = [
        ...(main.id === item.id ? [] : [main.sizeLabel]),
        ...sizes.filter((size) => size.id !== item.id).map((size) => size.sizeLabel),
      ];
      if (sizeLabelTaken(others, label)) throw new ValidationError({ label: 'size_label_taken' });
      if (item.sizeLabel === label) return true;
      const name = item.sizeOfItemId !== null ? sizeItemName(main.name, label) : undefined;
      await tx.catalogItem.update({
        where: { id: item.id },
        data: { sizeLabel: label, ...(name ? { name } : {}) },
      });
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.catalogItemUpdated,
        entityType: 'CatalogItem',
        entityId: item.id,
        metadata: {
          name: name ?? main.name,
          changes: { sizeLabel: { from: item.sizeLabel, to: label } },
        },
      });
      return true;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ label: 'size_label_taken' });
    throw error;
  }
  if (!found) await notFound(ctx, 'CatalogItem', itemId);
}

/**
 * «Togli dai tamaños»: il prodotto torna da solo (fuori dal negozio, come già era) e tiene il suo
 * nome. Quando il gruppo resta senza tamaños (nemmeno archiviati), il principale perde il suo nome
 * di tamaño.
 */
export async function removeCatalogSize(ctx: TenantContext, sizeId: string): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(sizeId)) throw new NotFoundError('CatalogItem');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const size = await tx.catalogItem.findFirst({
      where: { id: sizeId, tenantId: ctx.tenantId },
      select: { id: true, sizeOfItemId: true },
    });
    if (!size) return false;
    if (size.sizeOfItemId === null) throw new ConflictError('catalog_size_not_allowed');
    const [main] = await lockItemsTx(tx, ctx.tenantId, [size.sizeOfItemId]);
    if (!main) return false;
    await tx.catalogItem.update({
      where: { id: size.id },
      data: { sizeOfItemId: null, sizeLabel: null },
    });
    const left = await tx.catalogItem.count({
      where: { tenantId: ctx.tenantId, sizeOfItemId: main.id },
    });
    if (left === 0) {
      await tx.catalogItem.update({ where: { id: main.id }, data: { sizeLabel: null } });
    }
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.catalogItemSizeRemoved,
      entityType: 'CatalogItem',
      entityId: main.id,
      metadata: { name: main.name, sizeId: size.id, ...(left === 0 ? { groupEnded: true } : {}) },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'CatalogItem', sizeId);
}
