import { describe, expect, it } from 'vitest';
import { requestWindow } from '@/lib/request-window';

/** Il tetto di richieste per persona (Google Places, il boceto di «Diseña tu ramo»). */
describe('tetto di richieste nella finestra', () => {
  it('ferma la richiesta oltre il tetto e la riapre quando la finestra passa', () => {
    const allow = requestWindow({ windowMs: 60_000, max: 3 });
    const start = 1_000_000;
    expect([0, 1, 2].map((step) => allow('ana', start + step))).toEqual([true, true, true]);
    expect(allow('ana', start + 10)).toBe(false);
    // Un'altra persona ha il suo tetto.
    expect(allow('luis', start + 10)).toBe(true);
    // Passato un minuto dalla prima, se ne libera una.
    expect(allow('ana', start + 60_000)).toBe(true);
    expect(allow('ana', start + 60_001)).toBe(true);
    expect(allow('ana', start + 60_002)).toBe(true);
    expect(allow('ana', start + 60_003)).toBe(false);
  });
});
