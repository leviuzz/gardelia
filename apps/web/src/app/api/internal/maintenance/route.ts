/**
 * Lavori giornalieri della piattaforma: Vercel Cron li chiama una volta al giorno, alle 9 del
 * Messico (`vercel.json`; col piano Hobby l'ora è indicativa, dentro l'ora indicata).
 *  1. Manutenzione (fase 0): porta a EXPIRED preventivi e inviti scaduti di tutte le fiorerie
 *     e annulla gli ordini online mai accettati, scrivendolo a chi compra (`runDailyMaintenance`,
 *     core). Le pagine mostrano già lo stato effettivo: l'ora non conta.
 *  2. Promo delle date speciali (ADR-047): le email con lo sconto ai clienti (`runOccasionPromos`);
 *     per questo il cron gira di mattina e non a mezzanotte.
 *  3. Promemoria delle date speciali di chi compra (M8-1, ADR-094): l'email di Gardelia qualche
 *     giorno prima di una data di «Mis fechas especiales» (`runBuyerReminders`).
 * I lavori sono indipendenti: se uno fallisce gli altri girano lo stesso. Protetta da
 * `CRON_SECRET`; senza segreto valido risponde 404 (non rivela che esiste). Idempotente:
 * chiamarla due volte non fa danni e non rimanda email.
 */
import {
  getMailer,
  logger,
  runBuyerReminders,
  runDailyMaintenance,
  runOccasionPromos,
  type BuyerReminderRunResult,
  type MaintenanceResult,
  type OccasionPromoRunResult,
} from '@floral/core';
import { aiConfig } from '@floral/core/config';
import { DAILY_MAINTENANCE_MONITOR } from '@/lib/cron-monitors';
import { serverEnv } from '@/lib/env';
import { isAuthorizedInternalRequest } from '@/lib/internal-auth';
import { orderMailDeps } from '@/lib/order-mail';
import { withCronCheckIn } from '@/lib/sentry-server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function handle(request: Request): Promise<Response> {
  if (!isAuthorizedInternalRequest(request.headers.get('authorization'), aiConfig().CRON_SECRET)) {
    return new Response('Not found', { status: 404 });
  }
  // Con Sentry (ADR-100) la manutenzione ha il suo monitor: avvisa se non gira o se un lavoro fallisce.
  return withCronCheckIn(DAILY_MAINTENANCE_MONITOR, runDailyJobs);
}

async function runDailyJobs(): Promise<{ readonly ok: boolean; readonly result: Response }> {
  let maintenance: MaintenanceResult | null = null;
  let promos: OccasionPromoRunResult | null = null;
  let buyerReminders: BuyerReminderRunResult | null = null;
  try {
    maintenance = await runDailyMaintenance(orderMailDeps());
  } catch (error) {
    logger.error({ err: error }, 'manutenzione giornaliera non riuscita');
  }
  try {
    const env = serverEnv();
    promos = await runOccasionPromos({
      mailer: getMailer(),
      appUrl: env.APP_URL,
      secret: env.BETTER_AUTH_SECRET,
    });
  } catch (error) {
    logger.error({ err: error }, 'promo delle date speciali non riuscita');
  }
  try {
    const env = serverEnv();
    buyerReminders = await runBuyerReminders({
      mailer: getMailer(),
      appUrl: env.APP_URL,
      secret: env.BETTER_AUTH_SECRET,
    });
  } catch (error) {
    logger.error({ err: error }, 'promemoria delle date speciali non riusciti');
  }
  if (!maintenance || !promos || !buyerReminders) {
    return { ok: false, result: Response.json({ status: 'error' }, { status: 500 }) };
  }
  return { ok: true, result: Response.json({ ...maintenance, promos, buyerReminders }) };
}

export const GET = handle;
export const POST = handle;
