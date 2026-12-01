import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from './sentry-options';

/**
 * Sentry nel browser (ADR-100), caricato da `instrumentation-client.ts` solo quando c'è il DSN e in
 * un pezzo a parte, dopo la pagina. Solo errori: niente tracce delle prestazioni né registrazioni.
 */
let started = false;

export function initBrowserSentry(dsn: string): void {
  if (started) return;
  started = true;
  Sentry.init(
    sentryOptions({
      dsn,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || 'development',
      release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || undefined,
    }),
  );
}

/**
 * Un errore preso da una pagina d'errore. Con il `digest` l'errore è nato sul server e Sentry l'ha
 * già ricevuto da lì: non si manda due volte.
 */
export function captureClientError(error: Error & { digest?: string }): void {
  if (error.digest) return;
  Sentry.captureException(error);
}
