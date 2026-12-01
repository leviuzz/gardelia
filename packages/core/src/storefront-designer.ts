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
import { randomUUID } from 'node:crypto';
import {
  getDb,
  withTenantContext,
  type Prisma,
  type TenantScope,
  type TransactionClient,
} from '@floral/db';
import {
  BUILDER_PRICING_VERSION,
  DESIGNER_ITEM_TYPES,
  builderRoleOf,
  checkComposition,
  designerBouquetName,
  designerLineDescription,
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
  type SupportedLocale,
} from '@floral/domain';
import { SketchUnavailableError, renderSketchForTenant } from './ai/sketch-source';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import { readStoredImage, type StoredImage } from './media/stored-files';
import { publishedTenantId } from './public-store';
import { previewSpecForComponentsTx } from './services/ai-previews';
import { tenantEntitlementsTx } from './services/billing';
import type { BuyerContext } from './services/buyer-account';
import {
  ROLE_ORDER,
  componentSelect,
  type ComponentItem,
  type PricedComponent,
} from './services/builder-internals';
import type { LineDraft } from './services/line-internals';

/** Gli articoli offerti che chi compra vede: con il consenso, attivi, di un tipo componente. */
export const designerItemWhere = (tenantId: string): Prisma.CatalogItemWhereInput => ({
  tenantId,
  isDesignerOnline: true,
  status: 'ACTIVE',
  type: { in: [...DESIGNER_ITEM_TYPES] },
  // Chi compra sceglie dalle foto: senza foto l'articolo non si vede.
  photos: { some: { status: 'ACTIVE' } },
});

/**
 * «Disegna il tuo ramo» acceso per chi compra: l'interruttore, gli ordini online e il Designer di
 * bouquet nel piano della fioreria (senza nel piano si spegne da solo, anche con l'interruttore
 * rimasto acceso); con la manodopera del Designer.
 */
export async function readStoreDesignerStateTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<{
  readonly enabled: boolean;
  readonly ordersEnabled: boolean;
  readonly laborFeeMinor: number;
}> {
  const [store, tenant, entitlements] = await Promise.all([
    tx.onlineStore.findUnique({
      where: { tenantId },
      select: { designerEnabled: true, ordersEnabled: true },
    }),
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { builderLaborFeeMinor: true },
    }),
    tenantEntitlementsTx(tx, tenantId),
  ]);
  return {
    enabled: Boolean(
      store?.designerEnabled && store.ordersEnabled && entitlements.storefrontDesigner,
    ),
    ordersEnabled: Boolean(store?.ordersEnabled),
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
 * c'è nemmeno un fiore da scegliere (offerto, con la foto e non esaurito).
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
  // Con tutti i fiori esauriti non si compone niente (revisione M9-1).
  if (!rows.some((row) => row.step === 'FLOWER' && row.availability !== 'OUT_OF_STOCK')) {
    return null;
  }
  rows.sort(
    (a, b) => STEP_ORDER[a.step] - STEP_ORDER[b.step] || a.name.localeCompare(b.name, 'es'),
  );
  return {
    currency: tenant.currency as CurrencyCode,
    laborFeeMinor: state.laborFeeMinor,
    items: rows,
  };
}

/**
 * La scheda «Diseña tu ramo» in vetrina (M9-1): accesa, con gli ordini online, e almeno un fiore
 * offerto con la foto e non esaurito (la stessa regola della pagina).
 */
export async function storeDesignerAvailableTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<boolean> {
  if (!(await readStoreDesignerStateTx(tx, tenantId)).enabled) return false;
  const flower = await tx.catalogItem.findFirst({
    where: {
      ...designerItemWhere(tenantId),
      type: 'CUT_FLOWER',
      availability: { not: 'OUT_OF_STOCK' },
    },
    select: { id: true },
  });
  return flower !== null;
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

/**
 * Il ramo disegnato nel pedido per la barra «Tu pedido» (M9-1): quanti rami e il totale per ramo di
 * adesso, come lo conterà l'invio; null se non è nel pedido o non si può ordinare così.
 */
export async function designCartSummaryTx(
  tx: TransactionClient,
  tenantId: string,
  design: StoreDesign,
): Promise<{ readonly bouquets: number; readonly totalMinor: number } | null> {
  if (design.bouquets === 0 || design.lines.length === 0) return null;
  const state = await readStoreDesignerStateTx(tx, tenantId);
  if (!state.enabled) return null;
  const resolved = await resolveDesignTx(tx, tenantId, design);
  return resolved.pricing
    ? { bouquets: design.bouquets, totalMinor: resolved.pricing.totalMinor }
    : null;
}

/** Una riga del ramo rifatto, per «Ver mi ramo» e il modulo d'ordine (mai i costi). */
export interface DesignComponentDto {
  readonly itemId: string;
  readonly name: string;
  readonly step: DesignerStep;
  readonly quantity: number;
  readonly saleUnit: SaleUnit;
  readonly unitPriceMinor: number;
  readonly lineTotalMinor: number;
  /** Colore di carta, vaso o nastro; null = lo sceglie la fioreria (o non serve). */
  readonly color: CatalogColor | null;
}

/** «Ver mi ramo» (M9-1): il ramo come lo ordinerebbe chi compra, rifatto adesso nel server. */
export interface StoreDesignReviewDto {
  readonly currency: CurrencyCode;
  /** Quanti rami così sono nel pedido (0 = ancora da aggiungere). */
  readonly bouquets: number;
  /** Le righe che valgono, nel formato del cookie (per riscriverlo). */
  readonly lines: readonly DesignLine[];
  readonly components: readonly DesignComponentDto[];
  /** Righe scartate: articoli non più offerti, archiviati o esauriti. */
  readonly dropped: number;
  /** Perché così non si può ordinare (manca un fiore, due carte…), o null. */
  readonly problem: ResolvedDesign['problem'];
  /** Il prezzo per ramo con la manodopera; null con un problema. */
  readonly pricing: {
    readonly componentsMinor: number;
    readonly laborMinor: number;
    readonly totalMinor: number;
  } | null;
  /** Il boceto si può disegnare (ritagli pronti, fino a 24 steli): lo vede chi ha il conto. */
  readonly sketchPossible: boolean;
}

/** Le righe del ramo rifatto per le pagine di chi compra (con i totali di riga, mai i costi). */
export function designComponentsDto(resolved: ResolvedDesign): DesignComponentDto[] {
  return resolved.components.flatMap((component, index) => {
    const step = designerStepOf(component.item.type);
    if (!step) return [];
    return [
      {
        itemId: component.item.id,
        name: component.item.name,
        step,
        quantity: component.quantity,
        saleUnit: component.item.saleUnit,
        unitPriceMinor: component.item.priceMinor,
        lineTotalMinor:
          resolved.pricing?.lineTotals[index] ?? component.item.priceMinor * component.quantity,
        color: resolved.lines[index]?.color ?? null,
      },
    ];
  });
}

/**
 * «Ver mi ramo»: il disegno del cookie rifatto sugli articoli offerti di adesso, con il prezzo e se
 * il boceto si può disegnare. Anche senza conto (il boceto poi lo vede solo chi ce l'ha). Null se
 * la fioreria non è pubblicata o «Disegna il tuo ramo» è spento.
 */
export async function getStoreDesignReview(
  slug: unknown,
  design: StoreDesign,
): Promise<StoreDesignReviewDto | null> {
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  return withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
    if (!(await readStoreDesignerStateTx(tx, tenantId)).enabled) return null;
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { currency: true },
    });
    const resolved = await resolveDesignTx(tx, tenantId, design);
    const spec = await designSketchSpecTx(tx, tenantId, resolved);
    return {
      currency: tenant.currency as CurrencyCode,
      bouquets: design.bouquets,
      lines: resolved.lines,
      components: designComponentsDto(resolved),
      dropped: resolved.dropped,
      problem: resolved.problem,
      pricing: resolved.pricing
        ? {
            componentsMinor: resolved.pricing.componentsMinor,
            laborMinor: resolved.pricing.laborMinor,
            totalMinor: resolved.pricing.totalMinor,
          }
        : null,
      sketchPossible: spec !== null,
    };
  });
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

// -----------------------------------------------------------------------------
// Il ramo disegnato nell'ordine
// -----------------------------------------------------------------------------

/** Il ramo disegnato pronto per l'invio: com'è adesso e il suo boceto (se si disegna). */
export interface PreparedDesign {
  readonly resolved: ResolvedDesign;
  readonly sketch: { readonly key: string; readonly bytes: Uint8Array } | null;
}

/**
 * Prima dell'invio, fuori dalla transazione (il boceto è lavoro di CPU): rifà il disegno, controlla
 * che sia quello visto da chi compra (le stesse righe e lo stesso totale per ramo) e disegna il
 * boceto da salvare con l'ordine, se si riesce (senza, l'ordine parte con la ricetta). `designer_unavailable` con «Disegna il tuo ramo» spento,
 * `designer_changed` se è cambiato qualcosa da quando chi compra l'ha visto.
 */
export async function prepareDesignForOrder(
  scope: TenantScope,
  design: StoreDesign,
  seenTotalMinor: number | null,
): Promise<PreparedDesign> {
  const { resolved, spec } = await withTenantContext(getDb(), scope, async (tx) => {
    const state = await readStoreDesignerStateTx(tx, scope.tenantId);
    // Senza ordini online vale il messaggio di sempre (lo stesso dell'invio).
    if (!state.ordersEnabled) throw new ConflictError('checkout_closed');
    if (!state.enabled) throw new ValidationError({ design: 'designer_unavailable' });
    const current = await resolveDesignTx(tx, scope.tenantId, design);
    if (
      current.dropped > 0 ||
      current.problem !== null ||
      current.pricing === null ||
      current.pricing.totalMinor !== seenTotalMinor
    ) {
      throw new ValidationError({ design: 'designer_changed' });
    }
    return { resolved: current, spec: await designSketchSpecTx(tx, scope.tenantId, current) };
  });
  if (!spec) return { resolved, sketch: null };
  try {
    const { png } = await renderSketchForTenant(scope, spec);
    return {
      resolved,
      sketch: { key: `tenants/${scope.tenantId}/order-sketches/${randomUUID()}.png`, bytes: png },
    };
  } catch (error) {
    // Il boceto aiuta la fioreria ma non è una condizione dell'ordine: con un ritaglio sparito nel
    // frattempo, o un errore nel disegnarlo, si ordina con la ricetta (revisione M9-1).
    if (!(error instanceof SketchUnavailableError)) {
      logger.warn(
        { err: error, tenantId: scope.tenantId },
        'disegna il tuo ramo: boceto non disegnato, l’ordine parte senza',
      );
    }
    return { resolved, sketch: null };
  }
}

/**
 * Nella transazione dell'invio: rifà il disegno e lo confronta con quello preparato (se è cambiato
 * nel frattempo, `designer_changed`), poi crea il disegno STOREFRONT con le sue righe e restituisce
 * la riga BUILDER, con la stessa fotografia del Diseñador e la descrizione nella lingua del mercato.
 */
export async function storefrontDesignLineTx(
  tx: TransactionClient,
  input: {
    readonly tenantId: string;
    readonly buyerUserId: string;
    readonly currency: string;
    readonly locale: SupportedLocale;
    readonly design: StoreDesign;
    readonly prepared: PreparedDesign;
  },
): Promise<LineDraft> {
  const state = await readStoreDesignerStateTx(tx, input.tenantId);
  if (!state.enabled) throw new ValidationError({ design: 'designer_unavailable' });
  const current = await resolveDesignTx(tx, input.tenantId, input.design);
  const pricing = current.pricing;
  if (
    current.dropped > 0 ||
    current.problem !== null ||
    pricing === null ||
    pricing.totalMinor !== input.prepared.resolved.pricing?.totalMinor ||
    JSON.stringify(current.lines) !== JSON.stringify(input.prepared.resolved.lines)
  ) {
    throw new ValidationError({ design: 'designer_changed' });
  }
  const name = designerBouquetName(input.locale);
  const config = await tx.bouquetConfiguration.create({
    data: {
      tenantId: input.tenantId,
      name,
      currency: input.currency,
      componentsMinor: pricing.componentsMinor,
      laborMinor: pricing.laborMinor,
      totalMinor: pricing.totalMinor,
      estimatedCostMinor: pricing.estimatedCostMinor,
      pricingVersion: BUILDER_PRICING_VERSION,
      origin: 'STOREFRONT',
      createdById: input.buyerUserId,
    },
    select: { id: true },
  });
  await tx.bouquetConfigurationLine.createMany({
    data: current.components.map((component, index) => ({
      tenantId: input.tenantId,
      configurationId: config.id,
      catalogItemId: component.item.id,
      role: component.role,
      quantity: component.quantity,
      color: component.color,
      unitPriceMinor: component.item.priceMinor,
      unitCostMinor: component.item.costMinor,
      lineTotalMinor: pricing.lineTotals[index] ?? 0,
      sortOrder: index,
    })),
  });
  // La stessa fotografia di una riga del Diseñador (`configurationLineDraft`): inventario,
  // sostituzioni, produzione e pagine dell'ordine la leggono già.
  const snapshot = {
    version: 1,
    engine: BUILDER_PRICING_VERSION,
    builder: {
      configurationId: config.id,
      name,
      style: null,
      size: null,
      componentsMinor: pricing.componentsMinor,
      laborMinor: pricing.laborMinor,
      origin: 'STOREFRONT',
    },
    recipe: current.components.map((component) => ({
      name: component.item.name,
      variety: component.item.variety,
      quantity: component.quantity,
      saleUnit: component.item.saleUnit,
      color: component.color,
    })),
    components: current.components.map((component) => ({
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
    previewJobId: null,
    bouquetPhotoId: null,
    description: designerLineDescription(
      current.lines.map((line, index) => ({
        name: current.components[index]!.item.name,
        quantity: line.quantity,
        color: line.color,
      })),
      input.locale,
    ),
    unitPriceMinor: pricing.totalMinor,
    // Costo dei materiali: la manodopera è un ricavo della fioreria, non un costo stimato.
    unitCostMinor: pricing.estimatedCostMinor,
    snapshot: snapshot as unknown as Prisma.InputJsonValue,
    itemName: name,
  };
}
