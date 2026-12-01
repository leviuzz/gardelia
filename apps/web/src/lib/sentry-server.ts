import 'server-only';
import type * as SentryNextjs from '@sentry/nextjs';
import { logger, setErrorReporter, type ErrorReport } from '@floral/core';
import type { CronMonitor } from './cron-monitors';
import { keepAliveUntil } from './keep-alive';
import { sentryOptions } from './sentry-options';

/**
 * Sentry sul server (ADR-100). Parte solo con `SENTRY_DSN`: da lì ogni `logger.error` (errori delle
 * richieste compresi, vedi `instrumentation.ts`) e gli avvisi della piattaforma arrivano su Sentry,
 * ripuliti dai dati personali. Senza DSN l'SDK non si carica nemmeno.
 */

type SentrySdk = typeof SentryNextjs;

let sdk: SentrySdk | null = null;

/** Campi della riga di log che diventano etichette cercabili su Sentry. */
const TAG_FIELDS = ['requestId', 'digest', 'route', 'routeType', 'alert'] as const;

export async function initServerSentry(env: {
  readonly SENTRY_DSN?: string | undefined;
  readonly SENTRY_ENVIRONMENT: string;
}): Promise<boolean> {
  if (sdk) return true;
  if (!env.SENTRY_DSN) return false;
  const Sentry = await import('@sentry/nextjs');
  if (sdk) return true;
  Sentry.init(
    sentryOptions({
      dsn: env.SENTRY_DSN,
      environment: env.SENTRY_ENVIRONMENT,
      release: process.env.VERCEL_GIT_COMMIT_SHA,
    }),
  );
  sdk = Sentry;
  setErrorReporter(reportToSentry);
  logger.info({ environment: env.SENTRY_ENVIRONMENT }, 'errori su Sentry');
  return true;
}

export function isServerSentryEnabled(): boolean {
  return sdk !== null;
}

/** Un rapporto del logger diventa un evento di Sentry: l'eccezione se c'è, se no un messaggio. */
export function reportToSentry(report: ErrorReport): void {
  const Sentry = sdk;
  if (!Sentry) return;
  Sentry.withScope((scope) => {
    scope.setLevel(report.level);
    for (const key of TAG_FIELDS) {
      const value = report.fields[key];
      if (typeof value === 'string') scope.setTag(key, value);
    }
    scope.setExtras({ ...report.fields, summary: report.message });
    if (report.fingerprint) scope.setFingerprint([...report.fingerprint]);
    if (report.error !== undefined) Sentry.captureException(report.error);
    else Sentry.captureMessage(report.message);
  });
  // Su Vercel la funzione resta viva finché l'evento non è partito.
  keepAliveUntil(Sentry.flush(2000));
}

/**
 * Il monitor di un lavoro pianificato (cron di Vercel): «iniziato», poi «finito» o «fallito», così
 * Sentry avvisa se il lavoro non gira o fallisce. Senza Sentry il lavoro gira e basta.
 */
export async function withCronCheckIn<T>(
  monitor: CronMonitor,
  run: () => Promise<{ readonly ok: boolean; readonly result: T }>,
): Promise<T> {
  const Sentry = sdk;
  if (!Sentry) return (await run()).result;
  const started = Date.now();
  const checkInId = Sentry.captureCheckIn(
    { monitorSlug: monitor.slug, status: 'in_progress' },
    {
      schedule: { type: 'crontab', value: monitor.schedule },
      checkinMargin: monitor.checkinMarginMinutes,
      maxRuntime: monitor.maxRuntimeMinutes,
      timezone: 'Etc/UTC',
    },
  );
  const finish = (status: 'ok' | 'error') =>
    Sentry.captureCheckIn({
      checkInId,
      monitorSlug: monitor.slug,
      status,
      duration: (Date.now() - started) / 1000,
    });
  try {
    const { ok, result } = await run();
    finish(ok ? 'ok' : 'error');
    return result;
  } catch (error) {
    finish('error');
    throw error;
  } finally {
    await Sentry.flush(2000);
  }
}
