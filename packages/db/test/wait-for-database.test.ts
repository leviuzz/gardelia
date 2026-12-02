import { describe, expect, it } from 'vitest';
import { waitForDatabase } from '../src/client';

/** Un orologio finto: l'attesa fa avanzare il tempo senza aspettare davvero. */
function fakeClock() {
  let time = 0;
  const waits: number[] = [];
  return {
    now: () => time,
    sleep: async (ms: number) => {
      waits.push(ms);
      time += ms;
    },
    waits,
  };
}

describe('waitForDatabase (risveglio del database prima delle operazioni di piattaforma)', () => {
  it('risponde subito: nessuna attesa', async () => {
    const clock = fakeClock();
    let calls = 0;
    await waitForDatabase({
      probe: async () => {
        calls += 1;
      },
      ...clock,
    });
    expect(calls).toBe(1);
    expect(clock.waits).toEqual([]);
  });

  it('prova di nuovo finché il database si sveglia', async () => {
    const clock = fakeClock();
    let calls = 0;
    await waitForDatabase({
      probe: async () => {
        calls += 1;
        if (calls < 3) throw new Error('connessione rifiutata');
      },
      intervalMs: 2_000,
      ...clock,
    });
    expect(calls).toBe(3);
    expect(clock.waits).toEqual([2_000, 2_000]);
  });

  it('dopo il tempo massimo rilancia l’ultimo errore', async () => {
    const clock = fakeClock();
    let calls = 0;
    await expect(
      waitForDatabase({
        probe: async () => {
          calls += 1;
          throw new Error(`tentativo ${calls}`);
        },
        timeoutMs: 10_000,
        intervalMs: 2_000,
        ...clock,
      }),
    ).rejects.toThrow('tentativo 5');
    // 5 tentativi in 10 secondi: dopo l'ultimo non aspetta oltre il tempo massimo.
    expect(clock.waits).toEqual([2_000, 2_000, 2_000, 2_000]);
  });
});
