/**
 * «Fiori ogni settimana» (marketplace M7-1, ADR-095): il lavoro di ogni giorno degli abbonamenti di
 * consegne (`CustomerSubscription` di tipo `DELIVERY`).
 *
 *  - **Gli ordini della settimana:** per ogni consegna da oggi a 2 giorni senza ordine né salto,
 *    l'ordine già confermato con la merce messa da parte, o il salto `CLOSED` per un giorno chiuso
 *    (con l'avviso a chi compra). È `createSubscriptionOrdersTx`, lo stesso pezzo della fioreria.
 *  - **La fine:** un abbonamento la cui ultima consegna è passata finisce (`TERM`), con l'email
 *    «Tu suscripción terminó» a chi ha il conto; un cambio in attesa si ritira (M7-2).
 *
 * La funzione SQL `app_delivery_subscriptions_due` dà solo gli ID, fra le fiorerie attive (come gli
 * altri lavori). Ogni abbonamento si lavora nella sua transazione, nel contesto della sua fioreria e
 * senza utente (`JobScope`), sotto il lock; un errore su uno non ferma gli altri. Le email partono
 * dopo il commit. Un abbonamento che il giro non riesce a sistemare (un indirizzo tolto dalla
 * rubrica) torna nella lista ogni volta: si lavora una volta sola per giro.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  compareDates,
  formatSubscriptionNumber,
  todayInTimeZone,
} from '@floral/domain';
import {
  createSubscriptionOrdersTx,
  endedSubscriptionMailTx,
  lockDeliverySubscriptionTx,
  withdrawPendingSubscriptionChangeTx,
} from '../delivery-subscription-internals';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';
import { jobWriteScope, loadJobScope, recordJobAudit } from '../scope';
import { dateToParts } from '../services/quote-internals';

export interface DeliverySubscriptionsJobResult {
  /** Ordini nati in questo giro. */
  readonly ordersCreated: number;
  /** Consegne saltate perché la fioreria è chiusa quel giorno. */
  readonly deliveriesClosed: number;
  /** Abbonamenti finiti per la loro durata. */
  readonly subscriptionsFinished: number;
}

/** Gli abbonamenti chiesti alla funzione SQL per volta (il suo massimo). */
const DUE_BATCH = 500;

/**
 * Il tempo del lavoro in un giro: la route della manutenzione ha 60 secondi per tutti i lavori.
 * Ciò che non entra lo prende il giro dopo (l'ordine nasce 2 giorni prima: c'è margine).
 */
export const DELIVERY_SUBSCRIPTIONS_BUDGET_MS = 10_000;

interface Candidate {
  readonly tenant_id: string;
  readonly subscription_id: string;
}

interface Outcome {
  readonly orders: number;
  readonly closed: number;
  readonly finished: boolean;
  readonly mails: readonly EmailMessage[];
}

const NOTHING: Outcome = { orders: 0, closed: 0, finished: false, mails: [] };

/**
 * Gli ordini della settimana e le fini degli abbonamenti di consegne, in tutte le fiorerie attive.
 * `mail` null (test senza email): si lavora lo stesso, senza avvisi.
 */
export async function runDeliverySubscriptions(
  mail: OrderMailDeps | null = null,
  options: { readonly deadline?: number } = {},
): Promise<DeliverySubscriptionsJobResult> {
  const deadline = options.deadline ?? Date.now() + DELIVERY_SUBSCRIPTIONS_BUDGET_MS;
  const seen = new Set<string>();
  let ordersCreated = 0;
  let deliveriesClosed = 0;
  let subscriptionsFinished = 0;
  for (;;) {
    if (Date.now() > deadline) break;
    const batch = await getDb().$queryRaw<Candidate[]>`
      SELECT tenant_id, subscription_id
      FROM app_delivery_subscriptions_due(${DUE_BATCH}::int)`;
    // La funzione rimette in lista anche quelli già lavorati che restano da fare: si saltano, e
    // quando non resta altro il giro finisce (mai un giro senza fine).
    const fresh = batch.filter((candidate) => !seen.has(candidate.subscription_id));
    for (const candidate of fresh) {
      if (Date.now() > deadline) break;
      seen.add(candidate.subscription_id);
      try {
        const outcome = await withTenantContext(
          getDb(),
          { tenantId: candidate.tenant_id, userId: null },
          (tx) => processSubscription(tx, candidate, mail),
        );
        ordersCreated += outcome.orders;
        deliveriesClosed += outcome.closed;
        if (outcome.finished) subscriptionsFinished += 1;
        if (mail && outcome.mails.length > 0) await sendOrderMails(mail.mailer, outcome.mails);
      } catch (error) {
        logger.error(
          { err: error, subscriptionId: candidate.subscription_id },
          'abbonamento di consegne non lavorato',
        );
      }
    }
    // Meno righe del massimo: la lista era tutta qui.
    if (fresh.length === 0 || batch.length < DUE_BATCH) break;
  }
  return { ordersCreated, deliveriesClosed, subscriptionsFinished };
}

/** Un abbonamento, nella sua transazione: la fine (se è passata l'ultima consegna) o gli ordini. */
async function processSubscription(
  tx: TransactionClient,
  candidate: Candidate,
  mail: OrderMailDeps | null,
): Promise<Outcome> {
  const job = await loadJobScope(tx, candidate.tenant_id, 'subscriptions.orders');
  if (!job) return NOTHING;
  // Ricontrollato sotto il lock: nel frattempo la fioreria o chi compra può averlo terminato.
  const row = await lockDeliverySubscriptionTx(tx, job.tenantId, candidate.subscription_id);
  if (!row || row.status !== 'ACTIVE') return NOTHING;
  const today = todayInTimeZone(job.timezone);
  if (row.endDate && compareDates(dateToParts(row.endDate)!, today) < 0) {
    await tx.customerSubscription.update({
      where: { id: row.id, tenantId: job.tenantId },
      data: { status: 'ENDED', endedAt: new Date(), endReason: 'TERM' },
    });
    // M7-2: un cambio che aspettava la risposta non vale più.
    const changeWithdrawn = await withdrawPendingSubscriptionChangeTx(tx, job.tenantId, row.id);
    await recordJobAudit(tx, job, {
      action: AUDIT_ACTIONS.deliverySubscriptionFinished,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        number: formatSubscriptionNumber(row.number),
        reason: 'TERM',
        ...(changeWithdrawn ? { changeWithdrawn } : {}),
      },
    });
    const ended = mail
      ? await endedSubscriptionMailTx(tx, job.tenantId, row, 'TERM', null, mail)
      : null;
    return { orders: 0, closed: 0, finished: true, mails: ended ? [ended] : [] };
  }
  const created = await createSubscriptionOrdersTx(tx, jobWriteScope(job), row, today, mail);
  return {
    orders: created.orders.length,
    closed: created.closedDates.length,
    finished: false,
    mails: created.mails,
  };
}
