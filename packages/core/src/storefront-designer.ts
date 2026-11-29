/**
 * «Disegna il tuo ramo» (marketplace M9-1, ADR-092), lato vetrina: gli articoli che la fioreria
 * offre (con foto, prezzo e colori, mai i costi), il disegno di chi compra rifatto nel server (le
 * righe che valgono, il prezzo con la manodopera del Designer) e il suo boceto. Tutto si legge nel
 * contesto della fioreria con la sua RLS, come gli altri prodotti della vetrina.
 *
 * Dal cookie del disegno arrivano solo ID, quantità e colori: un articolo non offerto, archiviato o
 * esaurito si scarta (e si conta), un colore che l'articolo non ha vale «sceglie la fioreria». Le
 * regole di composizione e il prezzo sono quelli del Diseñador (`checkComposition`,
 * `priceBouquet`).
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  DESIGNER_ITEM_TYPES,
  builderRoleOf,
  checkComposition,
  designerStepOf,
  exactPreviewPlan,
  isCatalogColor,
  isUuid,
  priceBouquet,
  resolveDesignerColor,
  type Availability,
  type BouquetPricing,
  type BouquetPreviewSpec,
  type BuilderCompositionError,
  type CatalogColor,
  type CurrencyCode,
  type DesignLine,
  type DesignerStep,
  type SaleUnit,
  type StoreDesign,
} from '@floral/domain';
import { SketchUnavailableError, renderSketchForTenant } from './ai/sketch-source';
import { NotFoundError } from './errors';
import { logger } from './logger';
import { readStoredImage, type StoredImage } from './media/stored-files';
import { publishedTenantId } from './public-store';
import { previewSpecForComponentsTx } from './services/ai-previews';
import type { BuyerContext } from './services/buyer-account';
import {
  ROLE_ORDER,
  componentSelect,
  type ComponentItem,
  type PricedComponent,
} from './services/builder-internals';

/** Gli articoli offerti che chi compra vede: con il consenso, attivi, di un tipo componente. */
export const designerItemWhere = (tenantId: string): Prisma.CatalogItemWhereInput => ({
  tenantId,
  isDesignerOnline: true,
  status: 'ACTIVE',
  type: { in: [...DESIGNER_ITEM_TYPES] },
  // Chi compra sceglie dalle foto: senza foto l'articolo non si vede.
  photos: { some: { status: 'ACTIVE' } },
});

/** «Disegna il tuo ramo» acceso (con gli ordini online) e la manodopera del Designer. */
export async function readStoreDesignerStateTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<{ readonly enabled: boolean; readonly laborFeeMinor: number }> {
  const [store, tenant] = await Promise.all([
    tx.onlineStore.findUnique({
      where: { tenantId },
      select: { designerEnabled: true, ordersEnabled: true },
    }),
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { builderLaborFeeMinor: true },
    }),
  ]);
  return {
    enabled: Boolean(store?.designerEnabled && store.ordersEnabled),
    laborFeeMinor: tenant.builderLaborFeeMinor,
  };
}

/** Un articolo della pagina «Diseña tu ramo». */
export interface DesignerItemDto {
  readonly id: string;
  readonly name: string;
  readonly variety: string | null;
  readonly step: DesignerStep;
  readonly saleUnit: SaleUnit;
  readonly priceMinor: number;
  readonly availability: Availability;
  /** I colori fra cui sceglie chi compra (carta, vaso, nastro: se ne ha almeno due). */
  readonly colors: readonly CatalogColor[];
  /** La copertina (la prima foto attiva). */
  readonly photoId: string | null;
}

export interface StoreDesignerDto {
  readonly currency: CurrencyCode;
  /** La manodopera per ramo (il «Costo di realizzazione» del Designer). */
  readonly laborFeeMinor: number;
  /** Nell'ordine dei passi (fiori, verde, carta e vasi, nastri e accessori), poi per nome. */
  readonly items: readonly DesignerItemDto[];
}

const STEP_ORDER: Readonly<Record<DesignerStep, number>> = {
  FLOWER: 0,
  FOLIAGE: 1,
  PACKAGING: 2,
  ACCESSORY: 3,
};

/**
 * Gli articoli offerti della fioreria, per la pagina; null se «Disegna il tuo ramo» è spento o non
 * c'è nemmeno un fiore da scegliere.
 */
export async function readStoreDesignerTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<StoreDesignerDto | null> {
  const state = await readStoreDesignerStateTx(tx, tenantId);
  if (!state.enabled) return null;
  const [tenant, items] = await Promise.all([
    tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { currency: true } }),
    tx.catalogItem.findMany({
      where: designerItemWhere(tenantId),
      select: {
        id: true,
        name: true,
        variety: true,
        type: true,
        saleUnit: true,
        priceMinor: true,
        availability: true,
        colors: true,
        photos: {
          where: { status: 'ACTIVE' },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          take: 1,
          select: { id: true },
        },
      },
    }),
  ]);
  const rows = items.flatMap((item): DesignerItemDto[] => {
    const step = designerStepOf(item.type);
    if (!step) return [];
    const colors = item.colors.filter(isCatalogColor);
    return [
      {
        id: item.id,
        name: item.name,
        variety: item.variety,
        step,
        saleUnit: item.saleUnit,
        priceMinor: item.priceMinor,
        availability: item.availability,
        colors: (step === 'PACKAGING' || step === 'ACCESSORY') && colors.length >= 2 ? colors : [],
        photoId: item.photos[0]?.id ?? null,
      },
    ];
  });
  if (!rows.some((row) => row.step === 'FLOWER')) return null;
  rows.sort(
    (a, b) => STEP_ORDER[a.step] - STEP_ORDER[b.step] || a.name.localeCompare(b.name, 'es'),
  );
  return {
    currency: tenant.currency as CurrencyCode,
    laborFeeMinor: state.laborFeeMinor,
    items: rows,
  };
}

/** La pagina «Diseña tu ramo» di una fioreria pubblicata; null se non c'è. */
export async function getStoreDesigner(slug: unknown): Promise<StoreDesignerDto | null> {
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  return withTenantContext(getDb(), { tenantId, userId: null }, (tx) =>
    readStoreDesignerTx(tx, tenantId),
  );
}

// -----------------------------------------------------------------------------
// Il disegno rifatto nel server
// -----------------------------------------------------------------------------

/** Il disegno di chi compra come lo vede il server, di adesso. */
export interface ResolvedDesign {
  /** Le righe che valgono, nell'ordine del Diseñador (fiori, verde, accessori, carta). */
  readonly components: readonly PricedComponent[];
  /** Le righe che valgono, con i colori di adesso: per riscrivere il cookie. */
  readonly lines: readonly DesignLine[];
  /** Righe scartate: articoli non più offerti, archiviati o esauriti. */
  readonly dropped: number;
  /** Perché il ramo non si può ordinare così (manca un fiore, due carte…), o null. */
  readonly problem: BuilderCompositionError | 'amount_too_large' | null;
  /** Prezzo per ramo con la manodopera; null con un problema. */
  readonly pricing: Extract<BouquetPricing, { ok: true }> | null;
}

const designerComponentSelect = {
  ...componentSelect,
  isDesignerOnline: true,
  _count: { select: { photos: { where: { status: 'ACTIVE' as const } } } },
} satisfies Prisma.CatalogItemSelect;

/** Rifà il disegno sugli articoli offerti di adesso; mai un errore per una riga che non vale. */
export async function resolveDesignTx(
  tx: TransactionClient,
  tenantId: string,
  design: StoreDesign,
): Promise<ResolvedDesign> {
  const ids = design.lines.map((line) => line.itemId).filter(isUuid);
  const items =
    ids.length > 0
      ? await tx.catalogItem.findMany({
          where: { tenantId, id: { in: ids } },
          select: designerComponentSelect,
        })
      : [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const components: PricedComponent[] = [];
  for (const line of design.lines) {
    const found = byId.get(line.itemId);
    const role = found ? builderRoleOf(found.type) : null;
    if (
      !found ||
      role === null ||
      !found.isDesignerOnline ||
      found.status !== 'ACTIVE' ||
      found.availability === 'OUT_OF_STOCK' ||
      found._count.photos === 0
    ) {
      continue;
    }
    const { isDesignerOnline: _offered, _count: _photos, ...rest } = found;
    const item: ComponentItem = rest;
    components.push({
      item,
      role,
      quantity: line.quantity,
      color: resolveDesignerColor(role, item.colors, line.color),
    });
  }
  components.sort(
    (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.item.name.localeCompare(b.item.name),
  );
  let problem: ResolvedDesign['problem'] =
    components.length === 0 ? 'builder_needs_flower' : checkComposition(components);
  let pricing: ResolvedDesign['pricing'] = null;
  if (problem === null) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { builderLaborFeeMinor: true },
    });
    const priced = priceBouquet({
      lines: components.map((component) => ({
        role: component.role,
        quantity: component.quantity,
        unitPriceMinor: component.item.priceMinor,
        unitCostMinor: component.item.costMinor,
      })),
      laborMinor: tenant.builderLaborFeeMinor,
    });
    if (priced.ok) pricing = priced;
    else problem = priced.error;
  }
  return {
    components,
    lines: components.map((component) => ({
      itemId: component.item.id,
      quantity: component.quantity,
      color: component.color !== null && isCatalogColor(component.color) ? component.color : null,
    })),
    dropped: design.lines.length - components.length,
    problem,
    pricing,
  };
}

// -----------------------------------------------------------------------------
// Il boceto e le foto
// -----------------------------------------------------------------------------

/** La descrizione del ramo per il boceto, se si può disegnare (ritagli pronti, fino a 24 steli). */
export async function designSketchSpecTx(
  tx: TransactionClient,
  tenantId: string,
  resolved: ResolvedDesign,
): Promise<BouquetPreviewSpec | null> {
  if (resolved.problem !== null) return null;
  const spec = await previewSpecForComponentsTx(tx, tenantId, resolved.components, {
    style: null,
    size: null,
  });
  return exactPreviewPlan(spec).eligible ? spec : null;
}

/**
 * Il boceto del disegno di chi compra (PNG), solo per chi ha il conto e solo con gli articoli
 * offerti; null se «Disegna il tuo ramo» è spento o il boceto non si può disegnare.
 */
export async function getStoreDesignerSketch(
  buyer: BuyerContext,
  slug: unknown,
  design: StoreDesign,
): Promise<{ readonly bytes: Uint8Array; readonly contentType: 'image/png' } | null> {
  if (!isUuid(buyer.userId)) throw new TypeError('BuyerContext senza un utente valido');
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  const scope = { tenantId, userId: buyer.userId };
  const spec = await withTenantContext(getDb(), scope, async (tx) => {
    const state = await readStoreDesignerStateTx(tx, tenantId);
    if (!state.enabled) return null;
    return designSketchSpecTx(tx, tenantId, await resolveDesignTx(tx, tenantId, design));
  });
  if (!spec) return null;
  try {
    const { png } = await renderSketchForTenant(scope, spec);
    return { bytes: png, contentType: 'image/png' };
  } catch (error) {
    if (error instanceof SketchUnavailableError) return null;
    throw error;
  }
}

/** Foto di un articolo offerto in «Disegna il tuo ramo» (`thumb` = miniatura). */
export async function getStoreDesignerItemPhoto(
  slug: unknown,
  itemId: unknown,
  photoId: unknown,
  size: 'full' | 'thumb',
): Promise<StoredImage | null> {
  if (!isUuid(itemId) || !isUuid(photoId)) return null;
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  const photo = await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
    if (!(await readStoreDesignerStateTx(tx, tenantId)).enabled) return null;
    return tx.catalogItemPhoto.findFirst({
      where: {
        id: photoId,
        tenantId,
        catalogItemId: itemId,
        status: 'ACTIVE',
        catalogItem: designerItemWhere(tenantId),
      },
      select: { storageKey: true, thumbKey: true, contentType: true },
    });
  });
  if (!photo) return null;
  try {
    return await readStoredImage(
      size === 'thumb' ? photo.thumbKey : photo.storageKey,
      photo.contentType,
      'CatalogItemPhoto',
    );
  } catch (error) {
    // File mancante nell'archivio (già registrato): per chi compra la foto semplicemente non c'è.
    if (error instanceof NotFoundError) return null;
    logger.error({ err: error }, 'disegna il tuo ramo: errore nella lettura di una foto');
    return null;
  }
}
