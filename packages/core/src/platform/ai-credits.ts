/**
 * Pacchetti di crediti (ADR-024): dopo il pagamento (fuori dall'app nel pilota) la piattaforma
 * sblocca X crediti a una fioreria. Dalla CLI (ADR-021) o dal pannello della piattaforma (ADR-099),
 * operatore SUPER_ADMIN, audit nel tenant. I crediti non scadono. Due tipi: anteprime AI extra
 * (predefinito) e consultas dell'Asistente de plantas che la fioreria dà ai suoi contratti
 * (ADR-085, blocco 6b).
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import { AI_CREDIT_GRANT_LIMITS, AUDIT_ACTIONS, type PlatformCreditFeature } from '@floral/domain';
import { NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { cliActor, operatorByEmailTx, recordPlatformAuditTx, type PlatformActor } from './operator';
import { PLATFORM_NOTE_MAX_LENGTH } from './plans';

/** I crediti che la piattaforma vende alle fiorerie. */
export type GrantableAiFeature = PlatformCreditFeature;

export interface GrantAiCreditsInput {
  readonly operatorEmail: string;
  readonly tenantSlug: string;
  readonly units: number;
  /** Predefinito: anteprime AI. */
  readonly feature?: GrantableAiFeature;
  /** Riferimento interno del pagamento: mai dati personali. */
  readonly note?: string | null;
}

export interface GrantAiCreditsResult {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly units: number;
  readonly feature: GrantableAiFeature;
  /** Totale dei crediti di quel tipo concessi a oggi (prima dei consumi). */
  readonly totalGranted: number;
}

/** I crediti da sbloccare, già validati. */
export interface CreditGrant {
  readonly feature: GrantableAiFeature;
  readonly units: number;
  readonly note: string | null;
}

/** Le regole della CLI: tipo noto, da 1 a 10.000 crediti, nota corta. */
export function parseCreditGrant(
  input: Pick<GrantAiCreditsInput, 'units' | 'feature' | 'note'>,
): CreditGrant {
  const units = input.units;
  const feature = input.feature ?? 'BOUQUET_PREVIEW';
  if (feature !== 'BOUQUET_PREVIEW' && feature !== 'PLANT_ASSISTANT') {
    throw new ValidationError({ feature: 'invalid' });
  }
  if (
    !Number.isInteger(units) ||
    units < AI_CREDIT_GRANT_LIMITS.min ||
    units > AI_CREDIT_GRANT_LIMITS.max
  ) {
    throw new ValidationError({ units: 'out_of_range' });
  }
  const note = input.note?.trim() || null;
  if (note && note.length > PLATFORM_NOTE_MAX_LENGTH) {
    throw new ValidationError({ note: 'too_long' });
  }
  return { feature, units, note };
}

/** Sblocca i crediti a una fioreria, nella transazione di sistema di chi chiama. */
export async function grantAiCreditsTx(
  tx: TransactionClient,
  actor: PlatformActor,
  tenantId: string,
  grant: CreditGrant,
): Promise<GrantAiCreditsResult> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { id: true, slug: true },
  });
  if (!tenant) throw new NotFoundError('Tenant');
  const { feature, units, note } = grant;
  const created = await tx.aiCreditGrant.create({
    data: { tenantId: tenant.id, feature, units, note, grantedById: actor.userId },
  });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: tenant.id,
    action:
      feature === 'PLANT_ASSISTANT'
        ? AUDIT_ACTIONS.assistantCreditsGranted
        : AUDIT_ACTIONS.aiCreditsGranted,
    entityType: 'AiCreditGrant',
    entityId: created.id,
    metadata: { units, feature, note },
  });
  const total = await tx.aiCreditGrant.aggregate({
    where: { tenantId: tenant.id, feature },
    _sum: { units: true },
  });
  return {
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    units,
    feature,
    totalGranted: total._sum.units ?? units,
  };
}

export async function grantAiCredits(input: GrantAiCreditsInput): Promise<GrantAiCreditsResult> {
  const grant = parseCreditGrant(input);
  const tenantSlug = input.tenantSlug.trim().toLowerCase();

  const result = await withSystemContext(
    getDb(),
    { reason: `platform: ${grant.units} crediti ${grant.feature} a ${tenantSlug}` },
    async (tx) => {
      const operator = await operatorByEmailTx(tx, input.operatorEmail);
      const tenant = await tx.tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true },
      });
      if (!tenant) throw new NotFoundError('Tenant');
      return grantAiCreditsTx(tx, cliActor(operator), tenant.id, grant);
    },
  );
  logCreditsGranted(result);
  return result;
}

/** Il log dei crediti sbloccati (CLI e pannello): solo ID e numeri. */
export function logCreditsGranted(result: GrantAiCreditsResult): void {
  logger.info(
    { tenantId: result.tenantId, units: result.units, feature: result.feature },
    'crediti sbloccati',
  );
}
