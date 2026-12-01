/**
 * Avvio nel browser: Next.js esegue questo file prima della pagina. Sentry (ADR-100) si carica solo
 * con il DSN, in un pezzo a parte e dopo il caricamento della pagina, così non toglie banda alla
 * pagina sul telefono. Senza DSN nessun byte in più.
 */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

function loadSentry(sentryDsn: string): void {
  void import('./lib/sentry-client')
    .then(({ initBrowserSentry }) => initBrowserSentry(sentryDsn))
    .catch(() => undefined);
}

if (dsn && typeof window !== 'undefined') {
  if (document.readyState === 'complete') loadSentry(dsn);
  else window.addEventListener('load', () => loadSentry(dsn), { once: true });
}
