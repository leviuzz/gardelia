import 'server-only';
import { cache } from 'react';
import { getPlanCatalog, type PlanCatalogEntry, type TenantContext } from '@floral/core';
import { PLAN_CODES, lowestPlanWith, type FeatureEntitlement, type PlanCode } from '@floral/domain';

/** I livelli con le loro funzioni, letti una volta per richiesta (ADR-102). */
export const planCatalog = cache((ctx: TenantContext): Promise<PlanCatalogEntry[]> =>
  getPlanCatalog(ctx),
);

/**
 * Il livello da nominare nell'invito all'upgrade: il più basso che include la funzione; se nessuno
 * la include (dati della piattaforma cambiati), il più alto.
 */
export async function upgradePlanCode(
  ctx: TenantContext,
  feature: FeatureEntitlement,
): Promise<PlanCode> {
  return lowestPlanWith(feature, await planCatalog(ctx)) ?? PLAN_CODES[PLAN_CODES.length - 1]!;
}
