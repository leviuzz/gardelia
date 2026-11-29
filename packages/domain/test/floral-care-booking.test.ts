import { describe, expect, it } from 'vitest';
import {
  careBookingAnswerSchema,
  careBookingDatesMax,
  careBookingEarliestStart,
  careBookingFirstVisitDate,
  careBookingFirstVisits,
  careBookingPlantCount,
  careBookingPlantRows,
  careBookingPriceFrom,
  careBookingProblem,
  careBookingProposalSchema,
  careBookingSlotAvailable,
  careBookingStartProblem,
  quoteCareBooking,
  sameCareBookingPrice,
  serviceRequestSchema,
  toIsoDate,
  type CalendarDate,
} from '../src/index';

/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090): le regole pure della prenotazione; con M6-2b
 * anche «Fechas que tú eliges» (le date una per una, ognuna con la sua fascia).
 */

const rates = { visitFeeMinor: 45000, careFees: { SMALL: 1000, MEDIUM: 2000, LARGE: 4000 } };
const plants = { plantsSmall: 8, plantsMedium: 0, plantsLarge: 2 };
const day = (year: number, month: number, dayOfMonth: number): CalendarDate => ({
  year,
  month,
  day: dayOfMonth,
});
const SLOT_TUE = { id: '01936f3e-0000-7000-8000-000000000002', weekday: 2 };
const SLOT_THU = { id: '01936f3e-0000-7000-8000-000000000004', weekday: 4 };

describe('piante dichiarate', () => {
  it('righe solo per le misure con piante, nell’ordine chica, mediana, grande', () => {
    expect(careBookingPlantRows(plants)).toEqual([
      { size: 'SMALL', quantity: 8 },
      { size: 'LARGE', quantity: 2 },
    ]);
    expect(careBookingPlantCount(plants)).toBe(10);
    expect(careBookingPlantRows({ plantsSmall: 0, plantsMedium: 0, plantsLarge: 0 })).toEqual([]);
  });
});

describe('prezzo subito', () => {
  it('visita + cura per misura + traslado; al mese con la frequenza', () => {
    const result = quoteCareBooking({
      rates,
      plants,
      travel: { kind: 'in_range', surchargeMinor: 8000, distanceKm: 6.2 },
      frequency: 'MONTHLY_2',
      weekdayCount: 1,
    });
    expect(result).toEqual({
      ok: true,
      quote: {
        plantCount: 10,
        visitFeeMinor: 45000,
        careMinor: 8 * 1000 + 2 * 4000,
        travelSurchargeMinor: 8000,
        perVisitMinor: 45000 + 16000 + 8000,
        monthMinMinor: 2 * 69000,
        monthMaxMinor: 2 * 69000,
        dates: null,
        distanceKm: 6.2,
      },
    });
  });

  it('date scelte a mano: niente prezzo al mese, il totale delle date', () => {
    const result = quoteCareBooking({
      rates,
      plants,
      travel: { kind: 'in_range', surchargeMinor: 8000, distanceKm: 6.2 },
      frequency: 'CUSTOM',
      weekdayCount: 3,
      dateCount: 3,
    });
    expect(result).toMatchObject({
      ok: true,
      quote: {
        perVisitMinor: 69000,
        monthMinMinor: null,
        monthMaxMinor: null,
        dates: { count: 3, totalMinor: 3 * 69000 },
      },
    });
    // Il modulo appena aperto: ancora nessuna data.
    const empty = quoteCareBooking({
      rates,
      plants,
      travel: { kind: 'unknown' },
      frequency: 'CUSTOM',
      weekdayCount: 0,
    });
    expect(empty.ok && empty.quote.dates).toEqual({ count: 0, totalMinor: 0 });
  });

  it('settimanale in due giorni: da 8 a 10 visite al mese', () => {
    const result = quoteCareBooking({
      rates,
      plants: { plantsSmall: 1, plantsMedium: 0, plantsLarge: 0 },
      travel: { kind: 'in_range', surchargeMinor: 0, distanceKm: 1 },
      frequency: 'WEEKLY',
      weekdayCount: 2,
    });
    expect(result.ok && [result.quote.monthMinMinor, result.quote.monthMaxMinor]).toEqual([
      8 * 46000,
      10 * 46000,
    ]);
  });

  it('distanza sconosciuta: traslado 0 da confermare; fuori raggio non si prenota', () => {
    const unknown = quoteCareBooking({
      rates,
      plants,
      travel: { kind: 'unknown' },
      frequency: 'MONTHLY_1',
      weekdayCount: 1,
    });
    expect(unknown).toMatchObject({
      ok: true,
      quote: { travelSurchargeMinor: 0, distanceKm: null, perVisitMinor: 61000 },
    });
    expect(
      quoteCareBooking({
        rates,
        plants,
        travel: { kind: 'out_of_range', distanceKm: 42, maxKm: 20 },
        frequency: 'MONTHLY_1',
        weekdayCount: 1,
      }),
    ).toEqual({ ok: false, error: 'care_out_of_range' });
  });

  it('«desde $X»: la visita con una pianta chica; il prezzo uguale si confronta per visita', () => {
    expect(careBookingPriceFrom(rates)).toBe(46000);
    expect(sameCareBookingPrice({ perVisitMinor: 61000 }, { perVisitMinor: 61000 })).toBe(true);
    expect(sameCareBookingPrice({ perVisitMinor: 61000 }, { perVisitMinor: 62000 })).toBe(false);
  });
});

describe('fasce «Disponible» nel primo mese', () => {
  // Il 1° dicembre 2026 è martedì.
  it('le visite del primo mese: 1, 2 o 4 secondo la frequenza', () => {
    const start = day(2026, 12, 2);
    expect(
      careBookingFirstVisits({ frequency: 'MONTHLY_1', weekday: 2, startDate: start }).map(
        toIsoDate,
      ),
    ).toEqual(['2027-01-05']);
    expect(
      careBookingFirstVisits({ frequency: 'MONTHLY_2', weekday: 2, startDate: start }).map(
        toIsoDate,
      ),
    ).toEqual(['2026-12-15', '2027-01-05']);
    expect(
      careBookingFirstVisits({ frequency: 'WEEKLY', weekday: 2, startDate: start }).map(toIsoDate),
    ).toEqual(['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
  });

  it('libera solo se c’è un posto in ogni visita del primo mese', () => {
    const full = '2026-12-15';
    const free = (date: CalendarDate) => (toIsoDate(date) === full ? 0 : 2);
    expect(
      careBookingSlotAvailable({
        frequency: 'WEEKLY',
        slot: SLOT_TUE,
        startDate: day(2026, 12, 2),
        free,
      }),
    ).toBe(false);
    // Il giovedì non ha quel giorno pieno.
    expect(
      careBookingSlotAvailable({
        frequency: 'WEEKLY',
        slot: SLOT_THU,
        startDate: day(2026, 12, 2),
        free,
      }),
    ).toBe(true);
  });

  it('la prima visita con più fasce è la più vicina', () => {
    expect(
      toIsoDate(
        careBookingFirstVisitDate({
          frequency: 'WEEKLY',
          slots: [SLOT_TUE, SLOT_THU],
          startDate: day(2026, 12, 2),
        })!,
      ),
    ).toBe('2026-12-03');
  });

  it('con le date scelte a mano la prima visita è la prima data', () => {
    expect(
      toIsoDate(
        careBookingFirstVisitDate({
          frequency: 'CUSTOM',
          slots: [SLOT_TUE, SLOT_THU],
          startDate: day(2026, 12, 10),
          customDates: [day(2026, 12, 10), day(2026, 12, 3)],
        })!,
      ),
    ).toBe('2026-12-03');
    expect(
      careBookingFirstVisitDate({
        frequency: 'CUSTOM',
        slots: [],
        startDate: day(2026, 12, 10),
      }),
    ).toBeNull();
  });
});

describe('primo giorno', () => {
  const today = day(2026, 11, 28);

  it('da domani (o dopo, col preavviso) a 90 giorni', () => {
    expect(toIsoDate(careBookingEarliestStart(today, 24))).toBe('2026-11-29');
    expect(toIsoDate(careBookingEarliestStart(today, 48))).toBe('2026-11-30');
    expect(toIsoDate(careBookingEarliestStart(today, 0))).toBe('2026-11-29');
    const earliest = careBookingEarliestStart(today, 48);
    expect(careBookingStartProblem({ startDate: day(2026, 11, 29), today, earliest })).toBe(
      'care_booking_start_too_soon',
    );
    expect(careBookingStartProblem({ startDate: day(2026, 11, 30), today, earliest })).toBeNull();
    expect(careBookingStartProblem({ startDate: day(2027, 2, 26), today, earliest })).toBeNull();
    expect(careBookingStartProblem({ startDate: day(2027, 2, 27), today, earliest })).toBe(
      'care_booking_start_too_far',
    );
  });
});

describe('si può mandare?', () => {
  const ok = {
    plants,
    frequency: 'WEEKLY' as const,
    offeredFrequencies: ['MONTHLY_1', 'WEEKLY'] as const,
    chosenSlotIds: [SLOT_TUE.id, SLOT_THU.id],
    slots: [
      { ...SLOT_TUE, available: true },
      { ...SLOT_THU, available: true },
    ],
    startDate: day(2026, 12, 2),
    today: day(2026, 11, 28),
    earliest: day(2026, 11, 29),
    hasTerms: true,
    termsAccepted: true,
  };

  it('va bene; ogni problema ha il suo codice', () => {
    expect(careBookingProblem(ok)).toBeNull();
    expect(
      careBookingProblem({ ...ok, plants: { plantsSmall: 0, plantsMedium: 0, plantsLarge: 0 } }),
    ).toBe('care_booking_no_plants');
    expect(careBookingProblem({ ...ok, frequency: 'MONTHLY_2' })).toBe(
      'care_frequency_not_offered',
    );
    // Una fascia scelta che non è della fioreria (o archiviata) non si trova.
    expect(careBookingProblem({ ...ok, slots: [ok.slots[0]!] })).toBe(
      'care_booking_slot_unavailable',
    );
    expect(
      careBookingProblem({
        ...ok,
        frequency: 'MONTHLY_1',
      }),
    ).toBe('care_one_slot');
    expect(
      careBookingProblem({ ...ok, slots: [ok.slots[0]!, { ...SLOT_THU, available: false }] }),
    ).toBe('care_booking_slot_unavailable');
    expect(careBookingProblem({ ...ok, startDate: day(2026, 11, 28) })).toBe(
      'care_booking_start_too_soon',
    );
    expect(careBookingProblem({ ...ok, termsAccepted: false })).toBe('care_booking_terms_required');
    // Senza termini scritti dalla fioreria non c'è niente da accettare.
    expect(careBookingProblem({ ...ok, hasTerms: false, termsAccepted: false })).toBeNull();
    // M6-3: l'assistente si prenota solo se la fioreria lo offre adesso.
    expect(careBookingProblem({ ...ok, assistant: { chosen: true, offered: false } })).toBe(
      'care_booking_assistant_unavailable',
    );
    expect(careBookingProblem({ ...ok, assistant: { chosen: true, offered: true } })).toBeNull();
    expect(careBookingProblem({ ...ok, assistant: { chosen: false, offered: false } })).toBeNull();
  });
});

describe('date scelte a mano dalla vetrina (M6-2b)', () => {
  // Oggi sabato 28/11/2026; col preavviso di 48 ore il primo giorno possibile è lunedì 30.
  const today = day(2026, 11, 28);
  const earliest = careBookingEarliestStart(today, 48);
  const dates = [
    { date: day(2026, 12, 1), slotId: SLOT_TUE.id, available: true },
    { date: day(2026, 12, 3), slotId: SLOT_THU.id, available: true },
    { date: day(2026, 12, 8), slotId: SLOT_TUE.id, available: true },
  ];
  const ok = {
    plants,
    frequency: 'CUSTOM' as const,
    offeredFrequencies: ['MONTHLY_1', 'CUSTOM'] as const,
    // Le fasce delle date (una volta sola ciascuna), trovate fra quelle attive della fioreria.
    chosenSlotIds: [SLOT_TUE.id, SLOT_THU.id, SLOT_TUE.id],
    slots: [
      { ...SLOT_TUE, available: false },
      { ...SLOT_THU, available: false },
    ],
    startDate: day(2026, 12, 1),
    customDates: dates,
    today,
    earliest,
    hasTerms: false,
    termsAccepted: false,
  };

  it('fino a 12 mesi da oggi', () => {
    expect(toIsoDate(careBookingDatesMax(today))).toBe('2027-11-28');
    expect(toIsoDate(careBookingDatesMax(day(2027, 2, 28)))).toBe('2028-02-28');
  });

  it('va bene con un posto in ogni data: la disponibilità delle fasce non conta', () => {
    expect(careBookingProblem(ok)).toBeNull();
  });

  it('ogni problema delle date ha il suo codice', () => {
    expect(careBookingProblem({ ...ok, customDates: [] })).toBe('care_dates_required');
    expect(careBookingProblem({ ...ok, offeredFrequencies: ['MONTHLY_1'] })).toBe(
      'care_frequency_not_offered',
    );
    // Domenica 29: dopo oggi ma prima del preavviso; venerdì 27: già passato.
    expect(
      careBookingProblem({
        ...ok,
        customDates: [{ date: day(2026, 11, 29), slotId: SLOT_TUE.id, available: true }],
      }),
    ).toBe('care_date_too_soon');
    expect(
      careBookingProblem({
        ...ok,
        customDates: [{ date: day(2026, 11, 27), slotId: SLOT_TUE.id, available: true }],
      }),
    ).toBe('care_date_past');
    expect(
      careBookingProblem({
        ...ok,
        customDates: [{ date: day(2027, 11, 30), slotId: SLOT_TUE.id, available: true }],
      }),
    ).toBe('care_date_too_far');
    // Il martedì 1° con la fascia del giovedì.
    expect(
      careBookingProblem({
        ...ok,
        customDates: [{ date: day(2026, 12, 1), slotId: SLOT_THU.id, available: true }],
      }),
    ).toBe('care_slot_weekday');
    // Una fascia che non è della fioreria (o archiviata) non si trova.
    expect(careBookingProblem({ ...ok, slots: [ok.slots[0]!] })).toBe(
      'care_booking_slot_unavailable',
    );
    expect(
      careBookingProblem({
        ...ok,
        customDates: [dates[0]!, { ...dates[1]!, available: false }],
      }),
    ).toBe('care_booking_date_unavailable');
    expect(careBookingProblem({ ...ok, hasTerms: true })).toBe('care_booking_terms_required');
  });

  it('il modulo della richiesta: le date al posto di fasce e primo giorno', () => {
    const schema = serviceRequestSchema(
      { kind: 'CARE', askDate: false, askAddress: false },
      'MX',
      'MXN',
    );
    const base = {
      kind: 'CARE',
      contactPhone: '5512345678',
      submitKey: '01936f3e-0000-7000-8000-0000000000aa',
      plantsSmall: '3',
      frequency: 'CUSTOM',
    };
    const parsed = schema.safeParse({
      ...base,
      customDates: [`2026-12-08|${SLOT_TUE.id}`, `2026-12-01|${SLOT_TUE.id}`],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && 'customDates' in parsed.data && parsed.data.customDates).toEqual([
      { date: day(2026, 12, 1), slotId: SLOT_TUE.id },
      { date: day(2026, 12, 8), slotId: SLOT_TUE.id },
    ]);
    const missing = schema.safeParse(base);
    expect(missing.success).toBe(false);
    expect(missing.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['customDates', 'care_dates_required'],
    ]);
    // Un giorno ripetuto.
    expect(
      schema.safeParse({
        ...base,
        customDates: [`2026-12-01|${SLOT_TUE.id}`, `2026-12-01|${SLOT_THU.id}`],
      }).error?.issues[0]?.message,
    ).toBe('care_date_repeated');
    // Più di 12 date.
    const many = Array.from(
      { length: 13 },
      (_, index) => `2027-01-${String(index + 1).padStart(2, '0')}|${SLOT_TUE.id}`,
    );
    expect(schema.safeParse({ ...base, customDates: many }).error?.issues[0]?.message).toBe(
      'too_many_items',
    );
    // Le altre frequenze vogliono ancora fasce e primo giorno.
    const weekly = schema.safeParse({ ...base, frequency: 'WEEKLY' });
    expect(weekly.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'slotIds',
      'startDate',
    ]);
  });
});

describe('proposta e risposta', () => {
  it('la proposta vuole fascia e primo giorno; la risposta il giro', () => {
    expect(
      careBookingProposalSchema('WEEKLY').parse({
        slotIds: SLOT_TUE.id,
        startDate: '2026-12-08',
        message: ' Ese día ya no tenemos lugar. ',
      }),
    ).toMatchObject({ slotIds: [SLOT_TUE.id], message: 'Ese día ya no tenemos lugar.' });
    expect(careBookingProposalSchema('WEEKLY').safeParse({ slotIds: '' }).success).toBe(false);
    // Con le date scelte a mano la fioreria propone altre date.
    expect(
      careBookingProposalSchema('CUSTOM').parse({
        customDates: [`2026-12-10|${SLOT_THU.id}`],
      }),
    ).toMatchObject({ customDates: [{ date: day(2026, 12, 10), slotId: SLOT_THU.id }] });
    expect(
      careBookingProposalSchema('CUSTOM').safeParse({
        slotIds: SLOT_TUE.id,
        startDate: '2026-12-08',
      }).error?.issues[0]?.message,
    ).toBe('care_dates_required');
    expect(careBookingAnswerSchema.parse({ round: '2', reason: '' })).toEqual({
      round: 2,
      reason: null,
    });
    expect(careBookingAnswerSchema.safeParse({ round: '0' }).success).toBe(false);
    expect(careBookingAnswerSchema.safeParse({ round: '1', reason: 'x'.repeat(301) }).success).toBe(
      false,
    );
  });
});
