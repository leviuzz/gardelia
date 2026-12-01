import { describe, expect, it } from 'vitest';
import {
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
  securityHeaderProblems,
} from '../scripts/smoke-test.mjs';

/**
 * I lavori di GitHub dell'affidabilità (ADR-100): il test di fumo dopo ogni deploy e i messaggi a
 * Sentry (check-in del backup, errore del test di fumo). Le regole pure; i lavori veri li provano
 * GitHub e il founder su staging.
 */

const DSN = 'https://abc123def@o4507.ingest.us.sentry.io/4508123';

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
});
