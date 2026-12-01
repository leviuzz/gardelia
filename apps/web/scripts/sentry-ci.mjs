/**
 * Sentry dai lavori di GitHub (ADR-100), senza librerie: il backup di ogni notte manda i check-in
 * del suo monitor (se non gira o fallisce, Sentry manda un'email) e il test di fumo dopo un deploy
 * manda un errore quando qualcosa non va. Le email di GitHub per i lavori falliti arrivano a chi ha
 * scritto il file del lavoro, che non è il founder: Sentry sì.
 *
 * Il DSN è la variabile del repository `SENTRY_DSN` (non è un segreto: lo vede anche il browser).
 * Senza DSN non parte niente. Un problema di Sentry non fa mai fallire il lavoro.
 *
 * Uso dal lavoro del backup, alla fine (un solo check-in, «a battito»: se manca all'ora prevista
 * più il margine, Sentry lo segna come saltato):
 *   node apps/web/scripts/sentry-ci.mjs checkin <monitor> ok|error
 * Uso dagli altri lavori, quando falliscono (un avviso tra quelli di CI_ALERTS, mai testi liberi):
 *   node apps/web/scripts/sentry-ci.mjs alert <avviso>
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** I monitor dei lavori di GitHub: il programma è in UTC, come nei file dei lavori. */
export const CI_MONITORS = {
  'nightly-backup': { schedule: '23 7 * * *', checkinMarginMinutes: 60, maxRuntimeMinutes: 30 },
};

/**
 * Gli avvisi dei lavori di GitHub, con il testo e il raggruppamento fissi: dalla riga di comando
 * arriva solo il nome. Lo stesso avviso finisce sempre nello stesso problema di Sentry: un'email la
 * prima volta, e di nuovo se torna dopo che il founder l'ha chiuso.
 */
export const CI_ALERTS = {
  'dependency-audit': {
    message:
      'Il controllo settimanale delle dipendenze ha trovato vulnerabilità alte o critiche (pnpm audit --prod)',
    fingerprint: ['dependency-audit'],
  },
};

/** Le parti del DSN (`https://<chiave>@<host>/<progetto>`), o null se non è un DSN. */
export function parseDsn(dsn) {
  if (typeof dsn !== 'string' || dsn.trim() === '') return null;
  let url;
  try {
    url = new URL(dsn.trim());
  } catch {
    return null;
  }
  const projectId = url.pathname.replace(/^\/+|\/+$/g, '');
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    !url.username ||
    !/^\d+$/.test(projectId)
  ) {
    return null;
  }
  return { origin: url.origin, projectId, publicKey: decodeURIComponent(url.username) };
}

/** L'indirizzo dei check-in di un monitor (API HTTP dei Cron Monitor di Sentry). */
export function checkInUrl(dsn, monitor) {
  const parts = parseDsn(dsn);
  if (!parts) return null;
  return `${parts.origin}/api/${parts.projectId}/cron/${encodeURIComponent(monitor)}/${encodeURIComponent(parts.publicKey)}/`;
}

/** Il corpo di un check-in: con il programma del monitor, così Sentry lo crea o lo aggiorna. */
export function checkInBody({ status, environment, monitor }) {
  const config = CI_MONITORS[monitor];
  return {
    status,
    environment,
    ...(config
      ? {
          monitor_config: {
            schedule: { type: 'crontab', value: config.schedule },
            checkin_margin: config.checkinMarginMinutes,
            max_runtime: config.maxRuntimeMinutes,
            timezone: 'Etc/UTC',
          },
        }
      : {}),
  };
}

/** Manda un check-in; true se Sentry l'ha preso. Mai un errore. */
export async function sendCheckIn({ dsn, monitor, status, environment }) {
  const url = checkInUrl(dsn, monitor);
  if (!url) return false;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(checkInBody({ status, environment, monitor })),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Una busta di Sentry con un evento (il formato «envelope», tre righe di JSON). */
export function eventEnvelope({ dsn, event, now = new Date() }) {
  const eventId = event.event_id ?? randomUUID().replace(/-/g, '');
  const header = { event_id: eventId, sent_at: now.toISOString(), dsn };
  const body = { ...event, event_id: eventId, timestamp: now.getTime() / 1000 };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(body)}\n`;
}

/** Manda un errore a Sentry (per il test di fumo); true se Sentry l'ha preso. Mai un errore. */
export async function sendEvent({
  dsn,
  environment,
  message,
  level = 'error',
  tags = {},
  fingerprint,
}) {
  const parts = parseDsn(dsn);
  if (!parts) return false;
  const envelope = eventEnvelope({
    dsn,
    event: {
      level,
      platform: 'javascript',
      logger: 'github-actions',
      environment,
      message: { formatted: message },
      tags,
      ...(fingerprint ? { fingerprint } : {}),
    },
  });
  try {
    const response = await fetch(`${parts.origin}/api/${parts.projectId}/envelope/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_client=gardelia-ci/1.0, sentry_key=${parts.publicKey}`,
      },
      body: envelope,
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function main(argv) {
  const [command, name, status] = argv;
  const dsn = process.env.SENTRY_DSN ?? '';
  const environment = process.env.SENTRY_ENVIRONMENT || 'staging';
  const checkIn = command === 'checkin' && CI_MONITORS[name] && ['ok', 'error'].includes(status);
  const alert = command === 'alert' ? CI_ALERTS[name] : undefined;
  if (!checkIn && !alert) {
    console.error(
      'Uso: sentry-ci.mjs checkin <monitor> ok|error  oppure  sentry-ci.mjs alert <avviso>',
    );
    return;
  }
  if (!parseDsn(dsn)) {
    console.info('Sentry non configurato (variabile SENTRY_DSN): niente da mandare.');
    return;
  }
  if (alert) {
    const sent = await sendEvent({
      dsn,
      environment,
      message: alert.message,
      tags: { source: name, commit: (process.env.GITHUB_SHA ?? '').slice(0, 7) },
      fingerprint: alert.fingerprint,
    });
    console.info(sent ? 'Avviso mandato a Sentry.' : 'Avviso a Sentry non riuscito.');
    return;
  }
  const sent = await sendCheckIn({ dsn, monitor: name, status, environment });
  console.info(
    sent ? `Check-in «${status}» mandato a Sentry.` : 'Check-in di Sentry non riuscito.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
