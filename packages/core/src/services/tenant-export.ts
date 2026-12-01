/**
 * "Descargar los datos de la florería" (ADR-079): il titolare scarica uno ZIP con un CSV per area
 * (clienti, catalogo, preventivi, ordini, pagamenti, inventario, squadra, Floral Care) e un LEEME.
 * Serve per tenere i propri dati (anche prima di eliminare la fioreria, ADR-074) o portarli altrove.
 * Si legge tutto nel contesto della fioreria, con la RLS attiva; nel registro restano solo i conteggi.
 */
import { zipSync, strToU8 } from 'fflate';
import { getDb, withTenantContext } from '@floral/db';
import {
  AUDIT_ACTIONS,
  MX_REGIONS,
  careChargeStatus,
  carePortalInviteStatus,
  formatCareChargeNumber,
  formatOrderNumber,
  formatPromoCode,
  formatQuoteNumber,
  formatServiceRequestNumber,
  formatSubscriptionNumber,
  storefrontServiceDisplayName,
  formatTimeOfDay,
  minorToDecimalString,
  parseCarePriceSnapshot,
  parseSubscriptionTerms,
  reviewAuthorLabel,
  toContainerShape,
  toCsv,
  todayInTimeZone,
  type CsvColumn,
  type ServiceDeclineReason,
  type ServiceRequestStatus,
  type StorefrontServiceKind,
} from '@floral/domain';
import { recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { LABELS, NO, YES, readme, serviceRequestDetailsEs } from '../export/labels-es';
import { logger } from '../logger';
import { requiredParts } from './care-internals';

export interface TenantExportFile {
  /** "gardelia-las-camelias-2026-11-24.zip". */
  readonly fileName: string;
  readonly bytes: Uint8Array;
}

interface Section {
  readonly name: string;
  readonly what: string;
  readonly csv: string;
  readonly rows: number;
}

function section<T>(
  name: string,
  what: string,
  columns: readonly CsvColumn<T>[],
  rows: readonly T[],
): Section {
  return { name, what, csv: toCsv(columns, rows), rows: rows.length };
}

const yesNo = (value: boolean) => (value ? YES : NO);

export async function exportTenantData(
  ctx: TenantContext,
  now: Date = new Date(),
): Promise<TenantExportFile> {
  requirePermission(ctx, 'tenant:export');

  // Date e ore nel fuso della fioreria ("2026-11-24 10:30"); i giorni di calendario come sono.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ctx.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const dateTime = (value: Date | null | undefined): string | null => {
    if (!value) return null;
    const p = Object.fromEntries(parts.formatToParts(value).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  };
  const day = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10) : null);
  const money = (minor: number | null | undefined) =>
    minor === null || minor === undefined ? null : minorToDecimalString(minor, ctx.currency);
  const time = (minutes: number | null | undefined) =>
    minutes === null || minutes === undefined ? null : formatTimeOfDay(minutes);
  const region = (code: string | null | undefined) =>
    code ? (MX_REGIONS.find((item) => item.code === code)?.name ?? code) : null;
  const tenantId = ctx.tenantId;
  const where = { tenantId };

  const data = await withTenantContext(getDb(), ctx, async (tx) => {
    const [
      customers,
      addresses,
      occasions,
      items,
      recipeLines,
      quotes,
      quoteLines,
      orders,
      orderLines,
      payments,
      stock,
      movements,
      suppliers,
      members,
      contracts,
      visits,
      plants,
      charges,
      chargeLines,
      carePayments,
      careBlocks,
      portalInvites,
      portalAccesses,
      careMessages,
      orderMessages,
      orderChanges,
      paymentProofs,
      storefrontServices,
      serviceRequests,
      cashCollections,
      requestMessages,
      priceChanges,
      assistantCredits,
      assistantRequests,
      catalogExtras,
      orderReviews,
      subscriptionSkips,
      subscriptionPauses,
      subscriptionChanges,
    ] = await Promise.all([
      tx.customer.findMany({ where, orderBy: { createdAt: 'asc' } }),
      tx.customerAddress.findMany({ where, orderBy: { createdAt: 'asc' } }),
      tx.customerOccasion.findMany({ where, orderBy: [{ month: 'asc' }, { day: 'asc' }] }),
      tx.catalogItem.findMany({ where, orderBy: { name: 'asc' } }),
      tx.bouquetRecipeLine.findMany({
        where,
        orderBy: [{ recipeId: 'asc' }, { sortOrder: 'asc' }],
        select: {
          quantity: true,
          ingredientItemId: true,
          customerPicksColor: true,
          showOnline: true,
          recipe: { select: { catalogItemId: true } },
        },
      }),
      tx.quote.findMany({ where, orderBy: { number: 'asc' } }),
      tx.quoteLine.findMany({ where, orderBy: [{ quoteId: 'asc' }, { sortOrder: 'asc' }] }),
      tx.order.findMany({ where, orderBy: { number: 'asc' } }),
      tx.orderLine.findMany({ where, orderBy: [{ orderId: 'asc' }, { sortOrder: 'asc' }] }),
      tx.orderPayment.findMany({ where, orderBy: { createdAt: 'asc' } }),
      tx.inventoryItem.findMany({ where }),
      tx.inventoryMovement.findMany({ where, orderBy: { createdAt: 'asc' } }),
      tx.supplier.findMany({ where, orderBy: { name: 'asc' } }),
      tx.membership.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        select: {
          role: true,
          status: true,
          createdAt: true,
          user: { select: { name: true, email: true } },
        },
      }),
      tx.customerSubscription.findMany({ where, orderBy: { number: 'asc' } }),
      tx.careVisit.findMany({ where, orderBy: [{ scheduledDate: 'asc' }] }),
      tx.carePlant.findMany({ where, orderBy: [{ subscriptionId: 'asc' }, { sortOrder: 'asc' }] }),
      tx.careCharge.findMany({ where, orderBy: { number: 'asc' } }),
      tx.careChargeLine.findMany({ where, orderBy: [{ chargeId: 'asc' }, { position: 'asc' }] }),
      tx.carePayment.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        include: { allocations: { select: { chargeId: true, amountMinor: true } } },
      }),
      tx.careBlock.findMany({
        where,
        orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
        include: {
          slot: { select: { weekday: true, startMinutes: true, endMinutes: true } },
          _count: { select: { changes: true } },
        },
      }),
      tx.carePortalInvite.findMany({ where, orderBy: { createdAt: 'asc' } }),
      tx.carePortalAccess.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { name: true, email: true } } },
      }),
      tx.careMessage.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: {
          author: { select: { name: true } },
          photo: { select: { removedAt: true, deletedAt: true } },
        },
      }),
      // M3: i messaggi con chi ha fatto un ordine online.
      tx.orderMessage.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          orderId: true,
          authorKind: true,
          body: true,
          photoKey: true,
          photoRemovedAt: true,
          photoDeletedAt: true,
          readByShopAt: true,
          createdAt: true,
          author: { select: { name: true } },
          kind: true,
          answer: true,
        },
      }),
      // M3-2: i cambi chiesti a chi compra sugli ordini online da accettare.
      tx.orderChangeRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          orderId: true,
          status: true,
          round: true,
          message: true,
          askedAt: true,
          answeredAt: true,
          declineReason: true,
          createdAt: true,
        },
      }),
      // M3-3: le prove di pagamento (senza le foto) e i contanti di chi consegna.
      tx.orderPaymentProof.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          orderId: true,
          amountMinor: true,
          note: true,
          status: true,
          rejectReason: true,
          reviewedAt: true,
          photoDeletedAt: true,
          createdAt: true,
          buyer: { select: { name: true } },
          payment: { select: { amountMinor: true } },
        },
      }),
      // M5: i servizi in vetrina e le richieste (senza le foto).
      tx.storefrontService.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          kind: true,
          name: true,
          description: true,
          includes: true,
          priceFromMinor: true,
          isPublished: true,
          status: true,
          _count: { select: { photos: { where: { status: 'ACTIVE' } } } },
        },
      }),
      tx.serviceRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          number: true,
          kind: true,
          status: true,
          createdAt: true,
          customerId: true,
          preferredDate: true,
          addressLine1: true,
          neighborhood: true,
          city: true,
          budgetMinor: true,
          contactPhone: true,
          message: true,
          answers: true,
          declineReasonCode: true,
          declineReason: true,
          quoteDeclinedAt: true,
          quoteDeclineReason: true,
          service: { select: { kind: true, name: true } },
          _count: { select: { photos: true } },
        },
      }),
      tx.orderCashCollection.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          orderId: true,
          amountMinor: true,
          note: true,
          status: true,
          rejectReason: true,
          reviewedAt: true,
          createdAt: true,
          collectedBy: { select: { user: { select: { name: true } } } },
          payment: { select: { amountMinor: true } },
        },
      }),
      // M5-2: i messaggi sulle richieste dei servizi.
      tx.serviceRequestMessage.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          requestId: true,
          authorKind: true,
          body: true,
          photoKey: true,
          photoRemovedAt: true,
          photoDeletedAt: true,
          readByShopAt: true,
          createdAt: true,
          author: { select: { name: true } },
        },
      }),
      // M6-2a: i prezzi nuovi mandati ai clienti di Floral Care e le risposte.
      tx.carePriceChange.findMany({
        where,
        orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          subscriptionId: true,
          status: true,
          sentAt: true,
          before: true,
          after: true,
          answeredAt: true,
          declineReason: true,
          handledAt: true,
          appliedAt: true,
        },
      }),
      // M6-3: i crediti dell'assistente dati ai contratti (regali, domande del mese, pacchetti, resi).
      tx.assistantCreditAllocation.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          subscriptionId: true,
          kind: true,
          credits: true,
          period: true,
          priceMinor: true,
          createdAt: true,
        },
      }),
      // M6-3b: i pacchetti chiesti dai clienti, con lo stato (il motivo del rifiuto è del cliente).
      tx.assistantCreditRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          subscriptionId: true,
          credits: true,
          priceMinor: true,
          status: true,
          declineReason: true,
          createdAt: true,
          decidedAt: true,
        },
      }),
      // M2-2: i complementi dei prodotti, nell'ordine della fioreria.
      tx.catalogItemExtra.findMany({
        where,
        orderBy: [{ itemId: 'asc' }, { sortOrder: 'asc' }],
        select: { itemId: true, extraItemId: true, sortOrder: true },
      }),
      // M8-2: le opinioni sugli ordini online (la nota interna di Gardelia no).
      tx.orderReview.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          orderId: true,
          rating: true,
          comment: true,
          createdAt: true,
          reply: true,
          repliedAt: true,
          reportReason: true,
          reportNote: true,
          reportedAt: true,
          status: true,
          moderatedAt: true,
          buyer: { select: { name: true } },
        },
      }),
      // M7-1: i salti delle consegne degli abbonamenti (anche quelli annullati, per la storia).
      tx.customerSubscriptionSkip.findMany({
        where,
        orderBy: [{ subscriptionId: 'asc' }, { date: 'asc' }, { createdAt: 'asc' }],
      }),
      // M7-2: le pause e i cambi degli abbonamenti (date, stati e totali: mai messaggi né motivi).
      tx.customerSubscriptionPause.findMany({
        where,
        orderBy: [{ subscriptionId: 'asc' }, { startDate: 'asc' }, { createdAt: 'asc' }],
      }),
      tx.customerSubscriptionChange.findMany({
        where,
        orderBy: [{ subscriptionId: 'asc' }, { sentAt: 'asc' }],
        select: {
          subscriptionId: true,
          status: true,
          before: true,
          after: true,
          sentAt: true,
          answeredAt: true,
          handledAt: true,
          appliedAt: true,
          effectiveFrom: true,
        },
      }),
    ]);
    return {
      customers,
      addresses,
      occasions,
      items,
      recipeLines,
      quotes,
      quoteLines,
      orders,
      orderLines,
      payments,
      stock,
      movements,
      suppliers,
      members,
      contracts,
      visits,
      plants,
      charges,
      chargeLines,
      carePayments,
      careBlocks,
      portalInvites,
      portalAccesses,
      careMessages,
      orderMessages,
      orderChanges,
      paymentProofs,
      cashCollections,
      storefrontServices,
      serviceRequests,
      requestMessages,
      priceChanges,
      assistantCredits,
      assistantRequests,
      catalogExtras,
      orderReviews,
      subscriptionSkips,
      subscriptionPauses,
      subscriptionChanges,
    };
  });

  const customerName = new Map(data.customers.map((row) => [row.id, row.displayName]));
  const itemName = new Map(data.items.map((row) => [row.id, row.name]));
  const supplierName = new Map(data.suppliers.map((row) => [row.id, row.name]));
  const quoteNumber = new Map(data.quotes.map((row) => [row.id, formatQuoteNumber(row.number)]));
  const requestNumber = new Map(
    data.serviceRequests.map((row) => [row.id, formatServiceRequestNumber(row.number)]),
  );
  // M5-2: l'ultimo preventivo di ogni richiesta (i preventivi sono in ordine di creazione).
  const requestQuote = new Map<string, string>();
  for (const quote of data.quotes) {
    if (quote.serviceRequestId)
      requestQuote.set(quote.serviceRequestId, formatQuoteNumber(quote.number));
  }
  const orderNumber = new Map(data.orders.map((row) => [row.id, formatOrderNumber(row.number)]));
  const contractNumber = new Map(
    data.contracts.map((row) => [row.id, formatSubscriptionNumber(row.number)]),
  );
  // La tabella delle pause serve alle consegne (M7-2) e a Floral Care (ADR-097): un file per tipo.
  const contractKind = new Map(data.contracts.map((row) => [row.id, row.kind]));
  const stockItem = new Map(data.stock.map((row) => [row.id, row.catalogItemId]));
  const chargeNumber = new Map(
    data.charges.map((row) => [row.id, formatCareChargeNumber(row.number)]),
  );
  const today = todayInTimeZone(ctx.timezone);

  type Customer = (typeof data.customers)[number];
  type Address = (typeof data.addresses)[number];
  type Occasion = (typeof data.occasions)[number];
  type Item = (typeof data.items)[number];
  type RecipeLine = (typeof data.recipeLines)[number];
  type CatalogExtraRow = (typeof data.catalogExtras)[number];
  type Quote = (typeof data.quotes)[number];
  type QuoteLine = (typeof data.quoteLines)[number];
  type Order = (typeof data.orders)[number];
  type OrderLine = (typeof data.orderLines)[number];
  type Payment = (typeof data.payments)[number];
  type Stock = (typeof data.stock)[number];
  type Movement = (typeof data.movements)[number];
  type Supplier = (typeof data.suppliers)[number];
  type Member = (typeof data.members)[number];
  type Contract = (typeof data.contracts)[number];
  type SubscriptionSkip = (typeof data.subscriptionSkips)[number];
  type SubscriptionPause = (typeof data.subscriptionPauses)[number];
  type SubscriptionChange = (typeof data.subscriptionChanges)[number];
  type Visit = (typeof data.visits)[number];
  type Plant = (typeof data.plants)[number];
  type Charge = (typeof data.charges)[number];
  type ChargeLine = (typeof data.chargeLines)[number];
  type CarePaymentRow = (typeof data.carePayments)[number];
  type CareBlockRow = (typeof data.careBlocks)[number];
  type PortalRow =
    | { readonly kind: 'invite'; readonly row: (typeof data.portalInvites)[number] }
    | { readonly kind: 'access'; readonly row: (typeof data.portalAccesses)[number] };
  type CareMessageRow = (typeof data.careMessages)[number];
  type OrderMessageRow = (typeof data.orderMessages)[number];
  type OrderChangeRow = (typeof data.orderChanges)[number];
  type PaymentProofRow = (typeof data.paymentProofs)[number];
  type CashCollectionRow = (typeof data.cashCollections)[number];
  type OrderReviewRow = (typeof data.orderReviews)[number];
  type StorefrontServiceRow = (typeof data.storefrontServices)[number];
  type ServiceRequestRow = (typeof data.serviceRequests)[number];
  type RequestMessageRow = (typeof data.requestMessages)[number];
  type PriceChangeRow = (typeof data.priceChanges)[number];
  type AssistantCreditRow = (typeof data.assistantCredits)[number];
  type AssistantRequestRow = (typeof data.assistantRequests)[number];
  const perVisit = (value: unknown) => money(parseCarePriceSnapshot(value)?.perVisitMinor);
  const serviceName = (service: { readonly kind: string; readonly name: string | null }) =>
    storefrontServiceDisplayName({
      kind: service.kind as StorefrontServiceKind,
      name: service.name,
    });
  const requestDetails = serviceRequestDetailsEs;
  const reviewStatus = (status: string) =>
    LABELS.moneyReviewStatus[status as keyof typeof LABELS.moneyReviewStatus] ?? status;

  const sections: Section[] = [
    section<Customer>(
      'clientes.csv',
      'clientes',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Nombre', value: (r) => r.displayName },
        { header: 'Tipo', value: (r) => LABELS.customerType[r.type] },
        { header: 'Razón social', value: (r) => r.legalName },
        { header: 'RFC', value: (r) => r.taxId },
        { header: 'Correo', value: (r) => r.email },
        { header: 'Teléfono', value: (r) => r.phone, numeric: true },
        { header: 'Etiquetas', value: (r) => r.tags.join(', ') },
        { header: 'Origen', value: (r) => LABELS.source[r.acquisitionSource] },
        { header: 'Cómo nos conoció', value: (r) => r.acquisitionChannel },
        { header: 'Acepta promociones', value: (r) => yesNo(r.marketingConsent) },
        // M8-1: chi l'ha registrato (la florería o el cliente en línea) e quando.
        {
          header: 'Promociones: registrado por',
          value: (r) =>
            r.marketingConsentSource
              ? (LABELS.consentSource[
                  r.marketingConsentSource as keyof typeof LABELS.consentSource
                ] ?? r.marketingConsentSource)
              : null,
        },
        {
          header: 'Promociones: desde',
          value: (r) => (r.marketingConsentAt ? dateTime(r.marketingConsentAt) : null),
        },
        { header: 'Preferencias', value: (r) => r.preferences },
        { header: 'Restricciones', value: (r) => r.restrictions },
        { header: 'Notas', value: (r) => r.notes },
        { header: 'Estado', value: (r) => LABELS.record[r.status] },
        { header: 'Creado', value: (r) => dateTime(r.createdAt) },
      ],
      data.customers,
    ),
    section<Address>(
      'direcciones.csv',
      'direcciones de los clientes',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Nombre de la dirección', value: (r) => r.label },
        { header: 'Recibe', value: (r) => r.recipientName },
        { header: 'Teléfono de quien recibe', value: (r) => r.recipientPhone, numeric: true },
        { header: 'Calle y número', value: (r) => r.addressLine1 },
        { header: 'Interior', value: (r) => r.addressLine2 },
        { header: 'Colonia', value: (r) => r.neighborhood },
        { header: 'Municipio', value: (r) => r.city },
        { header: 'Entidad federativa', value: (r) => region(r.region) },
        { header: 'Código postal', value: (r) => r.postalCode, numeric: true },
        { header: 'Referencias', value: (r) => r.deliveryNotes },
        { header: 'Principal', value: (r) => yesNo(r.isDefault) },
        { header: 'Estado del registro', value: (r) => LABELS.record[r.status] },
      ],
      data.addresses,
    ),
    section<Occasion>(
      'fechas_especiales.csv',
      'fechas especiales de los clientes',
      [
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Tipo', value: (r) => LABELS.occasion[r.type] },
        { header: 'Nombre de la fecha', value: (r) => r.label },
        { header: 'Persona', value: (r) => r.personName },
        { header: 'Día', value: (r) => r.day, numeric: true },
        { header: 'Mes', value: (r) => r.month, numeric: true },
        { header: 'Año', value: (r) => r.year, numeric: true },
        { header: 'Notas', value: (r) => r.notes },
        // M8-1: la fecha la compartió el cliente con un pedido en línea.
        { header: 'Compartida por el cliente', value: (r) => yesNo(r.fromBuyerAt !== null) },
      ],
      data.occasions,
    ),
    section<Item>(
      'catalogo.csv',
      'productos y servicios del catálogo',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Nombre', value: (r) => r.name },
        { header: 'Tipo', value: (r) => LABELS.itemType[r.type] },
        { header: 'SKU', value: (r) => r.sku },
        { header: 'Descripción', value: (r) => r.description },
        { header: 'Unidad', value: (r) => LABELS.unit[r.saleUnit] },
        { header: 'Precio', value: (r) => money(r.priceMinor), numeric: true },
        { header: 'Costo', value: (r) => money(r.costMinor), numeric: true },
        { header: 'Moneda', value: (r) => r.currency },
        { header: 'Disponibilidad', value: (r) => LABELS.availability[r.availability] },
        { header: 'En la tienda en línea', value: (r) => yesNo(r.isOnline) },
        // «Diseña tu ramo» (M9-1): l'articolo si offre a chi compone il suo ramo nella vetrina.
        { header: 'En «Diseña tu ramo»', value: (r) => yesNo(r.isDesignerOnline) },
        // Tamaños (M2-1): il nome del tamaño e il principale del gruppo.
        { header: 'Tamaño', value: (r) => r.sizeLabel },
        { header: 'tamaño_de_id', value: (r) => r.sizeOfItemId },
        {
          header: 'Tamaño de',
          value: (r) => (r.sizeOfItemId ? itemName.get(r.sizeOfItemId) : null),
        },
        { header: 'Colores', value: (r) => r.colors.join(', ') },
        { header: 'Etiquetas', value: (r) => r.tags.join(', ') },
        // Misure e forma del contenitore nel boceto (ADR-098; vuota = dal nome).
        { header: 'Alto (cm)', value: (r) => r.heightCm, numeric: true },
        { header: 'Ancho (cm)', value: (r) => r.widthCm, numeric: true },
        {
          header: 'Forma del contenedor',
          value: (r) => {
            const shape = toContainerShape(r.containerShape);
            return shape ? LABELS.containerShape[shape] : null;
          },
        },
        // ADR-081: tempo di preparazione, proveedor habitual, durata e raggio dei servizi.
        { header: 'Tiempo de preparación (min)', value: (r) => r.prepMinutes, numeric: true },
        { header: 'proveedor_id', value: (r) => r.supplierId },
        {
          header: 'Proveedor habitual',
          value: (r) => (r.supplierId ? supplierName.get(r.supplierId) : null),
        },
        {
          header: 'Duración del servicio (min)',
          value: (r) => r.serviceDurationMinutes,
          numeric: true,
        },
        { header: 'Radio del servicio (km)', value: (r) => r.serviceRadiusKm, numeric: true },
        { header: 'Estado', value: (r) => LABELS.record[r.status] },
      ],
      data.items,
    ),
    section<RecipeLine>(
      'recetas.csv',
      'ingredientes de las recetas de los ramos',
      [
        { header: 'producto_id', value: (r) => r.recipe.catalogItemId },
        { header: 'Ramo', value: (r) => itemName.get(r.recipe.catalogItemId) },
        { header: 'ingrediente_id', value: (r) => r.ingredientItemId },
        { header: 'Ingrediente', value: (r) => itemName.get(r.ingredientItemId) },
        { header: 'Cantidad', value: (r) => r.quantity, numeric: true },
        // Le caselle della riga (M2-1).
        { header: 'El cliente elige el color', value: (r) => yesNo(r.customerPicksColor) },
        { header: 'Se muestra en «Incluye»', value: (r) => yesNo(r.showOnline) },
      ],
      data.recipeLines,
    ),
    section<CatalogExtraRow>(
      'catalogo_complementos.csv',
      'complementos que la florería propone con cada producto en la tienda en línea',
      [
        { header: 'producto_id', value: (r) => r.itemId },
        { header: 'Producto', value: (r) => itemName.get(r.itemId) },
        { header: 'complemento_id', value: (r) => r.extraItemId },
        { header: 'Complemento', value: (r) => itemName.get(r.extraItemId) },
        { header: 'Orden', value: (r) => r.sortOrder + 1, numeric: true },
      ],
      data.catalogExtras,
    ),
    section<Quote>(
      'cotizaciones.csv',
      'cotizaciones',
      [
        { header: 'Número', value: (r) => formatQuoteNumber(r.number) },
        { header: 'id', value: (r) => r.id },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Título', value: (r) => r.title },
        { header: 'Estado', value: (r) => LABELS.quoteStatus[r.status] },
        { header: 'Subtotal', value: (r) => money(r.subtotalMinor), numeric: true },
        { header: 'Descuento', value: (r) => money(r.discountMinor), numeric: true },
        { header: 'Total', value: (r) => money(r.totalMinor), numeric: true },
        { header: 'Moneda', value: (r) => r.currency },
        { header: 'Vigente hasta', value: (r) => day(r.validUntil) },
        { header: 'Notas', value: (r) => r.notes },
        { header: 'Creada', value: (r) => dateTime(r.createdAt) },
        {
          header: 'Solicitud',
          value: (r) => (r.serviceRequestId ? requestNumber.get(r.serviceRequestId) : null),
        },
      ],
      data.quotes,
    ),
    section<QuoteLine>(
      'cotizaciones_conceptos.csv',
      'conceptos de cada cotización',
      [
        { header: 'Cotización', value: (r) => quoteNumber.get(r.quoteId) },
        { header: 'Concepto', value: (r) => r.description },
        { header: 'Tipo', value: (r) => LABELS.lineKind[r.kind] },
        { header: 'producto_id', value: (r) => r.catalogItemId },
        { header: 'Cantidad', value: (r) => r.quantity, numeric: true },
        { header: 'Precio unitario', value: (r) => money(r.unitPriceMinor), numeric: true },
        { header: 'Total', value: (r) => money(r.lineTotalMinor), numeric: true },
      ],
      data.quoteLines,
    ),
    section<Order>(
      'pedidos.csv',
      'pedidos',
      [
        { header: 'Número', value: (r) => formatOrderNumber(r.number) },
        { header: 'id', value: (r) => r.id },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Estado', value: (r) => LABELS.orderStatus[r.status] },
        { header: 'Entrega', value: (r) => LABELS.mode[r.fulfillmentMode] },
        { header: 'Fecha', value: (r) => day(r.scheduledDate) },
        { header: 'Desde', value: (r) => time(r.windowStartMinutes) },
        { header: 'Hasta', value: (r) => time(r.windowEndMinutes) },
        { header: 'Calle y número', value: (r) => r.deliveryAddressLine1 },
        { header: 'Interior', value: (r) => r.deliveryAddressLine2 },
        { header: 'Colonia', value: (r) => r.deliveryNeighborhood },
        { header: 'Municipio', value: (r) => r.deliveryCity },
        { header: 'Entidad federativa', value: (r) => region(r.deliveryRegion) },
        { header: 'Código postal', value: (r) => r.deliveryPostalCode, numeric: true },
        { header: 'Referencias', value: (r) => r.deliveryNotes },
        { header: 'Recibe', value: (r) => r.recipientName },
        { header: 'Teléfono de quien recibe', value: (r) => r.recipientPhone, numeric: true },
        { header: 'Mensaje de la tarjeta', value: (r) => r.cardMessage },
        { header: 'Firma de la tarjeta', value: (r) => r.cardSignature },
        { header: 'Notas internas', value: (r) => r.notes },
        { header: 'Subtotal', value: (r) => money(r.subtotalMinor), numeric: true },
        { header: 'Descuento', value: (r) => money(r.discountMinor), numeric: true },
        // M8-1: el código de la promoción usado en el pedido en línea.
        {
          header: 'Código de descuento',
          value: (r) => (r.promoCode ? formatPromoCode(r.promoCode) : null),
        },
        { header: 'Envío', value: (r) => money(r.deliveryFeeMinor), numeric: true },
        { header: 'Total', value: (r) => money(r.totalMinor), numeric: true },
        { header: 'Pagado', value: (r) => money(r.paidMinor), numeric: true },
        { header: 'Pago', value: (r) => LABELS.paymentStatus[r.paymentStatus] },
        { header: 'Moneda', value: (r) => r.currency },
        { header: 'Origen', value: (r) => LABELS.source[r.acquisitionSource] },
        { header: 'Pedido en línea', value: (r) => yesNo(r.placedOnline) },
        { header: 'Cotización', value: (r) => (r.quoteId ? quoteNumber.get(r.quoteId) : null) },
        // M7-1: el pedido de una entrega de una suscripción.
        {
          header: 'Suscripción',
          value: (r) => (r.subscriptionId ? contractNumber.get(r.subscriptionId) : null),
        },
        { header: 'Motivo de cancelación', value: (r) => r.cancelReason },
        { header: 'Creado', value: (r) => dateTime(r.createdAt) },
      ],
      data.orders,
    ),
    section<OrderLine>(
      'pedidos_conceptos.csv',
      'conceptos de cada pedido',
      [
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        { header: 'Concepto', value: (r) => r.description },
        { header: 'Tipo', value: (r) => LABELS.lineKind[r.kind] },
        { header: 'producto_id', value: (r) => r.catalogItemId },
        { header: 'Cantidad', value: (r) => r.quantity, numeric: true },
        { header: 'Precio unitario', value: (r) => money(r.unitPriceMinor), numeric: true },
        { header: 'Total', value: (r) => money(r.lineTotalMinor), numeric: true },
      ],
      data.orderLines,
    ),
    section<Payment>(
      'pagos.csv',
      'pagos registrados en los pedidos',
      [
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        { header: 'Tipo', value: (r) => LABELS.paymentKind[r.kind] },
        { header: 'Forma de pago', value: (r) => LABELS.method[r.method] },
        // Le anulaciones restano il pagamento che annullano: nel database sono già negative.
        {
          header: 'Importe',
          value: (r) => money(r.amountMinor),
          numeric: true,
        },
        { header: 'Fecha', value: (r) => day(r.paidOn) },
        { header: 'Referencia', value: (r) => r.reference },
        { header: 'Registrado', value: (r) => dateTime(r.createdAt) },
      ],
      data.payments,
    ),
    section<Stock>(
      'inventario.csv',
      'existencias',
      [
        { header: 'producto_id', value: (r) => r.catalogItemId },
        { header: 'Producto', value: (r) => itemName.get(r.catalogItemId) },
        { header: 'Existencias', value: (r) => r.onHand, numeric: true },
        { header: 'Mínimo', value: (r) => r.minQuantity, numeric: true },
        { header: 'Costo promedio', value: (r) => money(r.avgUnitCostMinor), numeric: true },
        { header: 'Estado', value: (r) => LABELS.record[r.status] },
      ],
      data.stock,
    ),
    section<Movement>(
      'movimientos_inventario.csv',
      'entradas y salidas del inventario',
      [
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Producto', value: (r) => itemName.get(stockItem.get(r.inventoryItemId) ?? '') },
        { header: 'Tipo', value: (r) => LABELS.inventoryKind[r.kind] },
        { header: 'Cantidad', value: (r) => r.quantity, numeric: true },
        { header: 'Existencias después', value: (r) => r.balanceAfter, numeric: true },
        { header: 'Costo unitario', value: (r) => money(r.unitCostMinor), numeric: true },
        { header: 'Costo total', value: (r) => money(r.totalCostMinor), numeric: true },
      ],
      data.movements,
    ),
    section<Supplier>(
      'proveedores.csv',
      'proveedores',
      [
        { header: 'Nombre', value: (r) => r.name },
        { header: 'Teléfono', value: (r) => r.phone, numeric: true },
        { header: 'Notas', value: (r) => r.notes },
        { header: 'Estado', value: (r) => LABELS.record[r.status] },
      ],
      data.suppliers,
    ),
    section<Member>(
      'equipo.csv',
      'personas del equipo',
      [
        { header: 'Nombre', value: (r) => r.user.name },
        { header: 'Correo', value: (r) => r.user.email },
        { header: 'Rol', value: (r) => LABELS.role[r.role] },
        { header: 'Estado', value: (r) => LABELS.memberStatus[r.status] },
        { header: 'Desde', value: (r) => day(r.createdAt) },
      ],
      data.members,
    ),
    section<Contract>(
      'floral_care_contratos.csv',
      'contratos de Floral Care',
      [
        { header: 'Número', value: (r) => formatSubscriptionNumber(r.number) },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Tipo', value: (r) => LABELS.contractKind[r.kind] },
        { header: 'Estado', value: (r) => LABELS.contractStatus[r.status] },
        {
          header: 'Frecuencia',
          value: (r) => (r.frequency ? LABELS.frequency[r.frequency] : null),
        },
        { header: 'Inicio', value: (r) => day(r.startDate) },
        { header: 'Fin', value: (r) => day(r.endDate) },
        { header: 'Precio por visita', value: (r) => money(r.perVisitMinor), numeric: true },
        { header: 'Cargo único', value: (r) => money(r.oneTimeMinor), numeric: true },
        { header: 'Contacto', value: (r) => r.contactName },
        { header: 'Teléfono de contacto', value: (r) => r.contactPhone, numeric: true },
        { header: 'Acceso', value: (r) => r.accessNotes },
        { header: 'Notas', value: (r) => r.notes },
      ],
      data.contracts.filter((row) => row.kind === 'CARE'),
    ),
    // M7-1: las suscripciones de entregas («Flores cada semana»), con el precio de cada entrega.
    section<Contract>(
      'suscripciones.csv',
      'suscripciones de entregas («Flores cada semana»)',
      [
        { header: 'Número', value: (r) => formatSubscriptionNumber(r.number) },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Estado', value: (r) => LABELS.contractStatus[r.status] },
        {
          header: 'Día',
          value: (r) => (r.weekday === null ? null : (LABELS.weekday[r.weekday] ?? null)),
        },
        { header: 'Desde', value: (r) => time(r.windowStartMinutes) },
        { header: 'Hasta', value: (r) => time(r.windowEndMinutes) },
        {
          header: 'Entrega',
          value: (r) => (r.fulfillmentMode ? LABELS.mode[r.fulfillmentMode] : null),
        },
        { header: 'Inicio', value: (r) => day(r.startDate) },
        { header: 'Fin', value: (r) => day(r.endDate) },
        {
          header: 'Subtotal por entrega',
          value: (r) => money(r.perDeliverySubtotalMinor),
          numeric: true,
        },
        {
          header: 'Descuento por entrega',
          value: (r) => money(r.perDeliveryDiscountMinor),
          numeric: true,
        },
        { header: 'Envío por entrega', value: (r) => money(r.perDeliveryFeeMinor), numeric: true },
        {
          header: 'Total por entrega',
          value: (r) => money(r.perDeliveryTotalMinor),
          numeric: true,
        },
        { header: 'Cotización', value: (r) => (r.quoteId ? quoteNumber.get(r.quoteId) : null) },
        {
          header: 'Solicitud',
          value: (r) => (r.serviceRequestId ? requestNumber.get(r.serviceRequestId) : null),
        },
        {
          header: 'Motivo del fin',
          value: (r) =>
            r.endReason
              ? (LABELS.subscriptionEndReason[
                  r.endReason as keyof typeof LABELS.subscriptionEndReason
                ] ?? r.endReason)
              : null,
        },
        { header: 'Mensaje del fin', value: (r) => r.endMessage },
        { header: 'Terminada', value: (r) => dateTime(r.endedAt) },
        { header: 'Creada', value: (r) => dateTime(r.createdAt) },
      ],
      data.contracts.filter((row) => row.kind === 'DELIVERY'),
    ),
    section<SubscriptionSkip>(
      'suscripciones_saltos.csv',
      'entregas saltadas de las suscripciones',
      [
        { header: 'Suscripción', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Fecha', value: (r) => day(r.date) },
        {
          header: 'Motivo',
          value: (r) =>
            LABELS.subscriptionSkipReason[r.reason as keyof typeof LABELS.subscriptionSkipReason] ??
            r.reason,
        },
        { header: 'Nota', value: (r) => r.note },
        { header: 'Saltada el', value: (r) => dateTime(r.createdAt) },
        { header: 'Vuelve a estar en programa desde', value: (r) => dateTime(r.undoneAt) },
      ],
      data.subscriptionSkips,
    ),
    section<SubscriptionPause>(
      'suscripciones_pausas.csv',
      'pausas de las suscripciones',
      [
        { header: 'Suscripción', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Desde la entrega del', value: (r) => day(r.startDate) },
        { header: 'Vuelve el', value: (r) => day(r.resumeDate) },
        {
          header: 'La pausó',
          value: (r) =>
            LABELS.subscriptionActor[r.createdByKind as keyof typeof LABELS.subscriptionActor] ??
            r.createdByKind,
        },
        { header: 'Pausada el', value: (r) => dateTime(r.createdAt) },
        { header: 'Reanudada el', value: (r) => dateTime(r.endedAt) },
        {
          header: 'La reanudó',
          value: (r) =>
            r.endedByKind
              ? (LABELS.subscriptionActor[r.endedByKind as keyof typeof LABELS.subscriptionActor] ??
                r.endedByKind)
              : null,
        },
      ],
      data.subscriptionPauses.filter((row) => contractKind.get(row.subscriptionId) === 'DELIVERY'),
    ),
    section<SubscriptionChange>(
      'suscripciones_cambios.csv',
      'cambios de las suscripciones',
      [
        { header: 'Suscripción', value: (r) => contractNumber.get(r.subscriptionId) },
        {
          header: 'Estado',
          value: (r) =>
            r.status === 'APPLIED' && r.answeredAt === null
              ? LABELS.subscriptionChangeStatus.APPLIED_AT_COUNTER
              : (LABELS.subscriptionChangeStatus[
                  r.status as keyof typeof LABELS.subscriptionChangeStatus
                ] ?? r.status),
        },
        { header: 'Enviado el', value: (r) => dateTime(r.sentAt) },
        {
          header: 'Total por entrega antes',
          value: (r) => money(parseSubscriptionTerms(r.before)?.totalMinor ?? null),
          numeric: true,
        },
        {
          header: 'Total por entrega después',
          value: (r) => money(parseSubscriptionTerms(r.after)?.totalMinor ?? null),
          numeric: true,
        },
        { header: 'Respondido el', value: (r) => dateTime(r.answeredAt) },
        { header: 'Aplicado el', value: (r) => dateTime(r.appliedAt) },
        { header: 'Vale desde la entrega del', value: (r) => day(r.effectiveFrom) },
        { header: 'Revisado por la florería el', value: (r) => dateTime(r.handledAt) },
      ],
      data.subscriptionChanges,
    ),
    section<Visit>(
      'floral_care_visitas.csv',
      'visitas de Floral Care',
      [
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Fecha', value: (r) => day(r.scheduledDate ?? r.originalDate) },
        { header: 'Desde', value: (r) => time(r.startMinutes) },
        { header: 'Hasta', value: (r) => time(r.endMinutes) },
        { header: 'Estado', value: (r) => LABELS.visitStatus[r.status] },
        { header: 'Visita extra', value: (r) => yesNo(r.isExtra) },
        { header: 'Resultado', value: (r) => r.outcomeNote },
      ],
      data.visits,
    ),
    section<Plant>(
      'floral_care_plantas.csv',
      'plantas en las sedes de los clientes',
      [
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Planta', value: (r) => r.name },
        { header: 'Cantidad', value: (r) => r.quantity, numeric: true },
        { header: 'Tamaño', value: (r) => LABELS.plantSize[r.size] },
        { header: 'Ubicación', value: (r) => r.location },
        { header: 'Riego', value: (r) => r.watering },
        { header: 'Cuidados', value: (r) => r.instructions },
        { header: 'Estado', value: (r) => LABELS.record[r.status] },
      ],
      data.plants,
    ),
    // ADR-097: le pause dei contratti (giorni e date; l'ultimo giorno è il giorno prima della ripresa).
    section<SubscriptionPause>(
      'floral_care_pausas.csv',
      'pausas de los contratos de Floral Care',
      [
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Primer día en pausa', value: (r) => day(r.startDate) },
        { header: 'Vuelven las visitas el', value: (r) => day(r.resumeDate) },
        { header: 'Pausada el', value: (r) => dateTime(r.createdAt) },
        { header: 'Reanudada o cancelada el', value: (r) => dateTime(r.endedAt) },
      ],
      data.subscriptionPauses.filter((row) => contractKind.get(row.subscriptionId) === 'CARE'),
    ),
    // Cargos e pagamenti di Floral Care (ADR-082): lo stato si calcola nel giorno della fioreria,
    // come in "Cobros".
    section<Charge>(
      'floral_care_cargos.csv',
      'cargos mensuales de Floral Care',
      [
        { header: 'Número', value: (r) => formatCareChargeNumber(r.number) },
        { header: 'id', value: (r) => r.id },
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Mes', value: (r) => day(r.period)?.slice(0, 7) ?? null },
        { header: 'Emitido', value: (r) => day(r.issuedOn) },
        { header: 'Vence', value: (r) => day(r.dueDate) },
        { header: 'Precio por visita', value: (r) => money(r.unitPriceMinor), numeric: true },
        { header: 'Total', value: (r) => money(r.totalMinor), numeric: true },
        { header: 'Pagado', value: (r) => money(r.paidMinor), numeric: true },
        { header: 'Saldo', value: (r) => money(r.balanceMinor), numeric: true },
        {
          header: 'Estado',
          value: (r) =>
            LABELS.chargeStatus[
              careChargeStatus({
                totalMinor: r.totalMinor,
                paidMinor: r.paidMinor,
                dueDate: requiredParts(r.dueDate),
                today,
              })
            ],
        },
        { header: 'Cargo final', value: (r) => yesNo(r.final) },
        { header: 'Moneda', value: (r) => r.currency },
      ],
      data.charges,
    ),
    section<ChargeLine>(
      'floral_care_cargos_conceptos.csv',
      'conceptos de cada cargo de Floral Care',
      [
        { header: 'Cargo', value: (r) => chargeNumber.get(r.chargeId) },
        { header: 'Concepto', value: (r) => LABELS.chargeLineKind[r.kind] },
        { header: 'Descripción', value: (r) => r.label },
        { header: 'Fecha de la visita', value: (r) => day(r.visitDate) },
        {
          header: 'Motivo',
          value: (r) => (r.creditReason ? LABELS.creditReason[r.creditReason] : null),
        },
        {
          header: 'Cargo de origen',
          value: (r) => (r.sourceChargeId ? chargeNumber.get(r.sourceChargeId) : null),
        },
        { header: 'Cantidad', value: (r) => r.quantity, numeric: true },
        { header: 'Precio unitario', value: (r) => money(r.unitPriceMinor), numeric: true },
        { header: 'Importe', value: (r) => money(r.amountMinor), numeric: true },
      ],
      data.chargeLines,
    ),
    section<CarePaymentRow>(
      'floral_care_pagos.csv',
      'pagos de Floral Care (las anulaciones y devoluciones con importe negativo)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Tipo', value: (r) => LABELS.carePaymentKind[r.kind] },
        { header: 'Estado', value: (r) => LABELS.carePaymentStatus[r.status] },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        { header: 'Fecha', value: (r) => day(r.paidOn) },
        { header: 'Forma de pago', value: (r) => LABELS.method[r.method] },
        // L'importo è già con il segno: le anulaciones e le devoluciones restano negative.
        { header: 'Importe', value: (r) => money(r.amountMinor), numeric: true },
        { header: 'Moneda', value: (r) => r.currency },
        {
          header: 'Cargos',
          value: (r) =>
            r.allocations
              .map((a) => `${chargeNumber.get(a.chargeId) ?? a.chargeId}: ${money(a.amountMinor)}`)
              .join('; ') || null,
        },
        { header: 'Anula el pago', value: (r) => r.reversedPaymentId },
        { header: 'Referencia', value: (r) => r.reference },
        { header: 'Nota', value: (r) => r.note },
        { header: 'Registrado', value: (r) => dateTime(r.createdAt) },
      ],
      data.carePayments,
    ),
    section<CareBlockRow>(
      'floral_care_bloqueos.csv',
      'días bloqueados de Floral Care',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Nombre', value: (r) => r.label },
        { header: 'Desde', value: (r) => day(r.startDate) },
        { header: 'Hasta', value: (r) => day(r.endDate) },
        {
          header: 'Horario',
          value: (r) =>
            r.slot
              ? `${formatTimeOfDay(r.slot.startMinutes)}–${formatTimeOfDay(r.slot.endMinutes)}`
              : LABELS.careBlockWholeDay,
        },
        { header: 'Visitas', value: (r) => LABELS.careBlockAction[r.action] },
        { header: 'Visitas cambiadas', value: (r) => String(r._count.changes), numeric: true },
        { header: 'Creado', value: (r) => dateTime(r.createdAt) },
        { header: 'Quitado', value: (r) => dateTime(r.removedAt) },
      ],
      data.careBlocks,
    ),
    section<PortalRow>(
      'floral_care_accesos.csv',
      'invitaciones y personas con acceso a la página del cliente (Mi Floral Care)',
      [
        { header: 'id', value: (r) => r.row.id },
        { header: 'Tipo', value: (r) => (r.kind === 'invite' ? 'Invitación' : 'Acceso') },
        { header: 'Cliente', value: (r) => customerName.get(r.row.customerId) },
        {
          header: 'Contrato',
          value: (r) =>
            r.row.subscriptionId
              ? contractNumber.get(r.row.subscriptionId)
              : LABELS.carePortalAllContracts,
        },
        {
          header: 'Persona',
          value: (r) => (r.kind === 'access' ? r.row.user.name : null),
        },
        {
          header: 'Correo',
          value: (r) => (r.kind === 'invite' ? r.row.email : r.row.user.email),
        },
        { header: 'Ve precios y cobros', value: (r) => yesNo(r.row.canSeeMoney) },
        {
          header: 'Estado',
          value: (r) =>
            r.kind === 'invite'
              ? // Scaduto anche prima che il lavoro giornaliero lo segni.
                LABELS.carePortalInviteStatus[carePortalInviteStatus(r.row, now)]
              : r.row.revokedReason
                ? LABELS.carePortalRevokeReason[r.row.revokedReason]
                : 'Activo',
        },
        { header: 'Creado', value: (r) => dateTime(r.row.createdAt) },
        {
          // Quando l'invito ha smesso di attendere (accettato o revocato); l'accesso, se chiuso.
          header: 'Cerrado',
          value: (r) =>
            dateTime(r.kind === 'invite' ? (r.row.acceptedAt ?? r.row.revokedAt) : r.row.revokedAt),
        },
      ],
      [
        ...data.portalInvites.map((row) => ({ kind: 'invite' as const, row })),
        ...data.portalAccesses.map((row) => ({ kind: 'access' as const, row })),
      ],
    ),
    section<CareMessageRow>(
      'floral_care_mensajes.csv',
      'mensajes entre la florería y sus clientes en Mi Floral Care (texto completo)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Cliente', value: (r) => customerName.get(r.customerId) },
        {
          header: 'Escribió',
          value: (r) => LABELS.careMessageAuthor[r.authorKind],
        },
        {
          header: 'Persona',
          // Chi ha eliminato il conto resta senza nome (ADR-084).
          value: (r) => r.author?.name ?? LABELS.careMessageDeletedAuthor,
        },
        { header: 'Mensaje', value: (r) => r.body },
        {
          header: 'Foto',
          value: (r) =>
            !r.hasPhoto
              ? NO
              : r.photo && !r.photo.removedAt && !r.photo.deletedAt
                ? YES
                : LABELS.careMessagePhotoGone,
        },
        { header: 'Leído por la florería', value: (r) => dateTime(r.readByShopAt) },
      ],
      data.careMessages,
    ),
    section<PriceChangeRow>(
      'floral_care_precios.csv',
      'precios nuevos enviados a los clientes de Floral Care y sus respuestas',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        {
          header: 'Estado',
          value: (r) =>
            LABELS.carePriceChangeStatus[r.status as keyof typeof LABELS.carePriceChangeStatus] ??
            r.status,
        },
        { header: 'Enviado', value: (r) => dateTime(r.sentAt) },
        { header: 'Por visita antes', value: (r) => perVisit(r.before) },
        { header: 'Por visita después', value: (r) => perVisit(r.after) },
        { header: 'Respuesta', value: (r) => dateTime(r.answeredAt) },
        { header: 'Motivo del cliente', value: (r) => r.declineReason },
        { header: 'Atendido', value: (r) => dateTime(r.handledAt) },
        { header: 'Aplicado', value: (r) => dateTime(r.appliedAt) },
      ],
      data.priceChanges,
    ),
    section<AssistantCreditRow>(
      'floral_care_asistente.csv',
      'créditos del Asistente de plantas dados a los contratos: regalos, consultas del mes con su cuota, paquetes y devueltos al terminar',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Tipo', value: (r) => LABELS.assistantCreditKind[r.kind] },
        { header: 'Créditos', value: (r) => r.credits },
        // Una data senza ora (DATE): il mese è nei primi 7 caratteri.
        { header: 'Mes', value: (r) => (r.period ? r.period.toISOString().slice(0, 7) : null) },
        { header: 'Precio para el cliente', value: (r) => money(r.priceMinor) },
      ],
      data.assistantCredits,
    ),
    section<AssistantRequestRow>(
      'floral_care_asistente_pedidos.csv',
      'paquetes de consultas del Asistente de plantas pedidos por los clientes en Mi Floral Care, con la respuesta de la florería',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Contrato', value: (r) => contractNumber.get(r.subscriptionId) },
        { header: 'Consultas', value: (r) => r.credits },
        { header: 'Precio para el cliente', value: (r) => money(r.priceMinor) },
        {
          header: 'Estado',
          value: (r) =>
            LABELS.assistantPackStatus[r.status as keyof typeof LABELS.assistantPackStatus] ??
            r.status,
        },
        { header: 'Decidido', value: (r) => dateTime(r.decidedAt) },
        { header: 'Motivo del rechazo', value: (r) => r.declineReason },
      ],
      data.assistantRequests,
    ),
    section<OrderMessageRow>(
      'pedidos_mensajes.csv',
      'mensajes entre la florería y quien hizo un pedido en línea (texto completo)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        { header: 'Escribió', value: (r) => LABELS.orderMessageAuthor[r.authorKind] },
        {
          header: 'Persona',
          // Chi ha eliminato il conto resta senza nome (come in Floral Care).
          value: (r) => r.author?.name ?? LABELS.careMessageDeletedAuthor,
        },
        {
          header: 'Tipo',
          value: (r) =>
            LABELS.orderMessageKind[r.kind as keyof typeof LABELS.orderMessageKind] ?? r.kind,
        },
        { header: 'Mensaje', value: (r) => r.body },
        {
          header: 'Respuesta',
          value: (r) =>
            r.answer
              ? (LABELS.orderQuestionAnswer[r.answer as keyof typeof LABELS.orderQuestionAnswer] ??
                r.answer)
              : null,
        },
        {
          header: 'Foto',
          value: (r) =>
            !r.photoKey
              ? NO
              : !r.photoRemovedAt && !r.photoDeletedAt
                ? YES
                : LABELS.careMessagePhotoGone,
        },
        { header: 'Leído por la florería', value: (r) => dateTime(r.readByShopAt) },
      ],
      data.orderMessages,
    ),
    section<OrderChangeRow>(
      'pedidos_cambios.csv',
      'cambios de pedidos en línea por aceptar que la florería pidió confirmar al cliente',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        {
          header: 'Estado',
          value: (r) =>
            LABELS.orderChangeStatus[r.status as keyof typeof LABELS.orderChangeStatus] ?? r.status,
        },
        { header: 'Veces pedido', value: (r) => r.round, numeric: true },
        { header: 'Pedido el', value: (r) => dateTime(r.askedAt) },
        { header: 'Respuesta el', value: (r) => dateTime(r.answeredAt) },
        { header: 'Mensaje de la florería', value: (r) => r.message },
        { header: 'Motivo del cliente', value: (r) => r.declineReason },
      ],
      data.orderChanges,
    ),
    section<PaymentProofRow>(
      'pedidos_comprobantes.csv',
      'comprobantes de pago que subieron los clientes de pedidos en línea (sin las fotos)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        { header: 'Cliente', value: (r) => r.buyer?.name ?? LABELS.careMessageDeletedAuthor },
        { header: 'Importe', value: (r) => money(r.amountMinor), numeric: true },
        { header: 'Nota del cliente', value: (r) => r.note },
        { header: 'Estado', value: (r) => reviewStatus(r.status) },
        {
          header: 'Pago registrado',
          value: (r) => (r.payment ? money(r.payment.amountMinor) : null),
          numeric: true,
        },
        { header: 'Motivo', value: (r) => r.rejectReason },
        { header: 'Revisado', value: (r) => dateTime(r.reviewedAt) },
        { header: 'Foto', value: (r) => (r.photoDeletedAt ? LABELS.proofPhotoDeleted : YES) },
      ],
      data.paymentProofs,
    ),
    section<CashCollectionRow>(
      'pedidos_efectivo.csv',
      'efectivo que cobró quien entregó un pedido, con la confirmación de la florería',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        { header: 'Cobró', value: (r) => r.collectedBy.user.name },
        { header: 'Importe', value: (r) => money(r.amountMinor), numeric: true },
        { header: 'Nota', value: (r) => r.note },
        { header: 'Estado', value: (r) => reviewStatus(r.status) },
        {
          header: 'Pago registrado',
          value: (r) => (r.payment ? money(r.payment.amountMinor) : null),
          numeric: true,
        },
        { header: 'Motivo', value: (r) => r.rejectReason },
        { header: 'Revisado', value: (r) => dateTime(r.reviewedAt) },
      ],
      data.cashCollections,
    ),
    section<OrderReviewRow>(
      'pedidos_opiniones.csv',
      'opiniones de los clientes sobre sus pedidos en línea, con la respuesta de la florería',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Pedido', value: (r) => orderNumber.get(r.orderId) },
        {
          header: 'Cliente',
          // Il nome pubblico, come nella tienda; senza il conto «Cliente».
          value: (r) => reviewAuthorLabel(r.buyer?.name) ?? LABELS.reviewAnonymousAuthor,
        },
        { header: 'Estrellas', value: (r) => r.rating, numeric: true },
        { header: 'Comentario', value: (r) => r.comment },
        { header: 'Respuesta de la florería', value: (r) => r.reply },
        { header: 'Respondida', value: (r) => dateTime(r.repliedAt) },
        { header: 'Reportada a Gardelia', value: (r) => dateTime(r.reportedAt) },
        {
          header: 'Motivo del reporte',
          value: (r) =>
            r.reportReason
              ? (LABELS.orderReviewReportReason[
                  r.reportReason as keyof typeof LABELS.orderReviewReportReason
                ] ?? r.reportReason)
              : null,
        },
        { header: 'Nota del reporte', value: (r) => r.reportNote },
        {
          header: 'Estado',
          value: (r) =>
            LABELS.orderReviewStatus[r.status as keyof typeof LABELS.orderReviewStatus] ?? r.status,
        },
        { header: 'Revisada por Gardelia', value: (r) => dateTime(r.moderatedAt) },
      ],
      data.orderReviews,
    ),
    section<StorefrontServiceRow>(
      'servicios_tienda.csv',
      'servicios de la tienda en línea (sin las fotos)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Servicio', value: (r) => serviceName(r) },
        {
          header: 'Tipo',
          value: (r) => LABELS.storefrontServiceKind[r.kind as StorefrontServiceKind] ?? r.kind,
        },
        { header: 'Descripción', value: (r) => r.description },
        { header: 'Incluye', value: (r) => r.includes },
        { header: 'Desde', value: (r) => money(r.priceFromMinor), numeric: true },
        { header: 'En la tienda', value: (r) => (r.isPublished ? YES : NO) },
        { header: 'Estado', value: (r) => LABELS.record[r.status] },
        { header: 'Fotos', value: (r) => r._count.photos, numeric: true },
      ],
      data.storefrontServices,
    ),
    section<ServiceRequestRow>(
      'solicitudes.csv',
      'solicitudes de servicios que enviaron los clientes desde la tienda (sin las fotos)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Número', value: (r) => formatServiceRequestNumber(r.number) },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Servicio', value: (r) => serviceName(r.service) },
        {
          header: 'Estado',
          value: (r) => LABELS.serviceRequestStatus[r.status as ServiceRequestStatus] ?? r.status,
        },
        { header: 'cliente_id', value: (r) => r.customerId },
        { header: 'Cliente', value: (r) => (r.customerId ? customerName.get(r.customerId) : null) },
        { header: 'Fecha pedida', value: (r) => day(r.preferredDate) },
        {
          header: 'Dirección',
          value: (r) => [r.addressLine1, r.neighborhood, r.city].filter(Boolean).join(', ') || null,
        },
        { header: 'Presupuesto', value: (r) => money(r.budgetMinor), numeric: true },
        { header: 'Teléfono', value: (r) => r.contactPhone },
        { header: 'Mensaje', value: (r) => r.message },
        { header: 'Detalles', value: (r) => requestDetails(r.answers) },
        {
          header: 'Motivo del rechazo',
          value: (r) =>
            r.declineReasonCode
              ? LABELS.serviceDeclineReason[r.declineReasonCode as ServiceDeclineReason]
              : null,
        },
        { header: 'Respuesta al cliente', value: (r) => r.declineReason },
        { header: 'Fotos', value: (r) => r._count.photos, numeric: true },
        { header: 'Cotización', value: (r) => requestQuote.get(r.id) ?? null },
        { header: 'El cliente no aceptó', value: (r) => dateTime(r.quoteDeclinedAt) },
        { header: 'Motivo del cliente', value: (r) => r.quoteDeclineReason },
      ],
      data.serviceRequests,
    ),
    section<RequestMessageRow>(
      'solicitudes_mensajes.csv',
      'mensajes entre la florería y quien envió una solicitud (texto completo)',
      [
        { header: 'id', value: (r) => r.id },
        { header: 'Fecha', value: (r) => dateTime(r.createdAt) },
        { header: 'Solicitud', value: (r) => requestNumber.get(r.requestId) },
        { header: 'Escribió', value: (r) => LABELS.orderMessageAuthor[r.authorKind] },
        {
          header: 'Persona',
          value: (r) => r.author?.name ?? LABELS.careMessageDeletedAuthor,
        },
        { header: 'Mensaje', value: (r) => r.body },
        {
          header: 'Foto',
          value: (r) =>
            !r.photoKey
              ? NO
              : !r.photoRemovedAt && !r.photoDeletedAt
                ? YES
                : LABELS.careMessagePhotoGone,
        },
        { header: 'Leído por la florería', value: (r) => dateTime(r.readByShopAt) },
      ],
      data.requestMessages,
    ),
  ];

  const exportedAt = dateTime(now) ?? '';
  const files: Record<string, Uint8Array> = {
    'LEEME.txt': strToU8(
      readme({
        shopName: ctx.tenantName,
        exportedAt,
        files: sections.map(({ name, what, rows }) => ({ name, what, rows })),
      }),
    ),
  };
  for (const item of sections) files[item.name] = strToU8(item.csv);
  const bytes = zipSync(files, { level: 6, mtime: now });

  const counts = Object.fromEntries(sections.map((item) => [item.name, item.rows]));
  await withTenantContext(getDb(), ctx, (tx) =>
    recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.tenantDataExported,
      entityType: 'Tenant',
      entityId: ctx.tenantId,
      metadata: { files: counts },
    }),
  );
  logger.info({ tenantId: ctx.tenantId, bytes: bytes.length }, 'dati della fioreria scaricati');
  return { fileName: `gardelia-${ctx.tenantSlug}-${exportedAt.slice(0, 10)}.zip`, bytes };
}
