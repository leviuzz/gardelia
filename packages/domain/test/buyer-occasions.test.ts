import { describe, expect, it } from 'vitest';
import {
  BUYER_OCCASION_LIMITS,
  buyerOccasionSchema,
  dueBuyerReminders,
  isSameOccasion,
  toFieldErrors,
} from '../src';

/** «Mis fechas especiales» di chi compra (M8-1, ADR-094). */
describe('modulo di una data speciale', () => {
  it('tipo, di chi, giorno, anno facoltativo e promemoria con 7 giorni di preavviso', () => {
    expect(
      buyerOccasionSchema.parse({
        type: 'BIRTHDAY',
        personName: ' Mamá ',
        month: '5',
        day: '14',
        remind: 'on',
      }),
    ).toEqual({
      type: 'BIRTHDAY',
      label: null,
      personName: 'Mamá',
      month: 5,
      day: 14,
      year: null,
      remind: true,
      remindDaysBefore: 7,
    });
  });

  it('il giorno deve esistere; una data personalizzata vuole il nome; preavviso fino a 60', () => {
    const parsed = buyerOccasionSchema.safeParse({
      type: 'CUSTOM',
      month: '4',
      day: '31',
      remindDaysBefore: '61',
    });
    expect(parsed.success).toBe(false);
    expect(toFieldErrors(parsed.error!)).toMatchObject({
      remindDaysBefore: 'out_of_range',
    });
    const custom = buyerOccasionSchema.safeParse({ type: 'CUSTOM', month: '4', day: '31' });
    expect(toFieldErrors(custom.error!)).toEqual({ day: 'invalid_date', label: 'required' });
    expect(BUYER_OCCASION_LIMITS.remindDaysMax).toBe(60);
    expect(BUYER_OCCASION_LIMITS.perBuyer).toBe(30);
  });

  it('senza la casella il promemoria è spento', () => {
    expect(buyerOccasionSchema.parse({ type: 'ANNIVERSARY', month: '2', day: '29' }).remind).toBe(
      false,
    );
  });
});

describe('la stessa data', () => {
  const date = {
    type: 'BIRTHDAY',
    label: null,
    personName: 'Mamá',
    month: 5,
    day: 14,
  } as const;

  it('senza badare a maiuscole, accenti e spazi del nome', () => {
    expect(isSameOccasion(date, { ...date, personName: '  mama ' })).toBe(true);
    expect(isSameOccasion(date, { ...date, personName: 'Papá' })).toBe(false);
    expect(isSameOccasion(date, { ...date, day: 15 })).toBe(false);
    expect(isSameOccasion(date, { ...date, type: 'ANNIVERSARY' })).toBe(false);
    expect(isSameOccasion({ ...date, personName: null }, { ...date, personName: '' })).toBe(true);
  });

  it('una data personalizzata è la stessa solo con lo stesso nome', () => {
    const custom = { ...date, type: 'CUSTOM', label: 'Día de las madres' } as const;
    expect(isSameOccasion(custom, { ...custom, label: 'dia de las MADRES' })).toBe(true);
    expect(isSameOccasion(custom, { ...custom, label: 'Graduación' })).toBe(false);
  });
});

describe('promemoria del giorno', () => {
  const today = { year: 2027, month: 5, day: 7 };

  it('parte quando la data cade entro il preavviso, oggi compreso, e solo con «Recordármela»', () => {
    const due = dueBuyerReminders(
      [
        { id: 'a', month: 5, day: 14, remindDaysBefore: 7, remind: true },
        { id: 'b', month: 5, day: 14, remindDaysBefore: 7, remind: false },
        { id: 'c', month: 5, day: 15, remindDaysBefore: 7, remind: true },
        { id: 'd', month: 5, day: 7, remindDaysBefore: 0, remind: true },
      ],
      today,
    );
    expect(due.map((entry) => [entry.occasion.id, entry.daysUntil])).toEqual([
      ['a', 7],
      ['d', 0],
    ]);
  });

  it('il 29 febbraio, in un anno non bisestile, cade il 28', () => {
    const [due] = dueBuyerReminders(
      [{ id: 'leap', month: 2, day: 29, remindDaysBefore: 7, remind: true }],
      { year: 2027, month: 2, day: 21 },
    );
    expect(due?.date).toEqual({ year: 2027, month: 2, day: 28 });
  });

  it('a fine anno guarda la data di gennaio dell’anno dopo', () => {
    const [due] = dueBuyerReminders(
      [{ id: 'new-year', month: 1, day: 3, remindDaysBefore: 10, remind: true }],
      { year: 2026, month: 12, day: 28 },
    );
    expect(due?.date).toEqual({ year: 2027, month: 1, day: 3 });
    expect(due?.daysUntil).toBe(6);
  });
});
