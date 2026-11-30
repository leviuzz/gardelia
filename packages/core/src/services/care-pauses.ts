/**
 * La pausa dei contratti di Floral Care (ADR-097, PROPOSTO): «Metti in pausa», «Riprendi» e
 * «Annulla la pausa» della fioreria (proprietario e gerente, `subscriptions:write`, Floral Care nel
 * piano). Un periodo nella tabella delle pause di M7-2 (`CustomerSubscriptionPause`): il contratto
 * resta attivo e la sua fine non si sposta.
 *
 * - **Pausa:** le visite ancora da fare nei giorni di pausa (in programma, da riprogrammare, extra)
 *   si annullano con il motivo `PAUSE` (non si pagano; se l'addebito del mese le aveva contate, il
 *   mese dopo c'è il credito); la generazione salta i giorni di pausa e nessuna visita ci si sposta.
 * - **Ripresa:** la pausa finisce oggi (o, se non è ancora cominciata, diventa vuota) e le visite
 *   tornano con le regole del contratto: la generazione riparte dal giorno della ripresa (la chiave
 *   delle visite non conta quelle annullate dalla pausa); con le date scelte a mano tornano le date
 *   che la pausa aveva annullato.
 *
 * Sempre con «Sì, ho avvisato il cliente» (cambia il servizio, come ogni cambio che tocca le
 * visite), senza email automatiche. Lock: il contratto, poi le fasce (come la fine del contratto).
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_PAUSE_LIMITS,
  addDays,
  careNoticeSchema,
  carePauseProblem,
  carePauseResumeDate,
  carePauseResumeOf,
  carePauseSchema,
  carePauseView,
  compareDates,
  formatSubscriptionNumber,
  isUuid,
  toFieldErrors,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
  type CareCustomDate,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { currentPauseTx } from '../delivery-subscription-internals';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { memberScope } from '../scope';
import { requireEntitlement } from './billing';
import { lockCareSlots } from './care-booking';
import { cancelOpenVisitsTx, createCareDateVisitsTx, extendCareVisitsTx } from './care-generation';
import { dbDate, lockSubscription } from './care-internals';
import { dateToParts } from './quote-internals';

/** Le visite già fatte, in corso o non riuscite: restano com'erano, la pausa comincia dopo. */
const WORKED_STATUSES = ['IN_PROGRESS', 'DONE', 'NOT_DONE'] as const;

/** Le visite ancora da fare nei giorni della pausa (anche le extra): quelle che la pausa annulla. */
function openVisitsInPause(
  tenantId: string,
  subscriptionId: string,
  startDate: CalendarDate,
  resumeDate: CalendarDate | null,
): Prisma.CareVisitWhereInput {
  const range = {
    gte: dbDate(startDate),
    ...(resumeDate ? { lt: dbDate(resumeDate) } : {}),
  };
  return {
    tenantId,
    subscriptionId,
    OR: [
      { status: 'SCHEDULED', scheduledDate: range },
      { status: 'TO_RESCHEDULE', originalDate: range },
    ],
  };
}

/** La pausa da mostrare (in corso o in programma), con le date `AAAA-MM-GG`. */
export interface CarePauseDto {
  /** Il primo giorno di pausa. */
  readonly startDate: string;
  /** L'ultimo giorno di pausa (compreso); null = finché la fioreria non la riprende. */
  readonly lastDay: string | null;
  /** Già cominciata (oggi è un giorno di pausa). */
  readonly running: boolean;
}

/** La pausa in corso o in programma di un contratto, per le pagine (fioreria e Mi Floral Care). */
export async function carePauseDtoTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  today: CalendarDate,
): Promise<CarePauseDto | null> {
  const pause = await currentPauseTx(tx, tenantId, subscriptionId, today);
  const view = pause ? carePauseView([pause], today) : null;
  if (!view) return null;
  return {
    startDate: toIsoDate(view.startDate),
    lastDay: view.lastDay ? toIsoDate(view.lastDay) : null,
    running: view.running,
  };
}

/** Il modulo «Metti in pausa»: i giorni ammessi per «Dal» e le visite che la pausa annullerebbe. */
export interface CarePauseFormDto {
  /** Il primo giorno ammesso (oggi, o il giorno dopo l'ultima visita fatta o in corso). */
  readonly min: string;
  /** L'ultimo giorno ammesso (fra 12 mesi, o l'ultimo giorno del contratto). */
  readonly max: string;
  /**
   * I giorni delle visite ancora da fare da `min` in poi (anche le extra e quelle da riprogrammare,
   * una voce per visita): il dialogo conta quante ne saltano.
   */
  readonly visitDates: readonly string[];
}

/** Il modulo «Metti in pausa» di un contratto attivo senza pausa, o null se nessun giorno va. */
export async function carePauseFormTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  today: CalendarDate,
  endDate: CalendarDate | null,
): Promise<CarePauseFormDto | null> {
  const lastWorked = await tx.careVisit.findFirst({
    where: {
      tenantId,
      subscriptionId,
      status: { in: [...WORKED_STATUSES] },
      scheduledDate: { gte: dbDate(today) },
    },
    orderBy: { scheduledDate: 'desc' },
    select: { scheduledDate: true },
  });
  const worked = lastWorked ? dateToParts(lastWorked.scheduledDate) : null;
  const min = worked ? addDays(worked, 1) : today;
  const far = addDays(today, CARE_PAUSE_LIMITS.startDaysMax);
  const max = endDate && compareDates(endDate, far) < 0 ? endDate : far;
  if (compareDates(min, max) > 0) return null;
  const visits = await tx.careVisit.findMany({
    where: openVisitsInPause(tenantId, subscriptionId, min, null),
    select: { status: true, scheduledDate: true, originalDate: true },
  });
  const visitDates: string[] = [];
  for (const visit of visits) {
    const date = dateToParts(
      visit.status === 'TO_RESCHEDULE' ? visit.originalDate : visit.scheduledDate,
    );
    if (date) visitDates.push(toIsoDate(date));
  }
  return { min: toIsoDate(min), max: toIsoDate(max), visitDates: visitDates.sort() };
}

function requireCustomerNotified(notified: boolean): void {
  if (!notified) throw new ValidationError({ customerNotified: 'care_notice_required' });
}

export interface CarePauseResult {
  /** Le visite annullate dalla pausa. */
  readonly cancelled: number;
}

/**
 * «Metti in pausa»: dal giorno scelto (da oggi) fino al giorno scelto compreso, o finché la fioreria
 * non la riprende. Una pausa alla volta (`care_pause_exists`); mai dal giorno di una visita già
 * fatta, in corso o non riuscita (restano com'erano).
 */
export async function pauseCareContract(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<CarePauseResult> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = carePauseSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const today = todayInTimeZone(ctx.timezone);

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    await lockCareSlots(tx, ctx.tenantId);
    const subscription = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: { id: true, number: true, status: true, endDate: true },
    });
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE') throw new ConflictError('care_contract_not_editable');
    if (await currentPauseTx(tx, ctx.tenantId, subscription.id, today)) {
      throw new ConflictError('care_pause_exists');
    }
    const lastWorked = await tx.careVisit.findFirst({
      where: {
        tenantId: ctx.tenantId,
        subscriptionId: subscription.id,
        status: { in: [...WORKED_STATUSES] },
        scheduledDate: { gte: dbDate(input.startDate) },
      },
      orderBy: { scheduledDate: 'desc' },
      select: { scheduledDate: true },
    });
    const problem = carePauseProblem(input, {
      today,
      endDate: dateToParts(subscription.endDate),
      lastWorkedDate: lastWorked ? dateToParts(lastWorked.scheduledDate) : null,
    });
    if (problem) throw new ValidationError({ [problem.field]: problem.code });
    requireCustomerNotified(input.customerNotified);

    const resumeDate = carePauseResumeOf(input.untilDate);
    const cancelled = await cancelOpenVisitsTx(
      tx,
      memberScope(ctx),
      openVisitsInPause(ctx.tenantId, subscription.id, input.startDate, resumeDate),
      'PAUSE',
    );
    await tx.customerSubscriptionPause.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: subscription.id,
        startDate: dbDate(input.startDate),
        resumeDate: resumeDate ? dbDate(resumeDate) : null,
        createdByKind: 'SHOP',
        createdById: ctx.userId,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.carePaused,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        startDate: toIsoDate(input.startDate),
        untilDate: input.untilDate ? toIsoDate(input.untilDate) : null,
        cancelled,
        customerNotified: true,
      },
    });
    return { cancelled };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}

export interface CareResumeResult {
  /** La pausa non era ancora cominciata: annullata, senza giorni di pausa. */
  readonly cancelledBeforeStart: boolean;
  /** Le visite tornate con giorno e fascia. */
  readonly scheduled: number;
  /** Le visite tornate senza posto: «Da riprogrammare». */
  readonly toReschedule: number;
}

/**
 * «Riprendi» (o «Annulla la pausa» prima che cominci): la pausa finisce oggi (vuota, se non era
 * cominciata) e le visite tornano dal giorno della ripresa con le regole del contratto.
 */
export async function resumeCareContract(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<CareResumeResult> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = careNoticeSchema.safeParse(rawInput ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const today = todayInTimeZone(ctx.timezone);

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    await lockCareSlots(tx, ctx.tenantId);
    const subscription = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: {
        id: true,
        number: true,
        status: true,
        frequency: true,
        seats: true,
        scheduleVersion: true,
        endDate: true,
        generatedUntil: true,
      },
    });
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE') throw new ConflictError('care_contract_not_editable');
    const pause = await currentPauseTx(tx, ctx.tenantId, subscription.id, today);
    if (!pause) throw new ConflictError('care_pause_none');
    requireCustomerNotified(parsed.data.customerNotified);

    const resume = carePauseResumeDate(pause, today);
    // Non ancora cominciata (comincia domani o dopo): «Annulla la pausa». Una pausa di oggi
    // ripresa oggi resta vuota, ma per chi la toglie è «Riprendi».
    const cancelledBeforeStart = compareDates(pause.startDate, today) > 0;
    await tx.customerSubscriptionPause.updateMany({
      where: { tenantId: ctx.tenantId, id: pause.id, endedAt: null },
      data: {
        resumeDate: dbDate(resume),
        endedAt: new Date(),
        endedByKind: 'SHOP',
        endedById: ctx.userId,
      },
    });

    let scheduled = 0;
    let toReschedule = 0;
    if (subscription.frequency === 'CUSTOM') {
      // Le date scelte a mano che la pausa aveva annullato, dal giorno della ripresa: quelle con il
      // giorno e la fascia tornano lì (o vicino, con le regole della conferma); quelle che erano
      // «Da riprogrammare» tornano da riprogrammare.
      const end = dateToParts(subscription.endDate);
      const range = {
        gte: dbDate(resume),
        ...(pause.resumeDate ? { lt: dbDate(pause.resumeDate) } : {}),
        ...(end ? { lte: dbDate(end) } : {}),
      };
      const rows = await tx.careVisit.findMany({
        where: {
          tenantId: ctx.tenantId,
          subscriptionId: subscription.id,
          isExtra: false,
          status: 'CANCELLED',
          cancelReason: 'PAUSE',
          OR: [
            { slotId: { not: null }, scheduledDate: range },
            { slotId: null, scheduledDate: null, originalDate: range },
          ],
        },
        orderBy: [{ scheduledDate: { sort: 'asc', nulls: 'last' } }, { originalDate: 'asc' }],
        select: { scheduledDate: true, originalDate: true, slotId: true },
      });
      const seen = new Set<string>();
      const dates: CareCustomDate[] = [];
      const loose: CalendarDate[] = [];
      for (const row of rows) {
        const date = dateToParts(row.scheduledDate ?? row.originalDate);
        if (!date || seen.has(toIsoDate(date))) continue;
        seen.add(toIsoDate(date));
        if (row.slotId && row.scheduledDate) dates.push({ date, slotId: row.slotId });
        else loose.push(date);
      }
      const created = await createCareDateVisitsTx(
        tx,
        memberScope(ctx),
        {
          id: subscription.id,
          seats: subscription.seats,
          scheduleVersion: subscription.scheduleVersion,
          endDate: end,
        },
        dates,
        { strict: false },
      );
      scheduled = created.scheduled;
      toReschedule = created.toReschedule;
      if (loose.length > 0) {
        const again = await tx.careVisit.createMany({
          data: loose.map((date) => ({
            tenantId: ctx.tenantId,
            subscriptionId: subscription.id,
            scheduleVersion: subscription.scheduleVersion,
            originalDate: dbDate(date),
            seats: subscription.seats,
            createdById: ctx.userId,
            status: 'TO_RESCHEDULE' as const,
          })),
          // La chiave delle visite: una data già tornata non si crea due volte.
          skipDuplicates: true,
        });
        toReschedule += again.count;
      }
    } else {
      // La generazione riparte dal giorno della ripresa: le date della pausa tornano.
      const generated = dateToParts(subscription.generatedUntil);
      if (generated && compareDates(generated, resume) >= 0) {
        await tx.customerSubscription.update({
          where: { id: subscription.id, tenantId: ctx.tenantId },
          data: { generatedUntil: dbDate(addDays(resume, -1)) },
        });
      }
      const generatedNow = await extendCareVisitsTx(tx, memberScope(ctx), subscription.id);
      scheduled = generatedNow.scheduled;
      toReschedule = generatedNow.toReschedule;
    }

    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careResumed,
      entityType: 'CustomerSubscription',
      entityId: subscription.id,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        startDate: toIsoDate(pause.startDate),
        resumeDate: toIsoDate(resume),
        cancelledBeforeStart,
        scheduled,
        toReschedule,
        customerNotified: true,
      },
    });
    return { cancelledBeforeStart, scheduled, toReschedule };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}
