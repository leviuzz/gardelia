/**
 * Righe di preventivi e ordini (ORD-01, ADR-054): prezzo, costo, distinta e snapshot si calcolano
 * SOLO qui, sul server, dal catalogo del tenant. Il client invia soltanto ID e quantità.
 *
 * Funzioni interne, NON esportate da `@floral/core`: lavorano dentro una transazione già aperta
 * con il contesto del tenant e presuppongono permessi (ed eventuale piano) già verificati.
 */
import type { Prisma, TransactionClient } from '@floral/db';
import {
  BUILDER_PRICING_VERSION,
  PRICING_ENGINE_VERSION,
  catalogItemDisplayName,
  effectiveSizeLabel,
  catalogLineDescription,
  colorChoiceLines,
  colorChoiceTag,
  colorChoicesText,
  computeRecipeCosting,
  isCatalogColor,
  resolveColorChoices,
  type ColorChoice,
  type SaleUnit,
  type SupportedLocale,
} from '@floral/domain';
import type { TenantContext } from '../context';
import { ConflictError, ValidationError } from '../errors';
import { designCoverTx } from './design-covers';
import {
  laborFee,
  loadComponents,
  priceComponents,
  type PricedComponent,
} from './builder-internals';

/** Ingrediente nello snapshot di una riga (distinta al momento in cui la riga è nata). */
export interface RecipeLineSnapshot {
  /**
   * Prodotto del catalogo dell'ingrediente, per scaricarlo dall'inventario quando l'ordine è pronto
   * (ADR-071). Assente nelle righe nate prima: allora vale la ricetta attuale del ramo.
   */
  readonly catalogItemId?: string;
  readonly name: string;
  readonly variety: string | null;
  readonly quantity: number;
  readonly saleUnit: SaleUnit;
  /** Colore di carta, vaso o nastro scelto nel Builder. */
  readonly color?: string | null;
  /** Il fiore concordato all'inizio, se poi è stato sostituito nel pedido (ADR-081). */
  readonly replaces?: { readonly name: string; readonly variety: string | null };
}

/**
 * La distinta da mostrare (preventivo, ordine): nome, varietà, quantità e colore, senza gli ID dei
 * prodotti, che nello snapshot servono solo allo scarico dell'inventario (ADR-071).
 */
export function recipeForDisplay(
  recipe: readonly Omit<RecipeLineSnapshot, 'catalogItemId'>[] | undefined,
): Omit<RecipeLineSnapshot, 'catalogItemId'>[] | null {
  if (!recipe) return null;
  return recipe.map((line) => ({
    name: line.name,
    variety: line.variety,
    quantity: line.quantity,
    saleUnit: line.saleUnit,
    ...(line.color !== undefined ? { color: line.color } : {}),
    ...(line.replaces ? { replaces: line.replaces } : {}),
  }));
}

/** Durata e raggio di un servizio come concordati nella riga (ADR-081); null se non detti. */
export interface LineServiceInfo {
  readonly durationMinutes: number | null;
  readonly radiusKm: number | null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Il servizio di una riga, dallo snapshot (`item`): null per i prodotti e per le righe di prima. */
export function serviceForDisplay(item: unknown): LineServiceInfo | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as { serviceDurationMinutes?: unknown; serviceRadiusKm?: unknown };
  const durationMinutes = positiveInt(record.serviceDurationMinutes);
  const radiusKm = positiveInt(record.serviceRadiusKm);
  return durationMinutes === null && radiusKm === null ? null : { durationMinutes, radiusKm };
}

/** Riga pronta da inserire, con la quantità decisa da chi la aggiunge. */
export interface LineDraft {
  readonly kind: 'CATALOG_ITEM' | 'CUSTOM' | 'BUILDER';
  readonly catalogItemId: string | null;
  readonly bouquetConfigurationId: string | null;
  /** Immagine del ramo del disegno, se già generata (ADR-035). */
  readonly previewJobId: string | null;
  /** Foto vera del ramo caricata dalla fioreria: si mostra al posto dell'anteprima (ADR-052). */
  readonly bouquetPhotoId: string | null;
  readonly description: string;
  readonly unitPriceMinor: number;
  /** NULL se il costo non è compilato. */
  readonly unitCostMinor: number | null;
  readonly snapshot: Prisma.InputJsonValue;
  /** Nome per il registro di audit. */
  readonly itemName: string;
}

/** Le scelte di colore di chi compra, per una riga del catalogo nata da un ordine online. */
export interface CatalogLineChoices {
  /** Le scelte arrivate dal carrello (`tag` dell'ingrediente e colore), già lette dal dominio. */
  readonly choices: readonly ColorChoice[];
  /** La lingua del mercato della fioreria: la descrizione della riga la legge chi compra. */
  readonly locale: SupportedLocale;
}

/**
 * Articolo ATTIVO e non esaurito del catalogo del tenant, con lo snapshot di nome, tipo e (per i
 * ramos) distinta e costo calcolato dalla ricetta. Il nome è quello da mostrare (con il tamaño,
 * M2-1). Con `options` (ordine online) i colori scelti valgono solo sulle righe della ricetta di oggi
 * che li permettono, fra i colori di oggi dell'ingrediente: il resto lo decide la fioreria, mai un
 * errore, mai un prezzo diverso.
 */
export async function catalogLineDraft(
  tx: TransactionClient,
  // Basta la fioreria: lo usano anche gli ordini del cliente online, senza un membro (ADR-067).
  scope: { readonly tenantId: string },
  catalogItemId: string,
  options?: CatalogLineChoices,
): Promise<LineDraft> {
  const item = await tx.catalogItem.findFirst({
    where: { id: catalogItemId, tenantId: scope.tenantId, status: 'ACTIVE' },
    include: {
      // Il principale di un gruppo porta il suo nome di tamaño solo con tamaños attivi.
      _count: { select: { sizes: { where: { status: 'ACTIVE' } } } },
      recipe: {
        include: {
          lines: {
            where: { tenantId: scope.tenantId },
            include: { ingredient: true },
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          },
        },
      },
    },
  });
  if (!item) throw new ValidationError({ catalogItemId: 'invalid_option' });
  if (item.availability === 'OUT_OF_STOCK') {
    throw new ValidationError({ catalogItemId: 'item_unavailable' });
  }

  let unitCostMinor = item.costMinor;
  let recipe: RecipeLineSnapshot[] | undefined;
  let choicesText: string | null = null;
  if (item.type === 'BOUQUET' && item.recipe) {
    const choiceLines = colorChoiceLines(item.recipe.lines);
    const chosen = resolveColorChoices(choiceLines, options?.choices ?? []);
    if (options && chosen.size > 0) {
      choicesText = colorChoicesText(
        choiceLines.flatMap((line) => {
          const color = chosen.get(line.ingredientId);
          return color ? [{ name: line.name, color }] : [];
        }),
        options.locale,
      );
    }
    recipe = item.recipe.lines.map((line) => {
      const color = chosen.get(line.ingredientItemId);
      return {
        catalogItemId: line.ingredientItemId,
        name: line.ingredient.name,
        variety: line.ingredient.variety,
        quantity: line.quantity,
        saleUnit: line.ingredient.saleUnit,
        // Il colore scelto da chi compra (M2-1), come quello del Diseñador.
        ...(color ? { color } : {}),
      };
    });
    const costing = computeRecipeCosting({
      salePriceMinor: item.priceMinor,
      laborCostMinor: item.recipe.laborCostMinor,
      lines: item.recipe.lines.map((line) => ({
        quantity: line.quantity,
        unitPriceMinor: line.ingredient.priceMinor,
        unitCostMinor: line.ingredient.costMinor,
      })),
    });
    unitCostMinor = costing.totalCostMinor;
  }
  const sizing = { ...item, activeSizes: item._count.sizes };
  const displayName = catalogItemDisplayName(sizing);
  const sizeLabel = effectiveSizeLabel(sizing);
  const snapshot = {
    version: 1,
    engine: PRICING_ENGINE_VERSION,
    item: {
      name: displayName,
      variety: item.variety,
      sku: item.sku,
      type: item.type,
      saleUnit: item.saleUnit,
      availability: item.availability,
      // Il tamaño (M2-1): il nome del tamaño, per chi rilegge la riga.
      ...(sizeLabel !== null ? { sizeLabel } : {}),
      // Servizi (ADR-081): durata e fin dove arriva, come concordati con il cliente.
      ...(item.serviceDurationMinutes !== null
        ? { serviceDurationMinutes: item.serviceDurationMinutes }
        : {}),
      ...(item.serviceRadiusKm !== null ? { serviceRadiusKm: item.serviceRadiusKm } : {}),
    },
    ...(recipe ? { recipe } : {}),
  };
  return {
    kind: 'CATALOG_ITEM',
    catalogItemId: item.id,
    bouquetConfigurationId: null,
    previewJobId: null,
    bouquetPhotoId: null,
    description: catalogLineDescription({ displayName, variety: item.variety, choicesText }),
    unitPriceMinor: item.priceMinor,
    unitCostMinor,
    snapshot: snapshot as unknown as Prisma.InputJsonValue,
    itemName: displayName,
  };
}

/**
 * I colori scelti da chi compra in una riga nata da un ordine online (M2-1), dalla sua fotografia:
 * per «Pedir de nuevo». Il carrello li rimette, e l'ordine nuovo li ricontrolla tutti.
 */
export function snapshotColorChoices(snapshot: unknown): ColorChoice[] {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const recipe = (snapshot as { recipe?: unknown }).recipe;
  if (!Array.isArray(recipe)) return [];
  return recipe.flatMap((line: unknown) => {
    if (!line || typeof line !== 'object') return [];
    const { catalogItemId, color } = line as { catalogItemId?: unknown; color?: unknown };
    if (typeof catalogItemId !== 'string' || typeof color !== 'string' || !isCatalogColor(color)) {
      return [];
    }
    return [{ tag: colorChoiceTag(catalogItemId), color }];
  });
}

/** Riga libera con il prezzo del fiorista (consegna speciale, allestimento…). */
export function customLineDraft(input: {
  readonly description: string;
  readonly unitPrice: number;
}): LineDraft {
  return {
    kind: 'CUSTOM',
    catalogItemId: null,
    bouquetConfigurationId: null,
    previewJobId: null,
    bouquetPhotoId: null,
    description: input.description,
    unitPriceMinor: input.unitPrice,
    unitCostMinor: null,
    snapshot: { version: 1, engine: PRICING_ENGINE_VERSION } as Prisma.InputJsonValue,
    itemName: input.description,
  };
}

/**
 * Ramo composto nel Diseñador: prezzo ricalcolato ADESSO dal catalogo, distinta esatta nello
 * snapshot e la copertina del disegno (ADR-098: la foto vera o un'immagine dell'IA, quella scelta
 * o automatica), che resta con la riga anche se poi il disegno cambia. `null` se il disegno non
 * c'è (o è archiviato); `builder_configuration_outdated` se il catalogo è cambiato e il disegno non
 * è più valido.
 */
export async function configurationLineDraft(
  tx: TransactionClient,
  ctx: TenantContext,
  configurationId: string,
): Promise<LineDraft | null> {
  // Il ramo disegnato da un cliente nella vetrina (M9-1) vive solo nel suo ordine.
  const config = await tx.bouquetConfiguration.findFirst({
    where: { id: configurationId, tenantId: ctx.tenantId, status: 'ACTIVE', origin: 'SHOP' },
    include: { lines: { where: { tenantId: ctx.tenantId } } },
  });
  if (!config) return null;

  let components: PricedComponent[];
  try {
    components = await loadComponents(
      tx,
      ctx,
      config.lines.map((line) => ({
        catalogItemId: line.catalogItemId,
        quantity: line.quantity,
        color: line.color,
      })),
    );
  } catch (error) {
    // Il disegno è stato salvato valido: se ora non lo è, il catalogo è cambiato.
    if (error instanceof ValidationError) throw new ConflictError('builder_configuration_outdated');
    throw error;
  }
  const pricing = priceComponents(components, await laborFee(tx, ctx));
  const cover = await designCoverTx(tx, ctx, config.id);

  const snapshot = {
    version: 1,
    engine: BUILDER_PRICING_VERSION,
    builder: {
      configurationId: config.id,
      name: config.name,
      style: config.style,
      size: config.size,
      componentsMinor: pricing.componentsMinor,
      laborMinor: pricing.laborMinor,
    },
    recipe: components.map((component) => ({
      name: component.item.name,
      variety: component.item.variety,
      quantity: component.quantity,
      saleUnit: component.item.saleUnit,
      color: component.color,
    })),
    components: components.map((component) => ({
      catalogItemId: component.item.id,
      name: component.item.name,
      variety: component.item.variety,
      role: component.role,
      quantity: component.quantity,
      color: component.color,
      saleUnit: component.item.saleUnit,
      unitPriceMinor: component.item.priceMinor,
      availability: component.item.availability,
    })),
  };
  return {
    kind: 'BUILDER',
    catalogItemId: null,
    bouquetConfigurationId: config.id,
    // Solo la copertina; resta con la riga anche se poi il disegno cambia (ADR-035, ADR-098).
    previewJobId: cover?.kind === 'AI' ? cover.jobId : null,
    bouquetPhotoId: cover?.kind === 'PHOTO' ? cover.photoId : null,
    description: config.name,
    unitPriceMinor: pricing.totalMinor,
    // Costo dei materiali: l'armado è un ricavo del fiorista, non un costo stimato.
    unitCostMinor: pricing.estimatedCostMinor,
    snapshot: snapshot as unknown as Prisma.InputJsonValue,
    itemName: config.name,
  };
}

/** Campi comuni della riga da inserire, per `quoteLine.create` e `orderLine.create`. */
export function lineRowData(draft: LineDraft, quantity: number, sortOrder: number) {
  return {
    kind: draft.kind,
    catalogItemId: draft.catalogItemId,
    bouquetConfigurationId: draft.bouquetConfigurationId,
    previewJobId: draft.previewJobId,
    bouquetPhotoId: draft.bouquetPhotoId,
    description: draft.description,
    quantity,
    unitPriceMinor: draft.unitPriceMinor,
    unitCostMinor: draft.unitCostMinor,
    lineTotalMinor: quantity * draft.unitPriceMinor,
    snapshot: draft.snapshot,
    sortOrder,
  };
}
