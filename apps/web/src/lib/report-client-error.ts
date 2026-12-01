import { isStaleVersionError } from './stale-version';

/**
 * Dalle pagine d'errore: manda a Sentry un errore nato nel browser (ADR-100). Sentry si carica solo
 * qui e solo con il DSN; senza DSN non succede niente. Non partono gli errori con il `digest` (nati
 * sul server, che li ha già mandati) né quelli di una pagina aperta prima di un rilascio (normali:
 * basta ricaricare).
 */
export function reportClientError(error: Error & { digest?: string }): void {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn || error.digest || isStaleVersionError(error)) return;
  void import('./sentry-client')
    .then((sentry) => {
      sentry.initBrowserSentry(dsn);
      sentry.captureClientError(error);
    })
    .catch(() => undefined);
}
