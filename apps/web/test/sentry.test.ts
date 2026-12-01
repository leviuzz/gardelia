import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setErrorReporter, type ErrorReport } from '@floral/core';
import { DAILY_MAINTENANCE_MONITOR } from '@/lib/cron-monitors';
import { buildCsp, sentryIngestOrigin } from '@/lib/csp';
import { serverEnvSchema } from '@/lib/env';
import { sentryOptions, stripSelectorAttributes } from '@/lib/sentry-options';

/**
 * Errori su Sentry (ADR-100): parte solo con il DSN, non manda dati personali e non pesa sulle
 * pagine. Sentry è finto: si controlla cosa riceverebbe.
 */

const sentry = vi.hoisted(() => {
  const scope = {
    setLevel: vi.fn(),
    setTag: vi.fn(),
    setExtras: vi.fn(),
    setFingerprint: vi.fn(),
  };
  return {
    scope,
    init: vi.fn(),
    withScope: vi.fn((callback: (s: typeof scope) => void) => callback(scope)),
    captureException: vi.fn(),
    captureMessage: vi.fn(),
    captureCheckIn: vi.fn(() => 'check-in-1'),
    flush: vi.fn(async () => true),
  };
});

vi.mock('@sentry/nextjs', () => sentry);

const browser = vi.hoisted(() => ({
  initBrowserSentry: vi.fn(),
  captureClientError: vi.fn(),
}));

vi.mock('@/lib/sentry-client', () => browser);

const DSN = 'https://abc123@o42.ingest.us.sentry.io/7';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  setErrorReporter(null);
  vi.unstubAllEnvs();
});

describe('Content-Security-Policy', () => {
  const base = { nonce: 'n0nce', isDev: false, isHttps: true };

  it('senza Sentry il browser parla solo con il nostro sito', () => {
    const csp = buildCsp(base);
    expect(csp).toContain("connect-src 'self';");
    expect(csp).toContain("script-src 'self' 'nonce-n0nce' 'strict-dynamic';");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('con il DSN si aggiunge solo l’host di Sentry, senza la chiave', () => {
    const csp = buildCsp({ ...base, sentryDsn: DSN });
    expect(csp).toContain("connect-src 'self' https://o42.ingest.us.sentry.io;");
    expect(csp).not.toContain('abc123');
  });

  it('un DSN rotto non cambia niente', () => {
    expect(buildCsp({ ...base, sentryDsn: 'non è un indirizzo' })).toContain("connect-src 'self';");
    expect(sentryIngestOrigin('ftp://x@host/1')).toBeNull();
    expect(sentryIngestOrigin(undefined)).toBeNull();
  });

  it('in sviluppo eval per React; su http niente passaggio forzato a https', () => {
    const csp = buildCsp({ nonce: 'n', isDev: true, isHttps: false });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).not.toContain('upgrade-insecure-requests');
  });
});

describe('opzioni di Sentry', () => {
  it('niente dati personali di default, eventi e tracce ripuliti', () => {
    const options = sentryOptions({ dsn: DSN, environment: 'staging', release: undefined });
    expect(options).toMatchObject({ dsn: DSN, environment: 'staging', sendDefaultPii: false });
    expect(options).not.toHaveProperty('release');
    expect(options).not.toHaveProperty('tracesSampleRate');
    expect(options.beforeSend({ message: 'scrivi a lucia@example.com' })).toEqual({
      message: 'scrivi a [email]',
    });
    expect(
      options.beforeBreadcrumb({ category: 'fetch', data: { url: '/api/places?input=Calle 1' } }),
    ).toEqual({ category: 'fetch', data: { url: '/api/places?…' } });
  });

  it('con il commit, la versione', () => {
    expect(sentryOptions({ dsn: DSN, environment: 'staging', release: 'abc' }).release).toBe('abc');
  });

  it('niente sessioni: partirebbero a ogni pagina senza passare dalla pulizia', () => {
    const options = sentryOptions({ dsn: DSN, environment: 'staging', release: undefined });
    const defaults = [
      'Breadcrumbs',
      'BrowserSession',
      'BrowserApiErrors',
      'ProcessSession',
      'Http',
    ];
    expect(options.integrations(defaults.map((name) => ({ name }))).map((i) => i.name)).toEqual([
      'Breadcrumbs',
      'BrowserApiErrors',
      'Http',
    ]);
  });

  it('i clic e i campi senza gli attributi del selettore, che possono avere nomi', () => {
    const options = sentryOptions({ dsn: DSN, environment: 'staging', release: undefined });
    expect(
      options.beforeBreadcrumb({
        category: 'ui.click',
        message: 'div.card > button.btn[aria-label="Llamar a Lucía López"][type="button"]',
      }),
    ).toEqual({ category: 'ui.click', message: 'div.card > button.btn' });
    expect(
      options.beforeBreadcrumb({
        category: 'ui.input',
        message: 'form > input.field[name="nota"][title="Para Lucía: te quiero ] mucho"]',
      }),
    ).toEqual({ category: 'ui.input', message: 'form > input.field' });
    expect(stripSelectorAttributes('li > img[alt="Foto de "Lupita""]')).toBe('li > img');
    // Le altre tracce passano solo dalla pulizia di sempre.
    expect(options.beforeBreadcrumb({ category: 'console', message: 'lista[0] vuota' })).toEqual({
      category: 'console',
      message: 'lista[0] vuota',
    });
  });
});

describe('variabili di Sentry', () => {
  const BASE_ENV = {
    APP_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'x'.repeat(32),
    DATABASE_URL: 'postgresql://floral_app@localhost/floral',
  };

  it('facoltative: senza DSN niente Sentry, ambiente «development»', () => {
    const env = serverEnvSchema.parse({ ...BASE_ENV, SENTRY_DSN: ' ' });
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.SENTRY_ENVIRONMENT).toBe('development');
  });

  it('un DSN vero e un ambiente come «staging»', () => {
    const env = serverEnvSchema.parse({
      ...BASE_ENV,
      SENTRY_DSN: DSN,
      SENTRY_ENVIRONMENT: 'staging',
    });
    expect(env.SENTRY_DSN).toBe(DSN);
    expect(env.SENTRY_ENVIRONMENT).toBe('staging');
  });

  it('la versione è il commit che imposta Vercel; in locale non c’è', () => {
    expect(
      serverEnvSchema.parse({ ...BASE_ENV, VERCEL_GIT_COMMIT_SHA: ' c0ffee ' })
        .VERCEL_GIT_COMMIT_SHA,
    ).toBe('c0ffee');
    expect(serverEnvSchema.parse(BASE_ENV).VERCEL_GIT_COMMIT_SHA).toBeUndefined();
  });

  it.each([
    ['SENTRY_DSN', 'https://o42.ingest.us.sentry.io/7'],
    ['SENTRY_DSN', 'non-un-indirizzo'],
    ['SENTRY_ENVIRONMENT', 'Staging Prova'],
  ])('%s=%s è un errore di configurazione', (key, value) => {
    const result = serverEnvSchema.safeParse({ ...BASE_ENV, [key]: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(key);
  });
});

describe('monitor della manutenzione', () => {
  it('ha la stessa pianificazione del cron di Vercel', () => {
    const vercel = JSON.parse(
      readFileSync(fileURLToPath(new URL('../vercel.json', import.meta.url)), 'utf8'),
    ) as { crons: { path: string; schedule: string }[] };
    const cron = vercel.crons.find((entry) => entry.path === '/api/internal/maintenance');
    expect(cron?.schedule).toBe(DAILY_MAINTENANCE_MONITOR.schedule);
    // Su Vercel Hobby il cron parte in un momento qualsiasi dell'ora indicata.
    expect(DAILY_MAINTENANCE_MONITOR.checkinMarginMinutes).toBeGreaterThanOrEqual(60);
  });
});

describe('Sentry sul server', () => {
  // Sentry acceso e il reporter stanno su globalThis, perché Next.js carica gli stessi moduli in più
  // pacchetti dello stesso processo: ogni prova li azzera e parte da moduli nuovi.
  function resetProcessState() {
    const holder = globalThis as { __floralSentry?: unknown; __floralErrorReporter?: unknown };
    delete holder.__floralSentry;
    delete holder.__floralErrorReporter;
  }

  async function freshServer() {
    resetProcessState();
    vi.resetModules();
    const server = await import('@/lib/sentry-server');
    const core = await import('@floral/core');
    return Object.assign(server, { hasReporter: core.hasErrorReporter });
  }

  afterAll(resetProcessState);

  it('due copie dei moduli nello stesso processo vedono lo stesso Sentry e lo stesso reporter', async () => {
    const boot = await freshServer();
    await boot.initServerSentry({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'staging' });
    // Come l'avvio e una rotta di Next.js: un'altra copia del modulo del server e del core.
    vi.resetModules();
    const route = await import('@/lib/sentry-server');
    const core = await import('@floral/core');
    expect(route.isServerSentryEnabled).not.toBe(boot.isServerSentryEnabled);
    expect(route.isServerSentryEnabled()).toBe(true);
    expect(core.hasErrorReporter()).toBe(true);
    core.reportError({ level: 'error', message: 'errore nella rotta', fields: {} });
    expect(sentry.captureMessage).toHaveBeenCalledWith('errore nella rotta');
    await route.withCronCheckIn(DAILY_MAINTENANCE_MONITOR, async () => ({ ok: true, result: 1 }));
    expect(sentry.captureCheckIn).toHaveBeenCalledTimes(2);
    expect(sentry.init).toHaveBeenCalledTimes(1);
  });

  it('senza DSN non parte e nessun reporter è registrato', async () => {
    const server = await freshServer();
    await expect(
      server.initServerSentry({ SENTRY_DSN: undefined, SENTRY_ENVIRONMENT: 'test' }),
    ).resolves.toBe(false);
    expect(sentry.init).not.toHaveBeenCalled();
    expect(server.hasReporter()).toBe(false);
  });

  it('con il DSN parte una volta e registra il reporter', async () => {
    const server = await freshServer();
    await expect(
      server.initServerSentry({
        SENTRY_DSN: DSN,
        SENTRY_ENVIRONMENT: 'staging',
        VERCEL_GIT_COMMIT_SHA: 'c0ffee',
      }),
    ).resolves.toBe(true);
    await expect(
      server.initServerSentry({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'staging' }),
    ).resolves.toBe(true);
    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: DSN,
        environment: 'staging',
        release: 'c0ffee',
        sendDefaultPii: false,
      }),
    );
    expect(server.hasReporter()).toBe(true);
  });

  it("un errore del logger diventa un'eccezione con etichette e campi", async () => {
    const server = await freshServer();
    await server.initServerSentry({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'staging' });
    const error = new Error('boom');
    const report: ErrorReport = {
      level: 'error',
      message: 'errore non gestito in una richiesta',
      error,
      fields: { requestId: 'req-1', digest: '1503426011', route: '/app/[tenantSlug]', count: 2 },
    };
    server.reportToSentry(report);
    expect(sentry.scope.setLevel).toHaveBeenCalledWith('error');
    expect(sentry.scope.setTag).toHaveBeenCalledWith('requestId', 'req-1');
    expect(sentry.scope.setTag).toHaveBeenCalledWith('digest', '1503426011');
    expect(sentry.scope.setExtras).toHaveBeenCalledWith({
      ...report.fields,
      summary: 'errore non gestito in una richiesta',
    });
    expect(sentry.captureException).toHaveBeenCalledWith(error);
    expect(sentry.captureMessage).not.toHaveBeenCalled();
    expect(sentry.flush).toHaveBeenCalled();
  });

  it('un avviso della piattaforma diventa un messaggio raggruppato per chiave', async () => {
    const server = await freshServer();
    await server.initServerSentry({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'staging' });
    server.reportToSentry({
      level: 'warning',
      message: 'spesa delle immagini oltre l’80% del tetto',
      fields: { alert: 'ai_images_spend', threshold: 80 },
      fingerprint: ['platform-alert', 'ai_images_spend:80:2026-12'],
    });
    expect(sentry.scope.setLevel).toHaveBeenCalledWith('warning');
    expect(sentry.scope.setTag).toHaveBeenCalledWith('alert', 'ai_images_spend');
    expect(sentry.scope.setFingerprint).toHaveBeenCalledWith([
      'platform-alert',
      'ai_images_spend:80:2026-12',
    ]);
    expect(sentry.captureMessage).toHaveBeenCalledWith(
      'spesa delle immagini oltre l’80% del tetto',
    );
  });

  it('senza Sentry un rapporto non va da nessuna parte', async () => {
    const server = await freshServer();
    server.reportToSentry({ level: 'error', message: 'x', fields: {} });
    expect(sentry.withScope).not.toHaveBeenCalled();
    expect(sentry.flush).not.toHaveBeenCalled();
  });

  it('senza Sentry il lavoro pianificato gira e basta', async () => {
    const server = await freshServer();
    const result = await server.withCronCheckIn(DAILY_MAINTENANCE_MONITOR, async () => ({
      ok: true,
      result: 'fatto',
    }));
    expect(result).toBe('fatto');
    expect(sentry.captureCheckIn).not.toHaveBeenCalled();
  });

  it('con Sentry: «in corso», poi «finito» o «fallito»', async () => {
    const server = await freshServer();
    await server.initServerSentry({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'staging' });
    await server.withCronCheckIn(DAILY_MAINTENANCE_MONITOR, async () => ({ ok: true, result: 1 }));
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: 'daily-maintenance', status: 'in_progress' },
      expect.objectContaining({
        schedule: { type: 'crontab', value: '7 15 * * *' },
        checkinMargin: 60,
        timezone: 'Etc/UTC',
      }),
    );
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ checkInId: 'check-in-1', status: 'ok' }),
    );

    sentry.captureCheckIn.mockClear();
    await server.withCronCheckIn(DAILY_MAINTENANCE_MONITOR, async () => ({ ok: false, result: 1 }));
    expect(sentry.captureCheckIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'error' }),
    );

    sentry.captureCheckIn.mockClear();
    await expect(
      server.withCronCheckIn(DAILY_MAINTENANCE_MONITOR, async () => {
        throw new Error('database giù');
      }),
    ).rejects.toThrow('database giù');
    expect(sentry.captureCheckIn).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'error' }),
    );
    expect(sentry.flush).toHaveBeenCalled();
  });
});

describe('errori del browser', () => {
  async function report(error: Error & { digest?: string }) {
    const { reportClientError } = await import('@/lib/report-client-error');
    reportClientError(error);
    // L'import di Sentry è asincrono: si aspetta che sia andato.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('senza DSN non si carica niente', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    await report(new Error('x'));
    expect(browser.initBrowserSentry).not.toHaveBeenCalled();
  });

  it('con il DSN parte un errore nato nel browser', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    const error = new Error('render rotto');
    await report(error);
    expect(browser.initBrowserSentry).toHaveBeenCalledWith(DSN);
    expect(browser.captureClientError).toHaveBeenCalledWith(error);
  });

  it('non partono gli errori del server (digest) né quelli di versione vecchia', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', DSN);
    await report(Object.assign(new Error('dal server'), { digest: '1503426011' }));
    await report(Object.assign(new Error('Loading chunk 123 failed.'), { name: 'ChunkLoadError' }));
    expect(browser.captureClientError).not.toHaveBeenCalled();
  });
});
