/**
 * Asistente de plantas (ADR-085, blocco 6b): i saldi dei crediti e il ritorno a fine contratto.
 * Separato dagli aiuti del modello così chi chiude i contratti non carica l'SDK.
 */
import type { TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  careAssistantMonthDue,
  formatSubscriptionNumber,
  toIsoDate,
  type CalendarDate,
} from '@floral/domain';
import { recordScopeAudit, scopeTenantId, scopeUserId, type WriteScope } from '../scope';
import { dbDate, lockSubscription } from './care-internals';
import { dateToParts } from './quote-internals';

/** Lo stesso lock di «Dar créditos»: mette in fila chi spende il saldo della fioreria. */
export async function lockShopAssistantCredits(
  tx: TransactionClient,
  tenantId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:assistant-credits'), hashtext(${tenantId}))`;
}

/** Crediti PLANT_ASSISTANT comprati dalla fioreria e quelli dati ai contratti (resi compresi). */
export async function shopAssistantCreditsTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<{ readonly purchased: number; readonly allocated: number }> {
  const [granted, allocated] = await Promise.all([
    tx.aiCreditGrant.aggregate({
      where: { tenantId, feature: 'PLANT_ASSISTANT' },
      _sum: { units: true },
    }),
    tx.assistantCreditAllocation.aggregate({
      where: { tenantId },
      _sum: { credits: true },
    }),
  ]);
  return { purchased: granted._sum.units ?? 0, allocated: allocated._sum.credits ?? 0 };
}

/**
 * I crediti di un contratto visti dalla fioreria: regalati («Dar créditos»), del mese e dei
 * pacchetti (M6-3), resi, usati (risposte del cliente), riservati. `given` è la somma dei tre tipi
 * che danno crediti.
 */
export async function contractAssistantCreditsTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  now: Date = new Date(),
): Promise<{
  readonly given: number;
  readonly gifts: number;
  readonly monthly: number;
  readonly packs: number;
  readonly returned: number;
  readonly used: number;
  readonly held: number;
  readonly lastUsedAt: Date | null;
}> {
  const [byKind, used, held, last] = await Promise.all([
    tx.assistantCreditAllocation.groupBy({
      by: ['kind'],
      where: { tenantId, subscriptionId },
      _sum: { credits: true },
    }),
    tx.assistantAnswer.count({ where: { tenantId, subscriptionId, channel: 'PORTAL' } }),
    tx.assistantCreditHold.count({ where: { tenantId, subscriptionId, expiresAt: { gt: now } } }),
    tx.assistantAnswer.findFirst({
      where: { tenantId, subscriptionId, channel: 'PORTAL' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    }),
  ]);
  const sum = (kind: (typeof byKind)[number]['kind']) =>
    byKind.find((row) => row.kind === kind)?._sum.credits ?? 0;
  const gifts = sum('GIVE');
  const monthly = sum('MONTHLY');
  const packs = sum('PACK');
  return {
    given: gifts + monthly + packs,
    gifts,
    monthly,
    packs,
    returned: -sum('RETURN_ENDED'),
    used,
    held,
    lastUsedAt: last?.createdAt ?? null,
  };
}

/** Come sono andate le domande del mese di un contratto. */
export type MonthlyAssistantGrant =
  /** Date adesso, con il canone del contratto come prezzo. */
  | 'given'
  /** Il saldo della fioreria non basta: niente domande e niente canone (il lavoro riprova). */
  | 'short'
  /**
   * Niente da fare: contratto chiuso o senza assistente, mese fuori dalle sue date (parte dopo o è
   * finito prima), o domande del mese già date.
   */
  | 'skip';

/**
 * M6-3: le domande comprese di un mese (`period`, il suo primo giorno) a un contratto con
 * l'assistente, dal saldo della fioreria e una volta sola (l'indice unico lo ricontrolla). Il lock
 * della fioreria viene prima di quello del contratto, come in «Dar créditos». Chi chiama controlla
 * che l'assistente di Gardelia sia acceso: senza, il cliente non le potrebbe usare.
 */
export async function grantMonthlyAssistantCreditsTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscriptionId: string,
  period: CalendarDate,
): Promise<MonthlyAssistantGrant> {
  const tenantId = scopeTenantId(scope);
  await lockShopAssistantCredits(tx, tenantId);
  if (!(await lockSubscription(tx, tenantId, subscriptionId))) return 'skip';
  const contract = await tx.customerSubscription.findFirst({
    where: { tenantId, id: subscriptionId, kind: 'CARE' },
    select: {
      number: true,
      status: true,
      startDate: true,
      endDate: true,
      assistantEnabled: true,
      assistantMonthlyCredits: true,
      assistantMonthlyFeeMinor: true,
    },
  });
  if (!contract || contract.status !== 'ACTIVE' || !contract.assistantEnabled) return 'skip';
  const startDate = dateToParts(contract.startDate);
  // Revisione di M6: niente domande né canone per un mese prima dell'inizio o dopo la fine.
  if (
    !startDate ||
    !careAssistantMonthDue({ startDate, endDate: dateToParts(contract.endDate) }, period)
  ) {
    return 'skip';
  }
  const month = { year: period.year, month: period.month, day: 1 };
  const already = await tx.assistantCreditAllocation.count({
    where: { tenantId, subscriptionId, kind: 'MONTHLY', period: dbDate(month) },
  });
  if (already > 0) return 'skip';
  const shop = await shopAssistantCreditsTx(tx, tenantId);
  if (shop.purchased - shop.allocated < contract.assistantMonthlyCredits) return 'short';
  await tx.assistantCreditAllocation.create({
    data: {
      tenantId,
      subscriptionId,
      kind: 'MONTHLY',
      credits: contract.assistantMonthlyCredits,
      priceMinor: contract.assistantMonthlyFeeMinor,
      period: dbDate(month),
      createdByUserId: scopeUserId(scope),
    },
    select: { id: true },
  });
  await recordScopeAudit(tx, scope, {
    action: AUDIT_ACTIONS.careAssistantMonthlyGiven,
    entityType: 'CustomerSubscription',
    entityId: subscriptionId,
    metadata: {
      number: formatSubscriptionNumber(contract.number),
      count: contract.assistantMonthlyCredits,
      period: toIsoDate(month),
      priceMinor: contract.assistantMonthlyFeeMinor,
    },
  });
  return 'given';
}

/**
 * Fine del contratto: i crediti non usati tornano alla fioreria (una riga `RETURN_ENDED`
 * negativa) e le riserve in corso si tolgono. Va chiamata nella transazione che chiude il
 * contratto, con il contratto già sotto lock. Restituisce i crediti resi (0 = niente da rendere).
 */
export async function returnAssistantCreditsTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
  userId: string | null,
): Promise<number> {
  await tx.assistantCreditHold.deleteMany({ where: { tenantId, subscriptionId } });
  const [allocated, used] = await Promise.all([
    tx.assistantCreditAllocation.aggregate({
      where: { tenantId, subscriptionId },
      _sum: { credits: true },
    }),
    tx.assistantAnswer.count({ where: { tenantId, subscriptionId, channel: 'PORTAL' } }),
  ]);
  const unused = (allocated._sum.credits ?? 0) - used;
  if (unused <= 0) return 0;
  await tx.assistantCreditAllocation.create({
    data: {
      tenantId,
      subscriptionId,
      kind: 'RETURN_ENDED',
      credits: -unused,
      createdByUserId: userId,
    },
    select: { id: true },
  });
  return unused;
}

/**
 * M6-3b: le richieste di pacchetto in attesa di un contratto si annullano (fine del contratto,
 * «Togli l'assistente»): il pacchetto non si può più dare. Va chiamata con il contratto già sotto
 * lock. Registro per richiesta, con l'autore della chiusura (la persona o il lavoro). Restituisce
 * quante.
 */
export async function cancelPendingAssistantPacksTx(
  tx: TransactionClient,
  scope: WriteScope,
  subscriptionId: string,
  numberLabel: string,
): Promise<number> {
  const tenantId = scopeTenantId(scope);
  const pending = await tx.assistantCreditRequest.findMany({
    where: { tenantId, subscriptionId, status: 'PENDING' },
    select: { id: true, credits: true },
  });
  if (pending.length === 0) return 0;
  await tx.assistantCreditRequest.updateMany({
    where: { tenantId, id: { in: pending.map((row) => row.id) }, status: 'PENDING' },
    data: { status: 'CANCELLED', decidedAt: new Date(), decidedByUserId: scopeUserId(scope) },
  });
  for (const row of pending) {
    await recordScopeAudit(tx, scope, {
      action: AUDIT_ACTIONS.careAssistantPackCancelled,
      entityType: 'AssistantCreditRequest',
      entityId: row.id,
      metadata: { number: numberLabel, count: row.credits },
    });
  }
  return pending.length;
}
