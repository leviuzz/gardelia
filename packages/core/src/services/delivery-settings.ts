/**
 * Impostazioni di consegna (ADR-055, blocco A2): fasce orarie proposte negli ordini, giorni di
 * chiusura, costo di consegna predefinito e costo per distanza a fasce di km (ADR-069). Le legge
 * chi compila un ordine; le cambia chi gestisce la fioreria.
 */
import { getDb, isUniqueViolation, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  DELIVERY_CAPACITY_LIMITS,
  DELIVERY_CLOSURE_LIMITS,
  DELIVERY_LIMITS,
  ORDER_LIMITS,
  addDays,
  compareDates,
  deliveriesInClosure,
  deliveryDayPlanProblem,
  deliveryDayPlanSchema,
  deliveryClosureProblem,
  deliveryClosureSchema,
  deliverySettingsSchema,
  deliveryWindowEditSchema,
  deliveryWindowSchema,
  deliveryFeeTierSchema,
  formatTimeOfDay,
  freshCoordinates,
  isUuid,
  sortFeeTiers,
  isWeekday,
  toFieldErrors,
  toIsoDate,
  todayInTimeZone,
  upcomingCarePeakDays,
  type CalendarDate,
  type CapacityState,
  type CarePeakDayKey,
  type Coordinates,
  type DeliveryFeeTier,
  type SubscriptionPauseRecord,
  type SubscriptionSkipRecord,
  type SubscriptionSkipReason,
  type WeeklyScheduleRule,
  type Weekday,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { loadCapacityRulesTx, loadOrderLoadsTx } from '../delivery-calendar';
import { loadPausesTx } from '../subscription-pauses';
import { dateToParts, partsToDate } from './quote-internals';

export interface DeliveryWindowDto {
  readonly id: string;
  /** "HH:MM" nel fuso della fioreria. */
  readonly start: string;
  readonly end: string;
  /** I giorni in cui vale (M4-1), in ordine: 0 = domenica … 6 = sabato. */
  readonly weekdays: readonly Weekday[];
  /** Ordini al massimo in un giorno (M4-2); null = senza limite. */
  readonly capacity: number | null;
}

/** Un giorno preparato (M4-2): i suoi limiti al posto di quelli di sempre. */
export interface DeliveryDayPlanDto {
  readonly id: string;
  /** "AAAA-MM-GG". */
  readonly date: string;
  /** Il giorno di punta di quella data, se lo è. */
  readonly peak: CarePeakDayKey | null;
  readonly dailyCapacity: number | null;
  /** Le fasce con un limite quel giorno (le altre: senza limite). */
  readonly windows: readonly { readonly windowId: string; readonly capacity: number }[];
  /** Ordini che quel giorno occupano già un posto. */
  readonly orders: number;
}

/** Una chiusura per data (M4-1, ADR-093): ferie, festivi. */
export interface DeliveryClosureDto {
  readonly id: string;
  /** "AAAA-MM-GG", il primo e l'ultimo giorno compresi. */
  readonly startDate: string;
  readonly endDate: string;
  /** La nota della fioreria: chi compra non la vede. */
  readonly note: string;
  /**
   * Ordini ancora da fare in quei giorni (da accettare, confermati, in preparazione, pronti, in
   * consegna): la chiusura non li tocca, la fioreria decide che cosa farne.
   */
  readonly openOrders: number;
  /**
   * M7-1: le consegne degli abbonamenti «Fiori ogni settimana» in quei giorni (da oggi, senza
   * l'ordine): saltano, e chi ha il conto riceve l'avviso quando il lavoro di ogni giorno le salta.
   */
  readonly subscriptionDeliveries: number;
}

export interface DeliverySettingsDto {
  /** In ordine di inizio. */
  readonly windows: readonly DeliveryWindowDto[];
  /** 0 = domenica … 6 = sabato. */
  readonly closedWeekdays: readonly Weekday[];
  /** Le chiusure di oggi e dei giorni dopo (M4-1), in ordine di inizio. */
  readonly closures: readonly DeliveryClosureDto[];
  /** Ordini al giorno al massimo, di sempre (M4-2); null = senza limite. */
  readonly dailyCapacity: number | null;
  /** I giorni preparati da oggi in poi (M4-2), in ordine di data. */
  readonly dayPlans: readonly DeliveryDayPlanDto[];
  /** I prossimi giorni di punta non ancora preparati (M4-2), uno per data, in ordine. */
  readonly peakDays: readonly { readonly key: CarePeakDayKey; readonly date: string }[];
  readonly defaultFeeMinor: number;
  /** Costo per distanza (ADR-069), dalla fascia più vicina. */
  readonly feeTiers: readonly DeliveryFeeTierDto[];
  /**
   * Posizione della tienda (coordinate di Google ancora valide) da cui si misura la distanza, o
   * null: senza, il costo per distanza non si può calcolare e vale quello abituale.
   */
  readonly origin: Coordinates | null;
  /** Chi guarda può cambiarle. */
  readonly canWrite: boolean;
}

export interface DeliveryFeeTierDto {
  readonly id: string;
  /** Fin dove arriva, in km (può avere un decimale). */
  readonly maxKm: number;
  readonly feeMinor: number;
}

/** Come si prezza la consegna di questa fioreria: fasce, costo abituale e posizione della tienda. */
export interface DeliveryPricing {
  readonly tiers: readonly DeliveryFeeTier[];
  readonly defaultFeeMinor: number;
  readonly origin: Coordinates | null;
  /** Il raggio della sede principale (km); senza fasce è la zona di consegna (M4-2). */
  readonly radiusKm: number | null;
}

/**
 * Fasce, costo abituale, posizione e raggio della tienda principale, dentro una transazione già
 * aperta nel contesto della fioreria (la usano anche gli ordini online, senza un membro).
 */
export async function loadDeliveryPricing(
  tx: TransactionClient,
  tenantId: string,
): Promise<DeliveryPricing> {
  const [tenant, tiers, location] = await Promise.all([
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { defaultDeliveryFeeMinor: true },
    }),
    tx.deliveryFeeTier.findMany({
      where: { tenantId },
      select: { maxMeters: true, feeMinor: true },
    }),
    tx.location.findFirst({
      where: { tenantId, isPrimary: true },
      select: { latitude: true, longitude: true, coordinatesAt: true, deliveryRadiusKm: true },
    }),
  ]);
  return {
    tiers: sortFeeTiers(tiers),
    defaultFeeMinor: tenant.defaultDeliveryFeeMinor,
    origin: location ? freshCoordinates(location, new Date()) : null,
    radiusKm: location?.deliveryRadiusKm ?? null,
  };
}

export async function getDeliverySettings(ctx: TenantContext): Promise<DeliverySettingsDto> {
  requirePermission(ctx, 'tenant:read');
  return withTenantContext(getDb(), ctx, async (tx) => {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: {
        deliveryClosedWeekdays: true,
        defaultDeliveryFeeMinor: true,
        deliveryDailyCapacity: true,
        timezone: true,
      },
    });
    const windows = await tx.deliveryWindow.findMany({
      where: { tenantId: ctx.tenantId },
      orderBy: [{ startMinutes: 'asc' }, { endMinutes: 'asc' }],
    });
    const [tiers, pricing] = await Promise.all([
      tx.deliveryFeeTier.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: { maxMeters: 'asc' },
        select: { id: true, maxMeters: true, feeMinor: true },
      }),
      loadDeliveryPricing(tx, ctx.tenantId),
    ]);
    const today = todayInTimeZone(tenant.timezone);
    const closures = await currentClosuresTx(tx, ctx.tenantId, today);
    const { dayPlans, peakDays } = await dayPlansTx(tx, ctx, today);
    return {
      windows: windows.map((window) => ({
        id: window.id,
        start: formatTimeOfDay(window.startMinutes),
        end: formatTimeOfDay(window.endMinutes),
        weekdays: window.weekdays.filter(isWeekday),
        capacity: window.capacity,
      })),
      closedWeekdays: tenant.deliveryClosedWeekdays.filter(isWeekday),
      closures,
      dailyCapacity: tenant.deliveryDailyCapacity,
      dayPlans,
      peakDays,
      defaultFeeMinor: tenant.defaultDeliveryFeeMinor,
      feeTiers: tiers.map((tier) => ({
        id: tier.id,
        maxKm: tier.maxMeters / 1000,
        feeMinor: tier.feeMinor,
      })),
      origin: pricing.origin,
      canWrite: hasPermission(ctx, 'tenant:settings:update'),
    };
  });
}

export async function updateDeliverySettings(ctx: TenantContext, rawInput: unknown): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  const parsed = deliverySettingsSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  await withTenantContext(getDb(), ctx, async (tx) => {
    const before = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: {
        deliveryClosedWeekdays: true,
        defaultDeliveryFeeMinor: true,
        deliveryDailyCapacity: true,
      },
    });
    const sameDays =
      before.deliveryClosedWeekdays.length === input.closedWeekdays.length &&
      before.deliveryClosedWeekdays.every((day, index) => day === input.closedWeekdays[index]);
    const sameCapacity = before.deliveryDailyCapacity === input.dailyCapacity;
    if (sameDays && before.defaultDeliveryFeeMinor === input.defaultFee && sameCapacity) return;
    await tx.tenant.update({
      where: { id: ctx.tenantId },
      data: {
        deliveryClosedWeekdays: input.closedWeekdays,
        defaultDeliveryFeeMinor: input.defaultFee,
        deliveryDailyCapacity: input.dailyCapacity,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySettingsUpdated,
      entityType: 'Tenant',
      entityId: ctx.tenantId,
      metadata: {
        changes: {
          ...(sameDays
            ? {}
            : {
                closedWeekdays: { from: before.deliveryClosedWeekdays, to: input.closedWeekdays },
              }),
          ...(before.defaultDeliveryFeeMinor === input.defaultFee
            ? {}
            : {
                defaultDeliveryFeeMinor: {
                  from: before.defaultDeliveryFeeMinor,
                  to: input.defaultFee,
                },
              }),
          ...(sameCapacity
            ? {}
            : {
                deliveryDailyCapacity: {
                  from: before.deliveryDailyCapacity,
                  to: input.dailyCapacity,
                },
              }),
        },
      },
    });
  });
}

export async function addDeliveryWindow(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<{ id: string }> {
  requirePermission(ctx, 'tenant:settings:update');
  const parsed = deliveryWindowSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { start, end, weekdays, capacity } = parsed.data;
  try {
    return await withTenantContext(getDb(), ctx, async (tx) => {
      // Una fascia alla volta per fioreria: il conteggio e l'inserimento non si sovrappongono.
      await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${ctx.tenantId}::uuid FOR UPDATE`;
      const existing = await tx.deliveryWindow.findMany({
        where: { tenantId: ctx.tenantId },
        select: { startMinutes: true, endMinutes: true },
      });
      if (existing.some((window) => window.startMinutes === start && window.endMinutes === end)) {
        throw new ConflictError('delivery_window_exists');
      }
      if (existing.length >= DELIVERY_LIMITS.windows) {
        throw new ConflictError('delivery_window_limit');
      }
      const created = await tx.deliveryWindow.create({
        data: { tenantId: ctx.tenantId, startMinutes: start, endMinutes: end, weekdays, capacity },
      });
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.deliveryWindowAdded,
        entityType: 'DeliveryWindow',
        entityId: created.id,
        metadata: {
          start: formatTimeOfDay(start),
          end: formatTimeOfDay(end),
          weekdays,
          ...(capacity === null ? {} : { capacity }),
        },
      });
      return { id: created.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError('delivery_window_exists');
    throw error;
  }
}

/**
 * «Cambia» di una fascia: in quali giorni della settimana si propone (M4-1) e quanti ordini regge in
 * un giorno (M4-2). Gli ordini già fatti tengono la loro fascia: il cambio vale per i prossimi.
 */
export async function updateDeliveryWindow(
  ctx: TenantContext,
  windowId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  if (!isUuid(windowId)) throw new NotFoundError('DeliveryWindow');
  const parsed = deliveryWindowEditSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { weekdays, capacity } = parsed.data;
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const window = await tx.deliveryWindow.findFirst({
      where: { id: windowId, tenantId: ctx.tenantId },
      select: { id: true, startMinutes: true, endMinutes: true, weekdays: true, capacity: true },
    });
    if (!window) return false;
    const before = window.weekdays.filter(isWeekday);
    const sameDays =
      before.length === weekdays.length && before.every((day, i) => day === weekdays[i]);
    const sameCapacity = window.capacity === capacity;
    if (sameDays && sameCapacity) return true;
    await tx.deliveryWindow.updateMany({
      where: { id: window.id, tenantId: ctx.tenantId },
      data: { weekdays, capacity },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryWindowUpdated,
      entityType: 'DeliveryWindow',
      entityId: window.id,
      metadata: {
        start: formatTimeOfDay(window.startMinutes),
        end: formatTimeOfDay(window.endMinutes),
        changes: {
          ...(sameDays ? {} : { weekdays: { from: before, to: weekdays } }),
          ...(sameCapacity ? {} : { capacity: { from: window.capacity, to: capacity } }),
        },
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'DeliveryWindow', windowId);
}

/** Gli ordini copiano i propri minuti: togliere una fascia non cambia gli ordini già fatti. */
export async function removeDeliveryWindow(ctx: TenantContext, windowId: string): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  if (!isUuid(windowId)) throw new NotFoundError('DeliveryWindow');
  const removed = await withTenantContext(getDb(), ctx, async (tx) => {
    const window = await tx.deliveryWindow.findFirst({
      where: { id: windowId, tenantId: ctx.tenantId },
    });
    if (!window) return false;
    await tx.deliveryWindow.deleteMany({ where: { id: window.id, tenantId: ctx.tenantId } });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryWindowRemoved,
      entityType: 'DeliveryWindow',
      entityId: window.id,
      metadata: {
        start: formatTimeOfDay(window.startMinutes),
        end: formatTimeOfDay(window.endMinutes),
      },
    });
    return true;
  });
  if (!removed) await notFound(ctx, 'DeliveryWindow', windowId);
}

// -----------------------------------------------------------------------------
// Chiusure per data (M4-1, ADR-093)
// -----------------------------------------------------------------------------

/** Gli stati di un ordine ancora da fare (non una bozza del banco, non finito né annullato). */
const OPEN_ORDER_STATUSES = [
  'PENDING_ACCEPTANCE',
  'CONFIRMED',
  'IN_PREPARATION',
  'READY',
  'OUT_FOR_DELIVERY',
] as const;

/** Le chiusure che finiscono oggi o dopo, con gli ordini ancora da fare nei loro giorni. */
async function currentClosuresTx(
  tx: TransactionClient,
  tenantId: string,
  today: CalendarDate,
): Promise<DeliveryClosureDto[]> {
  const closures = await tx.deliveryClosure.findMany({
    where: { tenantId, endDate: { gte: partsToDate(today) } },
    orderBy: [{ startDate: 'asc' }, { endDate: 'asc' }, { id: 'asc' }],
    select: { id: true, startDate: true, endDate: true, note: true },
  });
  if (closures.length === 0) return [];
  const from = closures.reduce(
    (min, c) => (c.startDate < min ? c.startDate : min),
    closures[0]!.startDate,
  );
  const to = closures.reduce((max, c) => (c.endDate > max ? c.endDate : max), closures[0]!.endDate);
  const orders = await tx.order.groupBy({
    by: ['scheduledDate'],
    where: {
      tenantId,
      status: { in: [...OPEN_ORDER_STATUSES] },
      scheduledDate: { gte: from, lte: to },
    },
    _count: { _all: true },
  });
  const subscriptions = await closureSubscriptionsTx(tx, tenantId, today, from, to);
  return closures.map((closure) => ({
    id: closure.id,
    startDate: toIsoDate(dateToParts(closure.startDate)!),
    endDate: toIsoDate(dateToParts(closure.endDate)!),
    note: closure.note,
    openOrders: orders
      .filter(
        (row) =>
          row.scheduledDate !== null &&
          row.scheduledDate >= closure.startDate &&
          row.scheduledDate <= closure.endDate,
      )
      .reduce((sum, row) => sum + row._count._all, 0),
    subscriptionDeliveries: subscriptions.reduce((sum, subscription) => {
      const start = dateToParts(closure.startDate)!;
      return (
        sum +
        deliveriesInClosure({
          ...subscription,
          from: compareDates(start, today) < 0 ? today : start,
          to: dateToParts(closure.endDate)!,
        }).length
      );
    }, 0),
  }));
}

/**
 * Gli abbonamenti di consegne attivi che toccano il periodo delle chiusure, con i loro salti e gli
 * ordini già nati (per contare le consegne che salteranno).
 */
async function closureSubscriptionsTx(
  tx: TransactionClient,
  tenantId: string,
  today: CalendarDate,
  from: Date,
  to: Date,
): Promise<
  {
    readonly schedule: WeeklyScheduleRule;
    readonly skips: SubscriptionSkipRecord[];
    readonly orderedDates: CalendarDate[];
    readonly pauses: SubscriptionPauseRecord[];
  }[]
> {
  const start = from < partsToDate(today) ? partsToDate(today) : from;
  const rows = await tx.customerSubscription.findMany({
    where: {
      tenantId,
      kind: 'DELIVERY',
      status: 'ACTIVE',
      startDate: { lte: to },
      OR: [{ endDate: null }, { endDate: { gte: start } }],
    },
    select: { id: true, weekday: true, startDate: true, endDate: true },
  });
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [skips, orders] = await Promise.all([
    tx.customerSubscriptionSkip.findMany({
      where: { tenantId, subscriptionId: { in: ids }, date: { gte: start, lte: to } },
      select: { subscriptionId: true, date: true, reason: true, undoneAt: true },
    }),
    tx.order.findMany({
      where: { tenantId, subscriptionId: { in: ids }, subscriptionDate: { gte: start, lte: to } },
      select: { subscriptionId: true, subscriptionDate: true },
    }),
  ]);
  const pauses = await loadPausesTx(tx, tenantId, ids, dateToParts(start)!, dateToParts(to)!);
  return rows.flatMap((row) =>
    row.weekday === null
      ? []
      : [
          {
            schedule: {
              weekday: row.weekday,
              startDate: dateToParts(row.startDate)!,
              endDate: dateToParts(row.endDate),
            },
            skips: skips
              .filter((skip) => skip.subscriptionId === row.id)
              .map((skip) => ({
                date: dateToParts(skip.date)!,
                reason: skip.reason as SubscriptionSkipReason,
                undone: skip.undoneAt !== null,
              })),
            orderedDates: orders
              .filter((order) => order.subscriptionId === row.id && order.subscriptionDate)
              .map((order) => dateToParts(order.subscriptionDate)!),
            pauses: pauses.get(row.id) ?? [],
          },
        ],
  );
}

/**
 * «Aggiungi chiusura» (M4-1): dal–al, da oggi ed entro un anno, al massimo 92 giorni, fino a 30
 * chiusure future. Chi compra non sceglie quei giorni, né per la consegna né per il ritiro; gli
 * ordini già presi restano come sono (la risposta dice quanti ce ne sono, per gestirli). Il registro
 * tiene le date, mai la nota.
 */
export async function addDeliveryClosure(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<{ readonly id: string; readonly openOrders: number }> {
  requirePermission(ctx, 'tenant:settings:update');
  const parsed = deliveryClosureSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  return withTenantContext(getDb(), ctx, async (tx) => {
    // Una modifica alla volta per fioreria: il conteggio e l'inserimento non si sovrappongono.
    const [tenant] = await tx.$queryRaw<{ timezone: string }[]>`
      SELECT timezone FROM "Tenant" WHERE "id" = ${ctx.tenantId}::uuid FOR UPDATE`;
    const today = todayInTimeZone(tenant!.timezone);
    const problem = deliveryClosureProblem(input, today);
    if (problem) throw new ValidationError({ [problem.field]: problem.code });
    const startDate = partsToDate(input.startDate);
    const endDate = partsToDate(input.endDate);
    const countOpenOrders = () =>
      tx.order.count({
        where: {
          tenantId: ctx.tenantId,
          status: { in: [...OPEN_ORDER_STATUSES] },
          scheduledDate: { gte: startDate, lte: endDate },
        },
      });
    // Le stesse date due volte (un doppio clic, la rete lenta) sono una chiusura sola.
    const same = await tx.deliveryClosure.findFirst({
      where: { tenantId: ctx.tenantId, startDate, endDate },
      select: { id: true },
    });
    if (same) return { id: same.id, openOrders: await countOpenOrders() };
    const upcoming = await tx.deliveryClosure.count({
      where: { tenantId: ctx.tenantId, endDate: { gte: partsToDate(today) } },
    });
    if (upcoming >= DELIVERY_CLOSURE_LIMITS.upcoming) {
      throw new ConflictError('delivery_closure_limit');
    }
    const created = await tx.deliveryClosure.create({
      data: {
        tenantId: ctx.tenantId,
        startDate,
        endDate,
        note: input.note,
        createdById: ctx.userId,
      },
      select: { id: true },
    });
    const openOrders = await countOpenOrders();
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryClosureAdded,
      entityType: 'DeliveryClosure',
      entityId: created.id,
      metadata: {
        startDate: toIsoDate(input.startDate),
        endDate: toIsoDate(input.endDate),
        openOrders,
      },
    });
    return { id: created.id, openOrders };
  });
}

/** Togliere una chiusura riapre quei giorni agli ordini online (si toglie davvero: un'impostazione). */
export async function removeDeliveryClosure(ctx: TenantContext, closureId: string): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  if (!isUuid(closureId)) throw new NotFoundError('DeliveryClosure');
  const removed = await withTenantContext(getDb(), ctx, async (tx) => {
    const closure = await tx.deliveryClosure.findFirst({
      where: { id: closureId, tenantId: ctx.tenantId },
      select: { id: true, startDate: true, endDate: true },
    });
    if (!closure) return false;
    await tx.deliveryClosure.deleteMany({ where: { id: closure.id, tenantId: ctx.tenantId } });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryClosureRemoved,
      entityType: 'DeliveryClosure',
      entityId: closure.id,
      metadata: {
        startDate: toIsoDate(dateToParts(closure.startDate)!),
        endDate: toIsoDate(dateToParts(closure.endDate)!),
      },
    });
    return true;
  });
  if (!removed) await notFound(ctx, 'DeliveryClosure', closureId);
}

// -----------------------------------------------------------------------------
// Costo per distanza (ADR-069)
// -----------------------------------------------------------------------------

/** "Hasta X km: $Y". Una fascia per distanza; al massimo `DELIVERY_LIMITS.feeTiers`. */
export async function addDeliveryFeeTier(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<{ id: string }> {
  requirePermission(ctx, 'tenant:settings:update');
  const parsed = deliveryFeeTierSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { upToKm: maxMeters, fee: feeMinor } = parsed.data;
  try {
    return await withTenantContext(getDb(), ctx, async (tx) => {
      // Una modifica alla volta per fioreria: il conteggio e l'inserimento non si sovrappongono.
      await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${ctx.tenantId}::uuid FOR UPDATE`;
      const existing = await tx.deliveryFeeTier.findMany({
        where: { tenantId: ctx.tenantId },
        select: { maxMeters: true },
      });
      if (existing.some((tier) => tier.maxMeters === maxMeters)) {
        throw new ConflictError('delivery_fee_tier_exists');
      }
      if (existing.length >= DELIVERY_LIMITS.feeTiers) {
        throw new ConflictError('delivery_fee_tier_limit');
      }
      const created = await tx.deliveryFeeTier.create({
        data: { tenantId: ctx.tenantId, maxMeters, feeMinor },
      });
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.deliveryFeeTierAdded,
        entityType: 'DeliveryFeeTier',
        entityId: created.id,
        metadata: { maxKm: maxMeters / 1000, feeMinor },
      });
      return { id: created.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError('delivery_fee_tier_exists');
    throw error;
  }
}

/** Gli ordini copiano il proprio costo: togliere una fascia non cambia gli ordini già fatti. */
export async function removeDeliveryFeeTier(ctx: TenantContext, tierId: string): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  if (!isUuid(tierId)) throw new NotFoundError('DeliveryFeeTier');
  const removed = await withTenantContext(getDb(), ctx, async (tx) => {
    const tier = await tx.deliveryFeeTier.findFirst({
      where: { id: tierId, tenantId: ctx.tenantId },
    });
    if (!tier) return false;
    await tx.deliveryFeeTier.deleteMany({ where: { id: tier.id, tenantId: ctx.tenantId } });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryFeeTierRemoved,
      entityType: 'DeliveryFeeTier',
      entityId: tier.id,
      metadata: { maxKm: tier.maxMeters / 1000, feeMinor: tier.feeMinor },
    });
    return true;
  });
  if (!removed) await notFound(ctx, 'DeliveryFeeTier', tierId);
}

// -----------------------------------------------------------------------------
// Giorni preparati (M4-2, ADR-093): «Prepara il giorno»
// -----------------------------------------------------------------------------

/**
 * I giorni preparati da oggi in poi, con gli ordini che li occupano già, e i prossimi giorni di
 * punta del mercato (uno per data) che non sono ancora preparati.
 */
async function dayPlansTx(
  tx: TransactionClient,
  ctx: TenantContext,
  today: CalendarDate,
): Promise<Pick<DeliverySettingsDto, 'dayPlans' | 'peakDays'>> {
  const plans = await tx.deliveryDayPlan.findMany({
    where: { tenantId: ctx.tenantId, date: { gte: partsToDate(today) } },
    orderBy: { date: 'asc' },
    select: {
      id: true,
      date: true,
      dailyCapacity: true,
      windows: { select: { windowId: true, capacity: true } },
    },
  });
  // Un giorno di punta di più giorni (1–2 novembre) si prepara un giorno alla volta.
  const peaks = upcomingCarePeakDays(ctx.country, today).flatMap((peak) => {
    const dates: { key: CarePeakDayKey; date: string }[] = [];
    for (
      let date = peak.startDate;
      compareDates(date, peak.endDate) <= 0;
      date = addDays(date, 1)
    ) {
      dates.push({ key: peak.key, date: toIsoDate(date) });
    }
    return dates;
  });
  const peakOf = new Map(peaks.map((peak) => [peak.date, peak.key]));
  const planned = new Set(plans.map((plan) => toIsoDate(dateToParts(plan.date)!)));
  const last = plans.at(-1);
  const loads =
    plans.length === 0
      ? []
      : await loadOrderLoadsTx(tx, ctx.tenantId, today, dateToParts(last!.date)!);
  const loadOf = new Map(loads.map((load) => [toIsoDate(load.date), load.total]));
  return {
    dayPlans: plans.map((plan) => {
      const date = toIsoDate(dateToParts(plan.date)!);
      return {
        id: plan.id,
        date,
        peak: peakOf.get(date) ?? null,
        dailyCapacity: plan.dailyCapacity,
        windows: plan.windows,
        orders: loadOf.get(date) ?? 0,
      };
    }),
    peakDays: peaks.filter((peak) => !planned.has(peak.date)),
  };
}

/**
 * «Prepara il giorno» (M4-2): per una data, gli ordini al giorno e quelli delle fasce, al posto di
 * quelli di sempre (vuoto = senza limite). Da oggi a un anno, fino a 30 giorni in programma; la
 * stessa data si aggiorna. Una fascia di un'altra fioreria risponde 404 con l'evento.
 */
export async function saveDeliveryDayPlan(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<{ readonly id: string; readonly created: boolean }> {
  requirePermission(ctx, 'tenant:settings:update');
  const parsed = deliveryDayPlanSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    // Una modifica alla volta per fioreria: il conteggio e l'inserimento non si sovrappongono.
    const [tenant] = await tx.$queryRaw<{ timezone: string }[]>`
      SELECT timezone FROM "Tenant" WHERE "id" = ${ctx.tenantId}::uuid FOR UPDATE`;
    const today = todayInTimeZone(tenant!.timezone);
    const problem = deliveryDayPlanProblem(input.date, today);
    if (problem) throw new ValidationError({ date: problem });
    const windowIds = input.windows.map((entry) => entry.windowId);
    const own = await tx.deliveryWindow.findMany({
      where: { tenantId: ctx.tenantId, id: { in: windowIds } },
      select: { id: true },
    });
    const ownIds = new Set(own.map((window) => window.id));
    const missing = windowIds.find((id) => !ownIds.has(id));
    if (missing !== undefined) return { kind: 'missing', windowId: missing } as const;
    const date = partsToDate(input.date);
    const existing = await tx.deliveryDayPlan.findFirst({
      where: { tenantId: ctx.tenantId, date },
      select: { id: true, dailyCapacity: true },
    });
    if (!existing) {
      const upcoming = await tx.deliveryDayPlan.count({
        where: { tenantId: ctx.tenantId, date: { gte: partsToDate(today) } },
      });
      if (upcoming >= DELIVERY_CAPACITY_LIMITS.upcomingPlans) {
        throw new ConflictError('delivery_day_plan_limit');
      }
    }
    const plan = existing
      ? await tx.deliveryDayPlan.update({
          where: { tenantId_id: { tenantId: ctx.tenantId, id: existing.id } },
          data: { dailyCapacity: input.dailyCapacity },
          select: { id: true },
        })
      : await tx.deliveryDayPlan.create({
          data: {
            tenantId: ctx.tenantId,
            date,
            dailyCapacity: input.dailyCapacity,
            createdById: ctx.userId,
          },
          select: { id: true },
        });
    await tx.deliveryDayWindowCapacity.deleteMany({
      where: { tenantId: ctx.tenantId, planId: plan.id },
    });
    if (input.windows.length > 0) {
      await tx.deliveryDayWindowCapacity.createMany({
        data: input.windows.map((entry) => ({
          tenantId: ctx.tenantId,
          planId: plan.id,
          windowId: entry.windowId,
          capacity: entry.capacity,
        })),
      });
    }
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryDayPlanSaved,
      entityType: 'DeliveryDayPlan',
      entityId: plan.id,
      metadata: {
        date: toIsoDate(input.date),
        created: !existing,
        dailyCapacity: input.dailyCapacity,
        windows: input.windows.length,
      },
    });
    return { kind: 'saved', id: plan.id, created: !existing } as const;
  });
  if (result.kind === 'missing') return notFound(ctx, 'DeliveryWindow', result.windowId);
  return { id: result.id, created: result.created };
}

/** «Togli» un giorno preparato: quel giorno tornano i limiti di sempre. */
export async function removeDeliveryDayPlan(ctx: TenantContext, planId: string): Promise<void> {
  requirePermission(ctx, 'tenant:settings:update');
  if (!isUuid(planId)) throw new NotFoundError('DeliveryDayPlan');
  const removed = await withTenantContext(getDb(), ctx, async (tx) => {
    const plan = await tx.deliveryDayPlan.findFirst({
      where: { id: planId, tenantId: ctx.tenantId },
      select: { id: true, date: true },
    });
    if (!plan) return false;
    await tx.deliveryDayPlan.deleteMany({ where: { id: plan.id, tenantId: ctx.tenantId } });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliveryDayPlanRemoved,
      entityType: 'DeliveryDayPlan',
      entityId: plan.id,
      metadata: { date: toIsoDate(dateToParts(plan.date)!) },
    });
    return true;
  });
  if (!removed) await notFound(ctx, 'DeliveryDayPlan', planId);
}

/**
 * I limiti e i conti degli ordini da oggi fino al massimo del banco (M4-2), per gli avvisi dei moduli
 * degli ordini: l'ordine che si sta cambiando (`excludeOrderId`) non conta.
 */
export async function getDeliveryLoad(
  ctx: TenantContext,
  options: { readonly excludeOrderId?: string } = {},
): Promise<CapacityState> {
  requirePermission(ctx, 'orders:read');
  const today = todayInTimeZone(ctx.timezone);
  const last = addDays(today, ORDER_LIMITS.scheduleDaysMax);
  const excludeOrderId =
    options.excludeOrderId && isUuid(options.excludeOrderId) ? options.excludeOrderId : undefined;
  return withTenantContext(getDb(), ctx, async (tx) => {
    const rules = await loadCapacityRulesTx(tx, ctx.tenantId, today, last);
    const loads = await loadOrderLoadsTx(tx, ctx.tenantId, today, last, { excludeOrderId });
    return { rules, loads };
  });
}
