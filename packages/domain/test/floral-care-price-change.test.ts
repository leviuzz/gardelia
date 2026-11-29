import { describe, expect, it } from 'vitest';
import {
  careContractListFiltersSchema,
  carePlantsBySize,
  carePriceChangeAnswerSchema,
  carePriceChangeCatchUpFirst,
  carePriceChangeEffectiveMonth,
  carePriceChangeProblem,
  parseCarePriceSnapshot,
  sameCarePlants,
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

  it('le stesse piante per misura, e quelle che non si sanno non sono le stesse', () => {
    const plants = { SMALL: 8, MEDIUM: 0, LARGE: 2 };
    expect(sameCarePlants(plants, { ...plants })).toBe(true);
    expect(sameCarePlants(plants, { ...plants, LARGE: 3 })).toBe(false);
    expect(sameCarePlants(null, plants)).toBe(false);
  });

  it('il JSON del prima e del dopo si legge solo se è valido', () => {
    const parts = {
      visitFeeMinor: 25000,
      careFees: { SMALL: 3000, MEDIUM: 5000, LARGE: 8000 },
      travelSurchargeMinor: 4000,
      oneTimeMinor: 0,
      distanceMeters: 6200,
      outOfRange: false,
    };
    const snapshot = {
      perVisitMinor: 69000,
      monthMinMinor: 69000,
      monthMaxMinor: 69000,
      plants: { SMALL: 8, MEDIUM: 0, LARGE: 2 },
      parts,
    };
    expect(parseCarePriceSnapshot(snapshot)).toEqual(snapshot);
    expect(
      parseCarePriceSnapshot({ ...snapshot, monthMinMinor: null, monthMaxMinor: null }),
    ).not.toBeNull();
    // Il «prima» spesso non sa con quante piante è nato il prezzo salvato.
    expect(parseCarePriceSnapshot({ ...snapshot, plants: null })?.plants).toBeNull();
    expect(
      parseCarePriceSnapshot({ ...snapshot, parts: { ...parts, distanceMeters: null } }),
    ).not.toBeNull();
    expect(parseCarePriceSnapshot({ ...snapshot, perVisitMinor: -1 })).toBeNull();
    expect(parseCarePriceSnapshot({ ...snapshot, extra: 1 })).toBeNull();
    // Senza le parti non si può applicare: non è valido.
    const { parts: _parts, ...withoutParts } = snapshot;
    expect(parseCarePriceSnapshot(withoutParts)).toBeNull();
    expect(parseCarePriceSnapshot({ ...snapshot, parts: { ...parts, extra: 1 } })).toBeNull();
  });
});

describe('l’elenco dei contratti', () => {
  it('«No al prezzo nuovo» solo con il valore giusto', () => {
    expect(careContractListFiltersSchema.parse({ price: 'declined' }).price).toBe('declined');
    expect(careContractListFiltersSchema.parse({ price: 'other' }).price).toBeNull();
    expect(careContractListFiltersSchema.parse({}).price).toBeNull();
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
