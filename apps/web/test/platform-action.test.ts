import { describe, expect, it, vi } from 'vitest';
import {
  executePlatformAction,
  executePlatformQuery,
  section,
  type PlatformActionDeps,
} from '@/lib/platform-action';

/** Il contesto del pannello (il tipo arriva dal runner: `@floral/core/admin` resta alle sue pagine). */
type PlatformContext = Awaited<ReturnType<PlatformActionDeps['resolveContext']>>;

// Il contesto vero passa da sessione e database, il codice da Better Auth: qui li sostituiscono le
// dipendenze del runner.
vi.mock('@/lib/platform', () => ({ getPlatformContext: vi.fn() }));
vi.mock('@/lib/platform-step-up', () => ({ verifyPlatformCode: vi.fn() }));

const pctx = { userId: 'admin-1' } as unknown as PlatformContext;
const RIGHT = '246810';

class RedirectSignal extends Error {}

function fakeDeps(overrides: Partial<PlatformActionDeps> = {}) {
  const calls: string[] = [];
  const deps: PlatformActionDeps = {
    resolveContext: async () => {
      calls.push('context');
      return pctx;
    },
    // Il controllo del core (blocco, formato, codice) qui si limita a dire l'esito: le sue regole
    // le provano i test del core (`admin-access.test.ts`).
    checkCode: async (received, rawCode) => {
      calls.push(`check ${(received as unknown as { userId: string }).userId} ${String(rawCode)}`);
      if (typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode)) return { kind: 'malformed' };
      return rawCode === RIGHT ? { kind: 'ok' } : { kind: 'wrong' };
    },
    formatTime: async (at) => `ore ${at.toISOString().slice(11, 16)}`,
    toErrorState: async (error) => {
      calls.push('error');
      return { status: 'error', message: `tradotto: ${(error as Error).message}` };
    },
    revalidate: (path, type) => {
      calls.push(type ? `revalidate ${path} (${type})` : `revalidate ${path}`);
    },
    redirect: (path) => {
      calls.push(`redirect ${path}`);
      throw new RedirectSignal(path);
    },
    translator: async () => (key: string, values?: Readonly<Record<string, unknown>>) =>
      values ? `${key} ${JSON.stringify(values)}` : `«${key}»`,
    ...overrides,
  };
  return { deps, calls };
}

function form(code: string | null, fields: Record<string, string> = {}): FormData {
  const data = new FormData();
  if (code !== null) data.set('code', code);
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

describe('ossatura delle modifiche del pannello (runPlatformAction)', () => {
  it('contesto, blocco, codice e solo dopo il lavoro, con gli esiti di sempre', async () => {
    const { deps, calls } = fakeDeps();
    const state = await executePlatformAction(deps, form(RIGHT), async ({ pctx: received }) => {
      calls.push(`work ${(received as unknown as { userId: string }).userId}`);
      return {
        revalidate: section('/piattaforma'),
        success: 'platform.overview.switches.paused',
      };
    });
    expect(calls).toEqual([
      'context',
      `check admin-1 ${RIGHT}`,
      'work admin-1',
      'revalidate /piattaforma (layout)',
    ]);
    expect(state).toEqual({ status: 'success', message: '«platform.overview.switches.paused»' });
  });

  it('chi non è l’amministratore (404 di Next) o senza sessione: nient’altro parte', async () => {
    const notFound = new Error('NEXT_HTTP_ERROR_FALLBACK;404');
    const work = vi.fn(async () => ({}));
    const { deps, calls } = fakeDeps({
      resolveContext: async () => {
        throw notFound;
      },
    });
    await expect(executePlatformAction(deps, form(RIGHT), work)).rejects.toBe(notFound);
    expect(work).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('bloccate: niente lavoro, nemmeno con il codice giusto, e l’errore dice fino a quando', async () => {
    const work = vi.fn(async () => ({}));
    const until = new Date('2026-12-01T18:35:00.000Z');
    const { deps, calls } = fakeDeps({
      checkCode: async () => {
        calls.push('check');
        return { kind: 'locked', until };
      },
    });
    const state = await executePlatformAction(deps, form(RIGHT), work);
    const message = 'platform.stepUp.locked {"time":"ore 18:35"}';
    expect(state).toEqual({ status: 'error', message, fieldErrors: { code: message } });
    expect(calls).toEqual(['context', 'check']);
    expect(work).not.toHaveBeenCalled();
  });

  it.each([
    ['vuoto', ''],
    ['5 cifre', '12345'],
    ['lettere', 'abcdef'],
    ['7 cifre', '1234567'],
    ['assente', null],
  ])(
    'un codice dal formato sbagliato (%s) è un errore del campo, senza lavoro',
    async (_, code) => {
      const work = vi.fn(async () => ({}));
      const { deps, calls } = fakeDeps();
      const state = await executePlatformAction(deps, form(code), work);
      expect(state).toEqual({
        status: 'error',
        message: '«platform.stepUp.format»',
        fieldErrors: { code: '«platform.stepUp.format»' },
      });
      // Il valore arriva al core così com'è (`null` = campo assente): lo pulisce lui.
      expect(calls).toEqual(['context', `check admin-1 ${String(code)}`]);
      expect(work).not.toHaveBeenCalled();
    },
  );

  it('un codice sbagliato (già contato dal core) è un errore del campo e niente cambia', async () => {
    const work = vi.fn(async () => ({ revalidate: '/piattaforma' }));
    const { deps, calls } = fakeDeps();
    const state = await executePlatformAction(deps, form('135791'), work);
    expect(state).toEqual({
      status: 'error',
      message: '«platform.stepUp.wrong»',
      fieldErrors: { code: '«platform.stepUp.wrong»' },
    });
    expect(calls).toEqual(['context', 'check admin-1 135791']);
    expect(work).not.toHaveBeenCalled();
  });

  it('un errore del controllo del codice (database, Better Auth) è lo stato del modulo, senza lavoro', async () => {
    const work = vi.fn(async () => ({ revalidate: '/piattaforma' }));
    const { deps, calls } = fakeDeps({
      checkCode: async () => {
        calls.push('check');
        throw new Error('connection timeout');
      },
    });
    const state = await executePlatformAction(deps, form(RIGHT), work);
    expect(state).toEqual({ status: 'error', message: 'tradotto: connection timeout' });
    expect(calls).toEqual(['context', 'check', 'error']);
    expect(work).not.toHaveBeenCalled();
  });

  it('un errore del lavoro diventa lo stato del modulo, senza ricaricare', async () => {
    const { deps, calls } = fakeDeps();
    const state = await executePlatformAction(deps, form(RIGHT), async () => {
      throw new Error('tenant_not_active');
    });
    expect(state).toEqual({ status: 'error', message: 'tradotto: tenant_not_active' });
    expect(calls).toEqual(['context', `check admin-1 ${RIGHT}`, 'error']);
  });
});

describe('le letture con un modulo (runPlatformQuery)', () => {
  it('contesto e lavoro, senza blocco né codice; il redirect dopo il lavoro', async () => {
    const { deps, calls } = fakeDeps();
    await expect(
      executePlatformQuery(deps, async () => {
        calls.push('work');
        return { redirectTo: '/piattaforma/persone/u1' };
      }),
    ).rejects.toBeInstanceOf(RedirectSignal);
    expect(calls).toEqual(['context', 'work', 'redirect /piattaforma/persone/u1']);
  });

  it('nessun risultato: l’errore del campo arriva dal lavoro', async () => {
    const { deps, calls } = fakeDeps();
    const state = await executePlatformQuery(deps, async () => {
      throw new Error('platform_person_not_found');
    });
    expect(state).toEqual({ status: 'error', message: 'tradotto: platform_person_not_found' });
    expect(calls).toEqual(['context', 'error']);
  });
});
