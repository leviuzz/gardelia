/**
 * La pausa dei contratti di Floral Care (ADR-097, PROPOSTO): «Metti in pausa», «Riprendi» e
 * «Annulla la pausa» della fioreria (proprietario e gerente, `subscriptions:write`, Floral Care nel
 * piano). Un periodo nella tabella delle pause di M7-2 (`CustomerSubscriptionPause`): il contratto
 * resta attivo e la sua fine non si sposta.
 *
 * - **Pausa:** le visite del calendario ancora da fare nei giorni di pausa (in programma, da
 *   riprogrammare) si annullano con il motivo `PAUSE` e la pausa che le ha annullate (`pauseId`):
 *   non si pagano (se l'addebito del mese le aveva contate, il mese dopo c'è il credito). Una visita
 *   extra in quei giorni ferma la pausa: si sposta o si cancella prima (`care_pause_extra_visit`),
 *   così nessun lavoro in più (una reposición, un recupero) si perde in silenzio. La generazione
 *   salta i giorni di pausa e nessuna visita ci si sposta.
 * - **Ripresa:** la pausa finisce oggi (o, se non è ancora cominciata, diventa vuota). Tornano
 *   proprio le visite che questa pausa aveva annullato, dal giorno della ripresa, nel loro giorno e
 *   nella loro fascia; con un calendario che si ripete, poi, la generazione crea i giorni che la
 *   pausa le aveva fatto saltare (dopo il punto dove le visite c'erano già quando è nata:
 *   `careGeneratedUntil`).
 *
 * Sempre con «Sì, ho avvisato il cliente» (cambia il servizio, come ogni cambio che tocca le
 * visite), senza email automatiche. Lock: il contratto, poi le fasce (come la fine del contratto).
 * Durante una pausa il calendario non si cambia (`care_pause_schedule`, `changeCareSchedule`).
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
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { currentPauseTx } from '../delivery-subscription-internals';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { memberScope } from '../scope';
import { requireEntitlement } from './billing';
import { lockCareSlots, openSlotBook, type CarePlacement } from './care-booking';
import { busyDays, cancelOpenVisitsTx, extendCareVisitsTx } from './care-generation';
import { dbDate, laterDate, lockSubscription, requiredParts } from './care-internals';
import { dateToParts } from './quote-internals';

/** Le visite già fatte, in corso o non riuscite: restano com'erano, la pausa comincia dopo. */
const WORKED_STATUSES = ['IN_PROGRESS', 'DONE', 'NOT_DONE'] as const;

function pauseRange(startDate: CalendarDate, resumeDate: CalendarDate | null) {
  return {
    gte: dbDate(startDate),
    ...(resumeDate ? { lt: dbDate(resumeDate) } : {}),
  };
}

/** Le visite del calendario ancora da fare nei giorni della pausa: quelle che la pausa annulla. */
function openVisitsInPause(
  tenantId: string,
  subscriptionId: string,
  startDate: CalendarDate,
  resumeDate: CalendarDate | null,
): Prisma.CareVisitWhereInput {
  const range = pauseRange(startDate, resumeDate);
  return {
    tenantId,
    subscriptionId,
    isExtra: false,
    OR: [
      { status: 'SCHEDULED', scheduledDate: range },
      { status: 'TO_RESCHEDULE', originalDate: range },
    ],
  };
}

/** Le visite extra in programma nei giorni della pausa: la fermano (si spostano prima). */
function extraVisitsInPause(
  tenantId: string,
  subscriptionId: string,
  startDate: CalendarDate,
  resumeDate: CalendarDate | null,
): Prisma.CareVisitWhereInput {
  return {
    tenantId,
    subscriptionId,
    isExtra: true,
    status: 'SCHEDULED',
    scheduledDate: pauseRange(startDate, resumeDate),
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

/** Il modulo «Metti in pausa»: i giorni ammessi per «Dal» e le visite che la pausa toccherebbe. */
export interface CarePauseFormDto {
  /** Il primo giorno ammesso (oggi, o il giorno dopo l'ultima visita fatta o in corso). */
  readonly min: string;
  /** L'ultimo giorno ammesso (fra 12 mesi, o l'ultimo giorno del contratto). */
  readonly max: string;
  /**
   * I giorni delle visite del calendario ancora da fare da `min` in poi (anche quelle da
   * riprogrammare, una voce per visita): il dialogo conta quante ne saltano.
   */
  readonly visitDates: readonly string[];
  /** I giorni delle visite extra in programma da `min` in poi: nella pausa la fermano. */
  readonly extraDates: readonly string[];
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
  const [visits, extras] = await Promise.all([
    tx.careVisit.findMany({
      where: openVisitsInPause(tenantId, subscriptionId, min, null),
      select: { status: true, scheduledDate: true, originalDate: true },
    }),
    tx.careVisit.findMany({
      where: extraVisitsInPause(tenantId, subscriptionId, min, null),
      select: { scheduledDate: true },
    }),
  ]);
  const days = (dates: readonly (Date | null)[]) =>
    dates
      .map((date) => dateToParts(date))
      .filter((date): date is CalendarDate => date !== null)
      .map((date) => toIsoDate(date))
      .sort();
  return {
    min: toIsoDate(min),
    max: toIsoDate(max),
    visitDates: days(
      visits.map((visit) =>
        visit.status === 'TO_RESCHEDULE' ? visit.originalDate : visit.scheduledDate,
      ),
    ),
    extraDates: days(extras.map((visit) => visit.scheduledDate)),
  };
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
 * fatta, in corso o non riuscita (restano com'erano); una visita extra nei giorni di pausa la ferma.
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
      select: { id: true, number: true, status: true, endDate: true, generatedUntil: true },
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
    const resumeDate = carePauseResumeOf(input.untilDate);
    const extra = await tx.careVisit.findFirst({
      where: extraVisitsInPause(ctx.tenantId, subscription.id, input.startDate, resumeDate),
      select: { id: true },
    });
    if (extra) throw new ConflictError('care_pause_extra_visit');
    requireCustomerNotified(input.customerNotified);

    const pause = await tx.customerSubscriptionPause.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: subscription.id,
        startDate: dbDate(input.startDate),
        resumeDate: resumeDate ? dbDate(resumeDate) : null,
        createdByKind: 'SHOP',
        createdById: ctx.userId,
        // Fin dove le visite c'erano già: «Riprendi» rigenera solo i giorni dopo.
        careGeneratedUntil: subscription.generatedUntil,
      },
      select: { id: true },
    });
    const cancelled = await cancelOpenVisitsTx(
      tx,
      memberScope(ctx),
      openVisitsInPause(ctx.tenantId, subscription.id, input.startDate, resumeDate),
      'PAUSE',
      { pauseId: pause.id },
    );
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
  /** La pausa non era ancora cominciata (comincia domani o dopo): «Annulla la pausa». */
  readonly cancelledBeforeStart: boolean;
  /** Le visite tornate con giorno e fascia. */
  readonly scheduled: number;
  /** Le visite tornate senza posto: «Da riprogrammare». */
  readonly toReschedule: number;
  /** Le visite tornate in un giorno chiuso con «Cancelar»: annullate dalla fioreria. */
  readonly cancelledByBlock: number;
}

interface RestoreCounts {
  scheduled: number;
  toReschedule: number;
  cancelledByBlock: number;
}

/**
 * «Riprendi»: rimette le visite che questa pausa aveva annullato, dal giorno della ripresa (le altre
 * erano in giorni di pausa già passati). Ognuna torna nel suo giorno e nella sua fascia, con la
 * stessa data del calendario e la stessa persona; se la fascia è piena, un'altra lo stesso giorno,
 * se no «Da riprogrammare»; in un giorno chiuso segue il blocco, come la generazione («Mover»: il
 * giorno libero più vicino del mese; «Cancelar»: annullata dalla fioreria). Righe nuove: quelle
 * annullate restano (cargos e storia). Ogni visita torna con la sua versione del calendario; una
 * data del calendario che ha già una visita non torna due volte.
 */
async function restorePausedVisitsTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscription: { readonly id: string; readonly endDate: Date | null },
  pauseId: string,
  resume: CalendarDate,
): Promise<RestoreCounts> {
  const tenantId = ctx.tenantId;
  const counts: RestoreCounts = { scheduled: 0, toReschedule: 0, cancelledByBlock: 0 };
  const end = dateToParts(subscription.endDate);
  const range = { gte: dbDate(resume), ...(end ? { lte: dbDate(end) } : {}) };
  const rows = await tx.careVisit.findMany({
    where: {
      tenantId,
      subscriptionId: subscription.id,
      pauseId,
      isExtra: false,
      OR: [{ scheduledDate: range }, { scheduledDate: null, originalDate: range }],
    },
    orderBy: [{ scheduledDate: { sort: 'asc', nulls: 'last' } }, { originalDate: 'asc' }],
    select: {
      scheduleVersion: true,
      originalDate: true,
      scheduledDate: true,
      slotId: true,
      seats: true,
      assignedMembershipId: true,
      customerMovedAt: true,
    },
  });
  if (rows.length === 0) return counts;
  // La chiave delle visite (versione e data del calendario): ogni visita torna con la sua versione
  // (anche una di prima di un cambio di calendario), e una data con già una visita non torna.
  const keyOf = (row: { readonly scheduleVersion: number; readonly originalDate: Date }) =>
    `${row.scheduleVersion}|${toIsoDate(requiredParts(row.originalDate))}`;
  const live = await tx.careVisit.findMany({
    where: {
      tenantId,
      subscriptionId: subscription.id,
      isExtra: false,
      originalDate: { in: rows.map((row) => row.originalDate) },
      OR: [{ cancelReason: null }, { cancelReason: { not: 'PAUSE' } }],
    },
    select: { scheduleVersion: true, originalDate: true },
  });
  const taken = new Set(live.map(keyOf));
  const last = rows.reduce((latest, row) => {
    const date = dateToParts(row.scheduledDate);
    return date ? laterDate(latest, date) : latest;
  }, resume);
  const book = await openSlotBook(tx, tenantId, { from: resume, until: last });
  const busy =
    (await busyDays(tx, tenantId, [subscription.id], { from: resume, until: last })).get(
      subscription.id,
    ) ?? new Set<string>();
  const data: Prisma.CareVisitCreateManyInput[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    if (taken.has(key)) continue;
    taken.add(key);
    const base = {
      tenantId,
      subscriptionId: subscription.id,
      scheduleVersion: row.scheduleVersion,
      originalDate: row.originalDate,
      seats: row.seats,
      assignedMembershipId: row.assignedMembershipId,
      createdById: ctx.userId,
    };
    const date = dateToParts(row.scheduledDate);
    if (!date || !row.slotId) {
      counts.toReschedule += 1;
      data.push({ ...base, status: 'TO_RESCHEDULE' });
      continue;
    }
    const slot = book.slot(row.slotId);
    const block = book.blockFor(row.slotId, date);
    if (block?.action === 'CANCEL') {
      counts.cancelledByBlock += 1;
      data.push({
        ...base,
        status: 'CANCELLED',
        cancelReason: 'SHOP',
        outcomeNote: block.label,
        scheduledDate: dbDate(date),
        slotId: slot?.id ?? null,
        startMinutes: slot?.startMinutes ?? null,
        endMinutes: slot?.endMinutes ?? null,
        closedById: ctx.userId,
      });
      continue;
    }
    let placement: CarePlacement | null = null;
    if (!block && slot && !busy.has(toIsoDate(date)) && book.free(slot.id, date) >= row.seats) {
      placement = { slot, date };
    } else if (block) {
      placement = book.placeInMonth({
        date,
        preferredSlotId: row.slotId,
        seats: row.seats,
        bounds: { from: resume, until: end, avoid: busy },
      });
    } else {
      // Fascia piena (o non più attiva): un'altra fascia dello stesso giorno, o «Da riprogrammare».
      placement = book.place({
        date,
        preferredSlotId: row.slotId,
        seats: row.seats,
        bounds: { from: date, until: date, avoid: busy },
      });
    }
    if (!placement) {
      counts.toReschedule += 1;
      data.push({ ...base, status: 'TO_RESCHEDULE' });
      continue;
    }
    book.take(placement.slot.id, placement.date, row.seats);
    busy.add(toIsoDate(placement.date));
    counts.scheduled += 1;
    const sameSpot = compareDates(placement.date, date) === 0 && placement.slot.id === row.slotId;
    data.push({
      ...base,
      status: 'SCHEDULED',
      scheduledDate: dbDate(placement.date),
      slotId: placement.slot.id,
      startMinutes: placement.slot.startMinutes,
      endMinutes: placement.slot.endMinutes,
      // La data scelta dal cliente resta sua solo se la visita torna proprio lì.
      customerMovedAt: sameSpot ? row.customerMovedAt : null,
    });
  }
  if (data.length > 0) await tx.careVisit.createMany({ data });
  return counts;
}

/**
 * «Riprendi» (o «Annulla la pausa» prima che cominci): la pausa finisce oggi (vuota, se non era
 * cominciata) e tornano le visite che aveva annullato, dal giorno della ripresa; con un calendario
 * che si ripete la generazione riparte da lì per i giorni che la pausa aveva fatto saltare.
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

    const counts = await restorePausedVisitsTx(tx, ctx, subscription, pause.id, resume);
    if (subscription.frequency !== 'CUSTOM') {
      // I giorni che la generazione aveva saltato per la pausa: quelli dopo il punto dove le visite
      // erano già create quando la pausa è nata (le altre le ha rimesse `restorePausedVisitsTx`), e
      // dal giorno della ripresa. Mai prima: un calendario cambiato che parte più avanti resta lì.
      const { careGeneratedUntil } = await tx.customerSubscriptionPause.findFirstOrThrow({
        where: { tenantId: ctx.tenantId, id: pause.id },
        select: { careGeneratedUntil: true },
      });
      const dayBefore = addDays(resume, -1);
      const before = dateToParts(careGeneratedUntil);
      const floor = before ? laterDate(dayBefore, before) : dayBefore;
      const generated = dateToParts(subscription.generatedUntil);
      if (generated && compareDates(generated, floor) > 0) {
        await tx.customerSubscription.update({
          where: { id: subscription.id, tenantId: ctx.tenantId },
          data: { generatedUntil: dbDate(floor) },
        });
      }
      const more = await extendCareVisitsTx(tx, memberScope(ctx), subscription.id);
      counts.scheduled += more.scheduled;
      counts.toReschedule += more.toReschedule;
      counts.cancelledByBlock += more.cancelledByBlock;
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
        ...counts,
        customerNotified: true,
      },
    });
    return { cancelledBeforeStart, ...counts };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}
