/**
 * Operazioni di PIATTAFORMA sui piani (fuori dal perimetro di un singolo tenant).
 *
 * Usano il contesto di sistema (bypass RLS): ammesse solo in `src/platform/**` e `src/admin/**`
 * (ESLint), invocate dalla CLI amministrativa (`pnpm platform:assign-plan`, ADR-021) e dal pannello
 * della piattaforma (ADR-099). Ogni assegnazione richiede un operatore SUPER_ADMIN e lascia una
 * traccia di audit nel tenant interessato, con `via` (CLI o pannello).
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  DEFAULT_PLAN_CODE,
  NO_ENTITLEMENTS,
  PLAN_EXTRA_USERS_MAX,
  PLATFORM_NOTE_MAX_LENGTH,
  allFeaturesIncluded,
  effectiveEntitlements,
  isPlanCode,
  isSubscriptionStatus,
  parseEntitlements,
  planChangeBlockers,
  subscriptionGrantsAccess,
  type PlanCode,
  type PlanEntitlements,
  type SubscriptionStatus,
} from '@floral/domain';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { cliActor, operatorByEmailTx, recordPlatformAuditTx, type PlatformActor } from './operator';

/** Il limite della nota sta nel dominio (pannello della piattaforma, ADR-099); qui per la CLI. */
export { PLATFORM_NOTE_MAX_LENGTH };

export interface AssignPlanInput {
  /** Email di un utente con ruolo di piattaforma SUPER_ADMIN (responsabile dell'operazione). */
  readonly operatorEmail: string;
  readonly tenantSlug: string;
  readonly planCode: string;
  readonly status: string;
  /** Fine del periodo (esclusa); null = senza scadenza. */
  readonly currentPeriodEnd?: Date | null;
  /** Utenti extra (0–50); assente = restano quelli di prima. */
  readonly extraUsers?: number | null;
  /** Nota interna (finisce nell'audit): mai dati personali. */
  readonly note?: string | null;
}

export interface AssignPlanResult {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly planCode: PlanCode;
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
  readonly extraUsers: number;
  readonly previous: { readonly planCode: PlanCode; readonly status: SubscriptionStatus } | null;
}

/** Il piano da assegnare, già validato. */
export interface PlanAssignment {
  readonly planCode: PlanCode;
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
  /** null = restano gli utenti extra di prima (la riga di comando senza `--extra-users`). */
  readonly extraUsers: number | null;
  readonly note: string | null;
}

/** La fine del periodo deve essere nel futuro (il pannello e la CLI la controllano uguale). */
export function assertPeriodEndInFuture(periodEnd: Date | null, now: Date): void {
  if (periodEnd && periodEnd.getTime() <= now.getTime()) {
    throw new ValidationError({ until: 'out_of_range' });
  }
}

/** Le regole della CLI: piano e stato validi, fine nel futuro, utenti extra 0–50, nota corta. */
export function parsePlanAssignment(
  input: Pick<AssignPlanInput, 'planCode' | 'status' | 'currentPeriodEnd' | 'extraUsers' | 'note'>,
  now: Date,
): PlanAssignment {
  const { planCode, status } = input;
  if (!isPlanCode(planCode)) throw new ValidationError({ plan: 'invalid_option' });
  if (!isSubscriptionStatus(status)) throw new ValidationError({ status: 'invalid_option' });
  const currentPeriodEnd = input.currentPeriodEnd ?? null;
  assertPeriodEndInFuture(currentPeriodEnd, now);
  const extraUsers = input.extraUsers ?? null;
  if (
    extraUsers !== null &&
    (!Number.isInteger(extraUsers) || extraUsers < 0 || extraUsers > PLAN_EXTRA_USERS_MAX)
  ) {
    throw new ValidationError({ extraUsers: 'out_of_range' });
  }
  const note = input.note?.trim() || null;
  if (note && note.length > PLATFORM_NOTE_MAX_LENGTH) {
    throw new ValidationError({ note: 'too_long' });
  }
  return { planCode, status, currentPeriodEnd, extraUsers, note };
}

/**
 * Le funzioni effettive dopo il cambio: con un abbonamento che dà accesso decide lo stato («Pilota»
 * tutto); senza (annullato o già scaduto) la regola della fioreria senza abbonamento (ADR-102).
 */
async function entitlementsAfterTx(
  tx: TransactionClient,
  assignment: PlanAssignment,
  planEntitlements: PlanEntitlements,
  now: Date,
): Promise<PlanEntitlements> {
  if (subscriptionGrantsAccess(assignment, now)) {
    return effectiveEntitlements(planEntitlements, allFeaturesIncluded(assignment));
  }
  const fallback = await tx.saasPlan.findUnique({
    where: { code: DEFAULT_PLAN_CODE },
    select: { entitlements: true },
  });
  return effectiveEntitlements(
    fallback ? parseEntitlements(fallback.entitlements) : NO_ENTITLEMENTS,
    allFeaturesIncluded(null),
  );
}

/**
 * Un cambio che lascerebbe la fioreria senza Floral Care si ferma con contratti di Floral Care o
 * abbonamenti «Fiori ogni settimana» aperti: i lavori di ogni giorno li manderebbero avanti mentre la
 * fioreria non li vede più (ADR-102).
 */
async function assertPlanChangeAllowedTx(
  tx: TransactionClient,
  tenantId: string,
  next: PlanEntitlements,
): Promise<void> {
  if (next.floralCare) return;
  const open = { in: ['ACTIVE' as const, 'PAUSED' as const] };
  const activeCareContracts = await tx.customerSubscription.count({
    where: { tenantId, kind: 'CARE', status: open },
  });
  const activeDeliverySubscriptions = await tx.customerSubscription.count({
    where: { tenantId, kind: 'DELIVERY', status: open },
  });
  const [blocker] = planChangeBlockers(next, { activeCareContracts, activeDeliverySubscriptions });
  if (blocker) throw new ConflictError(`plan_change_${blocker}`);
}

/**
 * Assegna il piano a una fioreria (qualunque stato: anche una sospesa resta col suo piano). Nella
 * transazione di sistema di chi chiama, dopo aver riconosciuto l'operatore.
 */
export async function assignTenantPlanTx(
  tx: TransactionClient,
  actor: PlatformActor,
  tenantId: string,
  assignment: PlanAssignment,
  now: Date,
): Promise<AssignPlanResult> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { id: true, slug: true },
  });
  if (!tenant) throw new NotFoundError('Tenant');
  const plan = await tx.saasPlan.findUnique({
    where: { code: assignment.planCode },
    select: { id: true, entitlements: true },
  });
  if (!plan) throw new NotFoundError('SaasPlan');

  const previous = await tx.tenantSubscription.findUnique({
    where: { tenantId: tenant.id },
    select: { status: true, extraUsers: true, plan: { select: { code: true } } },
  });
  await assertPlanChangeAllowedTx(
    tx,
    tenant.id,
    await entitlementsAfterTx(tx, assignment, parseEntitlements(plan.entitlements), now),
  );
  const extraUsers = assignment.extraUsers ?? previous?.extraUsers ?? 0;
  const data = {
    planId: plan.id,
    status: assignment.status,
    source: 'MANUAL' as const,
    currentPeriodStart: now,
    currentPeriodEnd: assignment.currentPeriodEnd,
    extraUsers,
  };
  const subscription = await tx.tenantSubscription.upsert({
    where: { tenantId: tenant.id },
    create: { tenantId: tenant.id, ...data },
    update: data,
  });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: tenant.id,
    action: AUDIT_ACTIONS.subscriptionAssigned,
    entityType: 'TenantSubscription',
    entityId: subscription.id,
    metadata: {
      planCode: assignment.planCode,
      status: assignment.status,
      until: assignment.currentPeriodEnd ? assignment.currentPeriodEnd.toISOString() : null,
      extraUsers,
      previousPlanCode: previous?.plan.code ?? null,
      previousStatus: previous?.status ?? null,
      previousExtraUsers: previous?.extraUsers ?? null,
      note: assignment.note,
    },
  });
  return {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    planCode: assignment.planCode,
    status: assignment.status,
    currentPeriodEnd: assignment.currentPeriodEnd,
    extraUsers,
    previous: previous ? { planCode: previous.plan.code, status: previous.status } : null,
  };
}

export async function assignTenantPlan(
  input: AssignPlanInput,
  now: Date = new Date(),
): Promise<AssignPlanResult> {
  const assignment = parsePlanAssignment(input, now);
  const tenantSlug = input.tenantSlug.trim().toLowerCase();

  const result = await withSystemContext(
    getDb(),
    { reason: `platform: assegnazione piano ${assignment.planCode} a ${tenantSlug}` },
    async (tx) => {
      const operator = await operatorByEmailTx(tx, input.operatorEmail);
      const tenant = await tx.tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true },
      });
      if (!tenant) throw new NotFoundError('Tenant');
      return assignTenantPlanTx(tx, cliActor(operator), tenant.id, assignment, now);
    },
  );
  logPlanAssigned(result);
  return result;
}

/** Il log di un piano assegnato (CLI e pannello): solo ID e codici. */
export function logPlanAssigned(result: AssignPlanResult): void {
  logger.info(
    {
      tenantId: result.tenantId,
      planCode: result.planCode,
      status: result.status,
      extraUsers: result.extraUsers,
      previous: result.previous,
    },
    'piano assegnato dalla piattaforma',
  );
}
