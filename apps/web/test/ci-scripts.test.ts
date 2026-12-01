import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  CI_ALERTS,
  CI_MONITORS,
  checkInBody,
  checkInUrl,
  eventEnvelope,
  parseDsn,
} from '../scripts/sentry-ci.mjs';
import {
  hasNoindexMeta,
  healthIsOk,
  robotsDisallowsAll,
  runSmokeTest,
  securityHeaderProblems,
} from '../scripts/smoke-test.mjs';

/**
 * I lavori di GitHub dell'affidabilità (ADR-100): il test di fumo dopo ogni deploy e i messaggi a
 * Sentry (check-in del backup, errore del test di fumo). Le regole pure; i lavori veri li provano
 * GitHub e il founder su staging.
 */

const DSN = 'https://abc123def@o4507.ingest.us.sentry.io/4508123';
const execFileAsync = promisify(execFile);

function headers(values: Record<string, string>): Headers {
  return new Headers(values);
}

const GOOD_HEADERS = {
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'nonce-AbC123==' 'strict-dynamic'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=()',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
};

describe('il test di fumo dopo il deploy', () => {
  it('le intestazioni di sicurezza giuste passano', () => {
    expect(securityHeaderProblems(headers(GOOD_HEADERS), { https: true })).toEqual([]);
  });

  it('ogni intestazione che manca è un problema; HSTS solo su https', () => {
    expect(securityHeaderProblems(headers({}), { https: true })).toEqual([
      'CSP senza il nonce negli script',
      "CSP senza frame-ancestors 'none'",
      'X-Content-Type-Options non è nosniff',
      'X-Frame-Options non è DENY',
      'manca Referrer-Policy',
      'manca Permissions-Policy',
      'manca Strict-Transport-Security',
    ]);
    const { 'strict-transport-security': _hsts, ...withoutHsts } = GOOD_HEADERS;
    expect(securityHeaderProblems(headers(withoutHsts), { https: false })).toEqual([]);
    expect(
      securityHeaderProblems(headers({ ...GOOD_HEADERS, 'x-powered-by': 'Next.js' }), {
        https: true,
      }),
    ).toEqual(['c’è X-Powered-By']);
  });

  it('Google: il noindex della pagina e robots.txt che chiude tutto (non solo /app/)', () => {
    expect(hasNoindexMeta('<meta name="robots" content="noindex, nofollow"/>')).toBe(true);
    expect(hasNoindexMeta('<meta name="robots" content="index, follow"/>')).toBe(false);
    expect(robotsDisallowsAll('User-Agent: *\nDisallow: /\n')).toBe(true);
    expect(robotsDisallowsAll('User-Agent: *\nAllow: /\nDisallow: /app/\n')).toBe(false);
  });

  it('la salute vuole 200 e «ok»', () => {
    expect(healthIsOk(200, { status: 'ok' })).toBe(true);
    expect(healthIsOk(503, { status: 'unavailable' })).toBe(false);
    expect(healthIsOk(200, null)).toBe(false);
  });
});

/** Un sito finto in locale: `broken` sono gli indirizzi che chiudono la connessione. */
async function withFakeSite<T>(
  broken: readonly string[],
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (broken.includes(path)) {
      req.socket.destroy();
      return;
    }
    if (path === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    } else if (path === '/') {
      res
        .writeHead(200, { ...GOOD_HEADERS, 'content-type': 'text/html' })
        .end('<html><head><meta name="robots" content="noindex, nofollow"></head></html>');
    } else if (path === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /\n');
    } else if (path === '/login') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('il test di fumo su un sito finto', () => {
  it('un sito come deve essere passa', async () => {
    await expect(
      withFakeSite([], (url) => runSmokeTest(url, { healthAttempts: 1 })),
    ).resolves.toEqual([]);
  });

  it('una connessione che cade dopo la salute è un problema, non un crollo (l’avviso parte)', async () => {
    const problems = await withFakeSite(['/login', '/robots.txt'], (url) =>
      runSmokeTest(url, { healthAttempts: 1 }),
    );
    expect(problems).toEqual(['/robots.txt non risponde', '/login non risponde']);
  });

  it('senza salute si ferma subito, dopo i tentativi', async () => {
    const problems = await withFakeSite(['/api/health'], (url) =>
      runSmokeTest(url, { healthAttempts: 2, healthDelayMs: 10 }),
    );
    expect(problems).toEqual(['/api/health non risponde']);
  });
});

describe('i messaggi a Sentry dai lavori di GitHub', () => {
  it('il DSN si legge; un DSN rotto vuol dire niente Sentry', () => {
    expect(parseDsn(DSN)).toEqual({
      origin: 'https://o4507.ingest.us.sentry.io',
      projectId: '4508123',
      publicKey: 'abc123def',
    });
    expect(parseDsn('')).toBeNull();
    expect(parseDsn('https://o4507.ingest.us.sentry.io/4508123')).toBeNull();
    expect(parseDsn('https://abc@host/non-un-numero')).toBeNull();
    expect(checkInUrl('', 'nightly-backup')).toBeNull();
  });

  it('il check-in del backup porta il programma del monitor, in UTC', () => {
    expect(checkInUrl(DSN, 'nightly-backup')).toBe(
      'https://o4507.ingest.us.sentry.io/api/4508123/cron/nightly-backup/abc123def/',
    );
    expect(
      checkInBody({ status: 'ok', environment: 'staging', monitor: 'nightly-backup' }),
    ).toEqual({
      status: 'ok',
      environment: 'staging',
      monitor_config: {
        schedule: { type: 'crontab', value: CI_MONITORS['nightly-backup'].schedule },
        checkin_margin: 60,
        max_runtime: 30,
        timezone: 'Etc/UTC',
      },
    });
  });

  it('il programma del monitor è quello del lavoro del backup', async () => {
    const { readFile } = await import('node:fs/promises');
    const workflow = await readFile(
      new URL('../../../.github/workflows/backup.yml', import.meta.url),
      'utf8',
    );
    expect(workflow).toContain(`cron: '${CI_MONITORS['nightly-backup'].schedule}'`);
  });

  it('la busta dell’errore ha intestazione, tipo ed evento', () => {
    const envelope = eventEnvelope({
      dsn: DSN,
      event: { event_id: 'f'.repeat(32), level: 'error', message: { formatted: 'boom' } },
      now: new Date('2026-12-01T10:00:00Z'),
    });
    const [header, item, event] = envelope
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(header).toEqual({
      event_id: 'f'.repeat(32),
      sent_at: '2026-12-01T10:00:00.000Z',
      dsn: DSN,
    });
    expect(item).toEqual({ type: 'event' });
    expect(event).toMatchObject({
      event_id: 'f'.repeat(32),
      level: 'error',
      timestamp: 1796119200,
    });
  });

  it('il controllo delle dipendenze fallito manda il suo avviso, con testo e gruppo fissi', async () => {
    const received: { url: string; body: string }[] = [];
    const sentry = createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => (body += chunk));
      req.on('end', () => {
        received.push({ url: req.url ?? '', body });
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    });
    await new Promise<void>((resolve) => sentry.listen(0, '127.0.0.1', resolve));
    const { port } = sentry.address() as AddressInfo;
    const script = fileURLToPath(new URL('../scripts/sentry-ci.mjs', import.meta.url));
    const env = {
      ...process.env,
      SENTRY_DSN: `http://k3y@127.0.0.1:${port}/42`,
      SENTRY_ENVIRONMENT: 'staging',
      GITHUB_SHA: 'abcdef123456',
    };
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        [script, 'alert', 'dependency-audit'],
        { env },
      );
      expect(stdout).toContain('Avviso mandato a Sentry.');
      // Un avviso che non esiste non manda niente: dalla riga di comando non passano testi.
      await execFileAsync(process.execPath, [script, 'alert', 'testo a caso'], { env });
    } finally {
      sentry.closeAllConnections();
      await new Promise((resolve) => sentry.close(resolve));
    }
    expect(received).toHaveLength(1);
    expect(received[0]?.url).toBe('/api/42/envelope/');
    const [, , event] = (received[0]?.body ?? '')
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(event).toMatchObject({
      level: 'error',
      environment: 'staging',
      message: { formatted: CI_ALERTS['dependency-audit'].message },
      fingerprint: ['dependency-audit'],
      tags: { source: 'dependency-audit', commit: 'abcdef1' },
    });
  });

  it('il lavoro del controllo delle dipendenze manda l’avviso solo se è il controllo a fallire', async () => {
    const { readFile } = await import('node:fs/promises');
    const workflow = await readFile(
      new URL('../../../.github/workflows/audit.yml', import.meta.url),
      'utf8',
    );
    expect(workflow).toContain("if: failure() && steps.audit.outcome == 'failure'");
    expect(workflow).toContain('sentry-ci.mjs alert dependency-audit');
  });
});
