/**
 * Lavori giornalieri di Floral Care (ADR-075, ADR-078, ADR-082), dentro la manutenzione:
 *  - per primi i cargos del mese (ADR-082), con il loro tetto di tempo: un mese per transazione,
 *    fino a 3 mesi per un contratto rimasto indietro; quelli che restano li prende il giro dopo;
 *  - allunga le visite dei contratti attivi che coprono meno di 45 giorni, fino a 60 da oggi;
 *  - chiude i contratti il cui ultimo giorno è passato;
 *  - chiude gli accessi alla pagina del cliente dei contratti finiti da 30 giorni (ADR-084);
 *  - cancella dallo storage le foto dei contratti finiti da 30 giorni (e quelle tolte i cui file
 *    non si erano cancellati), poi le segna; dopo 7 giorni di errori lo scrive come errore;
 *  - riprova le email dei resoconti rimaste indietro (al massimo 3 tentativi in 3 giorni);
 *  - manda il riassunto dei messaggi dei clienti da leggere a proprietari e gerenti (ADR-084): al
 *    massimo uno al giorno per fioreria, anche se la manutenzione gira più volte.
 *
 * Le funzioni SQL `SECURITY DEFINER` danno solo gli ID fra le fiorerie (come gli altri lavori). Poi
 * ogni contratto si lavora nella sua transazione, nel contesto della sua fioreria e senza utente
 * (`JobScope`): mai un TenantContext finto. Un errore su un contratto non ferma gli altri.
 * Un cambio di piano non ferma i contratti già firmati: le visite continuano.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_CHARGE_LIMITS,
  CARE_EMAIL_RETRY,
  CARE_LIMITS,
  CARE_MESSAGE_LIMITS,
  CARE_PHOTO_PURGE,
  CARE_PHOTO_RETENTION_DAYS,
  CARE_PORTAL_LIMITS,
  formatSubscriptionNumber,
  isCarePhotoPurgeDue,
  isCarePhotoPurgeOverdue,
  getMarket,
  resolveLocale,
  todayInTimeZone,
  type CalendarDate,
} from '@floral/domain';
import { getPlantAssistants } from '../ai/plant-assistant';
import { careMessageDigestEmail } from '../care-email';
import { logger } from '../logger';
import { jobWriteScope, loadJobScope, recordJobAudit } from '../scope';
import { grantMonthlyAssistantCreditsTx } from '../services/assistant-credits-internals';
import { issueNextCareChargeTx } from '../services/care-charges';
import { closeEndedCareContractTx, extendCareVisitsTx } from '../services/care-generation';
import { applyCarePriceChangeTx } from '../services/care-price-changes';
import { dbDate } from '../services/care-internals';
import { shopManagerEmailsTx } from '../services/care-message-internals';
import { deleteCarePhotoFiles } from '../services/care-photos';
import { deliverCareEmail, type CareMailDeps } from '../services/care-visit-work';
import { dateToParts } from '../services/quote-internals';

export interface CareMaintenanceResult {
  /** Prezzi nuovi accettati dal cliente e applicati (M6-2a): prima dei cargos del giro. */
  readonly priceChangesApplied: number;
  /**
   * M6-3: contratti che hanno ricevuto le domande del mese dell'assistente (prima dei cargos, così
   * il canone entra nel cargo del mese) e quelli rimasti senza perché il saldo della fioreria non
   * bastava (si riprova ogni giorno).
   */
  readonly assistantMonthlyGiven: number;
  readonly assistantMonthlyShort: number;
  /** Cargos nati in questo giro (ADR-082). */
  readonly chargesIssued: number;
  /** Contratti con mesi ancora da emettere (tempo finito o più di 3 mesi indietro). */
  readonly chargesPending: number;
  /** Contratti con visite nuove. */
  readonly contractsExtended: number;
  readonly visitsScheduled: number;
  /** Visite nate senza posto nel mese ("Por reprogramar"). */
  readonly visitsToReschedule: number;
  readonly contractsEnded: number;
  /** Accessi alla pagina del cliente chiusi: contratto finito da 30 giorni (ADR-084). */
  readonly portalAccessClosed: number;
  /** Foto cancellate dallo storage (contratti finiti da 30 giorni o foto tolte). */
  readonly photosDeleted: number;
  /** Resoconti mandati dal lavoro (rimasti indietro dopo "Terminar"). */
  readonly emailsSent: number;
  /** Riassunti dei messaggi mandati alle fiorerie (ADR-084). */
  readonly messageDigestsSent: number;
}

interface Candidate {
  readonly tenant_id: string;
  readonly subscription_id: string;
}

/**
 * Il tempo di tutti i lavori di Floral Care in un giro: la route della manutenzione ha 60 secondi
 * anche per gli altri lavori (10 per gli abbonamenti di consegne, M7-1). Ogni passo prende il minimo
 * fra il suo tetto e quello che resta; ciò che non entra lo prende il giro dopo.
 */
const CARE_MAINTENANCE_BUDGET_MS = 35_000;

function stepDeadline(until: number, budgetMs: number): number {
  return Math.min(until, Date.now() + budgetMs);
}

/** `mail`: per riprovare le email dei resoconti (null nei test senza email). */
export async function runCareMaintenance(
  mail: CareMailDeps | null = null,
): Promise<CareMaintenanceResult> {
  const until = Date.now() + CARE_MAINTENANCE_BUDGET_MS;
  // Prima i prezzi accettati dal cliente (M6-2a): il giorno 1 il cargo del mese nuovo deve
  // nascere già al prezzo nuovo.
  const priceChangesApplied = await applyCarePriceChanges(until);
  // M6-3: le domande del mese dell'assistente, con il canone che il cargo del mese porta.
  const assistantMonthly = await grantCareAssistantMonthly(until);
  // Poi i cargos: il giorno 1 sono il lavoro più importante e hanno il loro tetto di tempo.
  const charges = await issueCareCharges({
    deadline: stepDeadline(until, CARE_CHARGE_LIMITS.budgetMs),
  });
  const toExtend = await getDb().$queryRaw<Candidate[]>`
    SELECT tenant_id, subscription_id
    FROM app_care_contracts_to_extend(${CARE_LIMITS.refillDays}::int, ${CARE_LIMITS.jobBatch}::int)`;
  let contractsExtended = 0;
  let visitsScheduled = 0;
  let visitsToReschedule = 0;
  for (const candidate of toExtend) {
    if (Date.now() > until) break;
    try {
      const result = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          const job = await loadJobScope(tx, candidate.tenant_id, 'care.visits.extend');
          if (!job) return null;
          return extendCareVisitsTx(tx, jobWriteScope(job), candidate.subscription_id);
        },
      );
      if (result && result.scheduled + result.toReschedule > 0) {
        contractsExtended += 1;
        visitsScheduled += result.scheduled;
        visitsToReschedule += result.toReschedule;
      }
    } catch (error) {
      logger.error(
        { err: error, subscriptionId: candidate.subscription_id },
        'visite di Floral Care non create',
      );
    }
  }

  const toClose = await getDb().$queryRaw<Candidate[]>`
    SELECT tenant_id, subscription_id
    FROM app_care_contracts_to_close(${CARE_LIMITS.jobBatch}::int)`;
  let contractsEnded = 0;
  for (const candidate of toClose) {
    if (Date.now() > until) break;
    try {
      const closed = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          const job = await loadJobScope(tx, candidate.tenant_id, 'care.contracts.close');
          if (!job) return false;
          return closeEndedCareContractTx(tx, jobWriteScope(job), candidate.subscription_id);
        },
      );
      if (closed) contractsEnded += 1;
    } catch (error) {
      logger.error(
        { err: error, subscriptionId: candidate.subscription_id },
        'contratto di Floral Care non chiuso',
      );
    }
  }
  const portalAccessClosed = await closeCarePortalAccess(until);
  const photos = await purgeCarePhotos({
    deadline: stepDeadline(until, CARE_PHOTO_PURGE.budgetMs),
  });
  const emails = await retryCareEmails(mail, {
    deadline: stepDeadline(until, CARE_EMAIL_RETRY.budgetMs),
  });
  const digests = await sendCareMessageDigests(mail, {
    deadline: stepDeadline(until, CARE_MESSAGE_LIMITS.digestBudgetMs),
  });
  return {
    priceChangesApplied,
    assistantMonthlyGiven: assistantMonthly.given,
    assistantMonthlyShort: assistantMonthly.short,
    chargesIssued: charges.issued,
    chargesPending: charges.pending,
    contractsExtended,
    visitsScheduled,
    visitsToReschedule,
    contractsEnded,
    portalAccessClosed,
    photosDeleted: photos.deleted,
    emailsSent: emails.sent,
    messageDigestsSent: digests.sent,
  };
}

interface PriceChangeCandidate extends Candidate {
  readonly change_id: string;
}

/**
 * I prezzi nuovi accettati dal cliente in Mi Floral Care (M6-2a, ADR-090): uno per transazione,
 * con il lock del contratto; l'addebito del mese della risposta resta al prezzo vecchio.
 */
async function applyCarePriceChanges(until: number): Promise<number> {
  const candidates = await getDb().$queryRaw<PriceChangeCandidate[]>`
    SELECT tenant_id, subscription_id, change_id
    FROM app_care_price_changes_to_apply(${CARE_LIMITS.jobBatch}::int)`;
  let applied = 0;
  for (const candidate of candidates) {
    if (Date.now() > until) break;
    try {
      const done = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          const job = await loadJobScope(tx, candidate.tenant_id, 'care.price.apply');
          if (!job) return false;
          return applyCarePriceChangeTx(tx, job, candidate.change_id);
        },
      );
      if (done) applied += 1;
    } catch (error) {
      logger.error(
        { err: error, subscriptionId: candidate.subscription_id },
        'prezzo nuovo di Floral Care non applicato',
      );
    }
  }
  return applied;
}

interface AssistantMonthlyCandidate {
  readonly tenant_id: string;
  readonly subscription_id: string;
  readonly period: Date;
}

/**
 * M6-3: le domande del mese ai contratti attivi con l'assistente (un contratto per transazione,
 * con lo scope del lavoro). Con l'assistente di Gardelia spento non si dà niente: il cliente non le
 * potrebbe usare e non pagherebbe il canone di un servizio fermo.
 */
async function grantCareAssistantMonthly(
  until: number,
): Promise<{ readonly given: number; readonly short: number }> {
  if (getPlantAssistants() === null) return { given: 0, short: 0 };
  const candidates = await getDb().$queryRaw<AssistantMonthlyCandidate[]>`
    SELECT tenant_id, subscription_id, period
    FROM app_care_assistant_monthly_due(${CARE_LIMITS.jobBatch}::int)`;
  let given = 0;
  let short = 0;
  for (const candidate of candidates) {
    if (Date.now() > until) break;
    try {
      const outcome = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          const job = await loadJobScope(tx, candidate.tenant_id, 'care.assistant.monthly');
          if (!job) return 'skip' as const;
          const period = dateToParts(candidate.period);
          if (!period) return 'skip' as const;
          return grantMonthlyAssistantCreditsTx(
            tx,
            jobWriteScope(job),
            candidate.subscription_id,
            period,
          );
        },
      );
      if (outcome === 'given') given += 1;
      if (outcome === 'short') short += 1;
    } catch (error) {
      logger.error(
        { err: error, subscriptionId: candidate.subscription_id },
        "domande del mese dell'assistente non date",
      );
    }
  }
  return { given, short };
}

interface AccessCandidate {
  readonly tenant_id: string;
  readonly access_id: string;
}

/**
 * La pagina del cliente (ADR-084): l'accesso a un contratto finito resta in sola lettura 30 giorni
 * (decisione del founder), poi si chiude; uno per tutti i contratti quando il cliente non ha più
 * nulla in corso. Un accesso per transazione, come i contratti.
 */
async function closeCarePortalAccess(until: number): Promise<number> {
  const candidates = await getDb().$queryRaw<AccessCandidate[]>`
    SELECT tenant_id, access_id
    FROM app_care_portal_access_to_close(${CARE_PORTAL_LIMITS.readOnlyDays}::int, ${CARE_LIMITS.jobBatch}::int)`;
  let closed = 0;
  for (const candidate of candidates) {
    if (Date.now() > until) break;
    try {
      const done = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          const job = await loadJobScope(tx, candidate.tenant_id, 'care.portal.close');
          if (!job) return false;
          const updated = await tx.carePortalAccess.updateMany({
            where: { tenantId: candidate.tenant_id, id: candidate.access_id, revokedAt: null },
            data: { revokedAt: new Date(), revokedReason: 'CONTRACT_ENDED' },
          });
          if (updated.count !== 1) return false;
          await recordJobAudit(tx, job, {
            action: AUDIT_ACTIONS.carePortalAccessRevoked,
            entityType: 'CarePortalAccess',
            entityId: candidate.access_id,
            metadata: { reason: 'CONTRACT_ENDED' },
          });
          return true;
        },
      );
      if (done) closed += 1;
    } catch (error) {
      logger.error(
        { err: error, accessId: candidate.access_id },
        'accesso alla pagina del cliente non chiuso',
      );
    }
  }
  return closed;
}

export interface CareChargeRunResult {
  readonly issued: number;
  /** Contratti con mesi ancora da emettere: li riprende il giro dopo. */
  readonly pending: number;
}

/**
 * I cargos dei contratti con un mese da emettere (calendario di ogni fioreria): un mese per
 * transazione, fino a 3 per contratto in un giro, nel contesto della fioreria e senza utente. Si
 * ferma al tetto di tempo; un errore su un contratto non ferma gli altri. Idempotente: un mese si
 * emette una volta.
 */
export async function issueCareCharges(
  options: { readonly deadline?: number } = {},
): Promise<CareChargeRunResult> {
  const deadline = options.deadline ?? Date.now() + CARE_CHARGE_LIMITS.budgetMs;
  const due = await getDb().$queryRaw<Candidate[]>`
    SELECT tenant_id, subscription_id
    FROM app_care_contracts_to_charge(${CARE_CHARGE_LIMITS.jobBatch}::int)`;
  let issued = 0;
  let pending = 0;
  for (const [index, candidate] of due.entries()) {
    if (Date.now() > deadline) {
      pending += due.length - index;
      break;
    }
    const tenantId = candidate.tenant_id;
    const subscriptionId = candidate.subscription_id;
    try {
      let more = false;
      for (let month = 0; month < CARE_CHARGE_LIMITS.catchUpMonths; month += 1) {
        const outcome = await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
          const job = await loadJobScope(tx, tenantId, 'care.charges.issue');
          if (!job) return null;
          return issueNextCareChargeTx(tx, jobWriteScope(job), subscriptionId);
        });
        more = outcome?.kind === 'issued' && outcome.more;
        if (outcome?.kind === 'issued' && outcome.chargeId) issued += 1;
        if (!more || Date.now() > deadline) break;
      }
      if (more) pending += 1;
    } catch (error) {
      pending += 1;
      logger.error({ err: error, subscriptionId }, 'cargo di Floral Care non emesso');
    }
  }
  if (pending > 0 || due.length === CARE_CHARGE_LIMITS.jobBatch) {
    logger.warn(
      { pending, batch: due.length },
      'cargos di Floral Care ancora da emettere: li riprende il giro dopo',
    );
  }
  return { issued, pending };
}

/** Il giorno da cui contano i 30 giorni: l'ultimo del contratto (o quello in cui si è chiuso). */
function contractEnd(
  contract: { readonly endDate: Date | null; readonly endedAt: Date | null },
  timezone: string,
): CalendarDate | null {
  const end = dateToParts(contract.endDate);
  if (end) return end;
  return contract.endedAt ? todayInTimeZone(timezone, contract.endedAt) : null;
}

export interface CarePhotoPurgeResult {
  readonly deleted: number;
  /** Contratti in cui lo storage non ha risposto: si riprova domani. */
  readonly failed: number;
}

/**
 * Cancella le foto dovute, contratto per contratto: prima i file su R2 (fuori dalle transazioni),
 * poi la riga segnata con `deletedAt` solo per quelli cancellati davvero. Si ferma al primo errore
 * di un contratto (riprova domani) e al tetto di tempo del giro. Un contratto che non è più finito
 * (o non lo è da 30 giorni) si salta: lo ricontrolla qui, nel contesto della fioreria.
 */
export async function purgeCarePhotos(
  options: { readonly deadline?: number } = {},
): Promise<CarePhotoPurgeResult> {
  const deadline = options.deadline ?? Date.now() + CARE_PHOTO_PURGE.budgetMs;
  const due = await getDb().$queryRaw<Candidate[]>`
    SELECT tenant_id, subscription_id
    FROM app_care_photos_to_purge(${CARE_PHOTO_RETENTION_DAYS}::int, ${CARE_PHOTO_PURGE.contractsPerRun}::int)`;
  let deleted = 0;
  let failed = 0;
  for (const candidate of due) {
    if (Date.now() > deadline) break;
    const tenantId = candidate.tenant_id;
    const subscriptionId = candidate.subscription_id;
    try {
      const work = await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
        const job = await loadJobScope(tx, tenantId, 'care.photos.purge');
        if (!job) return null;
        const contract = await tx.customerSubscription.findFirst({
          where: { tenantId, id: subscriptionId },
          select: { number: true, status: true, endDate: true, endedAt: true },
        });
        if (!contract) return null;
        const today = todayInTimeZone(job.timezone);
        const end = contract.status === 'ENDED' ? contractEnd(contract, job.timezone) : null;
        const contractDue = end !== null && isCarePhotoPurgeDue(end, today);
        const photos = await tx.carePhoto.findMany({
          where: {
            tenantId,
            subscriptionId,
            deletedAt: null,
            ...(contractDue ? {} : { removedAt: { not: null } }),
          },
          orderBy: { createdAt: 'asc' },
          take: CARE_PHOTO_PURGE.photosPerContract,
          select: { id: true, storageKey: true, thumbKey: true },
        });
        // Le foto dei casi dell'Asistente de plantas (ADR-085): solo a fine contratto + 30 giorni.
        const assistantPhotos = contractDue
          ? await tx.assistantCase.findMany({
              where: { tenantId, subscriptionId, photoDeletedAt: null },
              orderBy: { createdAt: 'asc' },
              take: CARE_PHOTO_PURGE.photosPerContract,
              select: { id: true, storageKey: true, thumbKey: true },
            })
          : [];
        return {
          number: contract.number,
          photos,
          assistantPhotos,
          overdue: end !== null && contractDue && isCarePhotoPurgeOverdue(end, today),
        };
      });
      if (!work || work.photos.length + work.assistantPhotos.length === 0) continue;
      const done: string[] = [];
      const doneCases: string[] = [];
      let stopped = false;
      for (const photo of work.photos) {
        if (Date.now() > deadline) break;
        if (!(await deleteCarePhotoFiles(photo))) {
          failed += 1;
          stopped = true;
          break;
        }
        done.push(photo.id);
      }
      for (const photo of stopped ? [] : work.assistantPhotos) {
        if (Date.now() > deadline) break;
        if (!(await deleteCarePhotoFiles(photo))) {
          failed += 1;
          break;
        }
        doneCases.push(photo.id);
      }
      const total = work.photos.length + work.assistantPhotos.length;
      if (done.length + doneCases.length < total && work.overdue) {
        logger.error(
          { subscriptionId, pending: total - done.length - doneCases.length },
          'foto di Floral Care ancora da cancellare 7 giorni dopo la data',
        );
      }
      if (done.length + doneCases.length === 0) continue;
      await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
        const job = await loadJobScope(tx, tenantId, 'care.photos.purge');
        if (!job) return;
        const now = new Date();
        const marked = await tx.carePhoto.updateMany({
          where: { tenantId, id: { in: done }, deletedAt: null },
          data: { deletedAt: now },
        });
        const markedCases = await tx.assistantCase.updateMany({
          where: { tenantId, id: { in: doneCases }, photoDeletedAt: null },
          data: { photoDeletedAt: now },
        });
        const count = marked.count + markedCases.count;
        if (count === 0) return;
        await recordJobAudit(tx, job, {
          action: AUDIT_ACTIONS.carePhotosDeleted,
          entityType: 'CustomerSubscription',
          entityId: subscriptionId,
          metadata: { number: formatSubscriptionNumber(work.number), deleted: count },
        });
      });
      deleted += done.length + doneCases.length;
    } catch (error) {
      failed += 1;
      logger.error({ err: error, subscriptionId }, 'foto di Floral Care non cancellate');
    }
  }
  return { deleted, failed };
}

interface DueEmail {
  readonly tenant_id: string;
  readonly email_id: string;
}

/**
 * Le email dei resoconti rimaste indietro: una PENDING mai presa o una FAILED si rimandano; una
 * SENDING ferma da un'ora si chiude come FAILED senza rimandarla (forse è partita) e senza altri
 * tentativi. Il controllo "LIVE e attiva" lo rifà `deliverCareEmail`.
 */
export async function retryCareEmails(
  mail: CareMailDeps | null,
  options: { readonly deadline?: number } = {},
): Promise<{ readonly sent: number; readonly failed: number }> {
  if (!mail) return { sent: 0, failed: 0 };
  const deadline = options.deadline ?? Date.now() + CARE_EMAIL_RETRY.budgetMs;
  const due = await getDb().$queryRaw<DueEmail[]>`
    SELECT tenant_id, email_id FROM app_care_emails_due(${CARE_EMAIL_RETRY.perRun}::int)`;
  let sent = 0;
  let failed = 0;
  for (const { tenant_id: tenantId, email_id: emailId } of due) {
    if (Date.now() > deadline) break;
    try {
      const status = await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
        const job = await loadJobScope(tx, tenantId, 'care.emails.retry');
        if (!job) return null;
        const email = await tx.careEmail.findFirst({
          where: { tenantId, id: emailId },
          select: { status: true },
        });
        if (email?.status !== 'SENDING') return email?.status ?? null;
        const staleBefore = new Date(Date.now() - CARE_EMAIL_RETRY.sendingStaleMinutes * 60_000);
        await tx.careEmail.updateMany({
          where: { tenantId, id: emailId, status: 'SENDING', updatedAt: { lt: staleBefore } },
          data: {
            status: 'FAILED',
            lastError: 'interrupted',
            attempts: CARE_EMAIL_RETRY.maxAttempts,
          },
        });
        return 'SENDING' as const;
      });
      if (status !== 'PENDING' && status !== 'FAILED') continue;
      const outcome = await deliverCareEmail({ tenantId, userId: null }, emailId, mail);
      if (outcome === 'sent') sent += 1;
      else if (outcome === 'failed') failed += 1;
    } catch (error) {
      failed += 1;
      logger.error({ err: error, emailId }, 'resoconto di Floral Care non riprovato');
    }
  }
  return { sent, failed };
}

interface DigestCandidate {
  readonly tenant_id: string;
}

/**
 * Il riassunto giornaliero dei messaggi (ADR-084) a proprietari e gerenti delle fiorerie LIVE con
 * messaggi del cliente da leggere arrivati dopo l'ultimo riassunto. Solo conteggi e il link a
 * «Mensajes», mai i testi. La riga del giorno nasce già SENDING: due giri insieme non mandano due
 * riassunti; uno fallito si riprova (al massimo 3 tentativi), uno fermo da un'ora si chiude.
 */
export async function sendCareMessageDigests(
  mail: CareMailDeps | null,
  options: { readonly deadline?: number } = {},
): Promise<{ readonly sent: number; readonly failed: number }> {
  if (!mail) return { sent: 0, failed: 0 };
  const deadline = options.deadline ?? Date.now() + CARE_MESSAGE_LIMITS.digestBudgetMs;
  const due = await getDb().$queryRaw<DigestCandidate[]>`
    SELECT tenant_id FROM app_care_message_digests_due(${CARE_MESSAGE_LIMITS.digestPerRun}::int)`;
  let sent = 0;
  let failed = 0;
  for (const { tenant_id: tenantId } of due) {
    if (Date.now() > deadline) break;
    try {
      const claim = await withTenantContext(getDb(), { tenantId, userId: null }, async (tx) => {
        const job = await loadJobScope(tx, tenantId, 'care.messages.digest');
        if (!job || job.mode !== 'LIVE') return null;
        const day = dbDate(todayInTimeZone(job.timezone));
        const staleBefore = new Date(Date.now() - CARE_MESSAGE_LIMITS.digestStaleMinutes * 60_000);
        await tx.careMessageDigest.updateMany({
          where: { tenantId, day, status: 'SENDING', updatedAt: { lt: staleBefore } },
          data: {
            status: 'FAILED',
            lastError: 'interrupted',
            attempts: CARE_MESSAGE_LIMITS.digestAttempts,
          },
        });
        const counts = await tx.$queryRaw<{ unread: number; threads: number }[]>`
          SELECT count(*)::int AS unread, count(DISTINCT m."subscriptionId")::int AS threads
          FROM "CareMessage" m
          WHERE m."tenantId" = ${tenantId}::uuid
            AND m."authorKind" = 'CUSTOMER'
            AND m."readByShopAt" IS NULL`;
        const unread = counts[0]?.unread ?? 0;
        const threads = counts[0]?.threads ?? 0;
        if (unread === 0) return null;
        const created = await tx.careMessageDigest.createManyAndReturn({
          data: [{ tenantId, day, unreadCount: unread, threadCount: threads }],
          skipDuplicates: true,
          select: { id: true },
        });
        let digestId = created[0]?.id ?? null;
        if (!digestId) {
          const retried = await tx.careMessageDigest.updateManyAndReturn({
            where: {
              tenantId,
              day,
              status: 'FAILED',
              attempts: { lt: CARE_MESSAGE_LIMITS.digestAttempts },
            },
            data: {
              status: 'SENDING',
              attempts: { increment: 1 },
              unreadCount: unread,
              threadCount: threads,
              lastError: null,
            },
            select: { id: true },
          });
          digestId = retried[0]?.id ?? null;
        }
        if (!digestId) return null;
        const tenant = await tx.tenant.findFirst({
          where: { id: tenantId },
          select: { slug: true, displayName: true, marketCountry: true },
        });
        if (!tenant) return null;
        const emails = await shopManagerEmailsTx(tx, tenantId);
        return { digestId, unread, threads, tenant, emails };
      });
      if (!claim) continue;
      const locale = resolveLocale(getMarket(claim.tenant.marketCountry).defaultLocale);
      const url = mail.links?.careMessages?.(claim.tenant.slug) ?? mail.appUrl;
      let delivered = 0;
      for (const to of claim.emails) {
        try {
          await mail.mailer.send(
            careMessageDigestEmail({
              locale,
              to,
              shopName: claim.tenant.displayName,
              unread: claim.unread,
              threads: claim.threads,
              url,
            }),
          );
          delivered += 1;
        } catch (error) {
          logger.error({ err: error, tenantId }, 'riassunto dei messaggi non inviato');
        }
      }
      const ok = delivered > 0;
      await withTenantContext(getDb(), { tenantId, userId: null }, (tx) =>
        tx.careMessageDigest.updateMany({
          where: { tenantId, id: claim.digestId, status: 'SENDING' },
          data: ok
            ? { status: 'SENT', sentAt: new Date(), lastError: null }
            : {
                status: 'FAILED',
                lastError: claim.emails.length === 0 ? 'no_email' : 'send_failed',
              },
        }),
      );
      if (ok) sent += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      logger.error({ err: error, tenantId }, 'riassunto dei messaggi di Floral Care non mandato');
    }
  }
  return { sent, failed };
}
