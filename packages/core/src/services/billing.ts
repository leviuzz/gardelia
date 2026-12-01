/**
 * Piano della fioreria ed entitlements [BILL-01].
 *
 *  - Il piano effettivo è quello dell'abbonamento se ancora valido, altrimenti il piano
 *    predefinito (BASIC): una scadenza o una cancellazione non bloccano la fioreria,
 *    tolgono solo le funzioni extra.
 *  - Il merchant legge il proprio abbonamento ma non può modificarlo (RLS): l'assegnazione
 *    avviene solo dalla piattaforma (`@floral/core/platform`).
 *  - `requireEntitlement` va chiamato nei servizi delle funzioni a pagamento, DOPO
 *    `requirePermission`: il ruolo decide chi può, il piano decide se la fioreria ce l'ha.
 *  - Fase di prova (D-29) per fioreria (ADR-102): senza un abbonamento valido o con «Pilota» la
 *    fioreria ha tutte le funzioni e nessun limite di utenti; con un livello «Attivo» o «Prova»
 *    valgono le funzioni e gli utenti del livello. Le immagini AI incluse restano del livello.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  DEFAULT_PLAN_CODE,
  NO_ENTITLEMENTS,
  PLAN_CODES,
  allFeaturesIncluded,
  effectiveEntitlements,
  parseEntitlements,
  seatLimit,
  subscriptionGrantsAccess,
  type FeatureEntitlement,
  type PlanCode,
  type PlanEntitlements,
  type SubscriptionStatus,
} from '@floral/domain';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { PlanRequiredError } from '../errors';

export interface TenantSubscriptionDto {
  readonly planCode: PlanCode;
  readonly status: SubscriptionStatus;
  readonly source: 'MANUAL';
  readonly currentPeriodStart: Date;
  readonly currentPeriodEnd: Date | null;
  /** Utenti oltre quelli del livello (add-on, assegnati dalla piattaforma). */
  readonly extraUsers: number;
  /** false se cancellato o scaduto: si applica il piano predefinito. */
  readonly grantsAccess: boolean;
}

export interface TenantPlanDto {
  /** Livello effettivamente applicato adesso. */
  readonly planCode: PlanCode;
  /** Le funzioni effettive (con tutto incluso, tutte accese). */
  readonly entitlements: PlanEntitlements;
  /** Le funzioni del livello, senza la fase di prova (per dire cosa include). */
  readonly planEntitlements: PlanEntitlements;
  /** Fase di prova o «Pilota» (D-29, ADR-102): tutte le funzioni, nessun limite di utenti. */
  readonly allFeaturesIncluded: boolean;
  /** Quanti utenti può avere la fioreria (livello più extra); null = senza limite. */
  readonly seatLimit: number | null;
  /** Abbonamento registrato (anche se non più valido); null se mai assegnato. */
  readonly subscription: TenantSubscriptionDto | null;
}

/** Un livello con le sue funzioni (confronto dei livelli, inviti all'upgrade). */
export interface PlanCatalogEntry {
  readonly code: PlanCode;
  readonly entitlements: PlanEntitlements;
}

async function resolvePlan(
  tx: TransactionClient,
  ctx: Pick<TenantContext, 'tenantId'>,
  now: Date,
): Promise<TenantPlanDto> {
  const subscription = await tx.tenantSubscription.findFirst({
    where: { tenantId: ctx.tenantId },
    include: { plan: { select: { code: true, entitlements: true } } },
  });
  const grantsAccess = subscription ? subscriptionGrantsAccess(subscription, now) : false;
  const subscriptionDto: TenantSubscriptionDto | null = subscription
    ? {
        planCode: subscription.plan.code,
        status: subscription.status,
        source: subscription.source,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        extraUsers: subscription.extraUsers,
        grantsAccess,
      }
    : null;

  const valid = subscription && grantsAccess ? subscription : null;
  const allIncluded = allFeaturesIncluded(valid);
  let planCode: PlanCode;
  let planEntitlements: PlanEntitlements;
  if (valid) {
    planCode = valid.plan.code;
    planEntitlements = parseEntitlements(valid.plan.entitlements);
  } else {
    const fallback = await tx.saasPlan.findUnique({
      where: { code: DEFAULT_PLAN_CODE },
      select: { entitlements: true },
    });
    planCode = DEFAULT_PLAN_CODE;
    planEntitlements = fallback ? parseEntitlements(fallback.entitlements) : NO_ENTITLEMENTS;
  }
  return {
    planCode,
    entitlements: effectiveEntitlements(planEntitlements, allIncluded),
    planEntitlements,
    allFeaturesIncluded: allIncluded,
    seatLimit: seatLimit({
      allFeaturesIncluded: allIncluded,
      includedUsers: planEntitlements.includedUsers,
      extraUsers: valid?.extraUsers ?? 0,
    }),
    subscription: subscriptionDto,
  };
}

/** I livelli con le loro funzioni, dal più basso. Dati della piattaforma, leggibili da tutti. */
export async function planCatalogTx(tx: TransactionClient): Promise<PlanCatalogEntry[]> {
  const rows = await tx.saasPlan.findMany({ select: { code: true, entitlements: true } });
  return PLAN_CODES.flatMap((code) => {
    const row = rows.find((candidate) => candidate.code === code);
    return row ? [{ code, entitlements: parseEntitlements(row.entitlements) }] : [];
  });
}

/**
 * I livelli per il confronto della pagina «Piano e funzioni» e per gli inviti all'upgrade (il
 * livello più basso che include una funzione). Tutta la squadra li può leggere.
 */
export async function getPlanCatalog(ctx: TenantContext): Promise<PlanCatalogEntry[]> {
  requirePermission(ctx, 'tenant:read');
  return withTenantContext(getDb(), ctx, (tx) => planCatalogTx(tx));
}

/** Piano, stato dell'abbonamento e funzioni incluse (pagina "Plan"). */
export async function getTenantPlan(ctx: TenantContext): Promise<TenantPlanDto> {
  requirePermission(ctx, 'billing:read');
  return withTenantContext(getDb(), ctx, (tx) => resolvePlan(tx, ctx, new Date()));
}

/**
 * Entitlements effettivi della fioreria. Nessun controllo di ruolo: serve a decidere cosa
 * è disponibile (anche per mostrare l'invito all'upgrade), non concede accesso ai dati.
 */
export async function getEntitlements(
  ctx: TenantContext,
  tx?: TransactionClient,
): Promise<PlanEntitlements> {
  const now = new Date();
  if (tx) return (await resolvePlan(tx, ctx, now)).entitlements;
  return withTenantContext(getDb(), ctx, async (inner) => {
    return (await resolvePlan(inner, ctx, now)).entitlements;
  });
}

/**
 * Le funzioni incluse di una fioreria senza una persona (la vetrina pubblica, M5: Floral Care in
 * vetrina solo se il piano lo include). Dentro una transazione già nel contesto della fioreria.
 */
export async function tenantEntitlementsTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<PlanEntitlements> {
  return (await resolvePlan(tx, { tenantId }, new Date())).entitlements;
}

/**
 * Piano effettivo, funzioni e abbonamento di una fioreria senza una persona (la scheda del pannello
 * della piattaforma, ADR-099). Dentro una transazione già nel contesto della fioreria.
 */
export async function tenantPlanTx(
  tx: TransactionClient,
  tenantId: string,
  now: Date = new Date(),
): Promise<TenantPlanDto> {
  return resolvePlan(tx, { tenantId }, now);
}

/** Lancia PlanRequiredError se la funzione non è inclusa nel piano effettivo. */
export async function requireEntitlement(
  ctx: TenantContext,
  feature: FeatureEntitlement,
  tx?: TransactionClient,
): Promise<void> {
  const entitlements = await getEntitlements(ctx, tx);
  if (!entitlements[feature]) throw new PlanRequiredError(feature);
}
