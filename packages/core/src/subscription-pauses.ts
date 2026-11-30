/**
 * M7-2: le pause degli abbonamenti di consegne lette dal database, per chi le usa nelle regole del
 * dominio (le consegne in pausa non diventano ordini, non contano nella capienza né nelle chiusure).
 * Un modulo a parte perché lo usano sia gli abbonamenti sia il calendario delle consegne.
 */
import type { TransactionClient } from '@floral/db';
import type { CalendarDate, SubscriptionPauseRecord } from '@floral/domain';
import { dateToParts, partsToDate } from './services/quote-internals';

/** Le pause di più abbonamenti che toccano il periodo da `from` a `to` (compresi). */
export async function loadPausesTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionIds: readonly string[],
  from: CalendarDate,
  to: CalendarDate,
): Promise<Map<string, SubscriptionPauseRecord[]>> {
  const byId = new Map<string, SubscriptionPauseRecord[]>();
  if (subscriptionIds.length === 0) return byId;
  const rows = await tx.customerSubscriptionPause.findMany({
    where: {
      tenantId,
      subscriptionId: { in: [...subscriptionIds] },
      startDate: { lte: partsToDate(to) },
      OR: [{ resumeDate: null }, { resumeDate: { gt: partsToDate(from) } }],
    },
    orderBy: { startDate: 'asc' },
    select: { subscriptionId: true, startDate: true, resumeDate: true },
  });
  for (const row of rows) {
    const list = byId.get(row.subscriptionId) ?? [];
    list.push({ startDate: dateToParts(row.startDate)!, resumeDate: dateToParts(row.resumeDate) });
    byId.set(row.subscriptionId, list);
  }
  return byId;
}
