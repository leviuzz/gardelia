/**
 * Pezzi comuni del prezzo di un contratto di Floral Care (M6-2a, ADR-090): il prima e il dopo del
 * prezzo nuovo, la scrittura del prezzo nel contratto («Aggiorna prezzo» e il prezzo accettato dal
 * cliente) e i ritiri automatici del prezzo mandato. NON esportati da `@floral/core`: girano dentro
 * una transazione già aperta, con il lock del contratto e i permessi già verificati da chi chiama.
 */
import type { CareSettings, TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_PRICE_CHANGE_OPEN_STATUSES,
  carePlantsBySize,
  carePriceChangeEffectiveMonth,
  estimateCareMonth,
  formatSubscriptionNumber,
  isRepeatingCareFrequency,
  parseCarePriceSnapshot,
  sameCarePlants,
  todayInTimeZone,
  type CareFrequency,
  type CarePriceChangeStatus,
  type CarePriceSnapshot,
  type PlantSize,
} from '@floral/domain';
import { recordScopeAudit, scopeTenantId, scopeUserId, type WriteScope } from '../scope';
import { catchUpCareChargesTx } from './care-charges';
import { refreshServiceSnapshots, type ContractPricing } from './care-internals';

/** Quanti giorni della settimana conta la stima del mese: le fasce per il settimanale, se no uno. */
export function careWeekdayCount(frequency: CareFrequency | null, slots: number): number {
  return frequency === 'WEEKLY' ? Math.max(1, slots) : 1;
}

/**
 * Al mese da–a, o null quando non si stima: contratto senza frequenza, o con le date scelte a mano
 * (M6-2b: lì il mese è quello delle visite, non una stima).
 */
export function careMonthlyEstimate(
  perVisitMinor: number,
  frequency: CareFrequency | null,
  slotCount: number,
): { readonly minMinor: number; readonly maxMinor: number } | null {
  return frequency && isRepeatingCareFrequency(frequency)
    ? estimateCareMonth(perVisitMinor, frequency, careWeekdayCount(frequency, slotCount))
    : null;
}

/** Le piante attive per misura (senza le stagionali, come il prezzo). */
export async function activePlantsBySizeTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<Record<PlantSize, number>> {
  const plants = await tx.carePlant.findMany({
    where: { tenantId, subscriptionId, status: 'ACTIVE' },
    select: { size: true, quantity: true, seasonal: true },
  });
  return carePlantsBySize(plants);
}

/** Le colonne del prezzo salvato che servono al prima e alla scrittura. */
export const savedPriceSelect = {
  id: true,
  number: true,
  status: true,
  frequency: true,
  priceVersion: true,
  confirmedAt: true,
  visitFeeMinor: true,
  careFeeSmallMinor: true,
  careFeeMediumMinor: true,
  careFeeLargeMinor: true,
  travelSurchargeMinor: true,
  perVisitMinor: true,
  oneTimeMinor: true,
  distanceMeters: true,
  outOfRange: true,
} as const;

export interface SavedPriceRow {
  readonly frequency: CareFrequency | null;
  readonly visitFeeMinor: number;
  readonly careFeeSmallMinor: number;
  readonly careFeeMediumMinor: number;
  readonly careFeeLargeMinor: number;
  readonly travelSurchargeMinor: number;
  readonly perVisitMinor: number;
  readonly oneTimeMinor: number;
  readonly distanceMeters: number | null;
  readonly outOfRange: boolean;
}

/**
 * Il prima: il prezzo salvato nel contratto. Le piante solo se si sanno (le dichiarate di una
 * prenotazione, finché il prezzo è quello nato con lei).
 */
export function savedPriceSnapshot(
  subscription: SavedPriceRow,
  slotCount: number,
  plants: Readonly<Record<PlantSize, number>> | null,
): CarePriceSnapshot {
  const monthly = careMonthlyEstimate(
    subscription.perVisitMinor,
    subscription.frequency,
    slotCount,
  );
  return {
    perVisitMinor: subscription.perVisitMinor,
    monthMinMinor: monthly?.minMinor ?? null,
    monthMaxMinor: monthly?.maxMinor ?? null,
    plants: plants ? { ...plants } : null,
    parts: {
      visitFeeMinor: subscription.visitFeeMinor,
      careFees: {
        SMALL: subscription.careFeeSmallMinor,
        MEDIUM: subscription.careFeeMediumMinor,
        LARGE: subscription.careFeeLargeMinor,
      },
      travelSurchargeMinor: subscription.travelSurchargeMinor,
      oneTimeMinor: subscription.oneTimeMinor,
      distanceMeters: subscription.distanceMeters,
      outOfRange: subscription.outOfRange,
    },
  };
}

/** Il dopo: il prezzo di adesso (piante, servizi e tariffe di oggi), con le piante per misura. */
export function currentPriceSnapshot(
  pricing: ContractPricing,
  settings: Pick<CareSettings, 'careFeeSmallMinor' | 'careFeeMediumMinor' | 'careFeeLargeMinor'>,
  frequency: CareFrequency | null,
  slotCount: number,
  plants: Readonly<Record<PlantSize, number>>,
): CarePriceSnapshot {
  const monthly = careMonthlyEstimate(pricing.price.perVisitMinor, frequency, slotCount);
  return {
    perVisitMinor: pricing.price.perVisitMinor,
    monthMinMinor: monthly?.minMinor ?? null,
    monthMaxMinor: monthly?.maxMinor ?? null,
    plants: { ...plants },
    parts: {
      visitFeeMinor: pricing.price.visitFeeMinor,
      careFees: {
        SMALL: settings.careFeeSmallMinor,
        MEDIUM: settings.careFeeMediumMinor,
        LARGE: settings.careFeeLargeMinor,
      },
      travelSurchargeMinor: pricing.price.travelSurchargeMinor,
      oneTimeMinor: pricing.price.oneTimeMinor,
      distanceMeters: pricing.distanceMeters,
      outOfRange: pricing.travel.kind === 'out_of_range',
    },
  };
}

/**
 * Scrive un prezzo nel contratto con una versione nuova: «Aggiorna prezzo» e il prezzo accettato
 * dal cliente. Il prezzo nuovo vale dal mese dopo (ADR-082): con `catchUp` l'addebito del mese in
 * corso si emette prima, al prezzo vecchio, se manca. Le copie dei servizi prendono quelle di oggi.
 */
export async function writeContractPriceTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscription: { readonly id: string; readonly priceVersion: number },
  price: CarePriceSnapshot,
  options: { readonly catchUp: boolean },
): Promise<void> {
  const tenantId = scopeTenantId(scope);
  if (options.catchUp) await catchUpCareChargesTx(tx, scope, subscription.id);
  await refreshServiceSnapshots(tx, tenantId, subscription.id);
  await tx.customerSubscription.update({
    where: { id: subscription.id, tenantId },
    data: {
      priceVersion: subscription.priceVersion + 1,
      visitFeeMinor: price.parts.visitFeeMinor,
      careFeeSmallMinor: price.parts.careFees.SMALL,
      careFeeMediumMinor: price.parts.careFees.MEDIUM,
      careFeeLargeMinor: price.parts.careFees.LARGE,
      travelSurchargeMinor: price.parts.travelSurchargeMinor,
      perVisitMinor: price.perVisitMinor,
      oneTimeMinor: price.parts.oneTimeMinor,
      distanceMeters: price.parts.distanceMeters,
      outOfRange: price.parts.outOfRange,
    },
  });
}

/** Perché un prezzo mandato si ritira (nel registro, mai altro). */
export type CarePriceWithdrawReason =
  'manual' | 'plants' | 'services' | 'schedule' | 'reprice' | 'ended' | 'outdated';

/**
 * Ritira il prezzo nuovo in attesa del cliente, se c'è: il cliente non deve accettare un prezzo
 * vecchio. Con `when`, solo se il «dopo» mandato non vale più (es. le piante sono cambiate).
 */
export async function withdrawPendingPriceChangeTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscription: { readonly id: string; readonly number: number },
  reason: CarePriceWithdrawReason,
  when?: (after: CarePriceSnapshot | null) => boolean | Promise<boolean>,
): Promise<boolean> {
  const tenantId = scopeTenantId(scope);
  const pending = await tx.carePriceChange.findFirst({
    where: { tenantId, subscriptionId: subscription.id, status: 'PENDING' },
    select: { id: true, after: true },
  });
  if (!pending) return false;
  if (when && !(await when(parseCarePriceSnapshot(pending.after)))) return false;
  const updated = await tx.carePriceChange.updateMany({
    where: { tenantId, id: pending.id, status: 'PENDING' },
    data: { status: 'WITHDRAWN' },
  });
  if (updated.count !== 1) return false;
  await recordScopeAudit(tx, scope, {
    action: AUDIT_ACTIONS.carePriceChangeWithdrawn,
    entityType: 'CarePriceChange',
    entityId: pending.id,
    metadata: { number: formatSubscriptionNumber(subscription.number), reason },
  });
  return true;
}

/** Dopo un cambio delle piante: ritira il prezzo in attesa se le piante non sono quelle mandate. */
export async function withdrawIfPlantsChangedTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscription: { readonly id: string; readonly number: number },
): Promise<boolean> {
  const tenantId = scopeTenantId(scope);
  return withdrawPendingPriceChangeTx(
    tx,
    scope,
    subscription,
    'plants',
    async (after) =>
      !sameCarePlants(
        after?.plants ?? null,
        await activePlantsBySizeTx(tx, tenantId, subscription.id),
      ),
  );
}

/**
 * Alla fine del contratto: si ritirano il prezzo in attesa e quello accettato e non ancora
 * applicato (la risposta resta). Restituisce quanti.
 */
export async function withdrawOpenPriceChangesTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscription: { readonly id: string; readonly number: number },
): Promise<number> {
  const tenantId = scopeTenantId(scope);
  const open = await tx.carePriceChange.findMany({
    where: {
      tenantId,
      subscriptionId: subscription.id,
      status: { in: [...CARE_PRICE_CHANGE_OPEN_STATUSES] },
    },
    select: { id: true },
  });
  for (const change of open) {
    await tx.carePriceChange.update({
      where: { id: change.id, tenantId },
      data: { status: 'WITHDRAWN' },
    });
    await recordScopeAudit(tx, scope, {
      action: AUDIT_ACTIONS.carePriceChangeWithdrawn,
      entityType: 'CarePriceChange',
      entityId: change.id,
      metadata: { number: formatSubscriptionNumber(subscription.number), reason: 'ended' },
    });
  }
  return open.length;
}

/**
 * Il «no» del cliente è gestito: la fioreria manda un altro prezzo o aggiorna il prezzo. Esce da
 * «Da gestire»; la risposta e il motivo restano nello storico.
 */
export async function handleDeclinedPriceChangesTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscriptionId: string,
): Promise<number> {
  const tenantId = scopeTenantId(scope);
  const updated = await tx.carePriceChange.updateMany({
    where: { tenantId, subscriptionId, status: 'DECLINED', handledAt: null },
    data: { handledAt: new Date(), handledById: scopeUserId(scope) },
  });
  return updated.count;
}

/** Un prezzo nuovo come lo leggono la scheda del contratto e Mi Floral Care. */
export interface CarePriceChangeView {
  readonly id: string;
  readonly status: CarePriceChangeStatus;
  readonly sentAt: Date;
  readonly answeredAt: Date | null;
  /** Il mese da cui vale («AAAA-MM»), per gli accettati e gli applicati. */
  readonly effectiveMonth: string | null;
  readonly declineReason: string | null;
  /** Null se il JSON salvato non è valido (non si mostra niente di strano). */
  readonly before: CarePriceSnapshot | null;
  readonly after: CarePriceSnapshot | null;
}

function monthIndex(month: { readonly year: number; readonly month: number }): number {
  return month.year * 12 + month.month;
}

/**
 * L'ultimo prezzo nuovo del contratto, se c'è ancora qualcosa da dire: in attesa, accettato e da
 * applicare, il «no» non ancora gestito, o applicato e non ancora in vigore (vale dal mese dopo).
 * Nel portale la RLS lo lascia leggere solo a chi vede i soldi.
 */
export async function latestPriceChangeTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  timeZone: string,
): Promise<CarePriceChangeView | null> {
  const row = await tx.carePriceChange.findFirst({
    where: { tenantId, subscriptionId },
    orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      status: true,
      sentAt: true,
      answeredAt: true,
      declineReason: true,
      handledAt: true,
      before: true,
      after: true,
    },
  });
  if (!row) return null;
  const status = row.status as CarePriceChangeStatus;
  const effective =
    row.answeredAt && (status === 'ACCEPTED' || status === 'APPLIED')
      ? carePriceChangeEffectiveMonth(todayInTimeZone(timeZone, row.answeredAt))
      : null;
  const visible =
    status === 'PENDING' ||
    status === 'ACCEPTED' ||
    (status === 'DECLINED' && row.handledAt === null) ||
    (status === 'APPLIED' &&
      effective !== null &&
      monthIndex(todayInTimeZone(timeZone)) < monthIndex(effective));
  if (!visible) return null;
  return {
    id: row.id,
    status,
    sentAt: row.sentAt,
    answeredAt: row.answeredAt,
    effectiveMonth: effective
      ? `${effective.year}-${String(effective.month).padStart(2, '0')}`
      : null,
    declineReason: row.declineReason,
    before: parseCarePriceSnapshot(row.before),
    after: parseCarePriceSnapshot(row.after),
  };
}
