/**
 * Sospendere e riattivare una fioreria (ADR-099, scelta del founder: solo per abusi gravi). Dalla
 * CLI di piattaforma (riserva su GitHub) o dal pannello. Cambia solo lo stato della fioreria: con
 * SUSPENDED la squadra non entra e vetrina, ricerca, link pubblici e pagine di chi compra non la
 * mostrano più (filtrano già le fiorerie attive); riattivata, torna tutto com'era, compresi i flag
 * del negozio. Il motivo resta nel registro della fioreria: mai nelle email né nei log. La policy
 * `tenant_suspension_guard` lascia mettere e togliere SUSPENDED solo alla piattaforma.
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import { AUDIT_ACTIONS, tenantSuspensionProblem, type PlatformTenantStatus } from '@floral/domain';
import { ConflictError, NotFoundError } from '../errors';
import { logger } from '../logger';
import { cliActor, operatorByEmailTx, recordPlatformAuditTx, type PlatformActor } from './operator';
import {
  parsePlatformStatusChange,
  type PlatformStatusAction,
  type PlatformStatusChange,
} from './users';

export interface TenantStatusResult {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly tenantName: string;
  readonly status: 'ACTIVE' | 'SUSPENDED';
}

/**
 * Da attiva a sospesa e da sospesa ad attiva (`tenantSuspensionProblem`), con la fioreria sotto lock
 * nella transazione di sistema di chi chiama. Nient'altro cambia.
 */
export async function setTenantSuspensionTx(
  tx: TransactionClient,
  actor: PlatformActor,
  tenantId: string,
  change: PlatformStatusChange,
): Promise<TenantStatusResult> {
  const rows = await tx.$queryRaw<{ id: string; slug: string; name: string; status: string }[]>`
    SELECT id, slug, "displayName" AS name, status::text AS status
    FROM "Tenant" WHERE id = ${tenantId}::uuid FOR UPDATE`;
  const tenant = rows[0];
  if (!tenant) throw new NotFoundError('Tenant');
  const problem = tenantSuspensionProblem(tenant.status as PlatformTenantStatus, change.next);
  if (problem) throw new ConflictError(problem);
  await tx.tenant.update({ where: { id: tenant.id }, data: { status: change.next } });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: tenant.id,
    action:
      change.next === 'SUSPENDED' ? AUDIT_ACTIONS.tenantSuspended : AUDIT_ACTIONS.tenantReactivated,
    entityType: 'Tenant',
    entityId: tenant.id,
    metadata: { note: change.note },
  });
  return {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    tenantName: tenant.name,
    status: change.next,
  };
}

/**
 * CLI: `platform:shop-status --action suspend|reactivate`. Dalla riserva su GitHub nessuna email ai
 * titolari (i log del workflow sono pubblici): le manda il pannello.
 */
export async function changeTenantStatus(input: {
  readonly operatorEmail: string;
  readonly tenantSlug: string;
  readonly action: PlatformStatusAction;
  readonly note?: string | null;
}): Promise<TenantStatusResult> {
  const change = parsePlatformStatusChange(input.action, { note: input.note ?? '' });
  const tenantSlug = input.tenantSlug.trim().toLowerCase();
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: fioreria ${input.action === 'suspend' ? 'sospesa' : 'riattivata'}` },
    async (tx) => {
      const actor = cliActor(await operatorByEmailTx(tx, input.operatorEmail));
      const tenant = await tx.tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true },
      });
      if (!tenant) throw new NotFoundError('Tenant');
      return setTenantSuspensionTx(tx, actor, tenant.id, change);
    },
  );
  logTenantStatusChanged(result);
  return result;
}

/** Il log di una fioreria sospesa o riattivata (CLI e pannello): solo ID, mai il motivo. */
export function logTenantStatusChanged(result: TenantStatusResult): void {
  logger.warn(
    { tenantId: result.tenantId, status: result.status },
    'stato della fioreria cambiato dalla piattaforma',
  );
}
