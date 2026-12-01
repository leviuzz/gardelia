/**
 * «Disegna il tuo ramo» (marketplace M9-1, ADR-092), lato fioreria: la scheda di Impostazioni →
 * Negozio online (accesa solo con gli ordini online) e il consenso articolo per articolo («Offri in
 * "Disegna il tuo ramo"», anche per più articoli insieme dal Catalogo). Il flag «usabile nel
 * Diseñador» non vale come consenso: chi compra vede il prezzo per pezzo.
 *
 * Il consenso si dà solo a componenti del Diseñador attivi, non misure e con almeno una foto
 * (`designerItemProblem`); il database ripete tipo, stato e misura (CHECK). Nel registro, come
 * «Mostra nel negozio», una riga per articolo con il cambio.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  AUDIT_ACTIONS,
  DESIGNER_ITEM_TYPES,
  DESIGNER_LIMITS,
  DESIGNER_STEPS,
  designerItemProblem,
  designerStepOf,
  parseCatalogBulkIds,
  storeDesignerInputSchema,
  toFieldErrors,
  type CurrencyCode,
  type DesignerStep,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { getEntitlements, requireEntitlement } from './billing';

/** La scheda «Disegna il tuo ramo» di Impostazioni → Negozio online. */
export interface StoreDesignerSettingsDto {
  /** L'interruttore salvato (vale per chi compra solo con il Designer di bouquet nel piano). */
  readonly enabled: boolean;
  /**
   * Il Designer di bouquet è nel piano. Senza, chi compra non vede «Disegna il tuo ramo» anche con
   * l'interruttore acceso, e la scheda lascia solo spegnerlo.
   */
  readonly included: boolean;
  /** La scheda si accende solo con gli ordini online accesi. */
  readonly ordersEnabled: boolean;
  /** La manodopera: il «Costo di realizzazione» del Designer di bouquet. */
  readonly laborFeeMinor: number;
  readonly currency: CurrencyCode;
  /** Articoli offerti per passo (fiori, verde, carta e vasi, nastri e accessori). */
  readonly offered: Readonly<Record<DesignerStep, number>>;
  /** Offerti senza foto: chi compra non li vede. */
  readonly offeredWithoutPhoto: number;
  /** Fiori e verde offerti senza un ritaglio pronto: con loro il boceto non si disegna. */
  readonly withoutCutout: number;
  readonly limit: number;
}

/**
 * La scheda; la legge chi può cambiare le Impostazioni del negozio, anche senza il Designer di
 * bouquet nel piano (così si vede che è spenta e si può spegnere l'interruttore).
 */
export async function getStoreDesignerSettings(
  ctx: TenantContext,
): Promise<StoreDesignerSettingsDto> {
  requirePermission(ctx, 'tenant:settings:update');
  return withTenantContext(getDb(), ctx, async (tx) => {
    const [store, tenant, items, entitlements] = await Promise.all([
      tx.onlineStore.findUnique({
        where: { tenantId: ctx.tenantId },
        select: { designerEnabled: true, ordersEnabled: true },
      }),
      tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { builderLaborFeeMinor: true },
      }),
      tx.catalogItem.findMany({
        where: { tenantId: ctx.tenantId, isDesignerOnline: true },
        select: {
          type: true,
          photos: { where: { status: 'ACTIVE' }, select: { cutoutStatus: true } },
        },
      }),
      getEntitlements(ctx, tx),
    ]);
    const offered = Object.fromEntries(DESIGNER_STEPS.map((step) => [step, 0])) as Record<
      DesignerStep,
      number
    >;
    let offeredWithoutPhoto = 0;
    let withoutCutout = 0;
    for (const item of items) {
      const step = designerStepOf(item.type);
      if (step) offered[step] += 1;
      if (item.photos.length === 0) offeredWithoutPhoto += 1;
      else if (
        (step === 'FLOWER' || step === 'FOLIAGE') &&
        !item.photos.some((photo) => photo.cutoutStatus === 'READY')
      ) {
        withoutCutout += 1;
      }
    }
    return {
      enabled: store?.designerEnabled ?? false,
      included: entitlements.storefrontDesigner,
      ordersEnabled: store?.ordersEnabled ?? false,
      laborFeeMinor: tenant.builderLaborFeeMinor,
      currency: ctx.currency,
      offered,
      offeredWithoutPhoto,
      withoutCutout,
      limit: DESIGNER_LIMITS.offeredMax,
    };
  });
}

/**
 * Accende o spegne «Disegna il tuo ramo». Si accende solo con il Designer di bouquet nel piano e
 * con gli ordini online accesi (`designer_needs_orders`, ripetuto dal CHECK del database); si
 * spegne sempre, anche senza il piano. Nel registro il cambio.
 */
export async function updateStoreDesigner(ctx: TenantContext, rawInput: unknown): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  const parsed = storeDesignerInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  await withTenantContext(getDb(), ctx, async (tx) => {
    if (input.enabled) await requireEntitlement(ctx, 'storefrontDesigner', tx);
    const rows = await tx.$queryRaw<{ designerEnabled: boolean; ordersEnabled: boolean }[]>`
      SELECT "designerEnabled", "ordersEnabled" FROM "OnlineStore"
      WHERE "tenantId" = ${ctx.tenantId}::uuid FOR UPDATE`;
    const store = rows[0];
    if (input.enabled && !store?.ordersEnabled) throw new ConflictError('designer_needs_orders');
    if (!store || store.designerEnabled === input.enabled) return;
    await tx.onlineStore.update({
      where: { tenantId: ctx.tenantId },
      data: { designerEnabled: input.enabled },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.storeDesignerUpdated,
      entityType: 'OnlineStore',
      entityId: ctx.tenantId,
      metadata: {
        changes: { designerEnabled: { from: store.designerEnabled, to: input.enabled } },
      },
    });
  });
}

export interface DesignerBulkResult {
  readonly changed: number;
  /** Articoli scelti che non si possono offrire (tipo, archiviati, misure, senza foto). */
  readonly skipped: number;
}

/**
 * «Offri in "Disegna il tuo ramo"» / «Togli» per uno o più articoli (al massimo una pagina del
 * Catalogo). Si offrono solo con il Designer di bouquet nel piano e solo gli articoli che lo
 * permettono (gli altri si saltano e si contano), mai oltre 150 nella fioreria; «Togli» vale sempre.
 * Un ID che non è della fioreria respinge tutta la richiesta (404 con l'evento di sicurezza). Ogni
 * articolo cambiato ha la sua riga nel registro.
 */
export async function setCatalogItemsInDesigner(
  ctx: TenantContext,
  rawIds: unknown,
  offered: unknown,
): Promise<DesignerBulkResult> {
  requirePermission(ctx, 'catalog:write');
  if (typeof offered !== 'boolean') throw new ValidationError({ offered: 'invalid_option' });
  const parsed = parseCatalogBulkIds(rawIds);
  if ('error' in parsed) {
    if (parsed.error === 'invalid') throw new NotFoundError('CatalogItem');
    throw new ValidationError({
      items: parsed.error === 'empty' ? 'catalog_bulk_empty' : 'catalog_bulk_too_many',
    });
  }
  const { ids } = parsed;
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    // Il tetto dei 150: un'accensione alla volta per fioreria.
    if (offered) {
      await requireEntitlement(ctx, 'storefrontDesigner', tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:designer-items'), hashtext(${ctx.tenantId}))`;
    }
    const items = await tx.catalogItem.findMany({
      where: { tenantId: ctx.tenantId, id: { in: [...ids] } },
      select: {
        id: true,
        name: true,
        type: true,
        status: true,
        sizeOfItemId: true,
        isDesignerOnline: true,
        _count: { select: { photos: { where: { status: 'ACTIVE' } } } },
      },
    });
    const missing = ids.find((id) => !items.some((item) => item.id === id));
    if (missing !== undefined) return { missing, changed: 0, skipped: 0 };
    const offerable = (item: (typeof items)[number]) =>
      designerItemProblem({ ...item, photoCount: item._count.photos }) === null;
    const toChange = items.filter(
      (item) => item.isDesignerOnline !== offered && (!offered || offerable(item)),
    );
    const skipped = offered
      ? items.filter((item) => !item.isDesignerOnline && !offerable(item)).length
      : 0;
    if (offered && toChange.length > 0) {
      const count = await tx.catalogItem.count({
        where: {
          tenantId: ctx.tenantId,
          isDesignerOnline: true,
          type: { in: [...DESIGNER_ITEM_TYPES] },
        },
      });
      if (count + toChange.length > DESIGNER_LIMITS.offeredMax) {
        throw new ConflictError('designer_offered_limit');
      }
    }
    for (const item of toChange) {
      await tx.catalogItem.update({
        where: { id: item.id, tenantId: ctx.tenantId },
        data: { isDesignerOnline: offered },
      });
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.catalogItemUpdated,
        entityType: 'CatalogItem',
        entityId: item.id,
        metadata: {
          name: item.name,
          changes: { isDesignerOnline: { from: item.isDesignerOnline, to: offered } },
        },
      });
    }
    return { missing: null, changed: toChange.length, skipped };
  });
  if (result.missing !== null) return notFound(ctx, 'CatalogItem', result.missing);
  return { changed: result.changed, skipped: result.skipped };
}
