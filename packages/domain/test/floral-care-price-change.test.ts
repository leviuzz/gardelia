import { describe, expect, it } from 'vitest';
import {
  carePlantsBySize,
  carePriceChangeAnswerSchema,
  carePriceChangeCatchUpFirst,
  carePriceChangeEffectiveMonth,
  carePriceChangeProblem,
  parseCarePriceSnapshot,
} from '../src/index';

/** Marketplace M6-2 «Correggi le piante» (ADR-090): le regole pure del prezzo nuovo. */

describe('il prezzo nuovo da mandare al cliente', () => {
  const ok = {
    contractStatus: 'ACTIVE' as const,
    savedPerVisitMinor: 61000,
    nowPerVisitMinor: 69000,
    pending: false,
  };

  it('solo per un contratto aperto, con il prezzo cambiato e niente in attesa', () => {
    expect(carePriceChangeProblem(ok)).toBeNull();
    expect(carePriceChangeProblem({ ...ok, contractStatus: 'PAUSED' })).toBeNull();
    expect(carePriceChangeProblem({ ...ok, contractStatus: 'ENDED' })).toBe(
      'care_contract_not_editable',
    );
    expect(carePriceChangeProblem({ ...ok, nowPerVisitMinor: 61000 })).toBe('care_price_unchanged');
    expect(carePriceChangeProblem({ ...ok, pending: true })).toBe('care_price_change_pending');
  });

  it('piante per misura senza le stagionali', () => {
    expect(
      carePlantsBySize([
        { size: 'SMALL', quantity: 5 },
        { size: 'SMALL', quantity: 3 },
        { size: 'LARGE', quantity: 2 },
        { size: 'MEDIUM', quantity: 4, seasonal: true },
      ]),
    ).toEqual({ SMALL: 8, MEDIUM: 0, LARGE: 2 });
  });

  it('il JSON del prima e del dopo si legge solo se è valido', () => {
    const snapshot = {
      perVisitMinor: 69000,
      monthMinMinor: 69000,
      monthMaxMinor: 69000,
      plants: { SMALL: 8, MEDIUM: 0, LARGE: 2 },
    };
    expect(parseCarePriceSnapshot(snapshot)).toEqual(snapshot);
    expect(
      parseCarePriceSnapshot({ ...snapshot, monthMinMinor: null, monthMaxMinor: null }),
    ).not.toBeNull();
    expect(parseCarePriceSnapshot({ ...snapshot, perVisitMinor: -1 })).toBeNull();
    expect(parseCarePriceSnapshot({ ...snapshot, extra: 1 })).toBeNull();
  });
});

describe('dal mese dopo', () => {
  it('vale dal mese dopo la risposta, anche a dicembre', () => {
    expect(carePriceChangeEffectiveMonth({ year: 2026, month: 11 })).toEqual({
      year: 2026,
      month: 12,
    });
    expect(carePriceChangeEffectiveMonth({ year: 2026, month: 12 })).toEqual({
      year: 2027,
      month: 1,
    });
  });

  it('l’addebito del mese in corso al prezzo vecchio solo se viene prima', () => {
    const effective = { year: 2026, month: 12 };
    expect(carePriceChangeCatchUpFirst({ year: 2026, month: 11 }, effective)).toBe(true);
    // Accettato l'ultimo giorno di novembre, applicato il 1° dicembre: niente al prezzo vecchio.
    expect(carePriceChangeCatchUpFirst({ year: 2026, month: 12 }, effective)).toBe(false);
  });
});

describe('la risposta', () => {
  it('il motivo è facoltativo e al massimo 300 caratteri', () => {
    expect(carePriceChangeAnswerSchema.parse({ reason: '  ' })).toEqual({ reason: null });
    expect(carePriceChangeAnswerSchema.parse({ reason: 'Son menos plantas' })).toEqual({
      reason: 'Son menos plantas',
    });
    expect(carePriceChangeAnswerSchema.safeParse({ reason: 'x'.repeat(301) }).success).toBe(false);
  });
});
