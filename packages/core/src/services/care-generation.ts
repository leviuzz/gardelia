/**
 * Visite dei contratti di Floral Care (ADR-075):
 *  - si creano per i prossimi 60 giorni alla conferma, e la manutenzione le allunga;
 *  - con «Date scelte a mano» (M6-2b) si creano tutte subito, una per data (`createCareDateVisitsTx`);
 *  - si cancellano (restando come righe) quando cambia il calendario o finisce il contratto;
 *  - si spostano quando una fascia cambia capienza, orario o si archivia.
 * Ogni posto passa da `SlotBook` (care-booking.ts). Funzioni interne, non esportate da
 * `@floral/core`: girano nella transazione di chi chiama (un membro o un lavoro, `WriteScope`).
 */
import type { Prisma, TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_LIMITS,
  CARE_VISIT_HOLDING_STATUSES,
  addDays,
  careVisitDates,
  compareDates,
  dayOfWeek,
  daysInMonth,
  formatSubscriptionNumber,
  isWeekday,
  pausedOn,
  todayInTimeZone,
  toIsoDate,
  type CalendarDate,
  type CareCustomDate,
  type CareVisitCancelReason,
  type SubscriptionPauseRecord,
  type Weekday,
} from '@floral/domain';
import { ValidationError } from '../errors';
import {
  recordScopeAudit,
  scopeTenantId,
  scopeTimezone,
  scopeUserId,
  type WriteScope,
} from '../scope';
import { lockCareSlots, openSlotBook, type CarePlacement, type SlotBook } from './care-booking';
import { dbDate, laterDate, lockSubscription, requiredParts } from './care-internals';
import {
  cancelPendingAssistantPacksTx,
  returnAssistantCreditsTx,
} from './assistant-credits-internals';
import { revokeContractPortalInvitesTx } from './care-portal-internals';
import { withdrawOpenPriceChangesTx } from './care-price-internals';
import { loadPausesTx } from '../subscription-pauses';
import { dateToParts } from './quote-internals';

export interface CareGenerationResult {
  /** Visite create con giorno e fascia. */
  readonly scheduled: number;
  /** Visite create senza posto nel mese: "Por reprogramar". */
  readonly toReschedule: number;
  /** Visite di giorni bloccati con «Cancelar» (ADR-083): nascono cancellate dalla fioreria. */
  readonly cancelledByBlock: number;
}

const NOTHING: CareGenerationResult = { scheduled: 0, toReschedule: 0, cancelledByBlock: 0 };

/**
 * I giorni in cui ogni contratto ha già una visita del calendario (per non metterne due). Le visite
 * extra non contano: una reposición non sposta la visita del mese (ADR-078).
 */
export async function busyDays(
  tx: TransactionClient,
  tenantId: string,
  subscriptionIds: readonly string[],
  range: { readonly from: CalendarDate; readonly until: CalendarDate },
): Promise<Map<string, Set<string>>> {
  const rows = await tx.careVisit.findMany({
    where: {
      tenantId,
      subscriptionId: { in: [...subscriptionIds] },
      isExtra: false,
      status: { in: [...CARE_VISIT_HOLDING_STATUSES] },
      scheduledDate: { gte: dbDate(addDays(range.from, -7)), lte: dbDate(addDays(range.until, 7)) },
    },
    select: { subscriptionId: true, scheduledDate: true },
  });
  const days = new Map<string, Set<string>>();
  for (const row of rows) {
    const date = dateToParts(row.scheduledDate);
    if (!date) continue;
    const set = days.get(row.subscriptionId) ?? new Set<string>();
    set.add(toIsoDate(date));
    days.set(row.subscriptionId, set);
  }
  return days;
}

/**
 * I giorni di pausa di ogni contratto nel periodo (ADR-097), come «AAAA-MM-GG»: nessuna visita ci
 * nasce e nessuna ci si sposta (si aggiungono ai giorni da evitare di `SlotBook`). Il periodo si
 * allarga di una settimana per parte, come `busyDays`: un posto si cerca anche nei giorni vicini.
 */
export async function pausedDays(
  tx: TransactionClient,
  tenantId: string,
  subscriptionIds: readonly string[],
  range: { readonly from: CalendarDate; readonly until: CalendarDate },
): Promise<Map<string, Set<string>>> {
  const from = addDays(range.from, -7);
  const until = addDays(range.until, 7);
  const pauses = await loadPausesTx(tx, tenantId, subscriptionIds, from, until);
  const days = new Map<string, Set<string>>();
  for (const [id, list] of pauses) days.set(id, pausedDaysOf(list, from, until));
  return days;
}

/** Quel giorno il contratto è in pausa? (ADR-097: nessuna visita ci va). */
export async function pausedOnTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  date: CalendarDate,
): Promise<boolean> {
  const pauses = await loadPausesTx(tx, tenantId, [subscriptionId], date, date);
  return pausedOn(pauses.get(subscriptionId) ?? [], date);
}

/** I giorni di pausa fra `from` e `until` (compresi). */
export function pausedDaysOf(
  pauses: readonly SubscriptionPauseRecord[],
  from: CalendarDate,
  until: CalendarDate,
): Set<string> {
  const days = new Set<string>();
  if (pauses.length === 0) return days;
  for (let day = from; compareDates(day, until) <= 0; day = addDays(day, 1)) {
    if (pausedOn(pauses, day)) days.add(toIsoDate(day));
  }
  return days;
}

/** Le date di visita del calendario già usate (una visita annullata dalla pausa non conta). */
function usedOriginalDates(
  rows: readonly { readonly originalDate: Date; readonly cancelReason: string | null }[],
): Set<string> {
  return new Set(
    rows
      .filter((row) => row.cancelReason !== 'PAUSE')
      .map((row) => toIsoDate(requiredParts(row.originalDate))),
  );
}

/**
 * Crea le visite del contratto fino a 60 giorni da oggi (o fino all'ultimo giorno del contratto),
 * dal giorno dopo l'ultima già creata. Ogni data va nella sua fascia; se è piena, `SlotBook.place`
 * cerca un altro posto nella stessa settimana e nello stesso mese, altrimenti la visita nasce "Por
 * reprogramar". In un giorno bloccato (ADR-083) segue la scelta del blocco: con «Mover» il giorno
 * libero più vicino del mese (`placeInMonth`), con «Cancelar» nasce cancellata dalla fioreria (non
 * si paga). I giorni di pausa (ADR-097) si saltano: nessuna visita ci nasce e nessuna ci si sposta.
 * Idempotente: una visita è unica per contratto, versione e data originale (una annullata dalla
 * pausa non conta: con «Riprendi» la data torna).
 */
export async function extendCareVisitsTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscriptionId: string,
): Promise<CareGenerationResult> {
  const tenantId = scopeTenantId(scope);
  if (!(await lockSubscription(tx, tenantId, subscriptionId))) return NOTHING;
  const subscription = await tx.customerSubscription.findFirst({
    where: { tenantId, id: subscriptionId },
    select: {
      id: true,
      number: true,
      kind: true,
      status: true,
      frequency: true,
      seats: true,
      startDate: true,
      endDate: true,
      scheduleVersion: true,
      generatedUntil: true,
      slots: { select: { slot: { select: { id: true, weekday: true } } } },
    },
  });
  if (
    !subscription ||
    subscription.kind !== 'CARE' ||
    subscription.status !== 'ACTIVE' ||
    !subscription.frequency ||
    // Date scelte a mano (M6-2b): le visite ci sono già tutte, una per data.
    subscription.frequency === 'CUSTOM'
  ) {
    return NOTHING;
  }

  const today = todayInTimeZone(scopeTimezone(scope));
  const horizon = addDays(today, CARE_LIMITS.generationDays);
  const start = requiredParts(subscription.startDate);
  const end = dateToParts(subscription.endDate);
  const generated = dateToParts(subscription.generatedUntil);
  let from = laterDate(start, today);
  if (generated) from = laterDate(from, addDays(generated, 1));
  const until = end && compareDates(end, horizon) < 0 ? end : horizon;
  if (compareDates(from, until) > 0) {
    // Niente da creare (inizio oltre l'orizzonte, o contratto già coperto fino alla fine): si
    // segna fin dove si è guardato, così la manutenzione non lo riprende ogni giorno.
    if (!generated || compareDates(generated, until) < 0) {
      await tx.customerSubscription.update({
        where: { id: subscriptionId, tenantId },
        data: { generatedUntil: dbDate(until) },
      });
    }
    return NOTHING;
  }

  // Il giorno della settimana di ogni fascia scelta: la fascia preferita delle sue visite.
  const slotByWeekday = new Map<Weekday, string>();
  for (const link of subscription.slots) {
    if (isWeekday(link.slot.weekday)) slotByWeekday.set(link.slot.weekday, link.slot.id);
  }
  const paused = (await pausedDays(tx, tenantId, [subscriptionId], { from, until })).get(
    subscriptionId,
  );
  const dates = careVisitDates({
    frequency: subscription.frequency,
    weekdays: [...slotByWeekday.keys()].sort((a, b) => a - b),
    from,
    until,
  }).filter((date) => !paused?.has(toIsoDate(date)));

  const existing = await tx.careVisit.findMany({
    where: {
      tenantId,
      subscriptionId,
      scheduleVersion: subscription.scheduleVersion,
      isExtra: false,
      originalDate: { gte: dbDate(from), lte: dbDate(until) },
    },
    select: { originalDate: true, cancelReason: true },
  });
  const done = usedOriginalDates(existing);
  const pending = dates.filter((date) => !done.has(toIsoDate(date)));

  let scheduled = 0;
  let toReschedule = 0;
  let cancelledByBlock = 0;
  if (pending.length > 0) {
    const book = await openSlotBook(tx, tenantId, { from, until });
    const avoid =
      (await busyDays(tx, tenantId, [subscriptionId], { from, until })).get(subscriptionId) ??
      new Set<string>();
    for (const day of paused ?? []) avoid.add(day);
    const rows: Prisma.CareVisitCreateManyInput[] = [];
    for (const date of pending) {
      const preferredSlotId = slotByWeekday.get(dayOfWeek(date) as Weekday) ?? null;
      const base = {
        tenantId,
        subscriptionId,
        scheduleVersion: subscription.scheduleVersion,
        originalDate: dbDate(date),
        seats: subscription.seats,
        createdById: scopeUserId(scope),
      };
      const block = book.blockFor(preferredSlotId, date);
      if (block?.action === 'CANCEL') {
        // Il giorno è bloccato con «Cancelar»: la visita resta come riga, tolta dalla fioreria.
        const slot = preferredSlotId ? book.slot(preferredSlotId) : undefined;
        cancelledByBlock += 1;
        rows.push({
          ...base,
          status: 'CANCELLED',
          cancelReason: 'SHOP',
          outcomeNote: block.label,
          scheduledDate: dbDate(date),
          slotId: slot?.id ?? null,
          startMinutes: slot?.startMinutes ?? null,
          endMinutes: slot?.endMinutes ?? null,
          closedById: scopeUserId(scope),
        });
        continue;
      }
      const placementInput = {
        date,
        preferredSlotId,
        seats: subscription.seats,
        bounds: { from, until: end, avoid },
      };
      const placement = block ? book.placeInMonth(placementInput) : book.place(placementInput);
      if (placement) {
        book.take(placement.slot.id, placement.date, subscription.seats);
        avoid.add(toIsoDate(placement.date));
        scheduled += 1;
        rows.push({
          ...base,
          status: 'SCHEDULED',
          scheduledDate: dbDate(placement.date),
          slotId: placement.slot.id,
          startMinutes: placement.slot.startMinutes,
          endMinutes: placement.slot.endMinutes,
        });
      } else {
        toReschedule += 1;
        rows.push({ ...base, status: 'TO_RESCHEDULE' });
      }
    }
    await tx.careVisit.createMany({ data: rows });
  }

  await tx.customerSubscription.update({
    where: { id: subscriptionId, tenantId },
    data: { generatedUntil: dbDate(until) },
  });
  if (scheduled + toReschedule + cancelledByBlock > 0) {
    await recordScopeAudit(tx, scope, {
      action: AUDIT_ACTIONS.careVisitsGenerated,
      entityType: 'CustomerSubscription',
      entityId: subscriptionId,
      metadata: {
        number: formatSubscriptionNumber(subscription.number),
        from: toIsoDate(from),
        until: toIsoDate(until),
        scheduled,
        toReschedule,
        ...(cancelledByBlock > 0 ? { cancelledByBlock } : {}),
      },
    });
  }
  return { scheduled, toReschedule, cancelledByBlock };
}

/**
 * M6-2b «Date scelte a mano»: una visita per data, nella sua fascia, tutte subito. Alla conferma
 * (`strict` falso) una fascia piena prova un'altra fascia dello stesso giorno, se no la visita nasce
 * «Da riprogrammare»; un giorno bloccato segue il blocco come la generazione (ADR-083: cancellata
 * dalla fioreria con «Cancelar», il giorno libero più vicino del mese con «Mover»). Con «Aggiungi
 * date» (`strict`) ogni data vuole un posto nella sua fascia: un giorno bloccato o pieno è un errore
 * del modulo. Chi chiama ha già bloccato il contratto e controllato le date (da oggi a 12 mesi, in
 * una fascia attiva del giorno giusto, non ancora usate). Prende i posti (blocca le fasce).
 */
export async function createCareDateVisitsTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscription: {
    readonly id: string;
    readonly seats: number;
    readonly scheduleVersion: number;
    readonly endDate: CalendarDate | null;
  },
  dates: readonly CareCustomDate[],
  options: { readonly strict: boolean },
): Promise<CareGenerationResult> {
  if (dates.length === 0) return NOTHING;
  const tenantId = scopeTenantId(scope);
  const today = todayInTimeZone(scopeTimezone(scope));
  const sorted = [...dates].sort((a, b) => compareDates(a.date, b.date));
  const last = sorted[sorted.length - 1]!.date;
  // Il libro copre fino alla fine del mese dell'ultima data: «Mover» cerca nel mese.
  const until = { year: last.year, month: last.month, day: daysInMonth(last.year, last.month) };
  const book = await openSlotBook(tx, tenantId, { from: today, until });
  const busy =
    (await busyDays(tx, tenantId, [subscription.id], { from: today, until })).get(
      subscription.id,
    ) ?? new Set<string>();
  // Nessuna visita va in un giorno di pausa (ADR-097): chi chiama ha già scartato le date in pausa.
  for (const day of (await pausedDays(tx, tenantId, [subscription.id], { from: today, until })).get(
    subscription.id,
  ) ?? []) {
    busy.add(day);
  }
  // Una visita spostata da un blocco non va sul giorno di un'altra data scelta.
  const avoid = new Set([...busy, ...sorted.map((item) => toIsoDate(item.date))]);
  const existing = await tx.careVisit.findMany({
    where: {
      tenantId,
      subscriptionId: subscription.id,
      scheduleVersion: subscription.scheduleVersion,
      isExtra: false,
      originalDate: { in: sorted.map((item) => dbDate(item.date)) },
    },
    select: { originalDate: true, cancelReason: true },
  });
  const done = usedOriginalDates(existing);

  let scheduled = 0;
  let toReschedule = 0;
  let cancelledByBlock = 0;
  const rows: Prisma.CareVisitCreateManyInput[] = [];
  for (const item of sorted) {
    if (done.has(toIsoDate(item.date))) continue;
    const base = {
      tenantId,
      subscriptionId: subscription.id,
      scheduleVersion: subscription.scheduleVersion,
      originalDate: dbDate(item.date),
      seats: subscription.seats,
      createdById: scopeUserId(scope),
    };
    const slot = book.slot(item.slotId);
    const block = book.blockFor(item.slotId, item.date);
    if (block && options.strict) throw new ValidationError({ customDates: 'care_date_blocked' });
    if (block?.action === 'CANCEL') {
      cancelledByBlock += 1;
      rows.push({
        ...base,
        status: 'CANCELLED',
        cancelReason: 'SHOP',
        outcomeNote: block.label,
        scheduledDate: dbDate(item.date),
        slotId: slot?.id ?? null,
        startMinutes: slot?.startMinutes ?? null,
        endMinutes: slot?.endMinutes ?? null,
        closedById: scopeUserId(scope),
      });
      continue;
    }
    let placement: CarePlacement | null = null;
    if (!block && slot && book.free(slot.id, item.date) >= subscription.seats) {
      placement = { slot, date: item.date };
    } else if (options.strict) {
      throw new ValidationError({ customDates: 'care_date_slot_full' });
    } else if (block) {
      // «Mover»: il giorno con posto più vicino del mese (come la generazione).
      placement = book.placeInMonth({
        date: item.date,
        preferredSlotId: item.slotId,
        seats: subscription.seats,
        bounds: { from: today, until: subscription.endDate, avoid },
      });
    } else {
      // Fascia piena: un'altra fascia dello stesso giorno, o «Da riprogrammare».
      placement = book.place({
        date: item.date,
        preferredSlotId: item.slotId,
        seats: subscription.seats,
        bounds: { from: item.date, until: item.date, avoid: busy },
      });
    }
    if (placement) {
      book.take(placement.slot.id, placement.date, subscription.seats);
      avoid.add(toIsoDate(placement.date));
      busy.add(toIsoDate(placement.date));
      scheduled += 1;
      rows.push({
        ...base,
        status: 'SCHEDULED',
        scheduledDate: dbDate(placement.date),
        slotId: placement.slot.id,
        startMinutes: placement.slot.startMinutes,
        endMinutes: placement.slot.endMinutes,
      });
    } else {
      toReschedule += 1;
      rows.push({ ...base, status: 'TO_RESCHEDULE' });
    }
  }
  if (rows.length > 0) await tx.careVisit.createMany({ data: rows });
  return { scheduled, toReschedule, cancelledByBlock };
}

/**
 * Cancella le visite che rispondono a `where` (solo quelle ancora da fare), con il motivo. Le righe
 * restano: i cargos (blocco 3) sapranno chi ha tolto ogni visita. Restituisce quante.
 */
export async function cancelOpenVisitsTx(
  tx: TransactionClient,
  scope: WriteScope,
  where: Prisma.CareVisitWhereInput,
  reason: CareVisitCancelReason,
): Promise<number> {
  const result = await tx.careVisit.updateMany({
    where: {
      AND: [where, { tenantId: scopeTenantId(scope) }],
      status: { in: ['SCHEDULED', 'TO_RESCHEDULE'] },
    },
    data: { status: 'CANCELLED', cancelReason: reason, closedById: scopeUserId(scope) },
  });
  return result.count;
}

export interface SlotVisitRow {
  readonly id: string;
  readonly subscriptionId: string;
  readonly status: string;
  readonly scheduledDate: Date | null;
  readonly startMinutes: number | null;
  readonly endMinutes: number | null;
  readonly seats: number;
  readonly createdAt: Date;
}

/** Le visite di oggi in poi che occupano un posto in una fascia (in ordine di giorno e di arrivo). */
export async function loadSlotVisits(
  tx: TransactionClient,
  tenantId: string,
  slotId: string,
  today: CalendarDate,
): Promise<SlotVisitRow[]> {
  return tx.careVisit.findMany({
    where: {
      tenantId,
      slotId,
      status: { in: [...CARE_VISIT_HOLDING_STATUSES] },
      scheduledDate: { gte: dbDate(today) },
    },
    orderBy: [{ scheduledDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      subscriptionId: true,
      status: true,
      scheduledDate: true,
      startMinutes: true,
      endMinutes: true,
      seats: true,
      createdAt: true,
    },
  });
}

export interface SlotChangePlan {
  /** Visite programmate che restano nella fascia. */
  readonly keep: readonly SlotVisitRow[];
  /** Visite programmate che non ci stanno più e vanno spostate. */
  readonly move: readonly SlotVisitRow[];
}

/**
 * Chi resta e chi si sposta dopo un cambio di fascia: con la fascia archiviata (`capacity` null) si
 * spostano tutte le programmate; altrimenti, giorno per giorno, restano le visite già in corso o
 * chiuse e poi le programmate nell'ordine in cui sono state prese, finché c'è posto.
 */
export function planSlotChange(
  visits: readonly SlotVisitRow[],
  capacity: number | null,
): SlotChangePlan {
  const keep: SlotVisitRow[] = [];
  const move: SlotVisitRow[] = [];
  const byDay = new Map<string, SlotVisitRow[]>();
  for (const visit of visits) {
    const day = visit.scheduledDate?.toISOString().slice(0, 10) ?? '';
    byDay.set(day, [...(byDay.get(day) ?? []), visit]);
  }
  for (const dayVisits of byDay.values()) {
    const fixed = dayVisits.filter((visit) => visit.status !== 'SCHEDULED');
    let used = fixed.reduce((total, visit) => total + visit.seats, 0);
    for (const visit of dayVisits) {
      if (visit.status !== 'SCHEDULED') continue;
      if (capacity !== null && used + visit.seats <= capacity) {
        used += visit.seats;
        keep.push(visit);
      } else {
        move.push(visit);
      }
    }
  }
  return { keep, move };
}

export interface RebookResult {
  readonly moved: number;
  readonly toReschedule: number;
  /** Visite rimaste nella fascia con l'orario nuovo. */
  readonly retimed: number;
}

/**
 * Applica il piano dopo che la fascia è già stata salvata: le visite che restano prendono l'orario
 * nuovo; quelle da spostare cercano posto (stesso giorno, poi la settimana, nello stesso mese, mai
 * prima di oggi né fuori dal contratto) o diventano "Por reprogramar". Ogni aggiornamento vale solo
 * se la visita è ancora programmata (un "Hecha" arrivato nel frattempo vince).
 */
export async function applySlotChangeTx(
  tx: TransactionClient,
  scope: WriteScope,
  input: {
    readonly slotId: string;
    readonly plan: SlotChangePlan;
    readonly today: CalendarDate;
  },
): Promise<RebookResult> {
  const tenantId = scopeTenantId(scope);
  const { plan, today } = input;
  const all = [...plan.keep, ...plan.move];
  if (all.length === 0) return { moved: 0, toReschedule: 0, retimed: 0 };
  const lastDay = all.reduce(
    (latest, visit) => laterDate(latest, requiredParts(visit.scheduledDate ?? new Date(0))),
    today,
  );
  const book: SlotBook = await openSlotBook(tx, tenantId, { from: today, until: lastDay });
  const slot = book.slot(input.slotId);

  let retimed = 0;
  for (const visit of plan.keep) {
    if (
      !slot ||
      (visit.startMinutes === slot.startMinutes && visit.endMinutes === slot.endMinutes)
    ) {
      continue;
    }
    const updated = await tx.careVisit.updateMany({
      where: { id: visit.id, tenantId, status: 'SCHEDULED', slotId: input.slotId },
      data: { startMinutes: slot.startMinutes, endMinutes: slot.endMinutes },
    });
    retimed += updated.count;
  }

  let moved = 0;
  let toReschedule = 0;
  if (plan.move.length > 0) {
    const subscriptionIds = [...new Set(plan.move.map((visit) => visit.subscriptionId))];
    const contracts = await tx.customerSubscription.findMany({
      where: { tenantId, id: { in: subscriptionIds } },
      select: { id: true, startDate: true, endDate: true },
    });
    const bounds = new Map(contracts.map((contract) => [contract.id, contract]));
    const busy = await busyDays(tx, tenantId, subscriptionIds, { from: today, until: lastDay });
    // ADR-097: nessuna visita si sposta in un giorno di pausa del suo contratto.
    for (const [id, days] of await pausedDays(tx, tenantId, subscriptionIds, {
      from: today,
      until: lastDay,
    })) {
      const set = busy.get(id) ?? new Set<string>();
      for (const day of days) set.add(day);
      busy.set(id, set);
    }
    for (const visit of plan.move) {
      const date = requiredParts(visit.scheduledDate ?? new Date(0));
      const contract = bounds.get(visit.subscriptionId);
      const avoid = busy.get(visit.subscriptionId) ?? new Set<string>();
      avoid.delete(toIsoDate(date));
      book.release(input.slotId, date, visit.seats);
      const placement = book.place({
        date,
        preferredSlotId: input.slotId,
        seats: visit.seats,
        bounds: {
          from: contract ? laterDate(today, requiredParts(contract.startDate)) : today,
          until: contract ? dateToParts(contract.endDate) : null,
          avoid,
        },
      });
      const data: Prisma.CareVisitUncheckedUpdateManyInput = placement
        ? {
            scheduledDate: dbDate(placement.date),
            slotId: placement.slot.id,
            startMinutes: placement.slot.startMinutes,
            endMinutes: placement.slot.endMinutes,
          }
        : {
            status: 'TO_RESCHEDULE',
            scheduledDate: null,
            slotId: null,
            startMinutes: null,
            endMinutes: null,
          };
      const updated = await tx.careVisit.updateMany({
        where: { id: visit.id, tenantId, status: 'SCHEDULED' },
        data,
      });
      if (updated.count === 0) {
        book.take(input.slotId, date, visit.seats);
        avoid.add(toIsoDate(date));
        continue;
      }
      if (placement) {
        book.take(placement.slot.id, placement.date, visit.seats);
        avoid.add(toIsoDate(placement.date));
        moved += 1;
      } else {
        toReschedule += 1;
      }
      busy.set(visit.subscriptionId, avoid);
    }
  }
  return { moved, toReschedule, retimed };
}

/**
 * Chiude un contratto il cui ultimo giorno è passato (manutenzione): le visite ancora da fare dopo
 * quel giorno e quelle mai riprogrammate si cancellano, il contratto diventa ENDED. Idempotente.
 */
export async function closeEndedCareContractTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscriptionId: string,
): Promise<boolean> {
  const tenantId = scopeTenantId(scope);
  if (!(await lockSubscription(tx, tenantId, subscriptionId))) return false;
  await lockCareSlots(tx, tenantId);
  const subscription = await tx.customerSubscription.findFirst({
    where: { tenantId, id: subscriptionId, kind: 'CARE' },
    select: { id: true, number: true, status: true, endDate: true },
  });
  const end = dateToParts(subscription?.endDate ?? null);
  const today = todayInTimeZone(scopeTimezone(scope));
  if (
    !subscription ||
    !end ||
    (subscription.status !== 'ACTIVE' && subscription.status !== 'PAUSED') ||
    compareDates(end, today) >= 0
  ) {
    return false;
  }
  const cancelled = await cancelOpenVisitsTx(
    tx,
    scope,
    {
      subscriptionId,
      OR: [
        { status: 'SCHEDULED', scheduledDate: { gt: dbDate(end) } },
        { status: 'TO_RESCHEDULE' },
      ],
    },
    'CONTRACT_END',
  );
  await tx.customerSubscription.update({
    where: { id: subscriptionId, tenantId },
    data: { status: 'ENDED', endedAt: new Date() },
  });
  // Un contratto finito non si apre più con un invito (la pagina del cliente, ADR-084).
  await revokeContractPortalInvitesTx(tx, tenantId, subscriptionId);
  // Un prezzo nuovo in attesa, o accettato e non ancora applicato, non vale più (M6-2a).
  await withdrawOpenPriceChangesTx(tx, scope, subscription);
  // I crediti dell'assistente non usati tornano alla fioreria (ADR-085), e i pacchetti chiesti in
  // attesa si annullano (M6-3b).
  const returned = await returnAssistantCreditsTx(tx, tenantId, subscriptionId, scopeUserId(scope));
  await cancelPendingAssistantPacksTx(
    tx,
    scope,
    subscriptionId,
    formatSubscriptionNumber(subscription.number),
  );
  await recordScopeAudit(tx, scope, {
    action: AUDIT_ACTIONS.subscriptionEnded,
    entityType: 'CustomerSubscription',
    entityId: subscriptionId,
    metadata: {
      number: formatSubscriptionNumber(subscription.number),
      endDate: toIsoDate(end),
      ended: true,
      cancelled,
      ...(returned > 0 ? { assistantCreditsReturned: returned } : {}),
    },
  });
  return true;
}
