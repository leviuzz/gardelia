import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SAME_DAY_CUTOFF_MINUTES,
  DELIVERY_CLOSURE_LIMITS,
  MARKETPLACE_ORDER_LIMITS,
  addDays,
  closureOn,
  dayOfWeek,
  deliveryClosureProblem,
  deliveryClosureSchema,
  deliveryWindowEditSchema,
  deliveryWindowSchema,
  firstOrderableDate,
  fulfillmentFlags,
  fulfillmentModesProblem,
  marketplaceDateProblem,
  marketplaceWindowProblem,
  onlineOrderSettingsSchema,
  orderCalendar,
  pendingOrderDeadline,
  storeFulfillment,
  toFieldErrors,
  windowsOn,
  windowsOnWeekday,
  zonedClock,
  type CalendarDate,
  type MarketplaceDayRules,
} from '../src/index';

/**
 * Il calendario delle consegne (marketplace M4-1, ADR-093): fasce per giorno della settimana,
 * chiusure per data, ora limite per gli ordini di oggi, il calendario dei 60 giorni, i giorni per
 * accettare della fioreria e i modi di consegna.
 */

// Martedì 1 dicembre 2026.
const TUESDAY: CalendarDate = { year: 2026, month: 12, day: 1 };
const morning = { startMinutes: 9 * 60, endMinutes: 12 * 60, weekdays: [0, 1, 2, 3, 4, 5, 6] };
const saturdayOnly = { startMinutes: 10 * 60, endMinutes: 13 * 60, weekdays: [6] };
const afternoon = { startMinutes: 15 * 60, endMinutes: 18 * 60, weekdays: [1, 2, 3, 4, 5] };

const rules = (overrides: Partial<MarketplaceDayRules> = {}): MarketplaceDayRules => ({
  today: TUESDAY,
  minLeadDays: 0,
  closedWeekdays: [0],
  closures: [],
  nowMinutes: 11 * 60,
  sameDayCutoffMinutes: DEFAULT_SAME_DAY_CUTOFF_MINUTES,
  ...overrides,
});

describe('l’ora della fioreria', () => {
  it('oggi e i minuti nel fuso della fioreria, anche a cavallo della mezzanotte', () => {
    // Città del Messico: UTC-6 tutto l'anno.
    expect(zonedClock(new Date('2026-12-01T20:30:00Z'), 'America/Mexico_City')).toEqual({
      today: TUESDAY,
      minutes: 14 * 60 + 30,
    });
    expect(zonedClock(new Date('2026-12-02T05:59:00Z'), 'America/Mexico_City')).toEqual({
      today: TUESDAY,
      minutes: 23 * 60 + 59,
    });
    expect(zonedClock(new Date('2026-12-02T06:00:00Z'), 'America/Mexico_City')).toEqual({
      today: addDays(TUESDAY, 1),
      minutes: 0,
    });
  });
});

describe('le fasce per giorno della settimana', () => {
  it('in un giorno valgono solo le fasce di quel giorno, in ordine di orario', () => {
    const saturday = addDays(TUESDAY, 4);
    expect(dayOfWeek(saturday)).toBe(6);
    expect(windowsOn([afternoon, saturdayOnly, morning], saturday)).toEqual([
      morning,
      saturdayOnly,
    ]);
    expect(windowsOn([afternoon, saturdayOnly, morning], TUESDAY)).toEqual([morning, afternoon]);
    // M7-1: le stesse fasce per un giorno della settimana («Flores cada semana»).
    expect(windowsOnWeekday([afternoon, saturdayOnly, morning], 6)).toEqual([
      morning,
      saturdayOnly,
    ]);
    expect(windowsOnWeekday([afternoon, saturdayOnly, morning], 2)).toEqual([morning, afternoon]);
    expect(windowsOnWeekday([saturdayOnly], 9)).toEqual([]);
  });

  it('«Cambia»: almeno un giorno, senza doppioni; la capienza facoltativa', () => {
    expect(deliveryWindowEditSchema.parse({ weekdays: ['5', '5', '1'] })).toEqual({
      weekdays: [1, 5],
      capacity: null,
    });
    // Senza il campo valgono tutti i giorni (chi chiama senza giorni, le fasce di prima)…
    expect(deliveryWindowEditSchema.parse({}).weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // …ma tutti i giorni tolti sono un errore, non «tutti i giorni».
    for (const empty of [[], '']) {
      const result = deliveryWindowEditSchema.safeParse({ weekdays: empty });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe('delivery_window_no_days');
      expect(
        deliveryWindowSchema.safeParse({ start: '09:00', end: '12:00', weekdays: empty }).success,
      ).toBe(false);
    }
    expect(deliveryWindowEditSchema.parse({ capacity: ' 6 ' }).capacity).toBe(6);
    expect(deliveryWindowEditSchema.safeParse({ capacity: '0' }).success).toBe(false);
    expect(deliveryWindowEditSchema.safeParse({ capacity: '201' }).success).toBe(false);
    expect(deliveryWindowEditSchema.safeParse({ capacity: '2.5' }).success).toBe(false);
  });

  it('una fascia di un altro giorno, o già iniziata oggi, non si sceglie', () => {
    expect(marketplaceWindowProblem(TUESDAY, saturdayOnly, rules())).toBe('not_that_day');
    // Sono le 11: la fascia delle 9 è iniziata, quella delle 15 no.
    expect(marketplaceWindowProblem(TUESDAY, morning, rules())).toBe('started');
    expect(marketplaceWindowProblem(TUESDAY, afternoon, rules())).toBeNull();
    // All'ora esatta di inizio è già iniziata.
    expect(marketplaceWindowProblem(TUESDAY, afternoon, rules({ nowMinutes: 15 * 60 }))).toBe(
      'started',
    );
    // Domani la fascia del mattino c'è.
    expect(marketplaceWindowProblem(addDays(TUESDAY, 1), morning, rules())).toBeNull();
  });
});

describe('le chiusure per data', () => {
  const christmas = {
    startDate: { year: 2026, month: 12, day: 24 },
    endDate: { year: 2026, month: 12, day: 26 },
  };

  it('il primo e l’ultimo giorno sono compresi', () => {
    expect(closureOn([christmas], { year: 2026, month: 12, day: 23 })).toBeNull();
    expect(closureOn([christmas], { year: 2026, month: 12, day: 24 })).toBe(christmas);
    expect(closureOn([christmas], { year: 2026, month: 12, day: 26 })).toBe(christmas);
    expect(closureOn([christmas], { year: 2026, month: 12, day: 27 })).toBeNull();
  });

  it('il modulo: dal–al in ordine, al massimo 92 giorni, con la nota', () => {
    expect(
      deliveryClosureSchema.parse({
        startDate: '2026-12-24',
        endDate: '2026-12-24',
        note: '  Navidad  ',
      }),
    ).toEqual({ startDate: christmas.startDate, endDate: christmas.startDate, note: 'Navidad' });
    const reversed = deliveryClosureSchema.safeParse({
      startDate: '2026-12-26',
      endDate: '2026-12-24',
      note: 'Navidad',
    });
    expect(reversed.success ? null : toFieldErrors(reversed.error)).toMatchObject({
      endDate: 'delivery_closure_range',
    });
    const long = deliveryClosureSchema.safeParse({
      startDate: '2027-01-01',
      endDate: toIsoDay(addDays({ year: 2027, month: 1, day: 1 }, DELIVERY_CLOSURE_LIMITS.maxDays)),
      note: 'Remodelación',
    });
    expect(long.success ? null : toFieldErrors(long.error)).toMatchObject({
      endDate: 'delivery_closure_too_long',
    });
    const noNote = deliveryClosureSchema.safeParse({
      startDate: '2026-12-24',
      endDate: '2026-12-24',
      note: ' ',
    });
    expect(noNote.success ? null : toFieldErrors(noNote.error)).toMatchObject({ note: 'required' });
  });

  it('comincia da oggi in poi ed entro un anno', () => {
    expect(deliveryClosureProblem(christmas, TUESDAY)).toBeNull();
    expect(
      deliveryClosureProblem({ startDate: addDays(TUESDAY, -1), endDate: TUESDAY }, TUESDAY),
    ).toEqual({ field: 'startDate', code: 'delivery_closure_past' });
    expect(
      deliveryClosureProblem(
        { startDate: TUESDAY, endDate: addDays(TUESDAY, DELIVERY_CLOSURE_LIMITS.horizonDays + 1) },
        TUESDAY,
      ),
    ).toEqual({ field: 'endDate', code: 'delivery_closure_too_far' });
  });
});

describe('le regole del giorno', () => {
  it('una chiusura per data blocca come un giorno chiuso', () => {
    const closures = [{ startDate: addDays(TUESDAY, 2), endDate: addDays(TUESDAY, 3) }];
    expect(marketplaceDateProblem(addDays(TUESDAY, 2), rules({ closures }))).toBe('closed_date');
    expect(marketplaceDateProblem(addDays(TUESDAY, 4), rules({ closures }))).toBeNull();
  });

  it('oggi si ordina fino all’ora limite, non dopo', () => {
    const limit = DEFAULT_SAME_DAY_CUTOFF_MINUTES;
    expect(marketplaceDateProblem(TUESDAY, rules({ nowMinutes: limit - 1 }))).toBeNull();
    expect(marketplaceDateProblem(TUESDAY, rules({ nowMinutes: limit }))).toBe('past_cutoff');
    // Domani non conta l'ora di oggi; senza ora limite oggi resta aperto.
    expect(marketplaceDateProblem(addDays(TUESDAY, 1), rules({ nowMinutes: 1400 }))).toBeNull();
    expect(
      marketplaceDateProblem(TUESDAY, rules({ nowMinutes: 1400, sameDayCutoffMinutes: null })),
    ).toBeNull();
    // Con un giorno di anticipo oggi è comunque troppo presto.
    expect(marketplaceDateProblem(TUESDAY, rules({ minLeadDays: 1 }))).toBe('too_soon');
  });

  it('il primo giorno salta oggi dopo l’ora limite, le chiusure e i giorni chiusi', () => {
    expect(firstOrderableDate(TUESDAY, rules({ nowMinutes: 10 * 60 }))).toEqual(TUESDAY);
    expect(firstOrderableDate(TUESDAY, rules({ nowMinutes: 15 * 60 }))).toEqual(
      addDays(TUESDAY, 1),
    );
    // Chiuso da mercoledì a sabato, e la domenica è un giorno chiuso: il primo è lunedì.
    const closures = [{ startDate: addDays(TUESDAY, 1), endDate: addDays(TUESDAY, 4) }];
    expect(firstOrderableDate(TUESDAY, rules({ nowMinutes: 15 * 60, closures }))).toEqual(
      addDays(TUESDAY, 6),
    );
  });
});

describe('il calendario di chi compra', () => {
  it('60 giorni con lo stato e le fasce di ciascuno', () => {
    const closures = [{ startDate: addDays(TUESDAY, 2), endDate: addDays(TUESDAY, 2) }];
    const days = orderCalendar(rules({ closures }), [morning, saturdayOnly, afternoon]);
    expect(days).toHaveLength(MARKETPLACE_ORDER_LIMITS.scheduleDaysMax + 1);
    // Oggi alle 11: aperto, ma solo la fascia del pomeriggio (quella del mattino è iniziata).
    // Senza capienza (M4-2) nessuna fascia è piena.
    const free = <T>(window: T) => ({ ...window, full: false });
    expect(days[0]).toEqual({ date: TUESDAY, status: 'open', windows: [free(afternoon)] });
    expect(days[1]).toEqual({
      date: addDays(TUESDAY, 1),
      status: 'open',
      windows: [free(morning), free(afternoon)],
    });
    expect(days[2]?.status).toBe('closed');
    expect(days[2]?.windows).toEqual([]);
    // Sabato: la fascia del sabato e quella di tutti i giorni; domenica chiusa.
    expect(days[4]?.windows).toEqual([free(morning), free(saturdayOnly)]);
    expect(days[5]?.status).toBe('closed');
  });

  it('oggi dopo l’ora limite e i giorni prima dell’anticipo si dicono', () => {
    const late = orderCalendar(rules({ nowMinutes: 15 * 60 }), [morning]);
    expect(late[0]).toEqual({ date: TUESDAY, status: 'past_cutoff', windows: [] });
    const lead = orderCalendar(rules({ minLeadDays: 2 }), [morning]);
    expect(lead.slice(0, 3).map((day) => day.status)).toEqual(['too_soon', 'too_soon', 'open']);
  });

  it('ogni giorno aperto è uno che l’invio accetta, e così le sue fasce', () => {
    const all = rules({
      closures: [{ startDate: addDays(TUESDAY, 10), endDate: addDays(TUESDAY, 20) }],
      closedWeekdays: [0, 3],
    });
    for (const day of orderCalendar(all, [morning, saturdayOnly, afternoon])) {
      expect(marketplaceDateProblem(day.date, all) === null).toBe(day.status === 'open');
      for (const window of day.windows) {
        expect(marketplaceWindowProblem(day.date, window, all)).toBeNull();
      }
    }
  });
});

describe('i giorni per accettare della fioreria', () => {
  const order = {
    createdAt: new Date('2026-12-01T16:00:00Z'),
    scheduledDate: addDays(TUESDAY, 10),
  };

  it('1, 2 o 3 giorni dall’invio, sempre entro la fine del giorno di consegna', () => {
    const tz = 'America/Mexico_City';
    expect(pendingOrderDeadline(order, tz, 1).toISOString()).toBe('2026-12-02T16:00:00.000Z');
    expect(pendingOrderDeadline(order, tz, 3).toISOString()).toBe('2026-12-04T16:00:00.000Z');
    // Senza i giorni della fioreria valgono i 3 di sempre.
    expect(pendingOrderDeadline(order, tz).toISOString()).toBe('2026-12-04T16:00:00.000Z');
    // Consegna domani: la fine di domani arriva prima dei 3 giorni.
    const soon = { ...order, scheduledDate: addDays(TUESDAY, 1) };
    expect(pendingOrderDeadline(soon, tz, 3).toISOString()).toBe('2026-12-03T06:00:00.000Z');
  });
});

describe('le impostazioni degli ordini online (M4-1)', () => {
  it('chi chiamava prima, senza i campi nuovi, li lascia com’erano', () => {
    const parsed = onlineOrderSettingsSchema.parse({ ordersEnabled: 'on', minLeadDays: '1' });
    expect(parsed.fulfillment).toBeUndefined();
    expect(parsed.sameDayCutoff).toBeUndefined();
    expect(parsed.acceptDays).toBeUndefined();
  });

  it('modi, ora limite e giorni per accettare dal modulo', () => {
    expect(
      onlineOrderSettingsSchema.parse({
        ordersEnabled: 'on',
        minLeadDays: '0',
        fulfillment: 'pickup',
        sameDayCutoff: '13:30',
        acceptDays: '1',
      }),
    ).toMatchObject({ fulfillment: 'pickup', sameDayCutoff: 13 * 60 + 30, acceptDays: 1 });
    // Con «Per lo stesso giorno» l'ora limite serve.
    const noCutoff = onlineOrderSettingsSchema.safeParse({
      minLeadDays: '0',
      sameDayCutoff: '',
    });
    expect(noCutoff.success ? null : toFieldErrors(noCutoff.error)).toMatchObject({
      sameDayCutoff: 'required',
    });
    const badTime = onlineOrderSettingsSchema.safeParse({
      minLeadDays: '0',
      sameDayCutoff: '25:00',
    });
    expect(badTime.success ? null : toFieldErrors(badTime.error)).toMatchObject({
      sameDayCutoff: 'invalid_time',
    });
    expect(onlineOrderSettingsSchema.safeParse({ minLeadDays: '1', acceptDays: '4' }).success).toBe(
      false,
    );
    expect(
      onlineOrderSettingsSchema.safeParse({ minLeadDays: '1', fulfillment: 'drone' }).success,
    ).toBe(false);
  });

  it('i modi: un campo nel modulo, due nel database; il ritiro vuole l’indirizzo', () => {
    for (const value of ['both', 'delivery', 'pickup'] as const) {
      expect(storeFulfillment(fulfillmentFlags(value))).toBe(value);
    }
    expect(fulfillmentFlags('delivery')).toEqual({ offersDelivery: true, offersPickup: false });
    expect(fulfillmentModesProblem({ offersPickup: true, hasPickupAddress: false })).toBe(
      'store_pickup_needs_address',
    );
    expect(fulfillmentModesProblem({ offersPickup: false, hasPickupAddress: false })).toBeNull();
    expect(fulfillmentModesProblem({ offersPickup: true, hasPickupAddress: true })).toBeNull();
  });
});

function toIsoDay(date: CalendarDate): string {
  return `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}
