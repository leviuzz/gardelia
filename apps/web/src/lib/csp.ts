/**
 * Content-Security-Policy con nonce per richiesta, impostata da `proxy.ts`: script inline solo con
 * il nonce. Con Sentry acceso (ADR-100) il browser manda gli errori all'host del DSN: solo quello si
 * aggiunge a `connect-src`, e solo quando il DSN c'è.
 */
export interface CspOptions {
  readonly nonce: string;
  /** In sviluppo React vuole `eval` per i messaggi di errore. */
  readonly isDev: boolean;
  /** Solo con HTTPS reale: su http://localhost il browser proverebbe a passare a https. */
  readonly isHttps: boolean;
  readonly sentryDsn?: string | undefined;
}

/** L'origine (schema, host, porta) a cui il browser manda gli eventi di Sentry, o niente. */
export function sentryIngestOrigin(dsn: string | undefined): string | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function buildCsp(options: CspOptions): string {
  const sentry = sentryIngestOrigin(options.sentryDsn);
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${options.nonce}' 'strict-dynamic'${options.isDev ? " 'unsafe-eval'" : ''}`,
    // Gli attributi style inline (Radix, toast) richiedono 'unsafe-inline' per gli stili.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self'${sentry ? ` ${sentry}` : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(options.isHttps ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}
