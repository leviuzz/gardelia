/**
 * Test di fumo dopo ogni deploy (ADR-100): GitHub lo lancia quando Vercel ha pubblicato staging
 * (`.github/workflows/smoke.yml`) e controlla che il sito risponda come deve, senza toccare dati:
 *
 * - `/api/health` risponde `ok` (il database c'è): fino a 6 tentativi, il primo può svegliare Neon;
 * - la home risponde 200 con le intestazioni di sicurezza (CSP con il nonce, niente iframe di altri
 *   siti, nosniff, referrer, permessi, HSTS su https) e senza `x-powered-by`;
 * - finché `SMOKE_EXPECT_INDEXING` non è `on` (solo in produzione), home e robots.txt tengono il
 *   sito fuori da Google;
 * - la pagina d'accesso risponde 200; una pagina che non esiste 404 (non 500); la rotta della
 *   manutenzione senza il segreto 404.
 *
 * Uso: SMOKE_URL=https://staging.example node apps/web/scripts/smoke-test.mjs
 * Con la variabile SENTRY_DSN un controllo fallito arriva anche su Sentry (un'email al founder).
 */
import { pathToFileURL } from 'node:url';
import { sendEvent } from './sentry-ci.mjs';

const USER_AGENT = 'gardelia-smoke-test/1.0';

/** Le intestazioni di sicurezza che ogni pagina deve avere (next.config.ts e proxy.ts). */
export function securityHeaderProblems(headers, { https }) {
  const get = (name) => headers.get(name) ?? '';
  const problems = [];
  const csp = get('content-security-policy');
  if (!/script-src[^;]*'nonce-[^']+'/.test(csp)) problems.push('CSP senza il nonce negli script');
  if (!csp.includes("frame-ancestors 'none'")) problems.push("CSP senza frame-ancestors 'none'");
  if (get('x-content-type-options').toLowerCase() !== 'nosniff') {
    problems.push('X-Content-Type-Options non è nosniff');
  }
  if (get('x-frame-options').toUpperCase() !== 'DENY') problems.push('X-Frame-Options non è DENY');
  if (!get('referrer-policy')) problems.push('manca Referrer-Policy');
  if (!get('permissions-policy')) problems.push('manca Permissions-Policy');
  if (https && !/max-age=\d+/.test(get('strict-transport-security'))) {
    problems.push('manca Strict-Transport-Security');
  }
  if (headers.has('x-powered-by')) problems.push('c’è X-Powered-By');
  return problems;
}

/** La pagina dice a Google di non indicizzarla (`<meta name="robots" content="noindex…">`). */
export function hasNoindexMeta(html) {
  return /<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i.test(html);
}

/** robots.txt chiude tutto il sito (`Disallow: /` da solo, non `/app/`). */
export function robotsDisallowsAll(text) {
  return /^\s*Disallow:\s*\/\s*$/im.test(text);
}

/** `/api/health` dice che il sito e il database rispondono. */
export function healthIsOk(status, body) {
  return status === 200 && body !== null && typeof body === 'object' && body.status === 'ok';
}

async function get(baseUrl, path) {
  return fetch(new URL(path, baseUrl), {
    headers: { 'user-agent': USER_AGENT },
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
  });
}

async function waitForHealth(baseUrl, attempts, delayMs) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await get(baseUrl, '/api/health');
      const body = await response.json().catch(() => null);
      if (healthIsOk(response.status, body)) return null;
      if (attempt === attempts) return `/api/health risponde ${response.status}`;
    } catch {
      if (attempt === attempts) return '/api/health non risponde';
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return '/api/health non risponde';
}

/** Tutti i controlli; restituisce i problemi (vuoto = tutto bene). */
export async function runSmokeTest(baseUrl, { expectIndexing = false, healthAttempts = 6 } = {}) {
  const problems = [];
  const https = new URL(baseUrl).protocol === 'https:';

  const health = await waitForHealth(baseUrl, healthAttempts, 10_000);
  if (health) return [health];

  const home = await get(baseUrl, '/');
  if (home.status !== 200) {
    problems.push(`la home risponde ${home.status}`);
  } else {
    problems.push(...securityHeaderProblems(home.headers, { https }).map((p) => `home: ${p}`));
    const html = await home.text();
    if (!expectIndexing && !hasNoindexMeta(html)) problems.push('la home non ha il noindex');
  }

  const robots = await get(baseUrl, '/robots.txt');
  const robotsText = robots.status === 200 ? await robots.text() : '';
  if (robots.status !== 200) problems.push(`robots.txt risponde ${robots.status}`);
  else if (!expectIndexing && !robotsDisallowsAll(robotsText)) {
    problems.push('robots.txt non chiude il sito a Google');
  } else if (expectIndexing && robotsDisallowsAll(robotsText)) {
    problems.push('robots.txt chiude il sito a Google');
  }

  const login = await get(baseUrl, '/login');
  if (login.status !== 200) problems.push(`la pagina d’accesso risponde ${login.status}`);

  const missing = await get(baseUrl, '/pagina-che-non-esiste-smoke-test');
  if (missing.status !== 404) problems.push(`una pagina che non esiste risponde ${missing.status}`);

  const maintenance = await get(baseUrl, '/api/internal/maintenance');
  if (maintenance.status !== 404) {
    problems.push(`la manutenzione senza il segreto risponde ${maintenance.status}`);
  }
  return problems;
}

async function main() {
  const baseUrl = process.env.SMOKE_URL?.trim();
  if (!baseUrl) {
    console.error('Manca SMOKE_URL (la variabile del repository con l’indirizzo di staging).');
    process.exitCode = 1;
    return;
  }
  const expectIndexing = process.env.SMOKE_EXPECT_INDEXING === 'on';
  const problems = await runSmokeTest(baseUrl, { expectIndexing });
  if (problems.length === 0) {
    console.info('Test di fumo superato: salute, intestazioni, Google, accesso, 404.');
    return;
  }
  for (const problem of problems) console.error(`::error::${problem}`);
  const reported = await sendEvent({
    dsn: process.env.SENTRY_DSN ?? '',
    environment: process.env.SENTRY_ENVIRONMENT || 'staging',
    message: `Test di fumo dopo il deploy non superato: ${problems.join('; ')}`,
    tags: { source: 'smoke-test', commit: (process.env.GITHUB_SHA ?? '').slice(0, 7) },
    // Gli stessi problemi finiscono nello stesso avviso; problemi nuovi ne aprono un altro.
    fingerprint: ['smoke-test', ...[...problems].sort()],
  });
  if (reported) console.info('Avviso mandato a Sentry.');
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
