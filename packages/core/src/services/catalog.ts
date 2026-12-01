/**
 * Catalogo prodotti, bouquet e servizi [CAT-01].
 *
 *  - tutte le query filtrano esplicitamente per tenantId (oltre alla RLS);
 *  - i costi sono restituiti solo a chi ha `catalog:costs:read` (lo STAFF non li vede);
 *  - nessuna cancellazione fisica: gli articoli si archiviano e restano negli storici;
 *  - la tipologia è immutabile dopo la creazione (evita distinte incoerenti).
 */
import {
  getDb,
  isUniqueViolation,
  withTenantContext,
  type CanonicalCategory,
  type Prisma,
} from '@floral/db';
import {
  AUDIT_ACTIONS,
  AVAILABILITY_STATES,
  CATALOG_PAGE_SIZE,
  INGREDIENT_TYPES,
  DESIGNER_ITEM_TYPES,
  ONLINE_ITEM_TYPES,
  canShowOnline,
  catalogItemInputSchema,
  catalogListFiltersSchema,
  diffFields,
  isUuid,
  normalizeOccasions,
  resolveLocale,
  sizeGroupFull,
  sizeItemName,
  speciesOption,
  toContainerShape,
  toFieldErrors,
  type Availability,
  type CatalogItemInput,
  type CatalogItemType,
  type CatalogOccasion,
  type ContainerShape,
  type RecordStatus,
  type SaleUnit,
  type SpeciesOption,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { requireEntitlement } from './billing';
import { assertOnlineRoomTx } from './storefront-tools';

export interface CatalogItemDto {
  readonly id: string;
  readonly type: CatalogItemType;
  readonly name: string;
  readonly description: string | null;
  readonly sku: string | null;
  readonly canonicalFlowerId: string | null;
  readonly canonicalName: string | null;
  readonly variety: string | null;
  readonly colors: readonly string[];
  readonly saleUnit: SaleUnit;
  readonly priceMinor: number;
  /** Sempre null per chi non può vedere i costi. */
  readonly costMinor: number | null;
  readonly currency: string;
  readonly availability: Availability;
  readonly prepMinutes: number | null;
  readonly heightCm: number | null;
  readonly widthCm: number | null;
  /** Contenitori (ADR-098): la forma scelta per il boceto; null = dal nome, se no florero. */
  readonly containerShape: ContainerShape | null;
  /** Proveedor habitual (ADR-081). */
  readonly supplierId: string | null;
  readonly supplierName: string | null;
  /** Servizi (ADR-081): durata indicativa in minuti e raggio in km dalla fioreria. */
  readonly serviceDurationMinutes: number | null;
  readonly serviceRadiusKm: number | null;
  readonly tags: readonly string[];
  /** Utilizzabile nel Bouquet Builder. */
  readonly isBuilderEnabled: boolean;
  /** Mostrato nella pagina pubblica della fioreria (ADR-065). */
  readonly isOnline: boolean;
  /** Offerto a chi compone il suo ramo nella vetrina, «Disegna il tuo ramo» (M9-1). */
  readonly isDesignerOnline: boolean;
  /** «In evidenza» nella riga «Destacados» della vetrina (M1). */
  readonly featured: boolean;
  /** Occasioni per la vetrina (M1-2). */
  readonly occasions: readonly CatalogOccasion[];
  readonly status: RecordStatus;
  readonly archivedAt: Date | null;
  readonly updatedAt: Date;
  readonly recipeLineCount: number | null;
  /** Prima foto attiva (copertina), o null se l'articolo non ha foto. */
  readonly coverPhotoId: string | null;
  /** Tamaños (M2-1): il principale di questo tamaño (null per un prodotto da solo o principale). */
  readonly sizeOf: { readonly id: string; readonly name: string } | null;
  /** Il nome del tamaño (lo hanno i tamaños e il principale di un gruppo). */
  readonly sizeLabel: string | null;
  /** Per il principale di un gruppo: quanti tamaños attivi ha. */
  readonly activeSizeCount: number;
}

const itemInclude = {
  canonicalFlower: { select: { names: true } },
  // Stesso tenant per costruzione (FK composita).
  supplier: { select: { name: true } },
  recipe: { select: { _count: { select: { lines: true } } } },
  // Stesso tenant per costruzione (FK composita) e per RLS.
  photos: {
    where: { status: 'ACTIVE' },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    take: 1,
    select: { id: true },
  },
  // Tamaños (M2-1): stesso tenant per costruzione (FK composita).
  sizeOf: { select: { id: true, name: true } },
  _count: { select: { sizes: { where: { status: 'ACTIVE' } } } },
} satisfies Prisma.CatalogItemInclude;

type ItemWithRelations = Prisma.CatalogItemGetPayload<{ include: typeof itemInclude }>;

function localizedName(names: Prisma.JsonValue | undefined, locale: string): string | null {
  if (!names || typeof names !== 'object' || Array.isArray(names)) return null;
  const record = names as Record<string, unknown>;
  const value = record[locale] ?? record['es-MX'];
  return typeof value === 'string' ? value : null;
}

function toDto(item: ItemWithRelations, ctx: TenantContext): CatalogItemDto {
  const canSeeCosts = hasPermission(ctx, 'catalog:costs:read');
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    description: item.description,
    sku: item.sku,
    canonicalFlowerId: item.canonicalFlowerId,
    canonicalName: localizedName(item.canonicalFlower?.names, ctx.locale),
    variety: item.variety,
    colors: item.colors,
    saleUnit: item.saleUnit,
    priceMinor: item.priceMinor,
    costMinor: canSeeCosts ? item.costMinor : null,
    currency: item.currency,
    availability: item.availability,
    prepMinutes: item.prepMinutes,
    heightCm: item.heightCm,
    widthCm: item.widthCm,
    containerShape: toContainerShape(item.containerShape),
    supplierId: item.supplierId,
    supplierName: item.supplier?.name ?? null,
    serviceDurationMinutes: item.serviceDurationMinutes,
    serviceRadiusKm: item.serviceRadiusKm,
    tags: item.tags,
    isBuilderEnabled: item.isBuilderEnabled,
    isOnline: item.isOnline,
    isDesignerOnline: item.isDesignerOnline,
    featured: item.featuredAt !== null,
    occasions: normalizeOccasions(item.occasions),
    status: item.status,
    archivedAt: item.archivedAt,
    updatedAt: item.updatedAt,
    recipeLineCount: item.recipe ? item.recipe._count.lines : null,
    coverPhotoId: item.photos[0]?.id ?? null,
    sizeOf: item.sizeOf ? { id: item.sizeOf.id, name: item.sizeOf.name } : null,
    sizeLabel: item.sizeLabel,
    activeSizeCount: item._count.sizes,
  };
}

export interface CatalogListResult {
  readonly items: readonly CatalogItemDto[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly canViewCosts: boolean;
  readonly canWrite: boolean;
  /** Prodotti online senza nessuna foto, in tutto il catalogo (avviso «Senza foto», M1-2). */
  readonly onlineWithoutPhoto: number;
}

/** Con «Negozio online: no» il tipo scelto resta, purché sia uno che la vetrina può vendere. */
function onlineTypeFilter(type: CatalogItemType | null): Prisma.CatalogItemWhereInput['type'] {
  if (type) return canShowOnline(type) ? type : { in: [] };
  return { in: [...ONLINE_ITEM_TYPES] };
}

export async function listCatalogItems(
  ctx: TenantContext,
  rawFilters: unknown,
): Promise<CatalogListResult> {
  requirePermission(ctx, 'catalog:read');
  const filters = catalogListFiltersSchema.parse(rawFilters ?? {});
  const where: Prisma.CatalogItemWhereInput = {
    tenantId: ctx.tenantId,
    status: filters.status,
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.availability ? { availability: filters.availability } : {}),
    // «Negozio online» (M1-2): «no» guarda solo i tipi che la vetrina può vendere.
    ...(filters.online === 'yes' ? { isOnline: true } : {}),
    // I tamaños non si accendono da soli (M2-1): decide il principale.
    ...(filters.online === 'no'
      ? { isOnline: false, sizeOfItemId: null, type: onlineTypeFilter(filters.type) }
      : {}),
    ...(filters.online === 'no_photo'
      ? { isOnline: true, photos: { none: { status: 'ACTIVE' as const } } }
      : {}),
    // «Disegna il tuo ramo» (M9-1): «no» guarda solo i componenti del Diseñador, non le misure.
    // In AND: il tipo si somma a quello del filtro «Negozio online».
    ...(filters.designer
      ? {
          AND: [
            filters.designer === 'yes'
              ? { isDesignerOnline: true }
              : {
                  isDesignerOnline: false,
                  sizeOfItemId: null,
                  type: { in: [...DESIGNER_ITEM_TYPES] },
                },
          ],
        }
      : {}),
    ...(filters.q
      ? {
          OR: [
            { name: { contains: filters.q, mode: 'insensitive' } },
            { variety: { contains: filters.q, mode: 'insensitive' } },
            { sku: { contains: filters.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  return withTenantContext(getDb(), ctx, async (tx) => {
    const total = await tx.catalogItem.count({ where });
    const onlineWithoutPhoto = await tx.catalogItem.count({
      where: {
        tenantId: ctx.tenantId,
        isOnline: true,
        status: 'ACTIVE',
        type: { in: [...ONLINE_ITEM_TYPES] },
        photos: { none: { status: 'ACTIVE' } },
      },
    });
    const pageCount = Math.max(1, Math.ceil(total / CATALOG_PAGE_SIZE));
    const page = Math.min(filters.page, pageCount);
    const items = await tx.catalogItem.findMany({
      where,
      include: itemInclude,
      orderBy: [{ type: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * CATALOG_PAGE_SIZE,
      take: CATALOG_PAGE_SIZE,
    });
    return {
      items: items.map((item) => toDto(item, ctx)),
      total,
      page,
      pageCount,
      canViewCosts: hasPermission(ctx, 'catalog:costs:read'),
      canWrite: hasPermission(ctx, 'catalog:write'),
      onlineWithoutPhoto,
    };
  });
}

export async function getCatalogItem(ctx: TenantContext, itemId: string): Promise<CatalogItemDto> {
  requirePermission(ctx, 'catalog:read');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  const item = await withTenantContext(getDb(), ctx, (tx) =>
    tx.catalogItem.findFirst({
      where: { id: itemId, tenantId: ctx.tenantId },
      include: itemInclude,
    }),
  );
  if (!item) return notFound(ctx, 'CatalogItem', itemId);
  return toDto(item, ctx);
}

const CATEGORY_BY_TYPE: Partial<Record<CatalogItemType, CanonicalCategory>> = {
  CUT_FLOWER: 'CUT_FLOWER',
  FOLIAGE: 'FOLIAGE',
  PLANT: 'PLANT',
};

function parseItemInput(input: unknown): CatalogItemInput {
  const parsed = catalogItemInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return parsed.data;
}

async function assertCanonicalCompatible(
  tx: Prisma.TransactionClient,
  input: CatalogItemInput,
): Promise<void> {
  if (input.canonicalFlowerId === null) return;
  const canonical = await tx.canonicalFlower.findUnique({
    where: { id: input.canonicalFlowerId },
    select: { category: true },
  });
  if (!canonical || canonical.category !== CATEGORY_BY_TYPE[input.type]) {
    throw new ValidationError({ canonicalFlowerId: 'invalid_option' });
  }
}

/**
 * Il proveedor scelto (ADR-081): della fioreria, attivo e con il piano dell'inventario, che è dove
 * i proveedores esistono. Quello che il prodotto ha già si può tenere anche se archiviato.
 */
async function assertSupplierUsable(
  tx: Prisma.TransactionClient,
  ctx: TenantContext,
  supplierId: string | null | undefined,
  current: string | null,
): Promise<void> {
  if (supplierId === undefined || supplierId === null || supplierId === current) return;
  await requireEntitlement(ctx, 'inventory', tx);
  const supplier = await tx.supplier.findFirst({
    where: { tenantId: ctx.tenantId, id: supplierId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!supplier) throw new ValidationError({ supplierId: 'invalid_option' });
}

/** I campi che il form manda solo a volte (ADR-081): assenti = non cambiarli. */
function optionalItemData(input: CatalogItemInput) {
  return {
    ...(input.supplierId !== undefined ? { supplierId: input.supplierId } : {}),
    ...(input.serviceDurationMinutes !== undefined
      ? { serviceDurationMinutes: input.serviceDurationMinutes }
      : {}),
    ...(input.serviceRadiusKm !== undefined ? { serviceRadiusKm: input.serviceRadiusKm } : {}),
    ...(input.occasions !== undefined ? { occasions: [...input.occasions] } : {}),
    // La forma del contenitore (ADR-098): assente nel modulo = non cambiarla.
    ...(input.containerShape !== undefined ? { containerShape: input.containerShape } : {}),
  };
}

function itemData(input: CatalogItemInput) {
  return {
    ...optionalItemData(input),
    name: input.name,
    description: input.description,
    sku: input.sku,
    canonicalFlowerId: input.canonicalFlowerId,
    variety: input.variety,
    colors: [...input.colors],
    saleUnit: input.saleUnit,
    priceMinor: input.priceMinor,
    costMinor: input.costMinor,
    availability: input.availability,
    prepMinutes: input.prepMinutes,
    heightCm: input.heightCm,
    widthCm: input.widthCm,
    tags: [...input.tags],
    isBuilderEnabled: input.isBuilderEnabled,
    isOnline: input.isOnline,
  };
}

export async function createCatalogItem(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<CatalogItemDto> {
  requirePermission(ctx, 'catalog:write');
  const input = parseItemInput(rawInput);
  try {
    return await withTenantContext(getDb(), ctx, async (tx) => {
      await assertCanonicalCompatible(tx, input);
      await assertSupplierUsable(tx, ctx, input.supplierId, null);
      // Al massimo 500 prodotti online (M1): la vetrina non ne taglia mai in silenzio.
      if (input.isOnline) await assertOnlineRoomTx(tx, ctx.tenantId);
      const created = await tx.catalogItem.create({
        data: {
          tenantId: ctx.tenantId,
          type: input.type,
          currency: ctx.currency,
          ...itemData(input),
          // Ogni bouquet nasce con la sua distinta (vuota), da completare nell'editor.
          // Il tenantId della distinta è ereditato dall'articolo (FK composita).
          ...(input.type === 'BOUQUET' ? { recipe: { create: {} } } : {}),
        },
        include: itemInclude,
      });
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.catalogItemCreated,
        entityType: 'CatalogItem',
        entityId: created.id,
        metadata: { name: created.name, type: created.type },
      });
      return toDto(created, ctx);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'sku')) throw new ConflictError('sku_taken');
    throw error;
  }
}

const AUDITED_FIELDS = [
  'name',
  'description',
  'sku',
  'canonicalFlowerId',
  'variety',
  'colors',
  'saleUnit',
  'priceMinor',
  'costMinor',
  'availability',
  'prepMinutes',
  'heightCm',
  'widthCm',
  'containerShape',
  'supplierId',
  'serviceDurationMinutes',
  'serviceRadiusKm',
  'tags',
  'isBuilderEnabled',
  'isOnline',
  'occasions',
] as const;

/** Il nome del principale di un tamaño, con la riga bloccata. */
async function lockedMainNameTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mainId: string,
): Promise<string> {
  const [main] = await tx.$queryRaw<{ name: string }[]>`
    SELECT "name" FROM "CatalogItem"
    WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${mainId}::uuid
    FOR UPDATE`;
  if (!main) throw new NotFoundError('CatalogItem');
  return main.name;
}

/** I tamaños (anche archiviati) seguono il nome del principale. */
async function renameSizesTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mainId: string,
  mainName: string,
): Promise<void> {
  const sizes = await tx.catalogItem.findMany({
    where: { tenantId, sizeOfItemId: mainId },
    select: { id: true, sizeLabel: true },
  });
  for (const size of sizes) {
    if (size.sizeLabel === null) continue;
    await tx.catalogItem.update({
      where: { id: size.id },
      data: { name: sizeItemName(mainName, size.sizeLabel) },
    });
  }
}

export async function updateCatalogItem(
  ctx: TenantContext,
  itemId: string,
  rawInput: unknown,
): Promise<CatalogItemDto> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  const input = parseItemInput(rawInput);

  let result: CatalogItemDto | null;
  try {
    result = await withTenantContext(getDb(), ctx, async (tx) => {
      const existing = await tx.catalogItem.findFirst({
        where: { id: itemId, tenantId: ctx.tenantId },
      });
      if (!existing) return null;
      if (existing.type !== input.type) throw new ValidationError({ type: 'invalid_option' });
      await assertCanonicalCompatible(tx, input);
      await assertSupplierUsable(tx, ctx, input.supplierId, existing.supplierId);

      // Un tamaño (M2-1) tiene il nome, il negozio e le occasioni del gruppo: li decide il
      // principale, bloccato (un cambio di nome del principale non si incrocia con questo).
      const mainName =
        existing.sizeOfItemId !== null
          ? await lockedMainNameTx(tx, ctx.tenantId, existing.sizeOfItemId)
          : null;
      // Il nome del tamaño si rilegge dopo il lock: un «Cambia nome» appena salvato vale, e un
      // tamaño appena tolto dal gruppo tiene il suo nome (il modulo di un tamaño non lo manda).
      const fresh =
        mainName !== null
          ? await tx.catalogItem.findFirst({
              where: { id: existing.id, tenantId: ctx.tenantId },
              select: { name: true, sizeOfItemId: true, sizeLabel: true },
            })
          : null;
      const data =
        mainName === null || !fresh
          ? itemData(input)
          : fresh.sizeOfItemId === existing.sizeOfItemId && fresh.sizeLabel !== null
            ? {
                ...itemData(input),
                name: sizeItemName(mainName, fresh.sizeLabel),
                isOnline: false,
                occasions: [],
              }
            : { ...itemData(input), name: fresh.name, isOnline: false, occasions: [] };
      if (data.isOnline && !existing.isOnline && existing.status === 'ACTIVE') {
        await assertOnlineRoomTx(tx, ctx.tenantId);
      }
      const changes = diffFields(existing, data, AUDITED_FIELDS);
      const updated = await tx.catalogItem.update({
        where: { id: existing.id },
        // Fuori dal negozio, fuori anche dalla riga «Destacados» (CHECK nel database).
        data: { ...data, ...(data.isOnline ? {} : { featuredAt: null }) },
        include: itemInclude,
      });
      // Il principale ha cambiato nome: i suoi tamaños lo seguono («Principale · Tamaño»).
      if (existing.sizeOfItemId === null && updated.name !== existing.name) {
        await renameSizesTx(tx, ctx.tenantId, existing.id, updated.name);
      }
      if (Object.keys(changes).length > 0) {
        await recordAudit(tx, ctx, {
          action: AUDIT_ACTIONS.catalogItemUpdated,
          entityType: 'CatalogItem',
          entityId: existing.id,
          metadata: { name: updated.name, changes: JSON.parse(JSON.stringify(changes)) },
        });
      }
      return toDto(updated, ctx);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'sku')) throw new ConflictError('sku_taken');
    throw error;
  }
  if (!result) return notFound(ctx, 'CatalogItem', itemId);
  return result;
}

export async function setCatalogItemArchived(
  ctx: TenantContext,
  itemId: string,
  archived: boolean,
): Promise<CatalogItemDto> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  let result: CatalogItemDto | null;
  try {
    result = await withTenantContext(getDb(), ctx, async (tx) => {
      const existing = await tx.catalogItem.findFirst({
        where: { id: itemId, tenantId: ctx.tenantId },
      });
      if (!existing) return null;
      const targetStatus: RecordStatus = archived ? 'ARCHIVED' : 'ACTIVE';
      if (existing.status === targetStatus) {
        const same = await tx.catalogItem.findUniqueOrThrow({
          where: { id: existing.id },
          include: itemInclude,
        });
        return toDto(same, ctx);
      }
      // Tamaños (M2-1): un tamaño torna solo con il principale attivo e con posto nel gruppo.
      if (!archived && existing.sizeOfItemId !== null) {
        await assertSizeCanReturnTx(tx, ctx.tenantId, existing.sizeOfItemId);
      }
      // Ripristinato e ancora «online»: torna nella vetrina, che ha un limite (M1).
      if (!archived && existing.isOnline && canShowOnline(existing.type)) {
        await assertOnlineRoomTx(tx, ctx.tenantId);
      }
      const now = new Date();
      const updated = await tx.catalogItem.update({
        where: { id: existing.id },
        data: {
          status: targetStatus,
          archivedAt: archived ? now : null,
          // Archiviato: fuori dalla riga «Destacados» e da «Disegna il tuo ramo» (CHECK nel
          // database); ripristinato, il consenso si ridà a mano (M9-1).
          ...(archived ? { featuredAt: null, isDesignerOnline: false } : {}),
        },
        include: itemInclude,
      });
      await recordAudit(tx, ctx, {
        action: archived ? AUDIT_ACTIONS.catalogItemArchived : AUDIT_ACTIONS.catalogItemRestored,
        entityType: 'CatalogItem',
        entityId: existing.id,
        metadata: { name: existing.name },
      });
      // Il principale porta con sé i suoi tamaños: archiviati con lui (alla stessa ora), e
      // ripristinati con lui quelli archiviati insieme.
      if (existing.sizeOfItemId === null) {
        const sizes = await tx.catalogItem.findMany({
          where: archived
            ? { tenantId: ctx.tenantId, sizeOfItemId: existing.id, status: 'ACTIVE' }
            : existing.archivedAt
              ? {
                  tenantId: ctx.tenantId,
                  sizeOfItemId: existing.id,
                  status: 'ARCHIVED',
                  archivedAt: existing.archivedAt,
                }
              : { id: { in: [] } },
          select: { id: true, name: true },
        });
        for (const size of sizes) {
          await tx.catalogItem.update({
            where: { id: size.id },
            data: { status: targetStatus, archivedAt: archived ? now : null },
          });
          await recordAudit(tx, ctx, {
            action: archived
              ? AUDIT_ACTIONS.catalogItemArchived
              : AUDIT_ACTIONS.catalogItemRestored,
            entityType: 'CatalogItem',
            entityId: size.id,
            metadata: { name: size.name, withMainId: existing.id },
          });
        }
      }
      return toDto(updated, ctx);
    });
  } catch (error) {
    // Il nome del tamaño ripristinato è già usato nel gruppo (indice unico del database).
    if (isUniqueViolation(error)) throw new ConflictError('catalog_size_label_taken');
    throw error;
  }
  if (!result) return notFound(ctx, 'CatalogItem', itemId);
  return result;
}

/** Un tamaño archiviato torna nel gruppo solo con il principale attivo e con posto. */
async function assertSizeCanReturnTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  mainId: string,
): Promise<void> {
  const [main] = await tx.$queryRaw<{ status: string }[]>`
    SELECT "status"::text AS "status" FROM "CatalogItem"
    WHERE "tenantId" = ${tenantId}::uuid AND "id" = ${mainId}::uuid
    FOR UPDATE`;
  if (!main || main.status !== 'ACTIVE') throw new ConflictError('catalog_size_main_archived');
  const activeSizes = await tx.catalogItem.count({
    where: { tenantId, sizeOfItemId: mainId, status: 'ACTIVE' },
  });
  if (sizeGroupFull(1 + activeSizes)) throw new ConflictError('catalog_size_group_full');
}

/**
 * Cambia solo la disponibilità di un prodotto: il clic dall'inventario quando la giacenza dice che
 * è finito, o che c'è di nuovo (ADR-060). La giacenza non la cambia mai da sola.
 */
export async function setCatalogItemAvailability(
  ctx: TenantContext,
  itemId: string,
  availability: unknown,
): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  if (!isAvailability(availability)) throw new ValidationError({ availability: 'invalid_option' });
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const existing = await tx.catalogItem.findFirst({
      where: { id: itemId, tenantId: ctx.tenantId },
      select: { id: true, name: true, availability: true },
    });
    if (!existing) return false;
    if (existing.availability === availability) return true;
    await tx.catalogItem.update({ where: { id: existing.id }, data: { availability } });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.catalogItemUpdated,
      entityType: 'CatalogItem',
      entityId: existing.id,
      metadata: {
        name: existing.name,
        changes: { availability: { from: existing.availability, to: availability } },
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'CatalogItem', itemId);
}

/**
 * "Mostrar en mi tienda en línea" senza aprire la scheda: l'interruttore nell'elenco del catalogo.
 * Stesse regole della scheda: solo i tipi che la tienda vende (ramos, piante, fiori, accessori) e
 * solo i prodotti attivi; chi compra vede il cambio alla prossima apertura della pagina pubblica.
 */
export async function setCatalogItemOnline(
  ctx: TenantContext,
  itemId: string,
  online: unknown,
): Promise<void> {
  requirePermission(ctx, 'catalog:write');
  if (!isUuid(itemId)) throw new NotFoundError('CatalogItem');
  if (typeof online !== 'boolean') throw new ValidationError({ isOnline: 'invalid_option' });
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const existing = await tx.catalogItem.findFirst({
      where: { id: itemId, tenantId: ctx.tenantId },
      select: {
        id: true,
        name: true,
        type: true,
        status: true,
        isOnline: true,
        sizeOfItemId: true,
      },
    });
    if (!existing) return false;
    if (existing.isOnline === online) return true;
    // Un tamaño non va nel negozio da solo (M2-1): decide il principale.
    if (
      online &&
      (!canShowOnline(existing.type) ||
        existing.status !== 'ACTIVE' ||
        existing.sizeOfItemId !== null)
    ) {
      throw new ValidationError({ isOnline: 'invalid_option' });
    }
    if (online) await assertOnlineRoomTx(tx, ctx.tenantId);
    await tx.catalogItem.update({
      where: { id: existing.id },
      // Spento: fuori anche dalla riga «Destacados» (CHECK nel database).
      data: online ? { isOnline: true } : { isOnline: false, featuredAt: null },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.catalogItemUpdated,
      entityType: 'CatalogItem',
      entityId: existing.id,
      metadata: {
        name: existing.name,
        changes: { isOnline: { from: existing.isOnline, to: online } },
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'CatalogItem', itemId);
}

function isAvailability(value: unknown): value is Availability {
  return typeof value === 'string' && (AVAILABILITY_STATES as readonly string[]).includes(value);
}

export interface CanonicalFlowerOption extends SpeciesOption {
  readonly slug: string;
}

/**
 * Tassonomia globale (non contiene dati di tenant), pronta per la ricerca nella lingua di chi
 * usa l'app e per la specie suggerita dal nome del prodotto (ADR-043).
 */
export async function listCanonicalFlowers(
  locale: string,
): Promise<readonly CanonicalFlowerOption[]> {
  const resolved = resolveLocale(locale);
  const flowers = await getDb().canonicalFlower.findMany({ orderBy: { slug: 'asc' } });
  return flowers
    .map((flower) => ({
      slug: flower.slug,
      ...speciesOption(
        {
          id: flower.id,
          category: flower.category,
          scientificName: flower.scientificName,
          names: flower.names,
          synonyms: flower.synonyms,
        },
        resolved,
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, resolved));
}

export interface IngredientOption {
  readonly id: string;
  readonly name: string;
  readonly variety: string | null;
  readonly type: CatalogItemType;
  readonly saleUnit: SaleUnit;
  readonly availability: Availability;
}

/** Articoli attivi utilizzabili come ingredienti di una distinta. */
export async function listIngredientOptions(
  ctx: TenantContext,
): Promise<readonly IngredientOption[]> {
  requirePermission(ctx, 'catalog:read');
  return withTenantContext(getDb(), ctx, (tx) =>
    tx.catalogItem.findMany({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE', type: { in: [...INGREDIENT_TYPES] } },
      select: {
        id: true,
        name: true,
        variety: true,
        type: true,
        saleUnit: true,
        availability: true,
      },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    }),
  );
}
