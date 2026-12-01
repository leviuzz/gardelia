/**
 * Livelli del piano ed entitlements [BILL-01, D-23].
 *
 *  - Tre livelli (D-23, struttura DECISA dal founder): Esencial, Profesional, Premium. Nessun
 *    prezzo nel codice (D-16/17, P-04): vivranno nel fornitore dei pagamenti.
 *  - Gli entitlements di un livello sono DATI (tabella `SaasPlan`), validati con questo schema:
 *    un valore mancante o malformato vale "nessun accesso" (fail closed).
 *  - Fase di prova (D-29) decisa per fioreria (ADR-102): senza un abbonamento valido o con lo
 *    stato «Pilota» la fioreria ha tutte le funzioni; con un livello «Attivo» o «Prova» valgono le
 *    funzioni e gli utenti del livello. Quando la fase di prova finisce (`PLAN_FEATURES_ENFORCED`),
 *    senza abbonamento vale il livello predefinito e «Pilota» resta per chi deve avere tutto.
 *  - L'abbonamento lo assegna la piattaforma (pannello o riga di comando, ADR-021 e ADR-099):
 *    nessuna sottoscrizione simulata, nessun pagamento finto.
 */
import { z } from 'zod';

/** I livelli, dal più basso al più alto (l'ordine conta: `lowestPlanWith`). */
export const PLAN_CODES = ['ESSENTIAL', 'PROFESSIONAL', 'PREMIUM'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

/** Codici di prima di D-23 (BASIC è diventato ESSENTIAL, PLUS PROFESSIONAL): restano solo nel registro. */
export const LEGACY_PLAN_CODES = ['BASIC', 'PLUS'] as const;
export type LegacyPlanCode = (typeof LEGACY_PLAN_CODES)[number];

/** Livello applicato a una fioreria senza abbonamento valido, finita la fase di prova. */
export const DEFAULT_PLAN_CODE: PlanCode = 'ESSENTIAL';

export const SUBSCRIPTION_STATUSES = ['PILOT', 'TRIALING', 'ACTIVE', 'CANCELLED'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Stati che danno accesso alle funzioni del piano (entro la fine del periodo, se presente). */
const GRANTING_STATUSES: readonly SubscriptionStatus[] = ['PILOT', 'TRIALING', 'ACTIVE'];

/** Utenti extra che la piattaforma può aggiungere al livello di una fioreria (add-on, D-23). */
export const PLAN_EXTRA_USERS_MAX = 50;

export const planEntitlementsSchema = z.object({
  /** Designer di bouquet (composizione guidata con prezzo deterministico e immagini). */
  bouquetBuilder: z.boolean().catch(false),
  /** Inventario: giacenze, movimenti, acquisti, apartados e margini (ADR-060). */
  inventory: z.boolean().catch(false),
  /**
   * Floral Care (ADR-075, con l'Asistente de plantas a crediti) e gli abbonamenti dei clienti
   * «Fiori ogni settimana» (ADR-095): «abbonamenti dei clienti e Floral Care» di D-23.
   */
  floralCare: z.boolean().catch(false),
  /** «Disegna il tuo ramo» per i clienti nella vetrina (ADR-092): vale solo con il Designer. */
  storefrontDesigner: z.boolean().catch(false),
  /** Immagini con l'IA incluse al mese (ADR-024); le altre si pagano con i crediti. */
  aiPreviewsPerMonth: z.int().min(0).max(100_000).catch(0),
  /** Utenti inclusi nel livello, il titolare compreso; gli extra li aggiunge la piattaforma. */
  includedUsers: z.int().min(1).max(1000).catch(1),
});
export type PlanEntitlements = z.infer<typeof planEntitlementsSchema>;

/** Entitlements booleani (funzioni on/off), utilizzabili con `requireEntitlement`. */
export const FEATURE_ENTITLEMENTS = [
  'bouquetBuilder',
  'inventory',
  'floralCare',
  'storefrontDesigner',
] as const;
export type FeatureEntitlement = (typeof FEATURE_ENTITLEMENTS)[number];

export const NO_ENTITLEMENTS: PlanEntitlements = Object.freeze({
  bouquetBuilder: false,
  inventory: false,
  floralCare: false,
  storefrontDesigner: false,
  aiPreviewsPerMonth: 0,
  includedUsers: 1,
});

/**
 * Fase di prova con poche fiorerie (D-29, founder 24/11/2026): finché è `false`, una fioreria senza
 * un abbonamento valido ha tutte le funzioni. Le immagini AI restano a parte: si generano con
 * quelle incluse nel livello e con i crediti che la piattaforma assegna dopo il pagamento. Prima
 * della produzione tornano i livelli veri (D-23): si rimette `true`.
 */
export const PLAN_FEATURES_ENFORCED: boolean = false;

/**
 * La fioreria ha tutte le funzioni? Con un abbonamento valido decide lo stato («Pilota» sì,
 * «Attivo» e «Prova» no: valgono le funzioni del livello); senza, solo nella fase di prova.
 *
 * @param validSubscription l'abbonamento se dà ancora accesso (`subscriptionGrantsAccess`), o null.
 */
export function allFeaturesIncluded(
  validSubscription: { readonly status: SubscriptionStatus } | null,
  enforced: boolean = PLAN_FEATURES_ENFORCED,
): boolean {
  if (validSubscription) return validSubscription.status === 'PILOT';
  return !enforced;
}

/**
 * Entitlements effettivi: con tutte le funzioni incluse ogni funzione è accesa; immagini incluse e
 * utenti restano quelli del livello (il limite degli utenti non vale: `seatLimit`).
 */
export function effectiveEntitlements(
  plan: PlanEntitlements,
  allIncluded: boolean,
): PlanEntitlements {
  if (!allIncluded) return plan;
  const allFeatures = Object.fromEntries(
    FEATURE_ENTITLEMENTS.map((feature) => [feature, true]),
  ) as Record<FeatureEntitlement, true>;
  return { ...plan, ...allFeatures };
}

/** JSON del database → entitlements tipizzati; se non è un oggetto valido, nessun accesso. */
export function parseEntitlements(value: unknown): PlanEntitlements {
  const parsed = planEntitlementsSchema.safeParse(value);
  if (!parsed.success) return NO_ENTITLEMENTS;
  return {
    ...parsed.data,
    storefrontDesigner: parsed.data.storefrontDesigner && parsed.data.bouquetBuilder,
  };
}

export interface SubscriptionState {
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
}

/** Un abbonamento dà accesso se lo stato lo consente e il periodo non è terminato. */
export function subscriptionGrantsAccess(
  subscription: SubscriptionState,
  now: Date = new Date(),
): boolean {
  if (!GRANTING_STATUSES.includes(subscription.status)) return false;
  return (
    subscription.currentPeriodEnd === null ||
    subscription.currentPeriodEnd.getTime() > now.getTime()
  );
}

/**
 * Quanti utenti può avere la fioreria: quelli del livello più gli extra; null = senza limite (tutte
 * le funzioni incluse).
 */
export function seatLimit(input: {
  readonly allFeaturesIncluded: boolean;
  readonly includedUsers: number;
  readonly extraUsers: number;
}): number | null {
  if (input.allFeaturesIncluded) return null;
  return input.includedUsers + input.extraUsers;
}

/**
 * I posti occupati: membri attivi (il titolare compreso) e inviti in attesa non scaduti. Un membro
 * sospeso non conta.
 */
export function seatsUsed(input: {
  readonly activeMembers: number;
  readonly pendingInvitations: number;
}): number {
  return input.activeMembers + input.pendingInvitations;
}

/** Un posto in più (un invito, una riattivazione) supererebbe il limite? */
export function seatsFull(limit: number | null, used: number): boolean {
  return limit !== null && used >= limit;
}

/** Il livello più basso che include una funzione (per l'invito all'upgrade), o null se nessuno. */
export function lowestPlanWith(
  feature: FeatureEntitlement,
  plans: readonly { readonly code: PlanCode; readonly entitlements: PlanEntitlements }[],
): PlanCode | null {
  for (const code of PLAN_CODES) {
    const plan = plans.find((candidate) => candidate.code === code);
    if (plan?.entitlements[feature]) return code;
  }
  return null;
}

/** Le funzioni a tempo che una fioreria sta usando (contano per scendere di livello). */
export interface FeaturesInUse {
  /** Contratti di Floral Care confermati e non finiti. */
  readonly activeCareContracts: number;
  /** Abbonamenti «Fiori ogni settimana» non finiti. */
  readonly activeDeliverySubscriptions: number;
}

export type PlanChangeBlocker = 'care_contracts' | 'delivery_subscriptions';

/**
 * Un cambio di livello che toglie Floral Care si ferma con contratti o abbonamenti attivi: i lavori
 * di ogni giorno li manderebbero avanti (visite, addebiti, ordini, email ai clienti) mentre la
 * fioreria non li vede più. Gli altri dati restano e tornano con il livello giusto.
 *
 * @param next gli entitlements effettivi dopo il cambio (con «Pilota» tutto è acceso).
 */
export function planChangeBlockers(
  next: Pick<PlanEntitlements, 'floralCare'>,
  inUse: FeaturesInUse,
): PlanChangeBlocker[] {
  if (next.floralCare) return [];
  const blockers: PlanChangeBlocker[] = [];
  if (inUse.activeCareContracts > 0) blockers.push('care_contracts');
  if (inUse.activeDeliverySubscriptions > 0) blockers.push('delivery_subscriptions');
  return blockers;
}

export function isPlanCode(value: unknown): value is PlanCode {
  return typeof value === 'string' && (PLAN_CODES as readonly string[]).includes(value);
}

/**
 * Un codice scritto nel registro: i livelli di oggi e quelli di prima di D-23 (le righe vecchie di
 * `subscription.assigned` dicono ancora «PLUS» o «BASIC», e si mostrano con quel nome).
 */
export function isRecordedPlanCode(value: unknown): value is PlanCode | LegacyPlanCode {
  return (
    isPlanCode(value) ||
    (typeof value === 'string' && (LEGACY_PLAN_CODES as readonly string[]).includes(value))
  );
}

export function isSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return typeof value === 'string' && (SUBSCRIPTION_STATUSES as readonly string[]).includes(value);
}
