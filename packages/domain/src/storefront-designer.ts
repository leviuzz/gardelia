/**
 * «Disegna il tuo ramo» (marketplace M9-1): chi compra compone il suo ramo nella vetrina con i
 * fiori, il verde, la carta o il vaso e i nastri che la fioreria offre, uno per uno (un consenso per
 * articolo, `CatalogItem.isDesignerOnline`). Qui le regole pure: cosa si può offrire, il cookie del
 * disegno, il colore di carta e nastro, il nome e la descrizione della riga nella lingua del mercato.
 *
 * Composizione e prezzo sono quelli del Diseñador (`builder.ts`) così come sono: `checkComposition`
 * e `priceBouquet`, con la manodopera della fioreria. Il prezzo lo calcola `priceBouquet` nel browser
 * per l'anteprima e nel server per l'ordine, dai prezzi di listino di quel momento: dal cookie
 * arrivano solo ID, quantità e colori.
 */
import { z } from 'zod';
import {
  BUILDER_COMPONENT_TYPES,
  BUILDER_LIMITS,
  builderRoleOf,
  isColorChoiceRole,
  type BuilderRole,
} from './builder';
import type { CatalogItemType, RecordStatus } from './catalog';
import { CATALOG_COLOR_LABELS, isCatalogColor, type CatalogColor } from './colors';
import type { SupportedLocale } from './i18n';
import { isUuid } from './ids';
import { checkboxField } from './validation';

export const DESIGNER_LIMITS = {
  /** Righe e quantità per riga: le stesse del Diseñador. */
  lines: BUILDER_LIMITS.lines,
  quantityMax: BUILDER_LIMITS.quantityMax,
  /** Rami uguali dello stesso disegno in un ordine. */
  bouquetsMax: 10,
  /** Articoli offerti in una fioreria (la pagina li mostra tutti, per tipo). */
  offeredMax: 150,
  /** La descrizione della riga dell'ordine («Ramo personalizado: 12 Rosa roja, …»). */
  description: 160,
} as const;

/** Cosa si può offrire: i componenti del Diseñador (fiori, verde, carta, vasi, nastri e accessori). */
export const DESIGNER_ITEM_TYPES = BUILDER_COMPONENT_TYPES;

export function isDesignerItemType(type: CatalogItemType): boolean {
  return (DESIGNER_ITEM_TYPES as readonly CatalogItemType[]).includes(type);
}

export type DesignerItemProblem =
  'designer_item_type' | 'designer_item_archived' | 'designer_item_size' | 'designer_item_no_photo';

/**
 * Perché questo articolo non si può offrire in «Disegna il tuo ramo», o null se si può: un componente
 * del Diseñador, attivo, non una misura (M2-1), con almeno una foto (chi compra sceglie dalle foto).
 */
export function designerItemProblem(item: {
  readonly type: CatalogItemType;
  readonly status: RecordStatus;
  readonly sizeOfItemId: string | null;
  readonly photoCount: number;
}): DesignerItemProblem | null {
  if (!isDesignerItemType(item.type)) return 'designer_item_type';
  if (item.status !== 'ACTIVE') return 'designer_item_archived';
  if (item.sizeOfItemId !== null) return 'designer_item_size';
  if (item.photoCount < 1) return 'designer_item_no_photo';
  return null;
}

/** Cosa può fare la fioreria con un articolo in «Disegna il tuo ramo» (catalogo, ADR-102). */
export type DesignerItemAccess = 'manage' | 'withdrawOnly' | 'none';

/**
 * Offrire un articolo vuole «Disegna il tuo ramo» nel livello; senza (un livello «Attivo» più basso)
 * un articolo già offerto si può solo togliere, come l'interruttore delle Impostazioni; senza il
 * Designer nel livello non c'è niente da mostrare (la vetrina lo spegne da sola).
 */
export function designerItemAccess(input: {
  readonly bouquetBuilder: boolean;
  readonly storefrontDesigner: boolean;
  readonly isDesignerOnline: boolean;
}): DesignerItemAccess {
  if (!input.bouquetBuilder) return 'none';
  if (input.storefrontDesigner) return 'manage';
  return input.isDesignerOnline ? 'withdrawOnly' : 'none';
}

/** I passi della pagina, nell'ordine: fiori, verde, carta o vaso, nastri e accessori. */
export const DESIGNER_STEPS = [
  'FLOWER',
  'FOLIAGE',
  'PACKAGING',
  'ACCESSORY',
] as const satisfies readonly BuilderRole[];
export type DesignerStep = (typeof DESIGNER_STEPS)[number];

/** Il passo di un articolo (lo stesso ruolo del Diseñador: un vaso sta con la carta). */
export function designerStepOf(type: CatalogItemType): DesignerStep | null {
  return builderRoleOf(type);
}

// -----------------------------------------------------------------------------
// Il colore di carta, vaso e nastro
// -----------------------------------------------------------------------------

/**
 * Il colore che vale per una riga del disegno, dai colori di adesso dell'articolo. A differenza del
 * Diseñador (dove il fiorista deve sceglierlo), chi compra può lasciarlo alla fioreria: con più
 * colori, un colore assente o che l'articolo non ha vale «sceglie la fioreria» (null), mai un
 * errore. Con un colore solo vale quello; per fiori e verde nessuno.
 */
export function resolveDesignerColor(
  role: BuilderRole,
  itemColors: readonly string[],
  requested: CatalogColor | null,
): CatalogColor | null {
  if (!isColorChoiceRole(role)) return null;
  const colors = itemColors.filter(isCatalogColor);
  if (colors.length === 0) return null;
  if (colors.length === 1) return colors[0] ?? null;
  return requested !== null && colors.includes(requested) ? requested : null;
}

// -----------------------------------------------------------------------------
// Il cookie del disegno
// -----------------------------------------------------------------------------

/**
 * Il disegno di chi compra resta in un cookie per fioreria (percorso `/f/<slug>`), 30 giorni, finché
 * non ordina: niente bozze nel database. Solo ID, quantità e colori, mai prezzi o nomi.
 */
export const STOREFRONT_DESIGN_COOKIE = 'gardelia_design';
export const STOREFRONT_DESIGN_DAYS = 30;
const DESIGN_VERSION = 'd1';

export interface DesignLine {
  readonly itemId: string;
  readonly quantity: number;
  /** Il colore scelto per carta, vaso o nastro; null = sceglie la fioreria (o non serve). */
  readonly color: CatalogColor | null;
}

export interface StoreDesign {
  /** Quanti rami così vanno nel pedido (1–10); 0 = ancora da aggiungere. */
  readonly bouquets: number;
  readonly lines: readonly DesignLine[];
}

export const EMPTY_DESIGN: StoreDesign = { bouquets: 0, lines: [] };

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.trunc(Number.isFinite(value) ? value : min), max));
}

/**
 * Il cookie: `d1.<rami>.<id>~<quantità>[~<colore>].<id>~<quantità>…`. Un valore rovinato non è un
 * errore: le parti sbagliate si scartano, i doppioni pure, le quantità si fermano a 300, le righe a
 * 30 e i rami a 10; un colore sconosciuto vale «sceglie la fioreria».
 */
export function parseDesign(raw: unknown): StoreDesign {
  if (typeof raw !== 'string') return EMPTY_DESIGN;
  const [version, rawBouquets, ...parts] = raw.split('.');
  if (version !== DESIGN_VERSION || rawBouquets === undefined) return EMPTY_DESIGN;
  const bouquetsNumber = Number(rawBouquets);
  const bouquets = Number.isInteger(bouquetsNumber)
    ? clampInt(bouquetsNumber, 0, DESIGNER_LIMITS.bouquetsMax)
    : 0;
  const lines: DesignLine[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const [itemId, rawQuantity, rawColor] = part.split('~');
    const quantity = Number(rawQuantity);
    if (!isUuid(itemId) || seen.has(itemId) || !Number.isInteger(quantity) || quantity < 1) {
      continue;
    }
    seen.add(itemId);
    lines.push({
      itemId,
      quantity: Math.min(quantity, DESIGNER_LIMITS.quantityMax),
      color: rawColor !== undefined && isCatalogColor(rawColor) ? rawColor : null,
    });
    if (lines.length === DESIGNER_LIMITS.lines) break;
  }
  return { bouquets: lines.length > 0 ? bouquets : 0, lines };
}

/** Il valore del cookie; stringa vuota per un disegno vuoto (il cookie si cancella). */
export function serializeDesign(design: StoreDesign): string {
  if (design.lines.length === 0) return '';
  const parts = design.lines.map((line) =>
    line.color
      ? `${line.itemId}~${line.quantity}~${line.color}`
      : `${line.itemId}~${line.quantity}`,
  );
  return [
    DESIGN_VERSION,
    String(clampInt(design.bouquets, 0, DESIGNER_LIMITS.bouquetsMax)),
    ...parts,
  ].join('.');
}

/**
 * Mette un articolo nel disegno con la quantità data (0 lo toglie) e il colore. `replaces`: gli
 * articoli che questo sostituisce (carta e vaso sono uno solo: scegliere una carta toglie quella di
 * prima). Con 30 righe un articolo nuovo non entra: `full` lo dice a chi compra. Un disegno senza
 * righe non è più nel pedido.
 */
export function setDesignLine(
  design: StoreDesign,
  change: {
    readonly itemId: string;
    readonly quantity: number;
    readonly color?: CatalogColor | null;
    readonly replaces?: readonly string[];
  },
): { readonly design: StoreDesign; readonly full: boolean } {
  const quantity = clampInt(change.quantity, 0, DESIGNER_LIMITS.quantityMax);
  const replaced = new Set((change.replaces ?? []).filter((id) => id !== change.itemId));
  const kept = design.lines.filter((line) => !replaced.has(line.itemId));
  const current = kept.find((line) => line.itemId === change.itemId);
  let lines: DesignLine[];
  if (quantity === 0) {
    lines = kept.filter((line) => line.itemId !== change.itemId);
  } else if (current) {
    lines = kept.map((line) =>
      line.itemId === change.itemId
        ? {
            itemId: line.itemId,
            quantity,
            color: change.color === undefined ? line.color : change.color,
          }
        : line,
    );
  } else if (kept.length >= DESIGNER_LIMITS.lines) {
    return { design, full: true };
  } else {
    lines = [...kept, { itemId: change.itemId, quantity, color: change.color ?? null }];
  }
  return {
    design: { bouquets: lines.length > 0 ? design.bouquets : 0, lines },
    full: false,
  };
}

/**
 * «Pedir de nuevo» (M9-1): il disegno di un ramo disegnato da chi compra, dalla fotografia della sua
 * riga d'ordine (`builder.origin = 'STOREFRONT'`, i componenti con quantità e colore), con tanti
 * rami quanti ne aveva l'ordine. Con le regole del cookie: le parti rovinate si scartano. Null per
 * le altre righe.
 */
export function designFromOrderSnapshot(snapshot: unknown, bouquets: number): StoreDesign | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const value = snapshot as { builder?: unknown; components?: unknown };
  const builder = value.builder as { origin?: unknown } | null | undefined;
  if (!builder || typeof builder !== 'object' || builder.origin !== 'STOREFRONT') return null;
  if (!Array.isArray(value.components)) return null;
  const parts: string[] = [];
  for (const component of value.components as unknown[]) {
    if (!component || typeof component !== 'object') continue;
    const { catalogItemId, quantity, color } = component as {
      catalogItemId?: unknown;
      quantity?: unknown;
      color?: unknown;
    };
    if (typeof catalogItemId !== 'string' || typeof quantity !== 'number') continue;
    parts.push(
      typeof color === 'string'
        ? `${catalogItemId}~${quantity}~${color}`
        : `${catalogItemId}~${quantity}`,
    );
  }
  const design = parseDesign(
    [DESIGN_VERSION, String(clampInt(bouquets, 1, DESIGNER_LIMITS.bouquetsMax)), ...parts].join(
      '.',
    ),
  );
  return design.lines.length > 0 ? design : null;
}

/**
 * «Pedir de nuevo» (M9-1) rimette il ramo di un ordine nel disegno, che è uno solo: sostituisce un
 * ramo diverso che chi compra stava disegnando (il modulo d'ordine lo dice). Vero se `current` ha
 * righe diverse da quelle di `next`; i rami nel pedido non contano.
 */
export function replacesDesignInProgress(current: StoreDesign, next: StoreDesign): boolean {
  if (current.lines.length === 0) return false;
  const lines = (design: StoreDesign) => serializeDesign({ bouquets: 1, lines: design.lines });
  return lines(current) !== lines(next);
}

/** Quanti rami così vanno nel pedido (0 = toglierlo dal pedido, il disegno resta). */
export function setDesignBouquets(design: StoreDesign, bouquets: number): StoreDesign {
  if (design.lines.length === 0) return EMPTY_DESIGN;
  return { bouquets: clampInt(bouquets, 0, DESIGNER_LIMITS.bouquetsMax), lines: design.lines };
}

// -----------------------------------------------------------------------------
// Il modulo d'ordine e le Impostazioni del negozio
// -----------------------------------------------------------------------------

/**
 * Il ramo disegnato nel modulo d'ordine: il campo nascosto `design` (lo stesso formato del cookie) e
 * `designTotal`, il totale per ramo in unità minime che chi compra ha visto. Il servizio ricalcola
 * tutto e si ferma se il totale non è quello visto. Senza disegno (o con un disegno fuori dal
 * pedido) null.
 */
export const designOrderField = z.preprocess(
  (value) => {
    if (Array.isArray(value)) value = value[0];
    const design = parseDesign(typeof value === 'string' ? value.trim() : value);
    return design.lines.length > 0 && design.bouquets > 0 ? design : null;
  },
  z.custom<StoreDesign | null>((value) => value === null || typeof value === 'object'),
);

/** Il totale per ramo che ha visto chi compra (unità minime), o null se manca. */
export const designSeenTotalField = z.preprocess((value) => {
  if (Array.isArray(value)) value = value[0];
  if (typeof value !== 'string' || value.trim() === '') return null;
  const amount = Number(value.trim());
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}, z.number().int().nonnegative().nullable());

export interface StoreDesignerInput {
  readonly enabled: boolean;
}

/** Il servizio rivalida sempre quello che arriva. */
export const storeDesignerInputSchema = z.object({ enabled: z.boolean() });

/** La scheda «Disegna il tuo ramo» di Impostazioni → Negozio online. */
export const storeDesignerFormSchema = z
  .object({ enabled: checkboxField() })
  .transform((value): StoreDesignerInput => ({ enabled: value.enabled }));

// -----------------------------------------------------------------------------
// La riga dell'ordine
// -----------------------------------------------------------------------------

const DESIGNER_WORDS: Readonly<Record<SupportedLocale, { readonly title: string }>> = {
  'es-MX': { title: 'Ramo personalizado' },
  'it-IT': { title: 'Bouquet personalizzato' },
  'en-US': { title: 'Custom bouquet' },
};

/** Il nome del ramo disegnato da chi compra (disegno e riga), nella lingua del mercato. */
export function designerBouquetName(locale: SupportedLocale): string {
  return DESIGNER_WORDS[locale].title;
}

/**
 * «Ramo personalizado: 12 Rosa roja, 3 Eucalipto, Papel coreano (rosa)», nella lingua del mercato,
 * entro 160 caratteri (se serve, la fine diventa «…»): la ricetta completa resta nella fotografia
 * della riga.
 */
export function designerLineDescription(
  components: readonly {
    readonly name: string;
    readonly quantity: number;
    readonly color: CatalogColor | null;
  }[],
  locale: SupportedLocale,
): string {
  const parts = components.map((component) => {
    const color = component.color
      ? ` (${CATALOG_COLOR_LABELS[locale][component.color].toLocaleLowerCase(locale)})`
      : '';
    return `${component.quantity} ${component.name.trim()}${color}`;
  });
  const full = `${DESIGNER_WORDS[locale].title}: ${parts.join(', ')}`;
  if (full.length <= DESIGNER_LIMITS.description) return full;
  return `${full.slice(0, DESIGNER_LIMITS.description - 1).trimEnd()}…`;
}
