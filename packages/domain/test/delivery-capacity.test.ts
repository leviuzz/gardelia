import { describe, expect, it } from 'vitest';
import {
  addDays,
  capacityProblem,
  capacityWarning,
  dayIsFull,
  dayLimits,
  deliveryDayPlanFromForm,
  deliveryDayPlanProblem,
  deliveryDayPlanSchema,
  deliverySettingsSchema,
  deliveryWindowSchema,
  deliveryZoneKm,
  firstOrderableDate,
  orderCalendar,
  quoteDeliveryFee,
  toFieldErrors,
  windowIsFull,
  type CapacityState,
  type MarketplaceDayRules,
} from '../src/index';

/** Capienza degli ordini, giorni preparati e zona di consegna (marketplace M4-2, ADR-093). */

// Martedì 1 dicembre 2026, alle 8 nel fuso della fioreria.
const TODAY = { year: 2026, month: 12, day: 1 };
const TOMORROW = addDays(TODAY, 1);
const MORNING = { id: '0190a8e4-0000-7000-8000-000000000001', startMinutes: 540, endMinutes: 720 };
const AFTERNOON = {
  id: '0190a8e4-0000-7000-8000-000000000002',
  startMinutes: 900,
  endMinutes: 1080,
};
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const rules: MarketplaceDayRules = {
  today: TODAY,
  minLeadDays: 0,
  closedWeekdays: [],
  nowMinutes: 8 * 60,
};

function state(
  overrides: Partial<CapacityState['rules']> = {},
  loads: CapacityState['loads'] = [],
) {
  return {
    rules: {
      daily: null,
      windows: [
        { ...MORNING, capacity: 2 },
        { ...AFTERNOON, capacity: null },
      ],
      plans: [],
      ...overrides,
    },
    loads,
  } satisfies CapacityState;
}

const load = (
  date: typeof TODAY,
  total: number,
  windows: { startMinutes: number; endMinutes: number; count: number }[] = [],
) => ({ date, total, windows });

describe('i limiti di un giorno', () => {
  it('quelli di sempre, oppure quelli del giorno preparato al posto loro', () => {
    const plain = state({ daily: 20 });
    expect(dayLimits(plain.rules, TOMORROW).planned).toBe(false);
    expect(dayLimits(plain.rules, TOMORROW).daily).toBe(20);
    expect(dayLimits(plain.rules, TOMORROW).window(MORNING)).toBe(2);
    expect(dayLimits(plain.rules, TOMORROW).window(AFTERNOON)).toBeNull();

    const planned = state({
      daily: 20,
      plans: [{ date: TOMORROW, daily: 80, windows: [{ windowId: AFTERNOON.id, capacity: 30 }] }],
    });
    const limits = dayLimits(planned.rules, TOMORROW);
    expect(limits.planned).toBe(true);
    expect(limits.daily).toBe(80);
    // La fascia del mattino non è nel giorno preparato: quel giorno è senza limite.
    expect(limits.window(MORNING)).toBeNull();
    expect(limits.window(AFTERNOON)).toBe(30);
    // Un orario che non è una fascia della fioreria non ha limiti.
    expect(limits.window({ startMinutes: 600, endMinutes: 660 })).toBeNull();
    // Gli altri giorni restano quelli di sempre.
    expect(dayLimits(planned.rules, TODAY).daily).toBe(20);
  });
});

describe('giorno e fascia pieni', () => {
  it('il giorno conta tutto, la fascia solo il suo orario; prima il giorno', () => {
    const today = state({ daily: 3 }, [
      load(TODAY, 2, [{ startMinutes: 540, endMinutes: 720, count: 2 }]),
    ]);
    expect(dayIsFull(today, TODAY)).toBe(false);
    expect(windowIsFull(today, TODAY, MORNING)).toBe(true);
    expect(windowIsFull(today, TODAY, AFTERNOON)).toBe(false);
    expect(capacityProblem(today, TODAY, MORNING)).toBe('window_full');
    expect(capacityProblem(today, TODAY, AFTERNOON)).toBeNull();
    // «A qualsiasi ora» guarda solo il giorno.
    expect(capacityProblem(today, TODAY, null)).toBeNull();

    const full = state({ daily: 2 }, [load(TODAY, 2)]);
    expect(dayIsFull(full, TODAY)).toBe(true);
    expect(capacityProblem(full, TODAY, AFTERNOON)).toBe('day_full');
    expect(capacityProblem(full, TODAY, null)).toBe('day_full');
    // Un giorno senza ordini non è mai pieno; senza limiti nemmeno.
    expect(dayIsFull(full, TOMORROW)).toBe(false);
    expect(dayIsFull(state({}, [load(TODAY, 500)]), TODAY)).toBe(false);
  });

  it("l'avviso del banco dice quanti e su quanti", () => {
    const busy = state({ daily: 5 }, [
      load(TODAY, 3, [{ startMinutes: 540, endMinutes: 720, count: 2 }]),
    ]);
    expect(capacityWarning(busy, TODAY, MORNING)).toEqual({
      kind: 'window',
      count: 2,
      capacity: 2,
    });
    expect(capacityWarning(busy, TODAY, AFTERNOON)).toBeNull();
    expect(capacityWarning(busy, TODAY, null)).toBeNull();
    const fullDay = state({ daily: 3 }, [load(TODAY, 3)]);
    expect(capacityWarning(fullDay, TODAY, null)).toEqual({ kind: 'day', count: 3, capacity: 3 });
    expect(capacityWarning(fullDay, TOMORROW, MORNING)).toBeNull();
  });
});

describe('il calendario di chi compra con la capienza', () => {
  const windows = [
    { ...MORNING, weekdays: EVERY_DAY },
    { ...AFTERNOON, weekdays: EVERY_DAY },
  ];

  it('un giorno pieno è spento; una fascia piena resta con «full»', () => {
    const capacity = state({ daily: 4 }, [
      load(TODAY, 4),
      load(TOMORROW, 2, [{ startMinutes: 540, endMinutes: 720, count: 2 }]),
    ]);
    const days = orderCalendar(rules, windows, capacity);
    expect(days[0]).toMatchObject({ status: 'full', windows: [] });
    expect(days[1]!.status).toBe('open');
    expect(days[1]!.windows.map((window) => [window.startMinutes, window.full])).toEqual([
      [540, true],
      [900, false],
    ]);
    // Senza capienza nessuno è pieno.
    expect(orderCalendar(rules, windows)[0]!.status).toBe('open');
    expect(orderCalendar(rules, windows)[1]!.windows.every((window) => !window.full)).toBe(true);
  });

  it('il primo giorno della vetrina salta anche i giorni pieni', () => {
    const capacity = state({ daily: 1 }, [load(TODAY, 1), load(TOMORROW, 1)]);
    const { today, ...rest } = rules;
    expect(firstOrderableDate(today, rest)).toEqual(TODAY);
    expect(firstOrderableDate(today, rest, capacity)).toEqual(addDays(TODAY, 2));
  });
});

describe('«Prepara il giorno»', () => {
  it('la data obbligatoria, i limiti facoltativi; le fasce vuote non si salvano', () => {
    const parsed = deliveryDayPlanSchema.parse(
      deliveryDayPlanFromForm([
        ['date', '2027-02-14'],
        ['dailyCapacity', '80'],
        [`capacity.${MORNING.id}`, '30'],
        [`capacity.${AFTERNOON.id}`, ''],
        [`capacity.${MORNING.id}`, '40'],
        ['other', 'x'],
      ]),
    );
    expect(parsed).toEqual({
      date: { year: 2027, month: 2, day: 14 },
      dailyCapacity: 80,
      // Una fascia due volte vale la prima.
      windows: [{ windowId: MORNING.id, capacity: 30 }],
    });
    expect(deliveryDayPlanSchema.parse(deliveryDayPlanFromForm([['date', '2027-02-14']]))).toEqual({
      date: { year: 2027, month: 2, day: 14 },
      dailyCapacity: null,
      windows: [],
    });

    const missing = deliveryDayPlanSchema.safeParse(deliveryDayPlanFromForm([]));
    expect(missing.success).toBe(false);
    // L'errore di una fascia va sul suo campo del modulo, così il dialogo lo mostra accanto a lei.
    const wrongWindow = deliveryDayPlanSchema.safeParse(
      deliveryDayPlanFromForm([
        ['date', '2027-02-14'],
        [`capacity.${MORNING.id}`, '0'],
        [`capacity.${AFTERNOON.id}`, '5'],
      ]),
    );
    expect(wrongWindow.success).toBe(false);
    expect(Object.keys(toFieldErrors(wrongWindow.error!))).toEqual([`capacity.${MORNING.id}`]);
    expect(
      deliveryDayPlanSchema.safeParse({ date: '2027-02-30', dailyCapacity: '', windows: [] })
        .success,
    ).toBe(false);
    expect(
      deliveryDayPlanSchema.safeParse({ date: '2027-02-14', dailyCapacity: '1001', windows: [] })
        .success,
    ).toBe(false);
    expect(
      deliveryDayPlanSchema.safeParse({
        date: '2027-02-14',
        dailyCapacity: '',
        windows: [{ windowId: 'non-un-id', capacity: '3' }],
      }).success,
    ).toBe(false);
  });

  it('da oggi a un anno', () => {
    expect(deliveryDayPlanProblem(TODAY, TODAY)).toBeNull();
    expect(deliveryDayPlanProblem(addDays(TODAY, -1), TODAY)).toBe('delivery_day_plan_past');
    expect(deliveryDayPlanProblem(addDays(TODAY, 365), TODAY)).toBeNull();
    expect(deliveryDayPlanProblem(addDays(TODAY, 366), TODAY)).toBe('delivery_day_plan_too_far');
  });
});

describe('i campi della capienza nelle Impostazioni', () => {
  it('fascia e giorno: vuoto = senza limite, interi nei limiti', () => {
    expect(deliveryWindowSchema.parse({ start: '09:00', end: '12:00' }).capacity).toBeNull();
    expect(
      deliveryWindowSchema.parse({ start: '09:00', end: '12:00', capacity: '6' }).capacity,
    ).toBe(6);
    expect(
      deliveryWindowSchema.safeParse({ start: '09:00', end: '12:00', capacity: '-1' }).success,
    ).toBe(false);
    const settings = deliverySettingsSchema('MXN');
    expect(settings.parse({ defaultFee: '' }).dailyCapacity).toBeNull();
    expect(settings.parse({ defaultFee: '', dailyCapacity: '20' }).dailyCapacity).toBe(20);
    expect(settings.safeParse({ defaultFee: '', dailyCapacity: 'muchos' }).success).toBe(false);
  });
});

describe('una zona di consegna sola', () => {
  const store = { latitude: 21.88, longitude: -102.29 };
  // Circa 0,1 gradi di latitudine ≈ 11 km.
  const at = (km: number) => ({ latitude: 21.88 + km / 111.2, longitude: -102.29 });

  it("l'ultima fascia, se no il raggio; 0 vale «non impostato»", () => {
    expect(deliveryZoneKm({ tiers: [], radiusKm: null })).toBeNull();
    expect(deliveryZoneKm({ tiers: [], radiusKm: 0 })).toBeNull();
    expect(deliveryZoneKm({ tiers: [], radiusKm: 12 })).toBe(12);
    expect(
      deliveryZoneKm({ tiers: [{ maxMeters: 3000 }, { maxMeters: 7500 }], radiusKm: 12 }),
    ).toBe(7.5);
  });

  it('senza fasce, oltre il raggio non si consegna; dentro vale il costo abituale', () => {
    const base = { tiers: [], defaultFeeMinor: 8000, from: store };
    expect(quoteDeliveryFee({ ...base, to: at(4), radiusKm: 5 })).toEqual({
      kind: 'default',
      feeMinor: 8000,
    });
    expect(quoteDeliveryFee({ ...base, to: at(6), radiusKm: 5 })).toMatchObject({
      kind: 'out_of_zone',
      maxKm: 5,
    });
    // Senza raggio (o 0), e senza le due posizioni, il costo abituale.
    expect(quoteDeliveryFee({ ...base, to: at(60), radiusKm: 0 }).kind).toBe('default');
    expect(quoteDeliveryFee({ ...base, to: at(60) }).kind).toBe('default');
    expect(quoteDeliveryFee({ ...base, to: null, radiusKm: 5 }).kind).toBe('default');
    // Con le fasce conta l'ultima fascia, non il raggio.
    expect(
      quoteDeliveryFee({
        tiers: [{ maxMeters: 10_000, feeMinor: 5000 }],
        defaultFeeMinor: 8000,
        from: store,
        to: at(8),
        radiusKm: 5,
      }),
    ).toMatchObject({ kind: 'distance', feeMinor: 5000 });
  });
});
