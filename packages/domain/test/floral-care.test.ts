import { describe, expect, it } from 'vitest';
import {
  CARE_CUSTOM_LIMITS,
  careAddDatesSchema,
  careContractListFiltersSchema,
  careContractSchema,
  careCustomDatesMax,
  careCustomDatesProblem,
  careCustomMonthRange,
  careCustomMonths,
  isRepeatingCareFrequency,
  careEndSchema,
  careScheduleChangeSchema,
  careTravelForDistance,
  careVisitCancelSchema,
  careVisitMoveSchema,
  findCareServicePreset,
  careScheduleProblem,
  careServiceName,
  careServicePresetNames,
  careSiteContact,
  careSiteContactMatches,
  careServiceSchema,
  CARE_LIMITS,
  CARE_SERVICE_PRESETS,
  parseCareServiceTranslations,
  SUPPORTED_LOCALES,
  careSettingsSchema,
  carePlantSchema,
  careSlotSchema,
  careVisitDates,
  careVisitsPerMonth,
  estimateCareMonth,
  formatSubscriptionNumber,
  nthWeekdayOfMonth,
  pickCareSlot,
  priceCareVisit,
  quoteCareTravel,
  toFieldErrors,
  toIsoDate,
  type CalendarDate,
  type SlotAvailability,
} from '../src/index';

const day = (iso: string): CalendarDate => {
  const [year, month, date] = iso.split('-').map(Number);
  return { year: year!, month: month!, day: date! };
};
const isoList = (dates: readonly CalendarDate[]) => dates.map((date) => toIsoDate(date));

describe('date delle visite (ADR-075)', () => {
  it('trova il 1º e il 3º martes del mese, e nessun 5º se non c’è', () => {
    expect(nthWeekdayOfMonth(2026, 11, 2, 1)).toEqual(day('2026-11-03'));
    expect(nthWeekdayOfMonth(2026, 11, 2, 3)).toEqual(day('2026-11-17'));
    expect(nthWeekdayOfMonth(2026, 11, 2, 5)).toBeNull();
    expect(nthWeekdayOfMonth(2026, 12, 2, 1)).toEqual(day('2026-12-01'));
  });

  it('mensile: le occorrenze dei mesi nell’intervallo, saltando quelle già passate', () => {
    expect(
      isoList(
        careVisitDates({
          frequency: 'MONTHLY_2',
          weekdays: [2],
          from: day('2026-11-24'),
          until: day('2027-01-31'),
        }),
      ),
    ).toEqual(['2026-12-01', '2026-12-15', '2027-01-05', '2027-01-19']);
    expect(
      isoList(
        careVisitDates({
          frequency: 'MONTHLY_1',
          weekdays: [5],
          from: day('2026-11-01'),
          until: day('2026-12-31'),
        }),
      ),
    ).toEqual(['2026-11-06', '2026-12-04']);
  });

  it('settimanale: ogni settimana nei giorni scelti', () => {
    expect(
      isoList(
        careVisitDates({
          frequency: 'WEEKLY',
          weekdays: [2, 4],
          from: day('2026-11-24'),
          until: day('2026-12-06'),
        }),
      ),
    ).toEqual(['2026-11-24', '2026-11-26', '2026-12-01', '2026-12-03']);
    expect(
      careVisitDates({
        frequency: 'WEEKLY',
        weekdays: [2],
        from: day('2026-12-02'),
        until: day('2026-12-01'),
      }),
    ).toEqual([]);
  });

  it('quante visite in un mese: fisse per le mensili, 4 o 5 a settimana per le settimanali', () => {
    expect(careVisitsPerMonth('MONTHLY_1', 1)).toEqual({ min: 1, max: 1 });
    expect(careVisitsPerMonth('MONTHLY_2', 1)).toEqual({ min: 2, max: 2 });
    expect(careVisitsPerMonth('WEEKLY', 2)).toEqual({ min: 8, max: 10 });
  });
});

describe('fasce scelte per un contratto', () => {
  it('mensile: una fascia sola; settimanale: giorni diversi, al massimo tre', () => {
    const tue = { id: 'a', weekday: 2 };
    const thu = { id: 'b', weekday: 4 };
    expect(careScheduleProblem('MONTHLY_2', [tue])).toBeNull();
    expect(careScheduleProblem('MONTHLY_1', [tue, thu])).toBe('care_one_slot');
    expect(careScheduleProblem('WEEKLY', [tue, thu])).toBeNull();
    expect(careScheduleProblem('WEEKLY', [tue, { id: 'c', weekday: 2 }])).toBe(
      'care_repeated_weekday',
    );
    expect(careScheduleProblem('WEEKLY', [])).toBe('required');
  });

  it('date scelte a mano: nessuna fascia del contratto, nessun calendario (M6-2b)', () => {
    expect(careScheduleProblem('CUSTOM', [])).toBeNull();
    expect(careScheduleProblem('CUSTOM', [{ id: 'a', weekday: 2 }])).toBe('care_custom_no_slots');
    expect(
      careVisitDates({
        frequency: 'CUSTOM',
        weekdays: [2],
        from: day('2026-12-01'),
        until: day('2027-01-31'),
      }),
    ).toEqual([]);
    expect(isRepeatingCareFrequency('CUSTOM')).toBe(false);
    expect(isRepeatingCareFrequency('WEEKLY')).toBe(true);
  });
});

describe('date scelte a mano (M6-2b)', () => {
  const TUE = '018f0000-0000-7000-8000-000000000002';
  const THU = '018f0000-0000-7000-8000-000000000004';
  const OLD = '018f0000-0000-7000-8000-000000000009';
  const slots = new Map([
    [TUE, { weekday: 2, active: true }],
    [THU, { weekday: 4, active: true }],
    [OLD, { weekday: 2, active: false }],
  ]);
  const today = day('2026-11-28');
  const check = (date: string, slotId: string, min = today) =>
    careCustomDatesProblem({
      dates: [{ date: day(date), slotId }],
      today,
      min,
      max: careCustomDatesMax(today, CARE_CUSTOM_LIMITS.monthsAhead),
      slots,
    });

  it('fino a 12 mesi: lo stesso giorno, o l’ultimo del mese se non c’è', () => {
    expect(toIsoDate(careCustomDatesMax(today, 12))).toBe('2027-11-28');
    expect(toIsoDate(careCustomDatesMax(day('2027-01-31'), 1))).toBe('2027-02-28');
    expect(toIsoDate(careCustomDatesMax(day('2028-02-29'), 12))).toBe('2029-02-28');
    expect(toIsoDate(careCustomDatesMax(day('2026-12-15'), 1))).toBe('2027-01-15');
  });

  it('ogni data: da oggi a 12 mesi, in una fascia attiva del suo giorno', () => {
    expect(check('2026-12-01', TUE)).toBeNull();
    expect(check('2026-11-27', TUE)).toEqual({
      problem: 'care_date_past',
      date: day('2026-11-27'),
    });
    // Prima del primo giorno possibile ma non passata (il preavviso della prenotazione).
    expect(check('2026-11-29', TUE, day('2026-11-30'))).toMatchObject({
      problem: 'care_date_too_soon',
    });
    expect(check('2027-11-30', TUE)).toMatchObject({ problem: 'care_date_too_far' });
    expect(check('2026-12-01', THU)).toMatchObject({ problem: 'care_slot_weekday' });
    expect(check('2026-12-01', OLD)).toMatchObject({ problem: 'care_date_slot' });
    expect(check('2026-12-01', '018f0000-0000-7000-8000-00000000000f')).toMatchObject({
      problem: 'care_date_slot',
    });
    expect(careCustomDatesProblem({ dates: [], today, min: today, max: today, slots })).toEqual({
      problem: 'care_dates_required',
      date: null,
    });
  });

  it('i mesi delle date: quante visite e il totale; al mese da–a', () => {
    const dates = ['2026-12-01', '2026-12-15', '2027-01-05', '2026-12-29'].map(day);
    expect(careCustomMonths(dates, 50_000)).toEqual([
      { year: 2026, month: 12, visits: 3, totalMinor: 150_000 },
      { year: 2027, month: 1, visits: 1, totalMinor: 50_000 },
    ]);
    expect(careCustomMonthRange(dates, 50_000)).toEqual({ minMinor: 50_000, maxMinor: 150_000 });
    expect(careCustomMonthRange([], 50_000)).toBeNull();
  });

  it('contratto: le date al posto di fasce e primo giorno, in ordine e senza giorni ripetuti', () => {
    const schema = careContractSchema('MX');
    const base = { customerAddressId: '018f0000-0000-7000-8000-000000000001', frequency: 'CUSTOM' };
    // Il modulo manda il primo giorno vuoto: con le date non serve.
    const parsed = schema.parse({
      ...base,
      startDate: '',
      customDates: [`2026-12-15|${TUE}`, `2026-12-03|${THU}`],
    });
    expect(parsed.customDates).toEqual([
      { date: day('2026-12-03'), slotId: THU },
      { date: day('2026-12-15'), slotId: TUE },
    ]);
    expect(parsed.startDate).toBeUndefined();
    expect(parsed.slotIds).toEqual([]);
    const missing = schema.safeParse(base);
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(toFieldErrors(missing.error)).toEqual({ customDates: 'care_dates_required' });
    }
    const repeated = schema.safeParse({
      ...base,
      customDates: [`2026-12-15|${TUE}`, `2026-12-15|${OLD}`],
    });
    expect(repeated.success).toBe(false);
    if (!repeated.success) {
      expect(toFieldErrors(repeated.error).customDates).toBe('care_date_repeated');
    }
    const bad = schema.safeParse({ ...base, customDates: ['2026-12-15|nope'] });
    expect(bad.success).toBe(false);
    const many = Array.from(
      { length: CARE_CUSTOM_LIMITS.datesMax + 1 },
      (_, index) => `2027-01-${String(index + 1).padStart(2, '0')}|${TUE}`,
    );
    const tooMany = schema.safeParse({ ...base, customDates: many });
    expect(tooMany.success).toBe(false);
    if (!tooMany.success) expect(toFieldErrors(tooMany.error).customDates).toBe('too_many_items');
    // Il cambio di calendario verso le date non vuole date: le visite in agenda restano.
    const change = careScheduleChangeSchema.parse({ frequency: 'CUSTOM', customerNotified: 'on' });
    expect(change).toMatchObject({ frequency: 'CUSTOM', customDates: [], customerNotified: true });
    expect(change.startDate).toBeUndefined();
    // «Aggiungi date»: almeno una, con la casella dell'avviso.
    expect(careAddDatesSchema.parse({ customDates: `2026-12-03|${THU}` })).toEqual({
      customDates: [{ date: day('2026-12-03'), slotId: THU }],
      customerNotified: false,
    });
    const none = careAddDatesSchema.safeParse({ customerNotified: 'on' });
    expect(none.success).toBe(false);
    if (!none.success)
      expect(toFieldErrors(none.error)).toEqual({ customDates: 'care_dates_required' });
  });
});

describe('dove va una visita', () => {
  const slot = (iso: string, slotId: string, free: number, startMinutes = 540) =>
    ({ date: day(iso), slotId, free, startMinutes }) satisfies SlotAvailability;

  it('la fascia preferita se ha posto, altrimenti un’altra lo stesso giorno', () => {
    const candidates = [
      slot('2026-12-01', 'morning', 1, 540),
      slot('2026-12-01', 'afternoon', 2, 900),
    ];
    expect(
      pickCareSlot({ date: day('2026-12-01'), preferredSlotId: 'morning', seats: 1, candidates }),
    ).toMatchObject({ slotId: 'morning' });
    expect(
      pickCareSlot({ date: day('2026-12-01'), preferredSlotId: 'morning', seats: 2, candidates }),
    ).toMatchObject({ slotId: 'afternoon' });
  });

  it('poi il giorno più vicino della stessa settimana, mai nel mese dopo', () => {
    expect(
      pickCareSlot({
        date: day('2026-12-15'),
        preferredSlotId: 'morning',
        seats: 1,
        candidates: [
          slot('2026-12-15', 'morning', 0),
          slot('2026-12-17', 'thursday', 1),
          slot('2026-12-16', 'wednesday', 1),
        ],
      }),
    ).toMatchObject({ slotId: 'wednesday' });
    expect(
      pickCareSlot({
        date: day('2026-11-30'),
        preferredSlotId: 'monday',
        seats: 1,
        candidates: [slot('2026-11-30', 'monday', 0), slot('2026-12-01', 'tuesday', 3)],
      }),
    ).toBeNull();
  });
});

describe('distanza e prezzo', () => {
  const shop = { latitude: 21.8818, longitude: -102.2916 };
  const near = { latitude: 21.8818, longitude: -102.2616 };
  const far = { latitude: 21.8818, longitude: -101.9 };

  it('sovrapprezzo dalla fascia; oltre l’ultima vale l’ultima; oltre il raggio no', () => {
    const tiers = [
      { maxMeters: 2_000, feeMinor: 0 },
      { maxMeters: 3_000, feeMinor: 5_000 },
    ];
    expect(quoteCareTravel({ tiers, maxDistanceKm: 20, from: shop, to: near })).toMatchObject({
      kind: 'in_range',
      surchargeMinor: 5_000,
    });
    expect(quoteCareTravel({ tiers, maxDistanceKm: 20, from: shop, to: far })).toMatchObject({
      kind: 'out_of_range',
      maxKm: 20,
    });
    expect(quoteCareTravel({ tiers: [], maxDistanceKm: null, from: shop, to: far })).toMatchObject({
      kind: 'in_range',
      surchargeMinor: 0,
    });
    expect(quoteCareTravel({ tiers, maxDistanceKm: 20, from: null, to: near })).toEqual({
      kind: 'unknown',
    });
  });

  it('una visita: tariffa + sovrapprezzo + care per misura + extra; a parte gli una tantum', () => {
    const result = priceCareVisit({
      visitFeeMinor: 45_000,
      travelSurchargeMinor: 5_000,
      careFees: { SMALL: 1_000, MEDIUM: 2_000, LARGE: 4_000 },
      plants: [
        { size: 'MEDIUM', quantity: 10 },
        { size: 'LARGE', quantity: 2 },
      ],
      extras: [
        { unit: 'PER_VISIT', priceMinor: 3_000 },
        { unit: 'PER_PLANT', priceMinor: 500 },
        { unit: 'ONE_TIME', priceMinor: 10_000 },
      ],
    });
    expect(result).toEqual({
      ok: true,
      price: {
        plantCount: 12,
        visitFeeMinor: 45_000,
        travelSurchargeMinor: 5_000,
        careMinor: 28_000,
        extrasMinor: 9_000,
        perVisitMinor: 87_000,
        oneTimeMinor: 10_000,
      },
    });
    expect(estimateCareMonth(87_000, 'WEEKLY', 2)).toEqual({
      minMinor: 696_000,
      maxMinor: 870_000,
    });
    expect(
      priceCareVisit({
        visitFeeMinor: 999_999_999,
        travelSurchargeMinor: 0,
        careFees: { SMALL: 0, MEDIUM: 0, LARGE: 999_999_999 },
        plants: [{ size: 'LARGE', quantity: 500 }],
        extras: [],
      }),
    ).toEqual({ ok: false, error: 'amount_too_large' });
  });

  it('una distanza già salvata dà lo stesso sovrapprezzo; senza distanza non si sa', () => {
    const tiers = [
      { maxMeters: 2_000, feeMinor: 0 },
      { maxMeters: 5_000, feeMinor: 5_000 },
    ];
    expect(careTravelForDistance({ tiers, maxDistanceKm: 20, distanceKm: 3 })).toEqual({
      kind: 'in_range',
      surchargeMinor: 5_000,
      distanceKm: 3,
    });
    expect(careTravelForDistance({ tiers, maxDistanceKm: 20, distanceKm: 12 })).toMatchObject({
      kind: 'in_range',
      surchargeMinor: 5_000,
    });
    expect(careTravelForDistance({ tiers, maxDistanceKm: 20, distanceKm: 25 })).toEqual({
      kind: 'out_of_range',
      distanceKm: 25,
      maxKm: 20,
    });
    expect(careTravelForDistance({ tiers, maxDistanceKm: null, distanceKm: null })).toEqual({
      kind: 'unknown',
    });
  });

  it('numera i contratti come SUS-0001', () => {
    expect(formatSubscriptionNumber(7)).toBe('SUS-0007');
  });
});

describe('moduli di Floral Care', () => {
  it('impostazioni: frequenze in ordine, care vuoto = 0, almeno una frequenza', () => {
    const parsed = careSettingsSchema('MXN').parse({
      visitFee: '450',
      careFeeMedium: '20',
      frequencies: ['WEEKLY', 'CUSTOM', 'MONTHLY_2'],
      maxDistanceKm: '',
      minNoticeHours: '24',
      missedVisitPolicy: 'COUNTS',
      deadPlantPolicy: 'QUOTE',
      termsText: '',
    });
    expect(parsed).toMatchObject({
      visitFee: 45_000,
      careFeeSmall: 0,
      careFeeMedium: 2_000,
      // Nell'ordine dell'offerta, «Date scelte a mano» per ultima.
      frequencies: ['MONTHLY_2', 'WEEKLY', 'CUSTOM'],
      maxDistanceKm: null,
      minNoticeHours: 24,
    });
    const missing = careSettingsSchema('MXN').safeParse({
      visitFee: '450',
      minNoticeHours: '24',
      missedVisitPolicy: 'COUNTS',
      deadPlantPolicy: 'QUOTE',
    });
    expect(missing.success).toBe(false);
    if (!missing.success) expect(toFieldErrors(missing.error).frequencies).toBe('required');
  });

  it('servizio extra con prezzo; incluso senza prezzo', () => {
    const schema = careServiceSchema('MXN');
    const extra = schema.safeParse({ name: 'Trasplante', pricing: 'EXTRA', unit: 'PER_PLANT' });
    expect(extra.success).toBe(false);
    if (!extra.success) expect(toFieldErrors(extra.error).price).toBe('required');
    expect(
      schema.parse({ name: 'Riego', pricing: 'INCLUDED', unit: 'ONE_TIME', price: '50' }),
    ).toMatchObject({ price: 0, unit: 'PER_VISIT' });
  });

  it('fascia in ordine e con capienza; pianta con quantità e misura', () => {
    const slot = careSlotSchema.safeParse({
      weekday: '2',
      start: '12:00',
      end: '09:00',
      capacity: '2',
    });
    expect(slot.success).toBe(false);
    if (!slot.success) expect(toFieldErrors(slot.error).end).toBe('invalid_time_window');
    expect(
      careSlotSchema.parse({ weekday: '2', start: '09:00', end: '12:00', capacity: '2' }),
    ).toEqual({ weekday: 2, start: 540, end: 720, capacity: 2 });
    expect(
      carePlantSchema.parse({
        name: 'Potos en jardinera',
        canonicalFlowerId: '',
        quantity: '12',
        size: 'SMALL',
        light: 'MEDIUM',
      }),
    ).toMatchObject({ quantity: 12, size: 'SMALL', canonicalFlowerId: null, light: 'MEDIUM' });
  });

  it('contratto: sede e almeno una fascia; un posto se non si dice', () => {
    const schema = careContractSchema('MX');
    const empty = schema.safeParse({ frequency: 'MONTHLY_2', startDate: '2026-12-01' });
    expect(empty.success).toBe(false);
    if (!empty.success) {
      expect(toFieldErrors(empty.error)).toMatchObject({
        customerAddressId: 'required',
        slotIds: 'required',
      });
    }
    const parsed = schema.parse({
      customerAddressId: '018f0000-0000-7000-8000-000000000001',
      frequency: 'MONTHLY_2',
      slotIds: '018f0000-0000-7000-8000-000000000002',
      startDate: '2026-12-01',
      contactPhone: '449 555 0101',
    });
    expect(parsed).toMatchObject({ seats: 1, slotIds: ['018f0000-0000-7000-8000-000000000002'] });
    expect(parsed.startDate).toEqual(day('2026-12-01'));
  });
});

describe('moduli dei cambi che toccano visite', () => {
  const uuid = '018f0000-0000-7000-8000-000000000002';

  it('la casella "Sí, avisé al cliente" arriva come booleano, assente = false', () => {
    expect(
      careScheduleChangeSchema.parse({
        frequency: 'WEEKLY',
        slotIds: [uuid],
        startDate: '2026-12-01',
        customerNotified: 'on',
      }),
    ).toMatchObject({ customerNotified: true, seats: 1 });
    expect(careEndSchema.parse({ endDate: '2026-12-31' })).toMatchObject({
      customerNotified: false,
    });
  });

  it('spostare chiede giorno e fascia; cancellare chi la toglie (non i motivi del sistema)', () => {
    const move = careVisitMoveSchema.safeParse({ date: '', slotId: '' });
    expect(move.success).toBe(false);
    if (!move.success) {
      // Prima il giorno; con il giorno, la fascia (blocco 2b: o l'ora libera di una extra).
      expect(toFieldErrors(move.error)).toMatchObject({ date: 'required' });
    }
    const noSlot = careVisitMoveSchema.safeParse({ date: '2026-12-03', slotId: '' });
    expect(noSlot.success).toBe(false);
    if (!noSlot.success) expect(toFieldErrors(noSlot.error)).toEqual({ slotId: 'required' });
    expect(careVisitCancelSchema.parse({ reason: 'SHOP', note: ' Vacaciones ' })).toEqual({
      reason: 'SHOP',
      note: 'Vacaciones',
      noCharge: false,
      customerNotified: false,
    });
    // "No cobrar esta vez" arriva come casella.
    expect(careVisitCancelSchema.parse({ reason: 'CUSTOMER', noCharge: 'on' }).noCharge).toBe(true);
    expect(careVisitCancelSchema.safeParse({ reason: 'SCHEDULE_CHANGE' }).success).toBe(false);
  });

  it('filtri dell’elenco: valori sconosciuti tornano ai predefiniti; proposte per chiave', () => {
    expect(careContractListFiltersSchema.parse({ view: 'x', page: '-3' })).toEqual({
      view: 'active',
      price: null,
      assistant: null,
      q: '',
      page: 1,
    });
    expect(findCareServicePreset('fertilizing')).toMatchObject({ pricing: 'EXTRA' });
    expect(findCareServicePreset('nope')).toBeNull();
  });
});

describe('nomi dei servizi nelle tre lingue (ADR-042)', () => {
  it('ogni servizio della nostra lista ha il nome in tutte le lingue, entro il limite', () => {
    for (const preset of CARE_SERVICE_PRESETS) {
      for (const locale of SUPPORTED_LOCALES) {
        const name = preset.names[locale];
        expect(name.trim().length, `${preset.key} ${locale}`).toBeGreaterThan(0);
        expect(name.length).toBeLessThanOrEqual(CARE_LIMITS.serviceName);
      }
    }
  });

  it('nome principale nella lingua del mercato, le altre come traduzioni', () => {
    const watering = findCareServicePreset('watering')!;
    expect(careServicePresetNames(watering, 'es-MX')).toEqual({
      name: 'Riego',
      translations: { 'it-IT': 'Irrigazione', 'en-US': 'Watering' },
    });
    expect(careServicePresetNames(watering, 'it-IT')).toEqual({
      name: 'Irrigazione',
      translations: { 'es-MX': 'Riego', 'en-US': 'Watering' },
    });
  });

  it('si vede la traduzione della lingua di chi guarda, se no il nome principale', () => {
    const service = { name: 'Riego', translations: { 'it-IT': 'Irrigazione' } };
    expect(careServiceName(service, 'it-IT')).toBe('Irrigazione');
    expect(careServiceName(service, 'en-US')).toBe('Riego');
    expect(careServiceName(service, 'es-MX')).toBe('Riego');
  });

  it('dal database: solo lingue note e testi non vuoti', () => {
    expect(
      parseCareServiceTranslations({ 'it-IT': ' Rinvaso ', 'en-US': '', 'fr-FR': 'Rempotage' }),
    ).toEqual({ 'it-IT': 'Rinvaso' });
    expect(parseCareServiceTranslations(null)).toEqual({});
    expect(parseCareServiceTranslations(['x'])).toEqual({});
  });

  it('modulo: traduzioni facoltative, vuote tolte, non più lunghe del nome', () => {
    const schema = careServiceSchema('MXN');
    expect(
      schema.parse({
        name: 'Trasplante',
        translations: { 'it-IT': ' Rinvaso ', 'en-US': '' },
        pricing: 'INCLUDED',
        unit: 'PER_VISIT',
      }).translations,
    ).toEqual({ 'it-IT': 'Rinvaso' });
    // Senza traduzioni (moduli di prima): nessuna.
    expect(
      schema.parse({ name: 'Riego', pricing: 'INCLUDED', unit: 'PER_VISIT' }).translations,
    ).toEqual({});
    const tooLong = schema.safeParse({
      name: 'Riego',
      translations: { 'it-IT': 'x'.repeat(CARE_LIMITS.serviceName + 1) },
      pricing: 'INCLUDED',
      unit: 'PER_VISIT',
    });
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) {
      expect(toFieldErrors(tooLong.error)).toEqual({ 'translations.it-IT': 'too_long' });
    }
  });
});

describe('«Usa i dati del cliente» nella sede', () => {
  const customer = { name: 'Oficinas Norte', phone: '+524495550101' };

  it('prima il destinatario dell’indirizzo, poi il cliente', () => {
    expect(careSiteContact(customer, null)).toEqual({
      name: 'Oficinas Norte',
      phone: '+524495550101',
    });
    expect(
      careSiteContact(customer, { recipientName: 'Recepción', recipientPhone: '+524495550202' }),
    ).toEqual({ name: 'Recepción', phone: '+524495550202' });
    expect(careSiteContact(customer, { recipientName: '  ', recipientPhone: null })).toEqual({
      name: 'Oficinas Norte',
      phone: '+524495550101',
    });
    expect(careSiteContact({ name: 'Ana', phone: null }, null)).toEqual({
      name: 'Ana',
      phone: null,
    });
  });

  it('parte acceso con i dati vuoti o uguali, spento se sono diversi', () => {
    const proposed = { name: 'Recepción', phone: '+524495550202' };
    expect(careSiteContactMatches({ name: null, phone: null }, proposed)).toBe(true);
    expect(careSiteContactMatches({ name: 'Recepción', phone: '+524495550202' }, proposed)).toBe(
      true,
    );
    expect(careSiteContactMatches({ name: 'Recepción', phone: null }, proposed)).toBe(true);
    expect(careSiteContactMatches({ name: 'Don Luis', phone: null }, proposed)).toBe(false);
    expect(careSiteContactMatches({ name: null, phone: '+524495559999' }, proposed)).toBe(false);
  });
});
