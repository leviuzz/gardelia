import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Il listener del contesto di sistema (ADR-100, revisione): Next.js carica `tenancy.ts` in più
 * pacchetti dello stesso processo, e il listener registrato all'avvio deve sentire anche gli usi
 * delle pagine e delle rotte. Il database è finto: conta solo chi viene avvisato.
 */

afterEach(() => {
  delete (globalThis as { __floralSystemContext?: unknown }).__floralSystemContext;
});

function fakeDb() {
  return {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({ $executeRaw: async () => 0 }),
  };
}

describe('il listener del contesto di sistema', () => {
  it('vale per tutte le copie del modulo nello stesso processo', async () => {
    vi.resetModules();
    const boot = await import('../src/tenancy');
    vi.resetModules();
    const route = await import('../src/tenancy');
    expect(route.withSystemContext).not.toBe(boot.withSystemContext);

    const reasons: string[] = [];
    boot.onSystemContext(({ reason }) => reasons.push(reason));
    const result = await route.withSystemContext(
      fakeDb() as never,
      { reason: 'test: un lavoro di ogni giorno' },
      async () => 'fatto',
    );
    expect(result).toBe('fatto');
    expect(reasons).toEqual(['test: un lavoro di ogni giorno']);

    route.onSystemContext(null);
    await boot.withSystemContext(fakeDb() as never, { reason: 'test: dopo' }, async () => 0);
    expect(reasons).toHaveLength(1);
  });
});
