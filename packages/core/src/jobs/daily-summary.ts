/**
 * Il riassunto del giorno per la squadra (ADR-096): ogni mattina, dentro la manutenzione (Vercel Cron
 * alle 9 del Messico), un'email per persona e per fioreria con gli ordini e le visite di oggi, i
 * numeri di domani e le date speciali dei clienti dei prossimi 7 giorni. Regole, come il riassunto
 * dei messaggi di Floral Care (ADR-084):
 *  - solo le fiorerie attive e LIVE (mai le demo, ADR-016): le dà `app_daily_summaries_due`
 *    (DEFINER, solo gli ID), poi tutto si rilegge nel contesto della fioreria senza utente
 *    (`JobScope`), mai con un contesto di sistema;
 *  - lo riceve chi ha l'appartenenza attiva, la persona attiva con l'email verificata e il riassunto
 *    acceso (la sua scelta in «Le mie notifiche» o il default del ruolo);
 *  - ognuno vede solo le parti che il suo ruolo può leggere (`buildDailySummary` del dominio), e
 *    niente email se per lui il giorno è vuoto (la riga resta SKIPPED: la fioreria esce dal giro);
 *  - al massimo un'email per persona, fioreria e giorno: la riga `DailySummaryEmail` nasce già
 *    SENDING PRIMA dell'invio (unica per persona e giorno), così due giri insieme non mandano due
 *    email; una fallita si riprova subito nello stesso giro e ai giri dopo dello stesso giorno (al
 *    massimo 3 tentativi), una ferma da un'ora si chiude senza rimandarla (forse è partita: meglio
 *    un'email in meno che una doppia);
 *  - l'email parte DOPO il commit, con lo «spegni» con un clic (`daily-summary-off.ts`).
 * Il tempo: un tetto suo (8 s) dentro i 60 della rotta; le fiorerie che non entrano le prende il
 * giro dopo (con la Cron una volta al giorno, saltano quel giorno: rischio scritto in ADR-096). La
 * funzione le dà in un ordine che cambia ogni giorno, così non restano indietro sempre le stesse.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  DAILY_SUMMARY_LIMITS,
  buildDailySummary,
  getMarket,
  resolveLocale,
  todayInTimeZone,
} from '@floral/domain';
import { dailySummaryEmail } from '../daily-summary-email';
import { dailySummaryRecipientsTx, loadDailySummaryTx } from '../daily-summary-internals';
import { createDailySummaryOffToken, dailySummaryOffUrls } from '../daily-summary-off';
import { logger } from '../logger';
import type { EmailMessage } from '../mailer';
import type { OrderMailDeps } from '../order-mail';
import { loadJobScope } from '../scope';
import { tenantEntitlementsTx } from '../services/billing';
import { dbDate } from '../services/care-internals';

export interface DailySummaryRunResult {
  /** Riassunti partiti (uno per persona e fioreria). */
  readonly sent: number;
  /** Riassunti non partiti (si riprovano ai giri dopo, fino a 3 volte) o fiorerie in errore. */
  readonly failed: number;
}

interface DueTenant {
  readonly tenant_id: string;
}

interface ClaimedSummary {
  readonly rowId: string;
  readonly membershipId: string;
  readonly message: EmailMessage;
}

/**
 * Prende in carico i riassunti di oggi di una fioreria e prepara le email (dentro la transazione):
 * chiude le righe ferme, sceglie chi deve ancora riceverlo, legge la giornata una volta e crea o
 * riprende la riga di ognuno.
 */
async function claimTenantSummaries(
  tenantId: string,
  mail: OrderMailDeps,
): Promise<readonly ClaimedSummary[]> {
  return withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
    const job = await loadJobScope(tx, tenantId, 'daily_summary.send');
    if (!job || job.mode !== 'LIVE') return [];
    const today = todayInTimeZone(job.timezone);
    const day = dbDate(today);
    const staleBefore = new Date(Date.now() - DAILY_SUMMARY_LIMITS.staleMinutes * 60_000);
    await tx.dailySummaryEmail.updateMany({
      where: { tenantId, day, status: 'SENDING', updatedAt: { lt: staleBefore } },
      data: {
        status: 'FAILED',
        lastError: 'interrupted',
        attempts: DAILY_SUMMARY_LIMITS.attempts,
      },
    });
    const recipients = await dailySummaryRecipientsTx(tx, tenantId);
    if (recipients.length === 0) return [];
    const rows = await tx.dailySummaryEmail.findMany({
      where: { tenantId, day },
      select: { membershipId: true, status: true, attempts: true },
    });
    const done = new Set(
      rows
        .filter((row) => row.status !== 'FAILED' || row.attempts >= DAILY_SUMMARY_LIMITS.attempts)
        .map((row) => row.membershipId),
    );
    const pending = recipients.filter((recipient) => !done.has(recipient.membershipId));
    if (pending.length === 0) return [];

    const [data, entitlements, tenant] = await Promise.all([
      loadDailySummaryTx(tx, job, today),
      tenantEntitlementsTx(tx, tenantId),
      tx.tenant.findFirstOrThrow({
        where: { id: tenantId },
        select: { slug: true, displayName: true, marketCountry: true },
      }),
    ]);
    const locale = resolveLocale(getMarket(tenant.marketCountry).defaultLocale);
    const links = {
      day: mail.links.ordersDay?.(tenant.slug) ?? mail.appUrl,
      agenda: mail.links.careAgenda?.(tenant.slug) ?? mail.appUrl,
      notifications: mail.links.notifications?.(tenant.slug) ?? mail.appUrl,
    };

    const claimed: ClaimedSummary[] = [];
    for (const recipient of pending) {
      const summary = buildDailySummary(data, {
        role: recipient.role,
        membershipId: recipient.membershipId,
        floralCare: entitlements.floralCare,
      });
      if (!summary) {
        // Per questa persona oggi non c'è niente da dire: niente email, e la riga SKIPPED fa uscire
        // la fioreria dal giro fino a domani (anche un tentativo fallito prima, ormai inutile).
        await tx.dailySummaryEmail.createMany({
          data: [{ tenantId, membershipId: recipient.membershipId, day, status: 'SKIPPED' }],
          skipDuplicates: true,
        });
        await tx.dailySummaryEmail.updateMany({
          where: { tenantId, membershipId: recipient.membershipId, day, status: 'FAILED' },
          data: { status: 'SKIPPED', lastError: null },
        });
        continue;
      }
      const created = await tx.dailySummaryEmail.createManyAndReturn({
        data: [{ tenantId, membershipId: recipient.membershipId, day }],
        skipDuplicates: true,
        select: { id: true },
      });
      let rowId = created[0]?.id ?? null;
      if (!rowId) {
        const retried = await tx.dailySummaryEmail.updateManyAndReturn({
          where: {
            tenantId,
            membershipId: recipient.membershipId,
            day,
            status: 'FAILED',
            attempts: { lt: DAILY_SUMMARY_LIMITS.attempts },
          },
          data: { status: 'SENDING', attempts: { increment: 1 }, lastError: null },
          select: { id: true },
        });
        rowId = retried[0]?.id ?? null;
      }
      if (!rowId) continue;
      const off = dailySummaryOffUrls(
        mail.appUrl,
        createDailySummaryOffToken(mail.secret, {
          tenantId,
          membershipId: recipient.membershipId,
        }),
      );
      claimed.push({
        rowId,
        membershipId: recipient.membershipId,
        message: dailySummaryEmail({
          locale,
          to: recipient.email,
          name: recipient.name,
          shopName: tenant.displayName,
          today,
          summary,
          links: { ...links, offPage: off.page, offOneClick: off.oneClick },
        }),
      });
    }
    return claimed;
  });
}

/**
 * I riassunti di oggi di una fioreria, e subito un secondo giro per chi non l'ha ricevuto (un
 * errore passeggero del server di posta): su Vercel il lavoro gira una volta al giorno e il giro
 * dopo è già un giorno nuovo, quindi un riassunto fallito si riprova qui (ADR-096). Il secondo giro
 * prende solo le righe fallite (il tentativo 2 di 3); quelle partite non si toccano. Dove la
 * manutenzione gira più spesso (fuori da Vercel, ogni 6 ore) resta il terzo tentativo.
 */
export async function sendTenantDailySummaries(
  tenantId: string,
  mail: OrderMailDeps,
): Promise<DailySummaryRunResult> {
  const first = await sendTenantDailySummariesOnce(tenantId, mail);
  if (first.failed === 0) return first;
  const second = await sendTenantDailySummariesOnce(tenantId, mail);
  return {
    sent: first.sent + second.sent,
    failed: Math.max(first.failed - second.sent, 0),
  };
}

/**
 * Un giro su una fioreria: presa in carico, invio dopo il commit, esito salvato. Un errore non
 * esce: finisce nel log e nel conto dei falliti.
 */
async function sendTenantDailySummariesOnce(
  tenantId: string,
  mail: OrderMailDeps,
): Promise<DailySummaryRunResult> {
  let claimed: readonly ClaimedSummary[];
  try {
    claimed = await claimTenantSummaries(tenantId, mail);
  } catch (error) {
    logger.error({ err: error, tenantId }, 'riassunti del giorno non preparati');
    return { sent: 0, failed: 1 };
  }
  const outcomes: { readonly rowId: string; readonly ok: boolean }[] = [];
  for (const item of claimed) {
    try {
      await mail.mailer.send(item.message);
      outcomes.push({ rowId: item.rowId, ok: true });
    } catch (error) {
      logger.error(
        { err: error, tenantId, membershipId: item.membershipId },
        'riassunto del giorno non inviato',
      );
      outcomes.push({ rowId: item.rowId, ok: false });
    }
  }
  if (outcomes.length === 0) return { sent: 0, failed: 0 };
  try {
    await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
      for (const outcome of outcomes) {
        await tx.dailySummaryEmail.updateMany({
          where: { tenantId, id: outcome.rowId, status: 'SENDING' },
          data: outcome.ok
            ? { status: 'SENT', sentAt: new Date(), lastError: null }
            : { status: 'FAILED', lastError: 'send_failed' },
        });
      }
    });
  } catch (error) {
    // Le righe restano «in invio»: fra un'ora il giro dopo le chiude senza rimandarle.
    logger.error({ err: error, tenantId }, 'esito dei riassunti del giorno non salvato');
  }
  const sent = outcomes.filter((outcome) => outcome.ok).length;
  return { sent, failed: outcomes.length - sent };
}

/** Manda i riassunti di oggi alle fiorerie che ne hanno da mandare (null nei test senza email). */
export async function sendDailySummaries(
  mail: OrderMailDeps | null,
  options: { readonly deadline?: number } = {},
): Promise<DailySummaryRunResult> {
  if (!mail) return { sent: 0, failed: 0 };
  const deadline = options.deadline ?? Date.now() + DAILY_SUMMARY_LIMITS.budgetMs;
  const due = await getDb().$queryRaw<DueTenant[]>`
    SELECT tenant_id FROM app_daily_summaries_due(${DAILY_SUMMARY_LIMITS.tenantsPerRun}::int)`;
  let sent = 0;
  let failed = 0;
  for (const { tenant_id: tenantId } of due) {
    if (Date.now() > deadline) break;
    const result = await sendTenantDailySummaries(tenantId, mail);
    sent += result.sent;
    failed += result.failed;
  }
  return { sent, failed };
}
