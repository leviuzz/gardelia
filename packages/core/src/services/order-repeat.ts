/**
 * Marketplace M8-2 (ADR-094): «Ripeti l'ordine» nella pagina di ogni ordine (non le bozze). Nasce una
 * bozza per lo stesso cliente:
 *
 *  - i prodotti del catalogo ai prezzi di oggi, con i colori scelti allora dove la ricetta di oggi li
 *    permette ancora; quelli non più attivi o esauriti si saltano (e lo si dice);
 *  - le righe libere come erano (descrizione, prezzo, costo); «Armado en ramo» solo con i suoi fiori;
 *  - i rami del Designer ricalcolati dal catalogo di oggi; un disegno archiviato, non più valido o
 *    disegnato da un cliente nella vetrina (M9-1, vive solo nel suo ordine) si salta;
 *  - il modo, l'indirizzo e chi riceve; mai il giorno, la fascia, il biglietto, il codice di una
 *    promo né lo sconto: la consegna si sceglie confermando la bozza, come per ogni bozza.
 *
 * Proprietario e gerente (`orders:write`). La bozza non mette da parte merce (come le altre bozze).
 */
import { getDb, withTenantContext, type Prisma } from '@floral/db';
import {
  AUDIT_ACTIONS,
  formatOrderNumber,
  isUuid,
  orderPaymentStatus,
  readArrangementSnapshot,
  resolveLocale,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { getEntitlements } from './billing';
import {
  catalogLineDraft,
  configurationLineDraft,
  customLineDraft,
  lineRowData,
  snapshotColorChoices,
  type LineDraft,
} from './line-internals';
import { nextTenantCounter } from './quote-internals';

const lineSelect = {
  kind: true,
  catalogItemId: true,
  bouquetConfigurationId: true,
  description: true,
  quantity: true,
  unitPriceMinor: true,
  unitCostMinor: true,
  snapshot: true,
} as const satisfies Prisma.OrderLineSelect;

type SourceLine = Prisma.OrderLineGetPayload<{ select: typeof lineSelect }>;

export interface RepeatOrderResult {
  readonly orderId: string;
  readonly number: number;
  /** Le righe che non si ripetono (prodotti non più attivi o esauriti, disegni non più validi). */
  readonly skipped: number;
}

export async function repeatOrder(ctx: TenantContext, orderId: string): Promise<RepeatOrderResult> {
  requirePermission(ctx, 'orders:write');
  if (!isUuid(orderId)) throw new NotFoundError('Order');
  const entitlements = await getEntitlements(ctx);
  // I rami del Designer solo con il Designer nel piano e il permesso, come «Nuovo ordine».
  const canDesign = entitlements.bouquetBuilder && hasPermission(ctx, 'builder:use');

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const source = await tx.order.findFirst({
      where: { tenantId: ctx.tenantId, id: orderId },
      select: {
        id: true,
        number: true,
        status: true,
        customerId: true,
        fulfillmentMode: true,
        customerAddressId: true,
        deliveryAddressLine1: true,
        deliveryAddressLine2: true,
        deliveryNeighborhood: true,
        deliveryCity: true,
        deliveryRegion: true,
        deliveryPostalCode: true,
        deliveryCountryCode: true,
        deliveryPlaceId: true,
        deliveryLatitude: true,
        deliveryLongitude: true,
        deliveryCoordinatesAt: true,
        deliveryNotes: true,
        recipientName: true,
        recipientPhone: true,
        lines: {
          where: { tenantId: ctx.tenantId },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          select: lineSelect,
        },
      },
    });
    if (!source) return null;
    // Una bozza si continua, non si ripete.
    if (source.status === 'DRAFT') throw new ConflictError('order_not_confirmed');
    const [customer, tenant] = await Promise.all([
      tx.customer.findFirst({
        where: { tenantId: ctx.tenantId, id: source.customerId },
        select: { id: true, status: true, acquisitionSource: true },
      }),
      tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { defaultLocale: true },
      }),
    ]);
    if (!customer || customer.status !== 'ACTIVE') {
      throw new ConflictError('repeat_customer_archived');
    }
    const locale = resolveLocale(tenant.defaultLocale);

    /** La riga della bozza nuova, o null se non si ripete. */
    const repeatLineDraft = async (line: SourceLine): Promise<LineDraft | null> => {
      switch (line.kind) {
        case 'CATALOG_ITEM': {
          if (!line.catalogItemId) return null;
          const choices = snapshotColorChoices(line.snapshot);
          try {
            return await catalogLineDraft(
              tx,
              ctx,
              line.catalogItemId,
              choices.length > 0 ? { choices, locale } : undefined,
            );
          } catch (error) {
            // Archiviato, esaurito o tolto dal catalogo: si salta.
            if (error instanceof ValidationError) return null;
            throw error;
          }
        }
        case 'CUSTOM':
          return {
            ...customLineDraft({
              description: line.description,
              unitPrice: line.unitPriceMinor,
            }),
            unitCostMinor: line.unitCostMinor,
            snapshot: (line.snapshot ?? {}) as Prisma.InputJsonValue,
          };
        case 'BUILDER': {
          if (!canDesign || !line.bouquetConfigurationId) return null;
          try {
            return await configurationLineDraft(tx, ctx, line.bouquetConfigurationId);
          } catch (error) {
            if (
              error instanceof ConflictError &&
              error.reason === 'builder_configuration_outdated'
            ) {
              return null;
            }
            throw error;
          }
        }
      }
    };

    // Una confezione («Armado en ramo», M2-2) è una riga libera legata ai suoi fiori: si ripete
    // solo con i fiori, se no conta fra le saltate (revisione di M8: niente armado senza i fiori).
    const arrangementOf = (line: SourceLine) =>
      line.kind === 'CUSTOM' ? readArrangementSnapshot(line.snapshot) : null;
    const drafts: (LineDraft | null)[] = [];
    for (const line of source.lines) {
      drafts.push(arrangementOf(line) ? null : await repeatLineDraft(line));
    }
    const repeatedItems = new Set(
      source.lines.flatMap((line, index) =>
        line.kind === 'CATALOG_ITEM' && line.catalogItemId && drafts[index]
          ? [line.catalogItemId]
          : [],
      ),
    );
    const lines: { draft: LineDraft; quantity: number }[] = [];
    let skipped = 0;
    for (const [index, line] of source.lines.entries()) {
      const arrangement = arrangementOf(line);
      const draft = arrangement
        ? repeatedItems.has(arrangement.forItemId)
          ? await repeatLineDraft(line)
          : null
        : drafts[index];
      if (draft) lines.push({ draft, quantity: line.quantity });
      else skipped += 1;
    }
    if (lines.length === 0) throw new ConflictError('repeat_nothing');

    // L'indirizzo salvato del cliente solo se c'è ancora.
    const savedAddress = source.customerAddressId
      ? await tx.customerAddress.findFirst({
          where: {
            tenantId: ctx.tenantId,
            id: source.customerAddressId,
            customerId: customer.id,
            status: 'ACTIVE',
          },
          select: { id: true },
        })
      : null;
    const number = await nextTenantCounter(tx, ctx.tenantId, 'order');
    const subtotalMinor = lines.reduce(
      (total, { draft, quantity }) => total + draft.unitPriceMinor * quantity,
      0,
    );
    const delivery = source.fulfillmentMode === 'DELIVERY';
    const order = await tx.order.create({
      data: {
        tenantId: ctx.tenantId,
        number,
        customerId: customer.id,
        status: 'DRAFT',
        currency: ctx.currency,
        fulfillmentMode: source.fulfillmentMode,
        scheduledDate: null,
        customerAddressId: delivery ? (savedAddress?.id ?? null) : null,
        deliveryAddressLine1: delivery ? source.deliveryAddressLine1 : null,
        deliveryAddressLine2: delivery ? source.deliveryAddressLine2 : null,
        deliveryNeighborhood: delivery ? source.deliveryNeighborhood : null,
        deliveryCity: delivery ? source.deliveryCity : null,
        deliveryRegion: delivery ? source.deliveryRegion : null,
        deliveryPostalCode: delivery ? source.deliveryPostalCode : null,
        deliveryCountryCode: delivery ? source.deliveryCountryCode : null,
        // Il luogo di Google con le coordinate e la loro data (la cache resta di 30 giorni): il
        // costo per distanza della bozza parte da lì (revisione di M8).
        deliveryPlaceId: delivery ? source.deliveryPlaceId : null,
        deliveryLatitude: delivery ? source.deliveryLatitude : null,
        deliveryLongitude: delivery ? source.deliveryLongitude : null,
        deliveryCoordinatesAt: delivery ? source.deliveryCoordinatesAt : null,
        deliveryNotes: delivery ? source.deliveryNotes : null,
        recipientName: source.recipientName,
        recipientPhone: source.recipientPhone,
        subtotalMinor,
        totalMinor: subtotalMinor,
        paymentStatus: orderPaymentStatus(0, subtotalMinor),
        acquisitionSource: customer.acquisitionSource,
        // La bozza ricorda da dove nasce: riparte da modo, indirizzo e chi riceve di quell'ordine.
        repeatedFromOrderId: source.id,
        createdById: ctx.userId,
      },
      select: { id: true },
    });
    await tx.orderLine.createMany({
      data: lines.map(({ draft, quantity }, index) => ({
        tenantId: ctx.tenantId,
        orderId: order.id,
        ...lineRowData(draft, quantity, index),
      })),
    });
    await tx.orderStatusEvent.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: order.id,
        fromStatus: null,
        toStatus: 'DRAFT',
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.orderRepeated,
      entityType: 'Order',
      entityId: order.id,
      metadata: {
        number: formatOrderNumber(number),
        from: formatOrderNumber(source.number),
        fromOrderId: source.id,
        lines: lines.length,
        skipped,
      },
    });
    return { orderId: order.id, number, skipped };
  });
  if (!result) return notFound(ctx, 'Order', orderId);
  return result;
}
