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
  PLATFORM_NOTE_MAX_LENGTH,
  isPlanCode,
  isSubscriptionStatus,
  type PlanCode,
  type SubscriptionStatus,
} from '@floral/domain';
import { NotFoundError, ValidationError } from '../errors';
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
  /** Nota interna (finisce nell'audit): mai dati personali. */
  readonly note?: string | null;
}

export interface AssignPlanResult {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly planCode: PlanCode;
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
  readonly previous: { readonly planCode: PlanCode; readonly status: SubscriptionStatus } | null;
}

/** Il piano da assegnare, già validato. */
export interface PlanAssignment {
  readonly planCode: PlanCode;
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
  readonly note: string | null;
}

/** La fine del periodo deve essere nel futuro (il pannello e la CLI la controllano uguale). */
export function assertPeriodEndInFuture(periodEnd: Date | null, now: Date): void {
  if (periodEnd && periodEnd.getTime() <= now.getTime()) {
    throw new ValidationError({ until: 'out_of_range' });
  }
}

/** Le regole della CLI: piano e stato validi, fine nel futuro, nota corta. */
export function parsePlanAssignment(
  input: Pick<AssignPlanInput, 'planCode' | 'status' | 'currentPeriodEnd' | 'note'>,
  now: Date,
): PlanAssignment {
  const { planCode, status } = input;
  if (!isPlanCode(planCode)) throw new ValidationError({ plan: 'invalid_option' });
  if (!isSubscriptionStatus(status)) throw new ValidationError({ status: 'invalid_option' });
  const currentPeriodEnd = input.currentPeriodEnd ?? null;
  assertPeriodEndInFuture(currentPeriodEnd, now);
  const note = input.note?.trim() || null;
  if (note && note.length > PLATFORM_NOTE_MAX_LENGTH) {
    throw new ValidationError({ note: 'too_long' });
  }
  return { planCode, status, currentPeriodEnd, note };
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
    select: { id: true },
  });
  if (!plan) throw new NotFoundError('SaasPlan');

  const previous = await tx.tenantSubscription.findUnique({
    where: { tenantId: tenant.id },
    select: { status: true, plan: { select: { code: true } } },
  });
  const data = {
    planId: plan.id,
    status: assignment.status,
    source: 'MANUAL' as const,
    currentPeriodStart: now,
    currentPeriodEnd: assignment.currentPeriodEnd,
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
      previousPlanCode: previous?.plan.code ?? null,
      previousStatus: previous?.status ?? null,
      note: assignment.note,
    },
  });
  return {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    planCode: assignment.planCode,
    status: assignment.status,
    currentPeriodEnd: assignment.currentPeriodEnd,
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
      previous: result.previous,
    },
    'piano assegnato dalla piattaforma',
  );
}
