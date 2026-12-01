/**
 * Preventivi [ORD-01].
 *
 *  - numero progressivo per tenant assegnato nella stessa transazione della creazione;
 *  - righe da catalogo con SNAPSHOT di prezzo, costo e distinta: un cambio di listino
 *    successivo non altera i preventivi esistenti (spec ORD-01);
 *  - prezzi dei prodotti sempre letti dal DB, mai dal client; righe libere con prezzo del fiorista;
 *  - ogni modifica blocca la riga del preventivo (FOR UPDATE) e ricalcola i totali in
 *    transazione; il database verifica comunque la coerenza dei totali (CHECK);
 *  - costi e margini solo per chi ha `catalog:costs:read`.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  QUOTE_LIMITS,
  QUOTE_PAGE_SIZE,
  QUOTE_STATUSES,
  canTransitionQuote,
  catalogQuoteLineSchema,
  customQuoteLineSchema,
  effectiveQuoteStatus,
  formatQuoteNumber,
  formatServiceRequestNumber,
  formatSubscriptionNumber,
  isIngredientType,
  isQuoteEditable,
  isUuid,
  nextQuoteEmailAt,
  quoteDetailsSchema,
  quoteEmailProblem,
  quoteLineQuantitySchema,
  quoteListFiltersSchema,
  toFieldErrors,
  todayInTimeZone,
  worstAvailability,
  type AcquisitionSource,
  type Availability,
  type CatalogItemType,
  type QuoteEmailProblem,
  type QuoteStatus,
  type SaleUnit,
  type StorefrontServiceKind,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import {
  addDays,
  dateToParts,
  formatDateParts,
  insertDraftQuote,
  lockQuote,
  partsToDate,
  recalculateTotals,
} from './quote-internals';
import { readStoredImage } from '../media/stored-files';
import type { EmailMessage } from '../mailer';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import { buyerServiceQuoteSentMailTx } from '../service-request-mail';
import {
  toQuoteWeeklyPlanDto,
  weeklyPlanProblemTx,
  weeklyPlanRuleOf,
  weeklyPlanSelect,
  type QuoteWeeklyPlanDto,
} from '../quote-weekly-plan-internals';
import { followQuoteStatusTx, lockRequestOfQuoteTx } from '../service-request-thread-internals';
import {
  catalogLineDraft,
  customLineDraft,
  lineRowData,
  recipeForDisplay,
  serviceForDisplay,
  type LineServiceInfo,
} from './line-internals';

// -----------------------------------------------------------------------------
// DTO
// -----------------------------------------------------------------------------

export interface QuoteSummaryDto {
  readonly id: string;
  readonly number: number;
  readonly numberLabel: string;
  readonly title: string | null;
  readonly customerId: string;
  readonly customerName: string;
  readonly status: QuoteStatus;
  readonly totalMinor: number;
  readonly currency: string;
  /** "AAAA-MM-GG" nel calendario del tenant. */
  readonly validUntil: string | null;
  readonly createdAt: Date;
  readonly lineCount: number;
}

export interface QuoteRecipeLineSnapshot {
  readonly name: string;
  readonly variety: string | null;
  readonly quantity: number;
  readonly saleUnit: SaleUnit;
  /** Colore di carta, vaso o nastro scelto nel Builder (assente negli snapshot precedenti). */
  readonly color?: string | null;
}

export interface QuoteLineDto {
  readonly id: string;
  readonly kind: 'CATALOG_ITEM' | 'CUSTOM' | 'BUILDER';
  readonly catalogItemId: string | null;
  /** Solo per righe BUILDER: il disegno di origine. */
  readonly bouquetConfigurationId: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly lineTotalMinor: number;
  /** null se non disponibile o se l'utente non può vedere i costi. */
  readonly unitCostMinor: number | null;
  readonly saleUnit: SaleUnit | null;
  /** Per le righe BUILDER: la disponibilità più critica fra i componenti. */
  readonly availability: Availability | null;
  readonly recipe: readonly QuoteRecipeLineSnapshot[] | null;
  /** Servizi (ADR-081): durata e raggio come concordati nella riga. */
  readonly service: LineServiceInfo | null;
  /**
   * Righe BUILDER: immagine del ramo agganciata quando la riga è nata (ADR-035). `source`:
   * `photo` = foto vera caricata dalla fioreria (ADR-052), `ai` = anteprima generata;
   * `verified` = numero di fiori ricontrollato (anteprima esatta); `simulated` = di sviluppo.
   */
  readonly image: {
    readonly source: 'photo' | 'ai';
    readonly verified: boolean;
    readonly simulated: boolean;
  } | null;
}

export interface QuoteDetailDto extends QuoteSummaryDto {
  readonly notes: string | null;
  readonly taxMode: string;
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly taxMinor: number;
  readonly acquisitionSource: AcquisitionSource;
  readonly statusChangedAt: Date | null;
  readonly customer: {
    readonly id: string;
    readonly displayName: string;
    readonly phone: string | null;
    readonly email: string | null;
  };
  readonly lines: readonly QuoteLineDto[];
  readonly editable: boolean;
  readonly allowedTransitions: readonly QuoteStatus[];
  readonly canWrite: boolean;
  readonly canViewCosts: boolean;
  /** Costo stimato dagli snapshot; null se manca anche un solo costo o non visibile. */
  readonly estimatedCostMinor: number | null;
  readonly estimatedMarginMinor: number | null;
  /**
   * M5-2: la richiesta della vetrina da cui nasce (il riquadro «Dalla richiesta SOL-…»). Inviato,
   * chi l'ha fatta lo vede nel suo conto e lo accetta da lì.
   */
  readonly serviceRequest: {
    readonly id: string;
    readonly numberLabel: string;
    readonly kind: StorefrontServiceKind;
    /** Solo i servizi della fioreria; i predefiniti hanno il nome dalla lingua. */
    readonly serviceName: string | null;
  } | null;
  /**
   * ADR-096, il preventivo per email al cliente del banco: quante ne sono partite e l'ultima;
   * `canSendOnMark` = passando a «Inviato» un'email può partire (la casella del dialogo); `problem` =
   * perché «Manda per email» non si può usare adesso; `nextAt` = da quando si può rimandare.
   */
  readonly email: {
    readonly count: number;
    readonly lastAt: Date | null;
    readonly canSendOnMark: boolean;
    readonly problem: QuoteEmailProblem | null;
    readonly nextAt: Date | null;
  };
  /**
   * M7-1 «Fiori ogni settimana»: il piano della settimana (il preventivo vale per una consegna e si
   * ripete), o null. Accettato, diventa un abbonamento invece di un ordine.
   */
  readonly weeklyPlan: QuoteWeeklyPlanDto | null;
  /**
   * In bozza: il problema del piano con le regole di oggi (es. `weekly_window_not_that_day`, la
   * fascia della richiesta che la fioreria non ha più), da correggere prima di inviare; o null.
   */
  readonly weeklyPlanProblem: string | null;
  /**
   * M7-1: il preventivo è un extra di un contratto di Floral Care (ADR-078): non si ripete ogni
   * settimana (la scheda «Ogni settimana» non c'è).
   */
  readonly fromCareContract: boolean;
  /** M7-1: l'abbonamento nato dal preventivo accettato (il link «Abbonamento SUS-0012»). */
  readonly deliverySubscription: {
    readonly id: string;
    readonly numberLabel: string;
    readonly status: string;
  } | null;
}

interface LineSnapshot {
  readonly version: 1;
  readonly engine: string;
  readonly item?: {
    readonly name: string;
    readonly variety: string | null;
    readonly sku: string | null;
    readonly type: CatalogItemType;
    readonly saleUnit: SaleUnit;
    readonly availability: Availability;
  };
  readonly recipe?: readonly QuoteRecipeLineSnapshot[];
  /** Righe BUILDER: componenti con prezzo e disponibilità al momento del preventivo. */
  readonly components?: readonly { readonly availability: Availability }[];
}

function readSnapshot(value: Prisma.JsonValue | null): LineSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as unknown as LineSnapshot;
}

type QuoteWithRelations = Prisma.QuoteGetPayload<{
  include: {
    customer: { select: { id: true; displayName: true; phone: true; email: true } };
    _count: { select: { lines: true } };
  };
}>;

function toSummary(quote: QuoteWithRelations, ctx: TenantContext): QuoteSummaryDto {
  return {
    id: quote.id,
    number: quote.number,
    numberLabel: formatQuoteNumber(quote.number),
    title: quote.title,
    customerId: quote.customer.id,
    customerName: quote.customer.displayName,
    status: effectiveQuoteStatus(
      quote.status,
      dateToParts(quote.validUntil),
      todayInTimeZone(ctx.timezone),
    ),
    totalMinor: quote.totalMinor,
    currency: quote.currency,
    validUntil: formatDateParts(dateToParts(quote.validUntil)),
    createdAt: quote.createdAt,
    lineCount: quote._count.lines,
  };
}

const quoteInclude = {
  customer: { select: { id: true, displayName: true, phone: true, email: true } },
  _count: { select: { lines: true } },
} satisfies Prisma.QuoteInclude;

// -----------------------------------------------------------------------------
// Lettura
// -----------------------------------------------------------------------------

export interface QuoteListResult {
  readonly items: readonly QuoteSummaryDto[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  readonly canWrite: boolean;
}

/**
 * Filtro per stato EFFETTIVO: un preventivo inviato oltre la validità è "scaduto" anche prima che
 * il lavoro giornaliero lo salvi come tale (le letture non modificano i dati).
 */
function quoteStatusWhere(
  status: QuoteStatus | null | undefined,
  today: Date,
): Prisma.QuoteWhereInput {
  if (!status) return {};
  if (status === 'SENT') {
    return { status: 'SENT', OR: [{ validUntil: null }, { validUntil: { gte: today } }] };
  }
  if (status === 'EXPIRED') {
    return { OR: [{ status: 'EXPIRED' }, { status: 'SENT', validUntil: { lt: today } }] };
  }
  return { status };
}

export async function listQuotes(
  ctx: TenantContext,
  rawFilters: unknown,
): Promise<QuoteListResult> {
  requirePermission(ctx, 'quotes:read');
  const filters = quoteListFiltersSchema.parse(rawFilters ?? {});
  const numberMatch = /^(?:cot-?)?0*(\d{1,9})$/i.exec(filters.q);
  const today = partsToDate(todayInTimeZone(ctx.timezone));
  const where: Prisma.QuoteWhereInput = {
    tenantId: ctx.tenantId,
    AND: [
      quoteStatusWhere(filters.status, today),
      filters.q
        ? {
            OR: [
              { customer: { displayName: { contains: filters.q, mode: 'insensitive' } } },
              { title: { contains: filters.q, mode: 'insensitive' } },
              ...(numberMatch ? [{ number: Number(numberMatch[1]) }] : []),
            ],
          }
        : {},
    ],
  };
  return withTenantContext(getDb(), ctx, async (tx) => {
    const total = await tx.quote.count({ where });
    const pageCount = Math.max(1, Math.ceil(total / QUOTE_PAGE_SIZE));
    const page = Math.min(filters.page, pageCount);
    const quotes = await tx.quote.findMany({
      where,
      include: quoteInclude,
      orderBy: [{ number: 'desc' }],
      skip: (page - 1) * QUOTE_PAGE_SIZE,
      take: QUOTE_PAGE_SIZE,
    });
    return {
      items: quotes.map((quote) => toSummary(quote, ctx)),
      total,
      page,
      pageCount,
      canWrite: hasPermission(ctx, 'quotes:write'),
    };
  });
}

export async function listCustomerQuotes(
  ctx: TenantContext,
  customerId: string,
): Promise<readonly QuoteSummaryDto[]> {
  requirePermission(ctx, 'quotes:read');
  if (!isUuid(customerId)) return [];
  return withTenantContext(getDb(), ctx, async (tx) => {
    const quotes = await tx.quote.findMany({
      where: { tenantId: ctx.tenantId, customerId },
      include: quoteInclude,
      orderBy: { number: 'desc' },
      take: 50,
    });
    return quotes.map((quote) => toSummary(quote, ctx));
  });
}

/** Lo stato dell'email del preventivo per la pagina (ADR-096). */
function quoteEmailInfo(
  ctx: TenantContext,
  quote: {
    readonly emailCount: number;
    readonly lastEmailedAt: Date | null;
    readonly customer: { readonly email: string | null };
  },
  status: QuoteStatus,
  fromServiceRequest: boolean,
): QuoteDetailDto['email'] {
  const now = new Date();
  const base = {
    fromServiceRequest,
    tenantMode: ctx.mode,
    customerEmail: quote.customer.email,
    emailCount: quote.emailCount,
    lastEmailedAt: quote.lastEmailedAt,
    now,
  };
  return {
    count: quote.emailCount,
    lastAt: quote.lastEmailedAt,
    canSendOnMark: quoteEmailProblem({ ...base, kind: 'send', effectiveStatus: 'SENT' }) === null,
    problem: quoteEmailProblem({ ...base, kind: 'resend', effectiveStatus: status }),
    nextAt: nextQuoteEmailAt(quote.lastEmailedAt),
  };
}

export async function getQuote(ctx: TenantContext, quoteId: string): Promise<QuoteDetailDto> {
  requirePermission(ctx, 'quotes:read');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const canViewCosts = hasPermission(ctx, 'catalog:costs:read');
  const canWrite = hasPermission(ctx, 'quotes:write');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const quote = await tx.quote.findFirst({
      where: { id: quoteId, tenantId: ctx.tenantId },
      include: quoteInclude,
    });
    if (!quote) return null;
    const [lines, request, weeklyPlan, deliverySubscription] = await Promise.all([
      tx.quoteLine.findMany({
        where: { tenantId: ctx.tenantId, quoteId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: {
          previewJob: { select: { status: true, provider: true, output: true, outputKey: true } },
          bouquetPhoto: { select: { id: true } },
        },
      }),
      quote.serviceRequestId
        ? tx.serviceRequest.findFirst({
            where: { tenantId: ctx.tenantId, id: quote.serviceRequestId },
            select: { id: true, number: true, kind: true, service: { select: { name: true } } },
          })
        : null,
      tx.quoteWeeklyPlan.findUnique({
        where: { tenantId_quoteId: { tenantId: ctx.tenantId, quoteId: quote.id } },
        select: weeklyPlanSelect,
      }),
      tx.customerSubscription.findFirst({
        where: { tenantId: ctx.tenantId, quoteId: quote.id, kind: 'DELIVERY' },
        select: { id: true, number: true, status: true },
      }),
    ]);
    const weeklyPlanProblem =
      weeklyPlan && quote.status === 'DRAFT'
        ? await weeklyPlanProblemTx(
            tx,
            ctx.tenantId,
            weeklyPlanRuleOf(weeklyPlan),
            todayInTimeZone(ctx.timezone),
          )
        : null;
    return { quote, lines, request, weeklyPlan, weeklyPlanProblem, deliverySubscription };
  });
  if (!result) return notFound(ctx, 'Quote', quoteId);
  const { quote, lines, request, weeklyPlan, weeklyPlanProblem, deliverySubscription } = result;

  const summary = toSummary(quote, ctx);
  const lineDtos: QuoteLineDto[] = lines.map((line) => {
    const snapshot = readSnapshot(line.snapshot);
    return {
      id: line.id,
      kind: line.kind,
      catalogItemId: line.catalogItemId,
      bouquetConfigurationId: line.bouquetConfigurationId,
      description: line.description,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
      unitCostMinor: canViewCosts ? line.unitCostMinor : null,
      saleUnit: snapshot?.item?.saleUnit ?? null,
      availability:
        snapshot?.item?.availability ??
        worstAvailability((snapshot?.components ?? []).map((component) => component.availability)),
      recipe: recipeForDisplay(snapshot?.recipe),
      service: serviceForDisplay(snapshot?.item),
      // La foto vera del ramo (ADR-052) ha la precedenza sull'anteprima AI.
      image: line.bouquetPhoto
        ? { source: 'photo', verified: false, simulated: false }
        : line.previewJob?.status === 'SUCCEEDED' && line.previewJob.outputKey
          ? {
              source: 'ai',
              verified:
                (line.previewJob.output as { verified?: unknown } | null)?.verified === true,
              simulated: line.previewJob.provider === 'simulated',
            }
          : null,
    };
  });
  const costKnown = lines.every((line) => line.unitCostMinor !== null);
  const estimatedCostMinor =
    canViewCosts && costKnown && lines.length > 0
      ? lines.reduce((sum, line) => sum + (line.unitCostMinor ?? 0) * line.quantity, 0)
      : null;

  return {
    ...summary,
    notes: quote.notes,
    taxMode: quote.taxMode,
    subtotalMinor: quote.subtotalMinor,
    discountMinor: quote.discountMinor,
    taxMinor: quote.taxMinor,
    acquisitionSource: quote.acquisitionSource,
    statusChangedAt: quote.statusChangedAt,
    customer: quote.customer,
    lines: lineDtos,
    editable: canWrite && isQuoteEditable(summary.status),
    allowedTransitions: canWrite
      ? QUOTE_STATUSES.filter((to) => canTransitionQuote(summary.status, to))
      : [],
    canWrite,
    canViewCosts,
    estimatedCostMinor,
    estimatedMarginMinor:
      estimatedCostMinor !== null ? quote.totalMinor - estimatedCostMinor : null,
    serviceRequest: request
      ? {
          id: request.id,
          numberLabel: formatServiceRequestNumber(request.number),
          kind: request.kind as StorefrontServiceKind,
          serviceName: request.service.name,
        }
      : null,
    email: quoteEmailInfo(ctx, quote, summary.status, request !== null),
    weeklyPlan: weeklyPlan ? toQuoteWeeklyPlanDto(weeklyPlan, quote) : null,
    weeklyPlanProblem: weeklyPlanProblem?.code ?? null,
    fromCareContract: quote.subscriptionId !== null,
    deliverySubscription: deliverySubscription
      ? {
          id: deliverySubscription.id,
          numberLabel: formatSubscriptionNumber(deliverySubscription.number),
          status: deliverySubscription.status,
        }
      : null,
  };
}

// -----------------------------------------------------------------------------
// Scrittura
// -----------------------------------------------------------------------------

export async function createQuote(
  ctx: TenantContext,
  input: { readonly customerId: unknown },
): Promise<{ id: string; number: number }> {
  requirePermission(ctx, 'quotes:write');
  const customerId = typeof input.customerId === 'string' ? input.customerId.trim() : '';
  if (!isUuid(customerId)) throw new ValidationError({ customerId: 'required' });
  const result = await withTenantContext(getDb(), ctx, (tx) =>
    insertDraftQuote(tx, ctx, customerId),
  );
  if (!result) return notFound(ctx, 'Customer', customerId);
  return result;
}

/** Carica e blocca un preventivo modificabile (DRAFT) del tenant. */
async function lockEditableQuote(tx: TransactionClient, ctx: TenantContext, quoteId: string) {
  const quote = await lockQuote(tx, ctx, quoteId);
  if (!quote) return null;
  if (!isQuoteEditable(quote.status)) throw new ConflictError('quote_not_editable');
  return quote;
}

export async function addCatalogItemToQuote(
  ctx: TenantContext,
  quoteId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const parsed = catalogQuoteLineSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const quote = await lockEditableQuote(tx, ctx, quoteId);
    if (!quote) return false;

    // Prezzo, costo e distinta SEMPRE dal catalogo del tenant (mai dal client).
    const draft = await catalogLineDraft(tx, ctx, input.catalogItemId);

    const existing = await tx.quoteLine.findFirst({
      where: {
        tenantId: ctx.tenantId,
        quoteId,
        kind: 'CATALOG_ITEM',
        catalogItemId: draft.catalogItemId,
      },
    });
    if (existing) {
      // Stesso articolo: si somma la quantità mantenendo lo snapshot originale del prezzo.
      const quantity = existing.quantity + input.quantity;
      if (quantity > QUOTE_LIMITS.quantityMax)
        throw new ValidationError({ quantity: 'out_of_range' });
      await tx.quoteLine.update({
        where: { id: existing.id },
        data: { quantity, lineTotalMinor: quantity * existing.unitPriceMinor },
      });
    } else {
      const count = await tx.quoteLine.count({ where: { tenantId: ctx.tenantId, quoteId } });
      if (count >= QUOTE_LIMITS.lines) throw new ConflictError('quote_line_limit');
      await tx.quoteLine.create({
        data: { tenantId: ctx.tenantId, quoteId, ...lineRowData(draft, input.quantity, count) },
      });
    }
    await recalculateTotals(tx, ctx, quoteId);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.quoteLineAdded,
      entityType: 'Quote',
      entityId: quoteId,
      metadata: {
        number: formatQuoteNumber(quote.number),
        itemName: draft.itemName,
        quantity: input.quantity,
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Quote', quoteId);
}

export async function addCustomLineToQuote(
  ctx: TenantContext,
  quoteId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const parsed = customQuoteLineSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const quote = await lockEditableQuote(tx, ctx, quoteId);
    if (!quote) return false;
    const count = await tx.quoteLine.count({ where: { tenantId: ctx.tenantId, quoteId } });
    if (count >= QUOTE_LIMITS.lines) throw new ConflictError('quote_line_limit');
    await tx.quoteLine.create({
      data: {
        tenantId: ctx.tenantId,
        quoteId,
        ...lineRowData(customLineDraft(input), input.quantity, count),
      },
    });
    await recalculateTotals(tx, ctx, quoteId);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.quoteLineAdded,
      entityType: 'Quote',
      entityId: quoteId,
      metadata: { number: formatQuoteNumber(quote.number), custom: true, quantity: input.quantity },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Quote', quoteId);
}

export async function updateQuoteLineQuantity(
  ctx: TenantContext,
  quoteId: string,
  lineId: string,
  rawQuantity: unknown,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId) || !isUuid(lineId)) throw new NotFoundError('QuoteLine');
  const parsed = quoteLineQuantitySchema.safeParse(rawQuantity);
  if (!parsed.success)
    throw new ValidationError({ quantity: parsed.error.issues[0]?.message ?? 'invalid' });
  const quantity = parsed.data;

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const quote = await lockEditableQuote(tx, ctx, quoteId);
    if (!quote) return false;
    const line = await tx.quoteLine.findFirst({
      where: { id: lineId, tenantId: ctx.tenantId, quoteId },
    });
    if (!line) return false;
    if (line.quantity === quantity) return true;
    await tx.quoteLine.update({
      where: { id: line.id },
      data: { quantity, lineTotalMinor: quantity * line.unitPriceMinor },
    });
    await recalculateTotals(tx, ctx, quoteId);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.quoteLineUpdated,
      entityType: 'Quote',
      entityId: quoteId,
      metadata: { number: formatQuoteNumber(quote.number), from: line.quantity, to: quantity },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'QuoteLine', lineId);
}

export async function removeQuoteLine(
  ctx: TenantContext,
  quoteId: string,
  lineId: string,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId) || !isUuid(lineId)) throw new NotFoundError('QuoteLine');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const quote = await lockEditableQuote(tx, ctx, quoteId);
    if (!quote) return false;
    const line = await tx.quoteLine.findFirst({
      where: { id: lineId, tenantId: ctx.tenantId, quoteId },
    });
    if (!line) return false;
    await tx.quoteLine.delete({ where: { id: line.id } });
    await recalculateTotals(tx, ctx, quoteId);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.quoteLineRemoved,
      entityType: 'Quote',
      entityId: quoteId,
      metadata: { number: formatQuoteNumber(quote.number) },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'QuoteLine', lineId);
}

export async function updateQuoteDetails(
  ctx: TenantContext,
  quoteId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const parsed = quoteDetailsSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const quote = await lockEditableQuote(tx, ctx, quoteId);
    if (!quote) return false;
    if (input.discount > quote.subtotalMinor)
      throw new ValidationError({ discount: 'discount_exceeds_subtotal' });
    if (input.validUntil) {
      const today = todayInTimeZone(ctx.timezone);
      const until = partsToDate(input.validUntil).getTime();
      if (
        until < partsToDate(today).getTime() ||
        until > partsToDate(addDays(today, QUOTE_LIMITS.validityDaysMax)).getTime()
      ) {
        throw new ValidationError({ validUntil: 'out_of_range' });
      }
    }
    await tx.quote.update({
      where: { id: quote.id },
      data: {
        title: input.title,
        notes: input.notes,
        validUntil: input.validUntil ? partsToDate(input.validUntil) : null,
      },
    });
    await recalculateTotals(tx, ctx, quoteId, input.discount);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.quoteUpdated,
      entityType: 'Quote',
      entityId: quote.id,
      metadata: { number: formatQuoteNumber(quote.number), discountMinor: input.discount },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Quote', quoteId);
}

export async function changeQuoteStatus(
  ctx: TenantContext,
  quoteId: string,
  rawStatus: unknown,
  mail: OrderMailDeps | null = null,
): Promise<QuoteStatus> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const target = QUOTE_STATUSES.find((status) => status === rawStatus);
  if (!target) throw new ValidationError({ status: 'invalid_option' });

  const result = await withTenantContext(getDb(), ctx, (tx) =>
    applyQuoteTransitionTx(tx, ctx, quoteId, target, mail),
  );
  if (!result) return notFound(ctx, 'Quote', quoteId);
  if (mail && result.message) await sendOrderMails(mail.mailer, [result.message]);
  return result.target;
}

/**
 * Il passaggio di stato di un preventivo, dentro la transazione di chi chiama (`changeQuoteStatus`
 * e, con l'email al cliente del banco, `markQuoteSent` di ADR-096): blocca la richiesta (M5-2) e poi
 * il preventivo, controlla il passaggio, scrive lo stato e il registro. Null se il preventivo non è
 * della fioreria. Il permesso lo controlla chi chiama. Restituisce anche l'email a chi ha fatto la
 * richiesta, da mandare dopo il commit.
 */
export async function applyQuoteTransitionTx(
  tx: TransactionClient,
  ctx: TenantContext,
  quoteId: string,
  target: QuoteStatus,
  mail: OrderMailDeps | null,
): Promise<{
  readonly target: QuoteStatus;
  readonly quote: { readonly id: string; readonly number: number };
  readonly fromServiceRequest: boolean;
  readonly message: EmailMessage | null;
} | null> {
  // M5-2: il preventivo di una richiesta blocca prima la richiesta (l'ordine dei lock).
  const request = await lockRequestOfQuoteTx(tx, ctx.tenantId, quoteId);
  const quote = await lockQuote(tx, ctx, quoteId);
  if (!quote) return null;
  // Stato effettivo: un inviato oltre la validità è scaduto e non cambia più stato, anche se
  // il lavoro giornaliero non l'ha ancora salvato come tale.
  const current = effectiveQuoteStatus(
    quote.status,
    dateToParts(quote.validUntil),
    todayInTimeZone(ctx.timezone),
  );
  if (!canTransitionQuote(current, target)) throw new ConflictError('invalid_status_transition');
  if (target === 'SENT') {
    // Una bozza con la validità già passata scadrebbe appena inviata: il cliente non la potrebbe
    // accettare e l'email (ADR-096) partirebbe con un link che dice «scaduto». Prima la data.
    if (
      effectiveQuoteStatus('SENT', dateToParts(quote.validUntil), todayInTimeZone(ctx.timezone)) ===
      'EXPIRED'
    ) {
      throw new ConflictError('quote_valid_until_passed');
    }
    const lines = await tx.quoteLine.count({ where: { tenantId: ctx.tenantId, quoteId } });
    if (lines === 0) throw new ConflictError('quote_empty');
    // La richiesta chiusa (rifiutata, annullata, chiusa) non riceve più preventivi.
    if (request && request.status !== 'NEW' && request.status !== 'QUOTED') {
      throw new ConflictError('service_request_closed');
    }
    // M7-1: il piano della settimana si ricontrolla con le regole di oggi (data passata, giorno
    // chiuso, fascia cambiata): chi compra non accetta un piano che la fioreria non può fare.
    const plan = await tx.quoteWeeklyPlan.findUnique({
      where: { tenantId_quoteId: { tenantId: ctx.tenantId, quoteId: quote.id } },
      select: weeklyPlanSelect,
    });
    if (
      plan &&
      (await weeklyPlanProblemTx(
        tx,
        ctx.tenantId,
        weeklyPlanRuleOf(plan),
        todayInTimeZone(ctx.timezone),
      ))
    ) {
      throw new ConflictError('quote_weekly_plan_outdated');
    }
  }
  const now = new Date();
  await tx.quote.update({
    where: { id: quote.id },
    data: {
      status: target,
      statusChangedAt: now,
      // Il primo invio (Report → «Preventivi», ADR-103): un nuovo invio dopo il ritorno in bozza
      // non lo sposta.
      ...(target === 'SENT' && quote.sentAt === null ? { sentAt: now } : {}),
    },
  });
  const requestStatus = request
    ? await followQuoteStatusTx(tx, ctx.tenantId, request, target)
    : null;
  await recordAudit(tx, ctx, {
    action: AUDIT_ACTIONS.quoteStatusChanged,
    entityType: 'Quote',
    entityId: quote.id,
    metadata: {
      number: formatQuoteNumber(quote.number),
      from: quote.status,
      to: target,
      ...(request ? { serviceRequest: formatServiceRequestNumber(request.number) } : {}),
    },
  });
  // Inviato: chi ha fatto la richiesta lo vede nel conto e riceve l'email (dopo il commit).
  const message =
    request && target === 'SENT' && requestStatus === 'QUOTED' && mail
      ? await buyerServiceQuoteSentMailTx(tx, ctx.tenantId, request.id, quote.id, mail)
      : null;
  return {
    target,
    quote: { id: quote.id, number: quote.number },
    fromServiceRequest: request !== null,
    message,
  };
}

export interface QuotableItemOption {
  readonly id: string;
  readonly name: string;
  readonly variety: string | null;
  readonly type: CatalogItemType;
  readonly saleUnit: SaleUnit;
  readonly priceMinor: number;
  readonly availability: Availability;
}

/** Articoli attivi e vendibili (non esauriti) per le righe dei preventivi. */
export async function listQuotableItems(
  ctx: TenantContext,
): Promise<readonly QuotableItemOption[]> {
  requirePermission(ctx, 'quotes:read');
  const items = await withTenantContext(getDb(), ctx, (tx) =>
    tx.catalogItem.findMany({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE', availability: { not: 'OUT_OF_STOCK' } },
      select: {
        id: true,
        name: true,
        variety: true,
        type: true,
        saleUnit: true,
        priceMinor: true,
        availability: true,
      },
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    }),
  );
  // I bouquet prima, poi gli ingredienti, poi servizi e complementi.
  const rank = (type: CatalogItemType) => (type === 'BOUQUET' ? 0 : isIngredientType(type) ? 1 : 2);
  return [...items].sort((a, b) => rank(a.type) - rank(b.type));
}

/**
 * Immagine del ramo di una riga BUILDER (ADR-035), per la pagina e la stampa del preventivo: la
 * vede chi vede il preventivo (anche se il piano non include più il Builder: è già pagata).
 */
export async function getQuoteLineImage(
  ctx: TenantContext,
  quoteId: string,
  lineId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  requirePermission(ctx, 'quotes:read');
  if (!isUuid(quoteId) || !isUuid(lineId)) throw new NotFoundError('QuoteLine');
  const line = await withTenantContext(getDb(), ctx, (tx) =>
    tx.quoteLine.findFirst({
      where: { id: lineId, quoteId, tenantId: ctx.tenantId },
      select: {
        previewJob: { select: { status: true, outputKey: true, outputContentType: true } },
        bouquetPhoto: { select: { storageKey: true, contentType: true } },
      },
    }),
  );
  if (!line) return notFound(ctx, 'QuoteLine', lineId);
  // Anche archiviata nel disegno, la foto resta al preventivo che la mostra.
  if (line.bouquetPhoto) {
    return readStoredImage(
      line.bouquetPhoto.storageKey,
      line.bouquetPhoto.contentType,
      'QuoteLine',
    );
  }
  const job = line.previewJob;
  if (job?.status !== 'SUCCEEDED' || !job.outputKey) throw new NotFoundError('QuoteLine');
  return readStoredImage(job.outputKey, job.outputContentType ?? 'image/png', 'QuoteLine');
}
