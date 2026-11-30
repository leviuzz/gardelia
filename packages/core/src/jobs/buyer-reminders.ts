/**
 * Promemoria delle date speciali di chi compra (M8-1, ADR-094): una volta al giorno, con la promo
 * delle fiorerie (Vercel Cron alle 9 del Messico e, fuori da Vercel, il ciclo nel processo), un'email
 * di Gardelia a chi ha acceso «Recordármela cada año» su una data di «Mis fechas especiales»,
 * qualche giorno prima (il preavviso della data, 7 se non cambiato). Regole, come la promo
 * (ADR-047):
 *  - solo email verificate: le date candidate le dà `app_buyer_occasion_candidates` (DEFINER, a
 *    pagine), che non dice altro della persona;
 *  - il giorno è quello del Messico (il mercato della V1; chi compra non ha un fuso suo);
 *  - al massimo un'email per data e anno: la riga `BuyerOccasionReminder` si crea PRIMA dell'invio
 *    (presa in carico unica, chiave data + giorno), nel contesto della persona (RLS per utente), così
 *    due esecuzioni insieme non mandano due email;
 *  - se l'invio fallisce si riprova ai giri dopo (fino a 3 tentativi) finché la data non è passata;
 *    un invio interrotto a metà non si ripete (meglio un'email in meno che una doppia);
 *  - l'email porta il «no» con un clic (link firmato, `buyer-reminder-off.ts`).
 */
import { getDb, withUserContext } from '@floral/db';
import {
  PROMO_LIMITS,
  dueBuyerReminders,
  monthsInRange,
  promoLookaheadEnd,
  todayInTimeZone,
  type CalendarDate,
  type DuePromo,
} from '@floral/domain';
import { buyerOccasionReminderEmail } from '../buyer-reminder-email';
import { buyerReminderOffUrls, createBuyerReminderOffToken } from '../buyer-reminder-off';
import { logger } from '../logger';
import type { Mailer } from '../mailer';
import { storefrontUrl } from '../public-store';

export interface BuyerReminderDeps {
  readonly mailer: Mailer;
  /** URL pubblico dell'app (vetrina, «Mis fechas especiales», il «no»). */
  readonly appUrl: string;
  /** Segreto dell'app: firma i link del «no». */
  readonly secret: string;
  /** Solo test: "adesso" per il calcolo dei giorni. */
  readonly now?: Date;
}

export interface BuyerReminderRunResult {
  readonly sent: number;
  readonly failed: number;
}

/** V1: il Messico (`America/Mexico_City`), il giorno di tutte le date di chi compra. */
export const BUYER_REMINDER_TIME_ZONE = 'America/Mexico_City';
/** Date lette per pagina (la funzione non ne dà più di 500). */
const PAGE_SIZE = 500;
/** Una presa in carico ferma da più di un'ora è un invio interrotto (processo fermato). */
const STALE_SENDING_MS = 60 * 60 * 1000;

interface CandidateRow {
  readonly occasion_id: string;
  readonly user_id: string;
  readonly month: number;
  readonly day: number;
  readonly remind_days_before: number;
  readonly shop_slug: string | null;
  readonly shop_name: string | null;
}

interface Candidate {
  readonly id: string;
  readonly userId: string;
  readonly month: number;
  readonly day: number;
  readonly remindDaysBefore: number;
  readonly remind: true;
  readonly shop: { readonly slug: string; readonly name: string } | null;
}

function dbDate(date: CalendarDate): Date {
  return new Date(Date.UTC(date.year, date.month - 1, date.day));
}

function appBase(appUrl: string): string {
  return appUrl.replace(/\/+$/, '');
}

export async function runBuyerReminders(deps: BuyerReminderDeps): Promise<BuyerReminderRunResult> {
  const now = deps.now ?? new Date();
  const today = todayInTimeZone(BUYER_REMINDER_TIME_ZONE, now);
  const months = monthsInRange(today, promoLookaheadEnd(today));
  let after: string | null = null;
  let sent = 0;
  let failed = 0;
  for (;;) {
    const rows: CandidateRow[] = await getDb().$queryRaw<CandidateRow[]>`
      SELECT occasion_id, user_id, month, day, remind_days_before, shop_slug, shop_name
      FROM app_buyer_occasion_candidates(${months}::integer[], ${after}::uuid, ${PAGE_SIZE})`;
    const candidates: Candidate[] = rows.map((row) => ({
      id: row.occasion_id,
      userId: row.user_id,
      month: row.month,
      day: row.day,
      remindDaysBefore: row.remind_days_before,
      remind: true,
      shop: row.shop_slug && row.shop_name ? { slug: row.shop_slug, name: row.shop_name } : null,
    }));
    for (const entry of dueBuyerReminders(candidates, today)) {
      try {
        const outcome = await remindOne(entry, deps, now);
        if (outcome === 'sent') sent += 1;
        if (outcome === 'failed') failed += 1;
      } catch (error) {
        // Una data con un problema non ferma le altre.
        logger.error(
          { err: error, occasionId: entry.occasion.id },
          'promemoria di una data speciale non riuscito',
        );
      }
    }
    const last = rows.at(-1);
    if (rows.length < PAGE_SIZE || !last) break;
    after = last.occasion_id;
  }
  const result = { sent, failed };
  logger.info(result, 'promemoria delle date speciali di chi compra completati');
  return result;
}

/**
 * Prende in carico, manda e salva l'esito di un promemoria. `skipped` = già mandato, preso da
 * un'altra esecuzione, finito i tentativi, o spento intanto dalla persona.
 */
async function remindOne(
  entry: DuePromo<Candidate>,
  deps: BuyerReminderDeps,
  now: Date,
): Promise<'sent' | 'failed' | 'skipped'> {
  const { occasion } = entry;
  const db = getDb();
  const occurrenceDate = dbDate(entry.date);
  const claim = await withUserContext(db, occasion.userId, async (tx) => {
    await tx.buyerOccasionReminder.updateMany({
      where: {
        userId: occasion.userId,
        status: 'SENDING',
        updatedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) },
      },
      data: { status: 'FAILED', lastError: 'interrupted', attempts: PROMO_LIMITS.maxAttempts },
    });
    // Ricontrollo nel contesto della persona: la data c'è ancora, con il promemoria acceso, e
    // l'email è verificata (la persona può averla cambiata dopo la lettura delle candidate).
    const [saved, user] = await Promise.all([
      tx.buyerOccasion.findFirst({
        where: { id: occasion.id, userId: occasion.userId, remind: true },
        select: { type: true, label: true, personName: true },
      }),
      tx.user.findUnique({
        where: { id: occasion.userId },
        select: { name: true, email: true, emailVerified: true },
      }),
    ]);
    if (!saved || !user?.emailVerified) return null;
    const existing = await tx.buyerOccasionReminder.findUnique({
      where: { occasionId_occurrenceDate: { occasionId: occasion.id, occurrenceDate } },
      select: { id: true, status: true, attempts: true },
    });
    if (!existing) {
      const [created] = await tx.buyerOccasionReminder.createManyAndReturn({
        data: [{ userId: occasion.userId, occasionId: occasion.id, occurrenceDate }],
        // Un'altra esecuzione l'ha già presa: non la si manda una seconda volta.
        skipDuplicates: true,
        select: { id: true },
      });
      return created ? { id: created.id, saved, user } : null;
    }
    if (existing.status !== 'FAILED' || existing.attempts >= PROMO_LIMITS.maxAttempts) return null;
    const retried = await tx.buyerOccasionReminder.updateMany({
      where: {
        id: existing.id,
        userId: occasion.userId,
        status: 'FAILED',
        attempts: { lt: PROMO_LIMITS.maxAttempts },
      },
      data: { status: 'SENDING', attempts: { increment: 1 }, lastError: null },
    });
    return retried.count === 1 ? { id: existing.id, saved, user } : null;
  });
  if (!claim) return 'skipped';

  const base = appBase(deps.appUrl);
  const off = buyerReminderOffUrls(
    deps.appUrl,
    createBuyerReminderOffToken(deps.secret, {
      userId: occasion.userId,
      occasionId: occasion.id,
    }),
  );
  let delivered = false;
  try {
    await deps.mailer.send(
      buyerOccasionReminderEmail({
        to: claim.user.email,
        name: claim.user.name,
        occasion: claim.saved,
        date: entry.date,
        daysUntil: entry.daysUntil,
        shop: occasion.shop
          ? { name: occasion.shop.name, url: storefrontUrl(deps.appUrl, occasion.shop.slug) }
          : null,
        searchUrl: `${base}/`,
        datesUrl: `${base}/cuenta/fechas`,
        offUrl: off.page,
        oneClickOffUrl: off.oneClick,
      }),
    );
    delivered = true;
  } catch (error) {
    logger.warn(
      { err: error, occasionId: occasion.id },
      'email del promemoria di una data speciale non partita',
    );
  }
  // Esito salvato subito dopo l'invio: un'interruzione lascia al massimo un'email in sospeso.
  await withUserContext(db, occasion.userId, (tx) =>
    tx.buyerOccasionReminder.updateMany({
      where: { id: claim.id, userId: occasion.userId },
      data: delivered
        ? { status: 'SENT', sentAt: now, lastError: null }
        : { status: 'FAILED', lastError: 'send_failed' },
    }),
  );
  return delivered ? 'sent' : 'failed';
}
