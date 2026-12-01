import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  logger,
  reportFieldsOf,
  reportFromLogCall,
  setErrorReporter,
  type ErrorReport,
} from '../src/index';

/**
 * Osservabilità (ADR-100): gli errori vanno al reporter (Sentry nel web) senza dati personali.
 * Il repository è pubblico e Sentry è un fornitore esterno: email, telefoni, token, cookie, IP e
 * testi liberi non escono mai; gli ID e il «Referencia» (digest) restano.
 */

const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';

afterEach(() => {
  setErrorReporter(null);
});

describe('il reporter nello stesso processo', () => {
  it('vale per tutte le copie del modulo (Next.js le carica in più pacchetti)', async () => {
    vi.resetModules();
    const boot = await import('../src/observability');
    vi.resetModules();
    const route = await import('../src/observability');
    expect(route.reportError).not.toBe(boot.reportError);

    const seen: string[] = [];
    boot.setErrorReporter((report) => seen.push(report.message));
    expect(route.hasErrorReporter()).toBe(true);
    route.reportError({ level: 'error', message: 'dalla rotta', fields: {} });
    route.forwardLogToReporter(50, [{ jobId: 'j-1' }, 'dal lavoro']);
    expect(seen).toEqual(['dalla rotta', 'dal lavoro']);
    route.setErrorReporter(null);
    expect(boot.hasErrorReporter()).toBe(false);
  });
});

describe('reportFieldsOf', () => {
  it('tiene ID, numeri, date e il «Referencia»; toglie contatti, testi e oggetti', () => {
    expect(
      reportFieldsOf({
        tenantId: uuid,
        orderId: 'o-1',
        requestId: 'req-1',
        digest: '1503426011',
        count: 3,
        ok: true,
        at: new Date('2026-12-01T10:00:00Z'),
        total: 12n,
        email: 'a@b.co',
        customerName: 'Lucía López',
        note: 'llamar antes',
        phone: '+52 55 1234 5678',
        address: 'Calle 1',
        nested: { a: 1 },
        err: new Error('x'),
      }),
    ).toEqual({
      tenantId: uuid,
      orderId: 'o-1',
      requestId: 'req-1',
      digest: '1503426011',
      count: 3,
      ok: true,
      at: '2026-12-01T10:00:00.000Z',
      total: 12,
    });
  });

  it('un `error` scritto come codice resta; un errore vero va a parte', () => {
    expect(reportFieldsOf({ error: 'timeout', err: new Error('x') })).toEqual({ error: 'timeout' });
  });

  it('ripulisce le altre stringhe e le accorcia', () => {
    const fields = reportFieldsOf({
      provider: `fal ha risposto 500 per a@b.co ${'x'.repeat(300)}`,
    });
    expect(fields.provider).toMatch(/^fal ha risposto 500 per \[email\] x+…$/);
    expect(String(fields.provider).length).toBeLessThanOrEqual(201);
  });
});

describe('reportFromLogCall', () => {
  it('le righe info e warn normali non partono', () => {
    expect(reportFromLogCall(30, [{ tenantId: uuid }, 'ok'])).toBeNull();
    expect(reportFromLogCall(40, [{ tenantId: uuid }, 'attenzione'])).toBeNull();
  });

  it('un errore con i campi della riga', () => {
    const err = new Error('boom per a@b.co');
    expect(
      reportFromLogCall(50, [{ err, tenantId: uuid, email: 'a@b.co' }, 'pagamento non registrato']),
    ).toEqual({
      level: 'error',
      message: 'pagamento non registrato',
      error: err,
      fields: { tenantId: uuid },
    });
  });

  it("solo l'errore: il messaggio è quello dell'errore, ripulito", () => {
    const report = reportFromLogCall(60, [new Error('niente da fare per a@b.co')]);
    expect(report?.level).toBe('fatal');
    expect(report?.message).toBe('niente da fare per [email]');
  });

  it('un avviso della piattaforma passa come warning, raggruppato per chiave', () => {
    expect(
      reportFromLogCall(40, [
        { alert: 'ai_queue_stuck', alertKey: 'ai_queue_stuck:2026-12-01', stalledRunning: 2 },
        'immagini ferme',
      ]),
    ).toEqual({
      level: 'warning',
      message: 'immagini ferme',
      fields: { alert: 'ai_queue_stuck', alertKey: 'ai_queue_stuck:2026-12-01', stalledRunning: 2 },
      fingerprint: ['platform-alert', 'ai_queue_stuck:2026-12-01'],
    });
  });
});

describe('il logger e il reporter', () => {
  // Nei test i log sono spenti (LOG_LEVEL=silent) e pino non chiama l'aggancio per i livelli spenti:
  // qui si accendono, come in produzione (info).
  let previousLevel = logger.level;
  beforeEach(() => {
    previousLevel = logger.level;
    logger.level = 'info';
  });
  afterEach(() => {
    logger.level = previousLevel;
  });

  it('senza reporter non parte niente', () => {
    expect(() => logger.error({ err: new Error('x') }, 'nessun reporter')).not.toThrow();
  });

  it('logger.error arriva al reporter una volta, senza email', () => {
    const reports: ErrorReport[] = [];
    setErrorReporter((report) => reports.push(report));
    logger.info({ tenantId: uuid }, 'normale');
    logger.error({ err: new Error('x'), tenantId: uuid, email: 'a@b.co' }, 'email non mandata');
    expect(reports).toHaveLength(1);
    expect(reports[0]?.message).toBe('email non mandata');
    expect(reports[0]?.fields).toEqual({ tenantId: uuid });
    expect(JSON.stringify(reports[0]?.fields)).not.toContain('a@b.co');
  });

  it('un reporter che fallisce o che logga non rompe il logger', () => {
    const calls = vi.fn(() => {
      logger.error('il reporter scrive un errore');
      throw new Error('reporter rotto');
    });
    setErrorReporter(calls);
    expect(() => logger.error('primo errore')).not.toThrow();
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('i figli del logger passano dal reporter', () => {
    const reports: ErrorReport[] = [];
    setErrorReporter((report) => reports.push(report));
    logger.child({ job: 'maintenance' }).error({ step: 'promos' }, 'passo fallito');
    expect(reports).toHaveLength(1);
    expect(reports[0]?.fields).toEqual({ step: 'promos' });
  });
});
