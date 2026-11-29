/**
 * I complementi di un prodotto (marketplace M2-2, ADR-091): gli accessori e i floreros che la
 * fioreria propone con un ramo, una pianta o dei fiori («Complementos» nella pagina del prodotto e
 * «Agrega a tu pedido» nel modulo d'ordine). Qui le regole pure: chi può averli, cosa può esserlo,
 * quanti, l'ordine e i suggeriti del modulo d'ordine.
 *
 * Un gruppo di tamaños (M2-1) ha i complementi del principale: la pagina del prodotto è la sua.
 */
import { z } from 'zod';
import { movePhotoId } from './storefront';
import { toTrimmedString } from './validation';

export const CATALOG_EXTRA_LIMITS = {
  /** Complementi per prodotto (PROPOSTO M2-2). */
  perItem: 6,
  /** Suggeriti in «Agrega a tu pedido» del modulo d'ordine. */
  suggested: 6,
} as const;

/** I prodotti che hanno complementi: quelli che si regalano. */
export const EXTRA_OWNER_TYPES = ['BOUQUET', 'PLANT', 'CUT_FLOWER'] as const;
/** Cosa può essere un complemento: accessori (globo, chocolates, peluche) e floreros. */
export const EXTRA_ITEM_TYPES = ['ACCESSORY', 'CONTAINER'] as const;

export function canHaveExtras(type: string): boolean {
  return (EXTRA_OWNER_TYPES as readonly string[]).includes(type);
}

export function canBeExtra(type: string): boolean {
  return (EXTRA_ITEM_TYPES as readonly string[]).includes(type);
}

export type CatalogExtraProblem =
  | 'catalog_extra_on_size'
  | 'catalog_extra_not_allowed'
  | 'catalog_extra_self'
  | 'catalog_extra_not_extra'
  | 'catalog_extra_already'
  | 'catalog_extra_full';

interface ExtraSide {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly sizeOfItemId: string | null;
}

/**
 * Perché `extra` non può diventare un complemento di `owner` (che ha già `existing`), o null. Un
 * tamaño non ha complementi suoi (sono del principale) e non è un complemento: lo è il principale
 * del suo gruppo.
 */
export function catalogExtraProblem(
  owner: ExtraSide,
  extra: ExtraSide,
  existing: readonly string[],
): CatalogExtraProblem | null {
  if (owner.sizeOfItemId !== null) return 'catalog_extra_on_size';
  if (!canHaveExtras(owner.type) || owner.status !== 'ACTIVE') return 'catalog_extra_not_allowed';
  if (extra.id === owner.id) return 'catalog_extra_self';
  if (!canBeExtra(extra.type) || extra.status !== 'ACTIVE' || extra.sizeOfItemId !== null) {
    return 'catalog_extra_not_extra';
  }
  if (existing.includes(extra.id)) return 'catalog_extra_already';
  if (existing.length >= CATALOG_EXTRA_LIMITS.perItem) return 'catalog_extra_full';
  return null;
}

/** «Agregar complemento»: il prodotto scelto dall'elenco. */
export const catalogExtraInputSchema = z.object({
  extraItemId: z.uuid({ error: 'invalid_option' }),
});
export type CatalogExtraInput = z.infer<typeof catalogExtraInputSchema>;

export const catalogExtraFormSchema = z.object({
  extraItemId: z.preprocess(toTrimmedString, z.uuid({ error: 'required' })),
});

/** Le frecce ←/→ della scheda «Complementi». */
export const CATALOG_EXTRA_MOVES = ['earlier', 'later'] as const;
export type CatalogExtraMove = (typeof CATALOG_EXTRA_MOVES)[number];

export function isCatalogExtraMove(value: unknown): value is CatalogExtraMove {
  return typeof value === 'string' && (CATALOG_EXTRA_MOVES as readonly string[]).includes(value);
}

/** Il nuovo ordine dei complementi, o null se il complemento non c'è (ai bordi resta com'è). */
export function moveCatalogExtra(
  order: readonly string[],
  extraItemId: string,
  move: CatalogExtraMove,
): string[] | null {
  return movePhotoId(order, extraItemId, move);
}

/**
 * «Agrega a tu pedido» del modulo d'ordine: i complementi dei prodotti nel carrello, nell'ordine
 * del carrello e poi in quello della fioreria, senza doppioni, solo se ordinabili e non già nel
 * carrello, al massimo 6.
 */
export function suggestedExtras(input: {
  readonly cartItemIds: readonly string[];
  readonly extrasByOwner: ReadonlyMap<string, readonly string[]>;
  readonly orderable: ReadonlySet<string>;
}): string[] {
  const inCart = new Set(input.cartItemIds);
  const picked: string[] = [];
  for (const ownerId of input.cartItemIds) {
    for (const extraId of input.extrasByOwner.get(ownerId) ?? []) {
      if (picked.length === CATALOG_EXTRA_LIMITS.suggested) return picked;
      if (inCart.has(extraId) || picked.includes(extraId) || !input.orderable.has(extraId)) {
        continue;
      }
      picked.push(extraId);
    }
  }
  return picked;
}
