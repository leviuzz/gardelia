/**
 * Il riassunto del giorno per la squadra (ADR-096): i dati di una fioreria per il giorno, letti dal
 * lavoro di ogni giorno sullo scope del lavoro (senza una persona), e chi lo riceve. Le regole (cosa
 * vede ogni ruolo, giorno vuoto) stanno nel dominio (`buildDailySummary`).
 */
import type { TransactionClient } from '@floral/db';
import {
  DAILY_SUMMARY_LIMITS,
  addDays,
  dailySummaryEnabled,
  formatOrderNumber,
  nextOccurrence,
  upcomingMonthDays,
  type CalendarDate,
  type DailySummaryShopData,
  type MembershipRole,
} from '@floral/domain';
import type { JobScope } from './scope';
import { dbDate } from './services/care-internals';

/** Gli ordini del giorno ancora da fare (quelli online ancora da accettare con «por aceptar»). */
const OPEN_ORDER_STATUSES = [
  'PENDING_ACCEPTANCE',
  'CONFIRMED',
  'IN_PREPARATION',
  'READY',
  'OUT_FOR_DELIVERY',
] as const;

/** Le visite di Floral Care ancora da fare (non quelle fatte o non riuscite). */
const OPEN_VISIT_STATUSES = ['SCHEDULED', 'IN_PROGRESS'] as const;

/**
 * La giornata di una fioreria: ordini e visite di oggi, numeri di domani, date speciali. Si legge
 * tutto il giorno, come Ordini → Giorno e l'Agenda (il dominio ne mostra 25 per parte, ma i conti
 * sono su tutti), e solo le date speciali dei prossimi giorni, filtrate nel database per mese e
 * giorno (come «Data speciale vicina» dell'elenco clienti): nessun tetto che le tagli a caso.
 */
export async function loadDailySummaryTx(
  tx: TransactionClient,
  job: JobScope,
  today: CalendarDate,
): Promise<DailySummaryShopData> {
  const tenantId = job.tenantId;
  const day = dbDate(today);
  const tomorrow = dbDate(addDays(today, 1));
  const [ordersToday, ordersTomorrow, visitsToday, visitsTomorrow, occasions] = await Promise.all([
    tx.order.findMany({
      where: { tenantId, scheduledDate: day, status: { in: [...OPEN_ORDER_STATUSES] } },
      select: {
        number: true,
        status: true,
        fulfillmentMode: true,
        windowStartMinutes: true,
        windowEndMinutes: true,
        deliveryNeighborhood: true,
        deliveryCity: true,
        assignedMembershipId: true,
      },
      orderBy: { number: 'asc' },
    }),
    tx.order.groupBy({
      by: ['fulfillmentMode'],
      where: { tenantId, scheduledDate: tomorrow, status: { in: [...OPEN_ORDER_STATUSES] } },
      _count: { _all: true },
    }),
    tx.careVisit.findMany({
      where: { tenantId, scheduledDate: day, status: { in: [...OPEN_VISIT_STATUSES] } },
      select: {
        startMinutes: true,
        endMinutes: true,
        assignedMembershipId: true,
        assignedTo: { select: { user: { select: { name: true } } } },
        subscription: { select: { customer: { select: { displayName: true } } } },
      },
    }),
    tx.careVisit.count({
      where: { tenantId, scheduledDate: tomorrow, status: { in: [...OPEN_VISIT_STATUSES] } },
    }),
    tx.customerOccasion.findMany({
      where: {
        tenantId,
        customer: { status: 'ACTIVE' },
        OR: upcomingMonthDays(job.timezone, DAILY_SUMMARY_LIMITS.occasionDays).map(
          ({ month, days }) => ({ month, day: { in: [...days] } }),
        ),
      },
      select: {
        month: true,
        day: true,
        type: true,
        label: true,
        personName: true,
        customer: { select: { displayName: true } },
      },
    }),
  ]);
  const count = (mode: 'DELIVERY' | 'PICKUP') =>
    ordersTomorrow.find((row) => row.fulfillmentMode === mode)?._count._all ?? 0;
  return {
    ordersToday: ordersToday.map((order) => ({
      numberLabel: formatOrderNumber(order.number),
      windowStartMinutes: order.windowStartMinutes,
      windowEndMinutes: order.windowEndMinutes,
      mode: order.fulfillmentMode,
      zone:
        order.fulfillmentMode === 'DELIVERY'
          ? order.deliveryNeighborhood?.trim() || order.deliveryCity?.trim() || null
          : null,
      pendingAcceptance: order.status === 'PENDING_ACCEPTANCE',
      assignedMembershipId: order.assignedMembershipId,
    })),
    visitsToday: visitsToday.map((visit) => ({
      startMinutes: visit.startMinutes,
      endMinutes: visit.endMinutes,
      customerName: visit.subscription.customer.displayName,
      assigneeName: visit.assignedTo?.user.name ?? null,
      assignedMembershipId: visit.assignedMembershipId,
    })),
    ordersTomorrow: { deliveries: count('DELIVERY'), pickups: count('PICKUP') },
    visitsTomorrow,
    occasions: occasions
      .map((occasion) => ({
        occasion,
        next: nextOccurrence(occasion.month, occasion.day, job.timezone),
      }))
      .filter(({ next }) => next.daysUntil <= DAILY_SUMMARY_LIMITS.occasionDays)
      .map(({ occasion, next }) => ({
        daysUntil: next.daysUntil,
        month: next.month,
        day: next.day,
        type: occasion.type,
        label: occasion.label,
        personName: occasion.personName,
        customerName: occasion.customer.displayName,
      })),
  };
}

export interface DailySummaryRecipient {
  readonly membershipId: string;
  readonly role: MembershipRole;
  readonly email: string;
  /** Per il saluto dell'email (mai nei log). */
  readonly name: string;
}

/**
 * Chi riceve oggi il riassunto: appartenenza attiva, persona attiva con l'email verificata, il
 * riassunto acceso (la sua scelta o il default del ruolo). Le stesse regole della funzione
 * `app_daily_summaries_due` che sceglie le fiorerie.
 */
export async function dailySummaryRecipientsTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<readonly DailySummaryRecipient[]> {
  const members = await tx.membership.findMany({
    where: { tenantId, status: 'ACTIVE', user: { status: 'ACTIVE', emailVerified: true } },
    select: {
      id: true,
      role: true,
      dailySummary: true,
      user: { select: { email: true, name: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return members
    .filter((member) => dailySummaryEnabled(member.role, member.dailySummary))
    .map((member) => ({
      membershipId: member.id,
      role: member.role,
      email: member.user.email,
      name: member.user.name,
    }));
}
