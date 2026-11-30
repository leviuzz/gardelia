import { describe, expect, it } from 'vitest';
import {
  DELIVERY_SUBSCRIPTION_LIMITS,
  addDays,
  addPlannedLoads,
  buyerCanChangeDelivery,
  buyerChangeDeadline,
  dayOfWeek,
  deliveryDayClosed,
  deliverySubscriptionCreateSchema,
  deliverySubscriptionEndSchema,
  deliveriesInClosure,
  firstWeeklyDelivery,
  isSubscriptionOrderDue,
  nextWeeklyDeliveries,
  parseDeliverySubscriptionFilter,
  currentOrNextPause,
  pauseEarliestDate,
  pauseResumeDate,
  pausedDeliveriesBetween,
  pausedOn,
  plannedSubscriptionDeliveries,
  subscriptionDeliveries,
  subscriptionDeliveriesDue,
  subscriptionDeliveryDateSchema,
  subscriptionOrderDay,
  subscriptionPauseProblem,
  subscriptionPauseSchema,
  subscriptionShopSkipSchema,
  toFieldErrors,
  toIsoDate,
  weeklyDeliveryCount,
  weeklyOccurrences,
  weeklyPlanEndDate,
  weeklyPlanFromRequest,
  weeklyPlanProblem,
  weeklyPlanSchema,
  weeklyPlanSummary,
  weeklyScheduleOver,
  weeklySubscriptionDates,
  type CalendarDate,
  type DeliveryClosedRules,
  type SubscriptionSkipRecord,
  type WeeklyScheduleRule,
} from '../src/index';

/**
 * «Fiori ogni settimana» come abbonamento (marketplace M7-1, ADR-095): le date di ogni settimana,
 * i salti, l'ordine 2 giorni prima, i giorni chiusi e le consegne in programma per la capienza.
 */

const d = (iso: string): CalendarDate => {
  const [year, month, day] = iso.split('-').map(Number);
  return { year: year!, month: month!, day: day! };
};
const iso = (dates: readonly CalendarDate[]) => dates.map(toIsoDate);

// Il 7 gennaio 2027 è un giovedì (4).
const THURSDAY = 4;
const JAN_7 = d('2027-01-07');
const OPEN: DeliveryClosedRules = { closedWeekdays: [], closures: [] };
const thursdays = (over: Partial<WeeklyScheduleRule> = {}): WeeklyScheduleRule => ({
  weekday: THURSDAY,
  startDate: JAN_7,
  endDate: null,
  ...over,
});
const skip = (
  date: string,
  reason: SubscriptionSkipRecord['reason'],
  undone = false,
): SubscriptionSkipRecord => ({ date: d(date), reason, undone });

describe('le date di ogni settimana', () => {
  it('il 7 gennaio 2027 è un giovedì (i casi qui sotto contano su questo)', () => {
    expect(dayOfWeek(JAN_7)).toBe(THURSDAY);
  });

  it('la fine dalla durata: il giorno prima di tanti mesi dopo; senza fine, nessuna', () => {
    expect(toIsoDate(weeklyPlanEndDate(JAN_7, 'ONE_MONTH')!)).toBe('2027-02-06');
    expect(toIsoDate(weeklyPlanEndDate(JAN_7, 'THREE_MONTHS')!)).toBe('2027-04-06');
    expect(toIsoDate(weeklyPlanEndDate(JAN_7, 'SIX_MONTHS')!)).toBe('2027-07-06');
    expect(weeklyPlanEndDate(JAN_7, 'OPEN')).toBeNull();
    // Il 31 gennaio + 1 mese si ferma al 28 febbraio: la fine è il 27.
    expect(toIsoDate(weeklyPlanEndDate(d('2027-01-31'), 'ONE_MONTH')!)).toBe('2027-02-27');
  });

  it('la prima consegna è il primo giorno giusto da quando parte, compreso', () => {
    expect(toIsoDate(firstWeeklyDelivery(THURSDAY, JAN_7))).toBe('2027-01-07');
    expect(toIsoDate(firstWeeklyDelivery(1, JAN_7))).toBe('2027-01-11');
    expect(toIsoDate(firstWeeklyDelivery(3, JAN_7))).toBe('2027-01-13');
    expect(toIsoDate(firstWeeklyDelivery(THURSDAY, d('2027-01-08')))).toBe('2027-01-14');
  });

  it('«por 3 meses (13 entregas)»: le consegne fino all’ultimo giorno compreso', () => {
    const schedule = thursdays({ endDate: weeklyPlanEndDate(JAN_7, 'THREE_MONTHS') });
    const all = weeklyOccurrences(schedule, { from: JAN_7, to: d('2027-12-31') });
    expect(all).toHaveLength(13);
    expect(toIsoDate(all[0]!)).toBe('2027-01-07');
    expect(toIsoDate(all.at(-1)!)).toBe('2027-04-01');
    expect(weeklyDeliveryCount(schedule)).toBe(13);
    expect(weeklyDeliveryCount(thursdays())).toBeNull();
    expect(
      weeklyPlanSummary({
        weekday: THURSDAY,
        startDate: d('2027-01-05'),
        duration: 'THREE_MONTHS',
      }),
    ).toEqual({ firstDelivery: JAN_7, endDate: d('2027-04-04'), deliveries: 13 });
  });

  it('dentro un periodo, anche molto avanti, senza contare le settimane una per una', () => {
    expect(
      iso(weeklyOccurrences(thursdays(), { from: d('2027-02-01'), to: d('2027-02-28') })),
    ).toEqual(['2027-02-04', '2027-02-11', '2027-02-18', '2027-02-25']);
    expect(
      iso(weeklyOccurrences(thursdays(), { from: d('2028-01-01'), to: d('2028-01-10') })),
    ).toEqual(['2028-01-06']);
    expect(
      iso(
        weeklyOccurrences(thursdays({ endDate: d('2027-01-20') }), {
          from: JAN_7,
          to: d('2027-03-01'),
        }),
      ),
    ).toEqual(['2027-01-07', '2027-01-14']);
    // Ogni 15 giorni (pronto per dopo): la fase resta quella della partenza.
    expect(
      iso(
        weeklyOccurrences(thursdays({ everyWeeks: 2 }), {
          from: d('2027-01-10'),
          to: d('2027-02-10'),
        }),
      ),
    ).toEqual(['2027-01-21', '2027-02-04']);
    expect(
      weeklyOccurrences(thursdays({ weekday: 9 }), { from: JAN_7, to: d('2027-02-01') }),
    ).toEqual([]);
    expect(weeklyOccurrences(thursdays(), { from: d('2027-02-01'), to: JAN_7 })).toEqual([]);
  });

  it('le prossime consegne da oggi, quante ne servono', () => {
    expect(iso(nextWeeklyDeliveries(thursdays(), d('2027-01-08'), 3))).toEqual([
      '2027-01-14',
      '2027-01-21',
      '2027-01-28',
    ]);
    expect(nextWeeklyDeliveries(thursdays(), JAN_7, 0)).toEqual([]);
    expect(iso(nextWeeklyDeliveries(thursdays({ endDate: d('2027-01-15') }), JAN_7, 8))).toEqual([
      '2027-01-07',
      '2027-01-14',
    ]);
  });

  it('con il piano che parte fra mesi, le prossime 8 si contano dalla prima consegna', () => {
    // Oggi è il 30 novembre 2026; il piano parte giovedì 7 gennaio 2027 (più di 5 settimane dopo).
    const dates = nextWeeklyDeliveries(thursdays(), d('2026-11-30'), 8);
    expect(dates).toHaveLength(8);
    expect(toIsoDate(dates[0]!)).toBe('2027-01-07');
    expect(toIsoDate(dates[7]!)).toBe('2027-02-25');
    // Con una partenza a metà settimana, la prima è il primo giovedì dalla partenza.
    const fromMonday = nextWeeklyDeliveries(
      thursdays({ startDate: d('2027-01-04') }),
      d('2026-11-30'),
      8,
    );
    expect(fromMonday).toHaveLength(8);
    expect(toIsoDate(fromMonday[0]!)).toBe('2027-01-07');
    // La fine resta un limite: un piano di 3 settimane ne ha 3, anche se parte lontano.
    expect(
      iso(nextWeeklyDeliveries(thursdays({ endDate: d('2027-01-21') }), d('2026-11-30'), 8)),
    ).toEqual(['2027-01-07', '2027-01-14', '2027-01-21']);
  });

  it('l’abbonamento parte dal giorno del piano, o da oggi se è passato, con la durata intera', () => {
    // Creato prima della partenza: le date del piano.
    expect(
      weeklySubscriptionDates({ startDate: JAN_7, duration: 'THREE_MONTHS' }, d('2027-01-02')),
    ).toEqual({
      startDate: JAN_7,
      endDate: d('2027-04-06'),
    });
    // Creato lo stesso giorno: uguale.
    expect(weeklySubscriptionDates({ startDate: JAN_7, duration: 'ONE_MONTH' }, JAN_7)).toEqual({
      startDate: JAN_7,
      endDate: d('2027-02-06'),
    });
    // Accettato tardi: parte da oggi e la durata conta da oggi (13 consegne come promesso).
    const late = weeklySubscriptionDates(
      { startDate: JAN_7, duration: 'THREE_MONTHS' },
      d('2027-01-10'),
    );
    expect(late).toEqual({ startDate: d('2027-01-10'), endDate: d('2027-04-09') });
    expect(weeklyDeliveryCount({ weekday: THURSDAY, ...late })).toBe(13);
    // Senza fine: nessun ultimo giorno.
    expect(
      weeklySubscriptionDates({ startDate: JAN_7, duration: 'OPEN' }, d('2027-02-01')),
    ).toEqual({
      startDate: d('2027-02-01'),
      endDate: null,
    });
  });

  it('finito per la durata solo dopo l’ultimo giorno', () => {
    expect(weeklyScheduleOver(d('2027-01-14'), d('2027-01-14'))).toBe(false);
    expect(weeklyScheduleOver(d('2027-01-14'), d('2027-01-15'))).toBe(true);
    expect(weeklyScheduleOver(null, d('2099-01-01'))).toBe(false);
  });
});

describe('i giorni chiusi', () => {
  it('un giorno della settimana chiuso o una chiusura per data', () => {
    const rules: DeliveryClosedRules = {
      closedWeekdays: [0],
      closures: [{ startDate: d('2027-01-14'), endDate: d('2027-01-16') }],
    };
    expect(deliveryDayClosed(rules, d('2027-01-10'))).toBe(true); // domenica
    expect(deliveryDayClosed(rules, d('2027-01-14'))).toBe(true);
    expect(deliveryDayClosed(rules, d('2027-01-16'))).toBe(true);
    expect(deliveryDayClosed(rules, d('2027-01-17'))).toBe(true); // domenica di nuovo
    expect(deliveryDayClosed(rules, d('2027-01-18'))).toBe(false);
    expect(deliveryDayClosed(OPEN, JAN_7)).toBe(false);
  });
});

describe('il piano della settimana nel preventivo', () => {
  const form = {
    weekday: '4',
    window: '10:00-14:00',
    startDate: '2027-01-07',
    duration: 'THREE_MONTHS',
    mode: 'DELIVERY',
    deliveryFee: '80',
  };

  it('il modulo: giorno, fascia, da quando, durata, modo e costo di ogni volta', () => {
    expect(weeklyPlanSchema('MXN').parse(form)).toEqual({
      weekday: 4,
      window: { start: 600, end: 840 },
      startDate: JAN_7,
      duration: 'THREE_MONTHS',
      mode: 'DELIVERY',
      deliveryFeeMinor: 8000,
    });
    // A qualsiasi ora e senza costo; il ritiro non ha mai un costo di consegna.
    expect(weeklyPlanSchema('MXN').parse({ ...form, window: '', deliveryFee: '' })).toMatchObject({
      window: null,
      deliveryFeeMinor: 0,
    });
    expect(weeklyPlanSchema('MXN').parse({ ...form, mode: 'PICKUP' })).toMatchObject({
      mode: 'PICKUP',
      deliveryFeeMinor: 0,
    });
  });

  it('il modulo rifiuta i valori sbagliati con i codici dei campi', () => {
    const errors = (input: Record<string, string>) => {
      const result = weeklyPlanSchema('MXN').safeParse(input);
      return result.success ? {} : toFieldErrors(result.error);
    };
    expect(errors({ ...form, weekday: '' })).toMatchObject({ weekday: 'required' });
    expect(errors({ ...form, weekday: '7' })).toMatchObject({ weekday: 'invalid_option' });
    expect(errors({ ...form, window: '14:00-10:00' })).toMatchObject({
      window: 'invalid_time_window',
    });
    expect(errors({ ...form, startDate: '' })).toMatchObject({ startDate: 'required' });
    expect(errors({ ...form, duration: 'FOREVER' })).toMatchObject({ duration: 'required' });
    expect(errors({ ...form, mode: '' })).toMatchObject({ mode: 'required' });
    expect(errors({ ...form, deliveryFee: '-5' })).toHaveProperty('deliveryFee');
  });

  const morning = { startMinutes: 600, endMinutes: 840, weekdays: [1, 2, 3, 4, 5] };
  const saturday = { startMinutes: 540, endMinutes: 720, weekdays: [6] };
  const context = {
    today: d('2027-01-01'),
    closedWeekdays: [0],
    closures: [{ startDate: d('2027-01-14'), endDate: d('2027-01-14') }],
    windows: [morning, saturday],
  };
  const plan = { weekday: THURSDAY, window: { start: 600, end: 840 }, startDate: JAN_7 };

  it('le regole del giorno: da oggi a 12 mesi, mai chiuso, la fascia di quel giorno', () => {
    expect(weeklyPlanProblem(plan, context)).toBeNull();
    expect(weeklyPlanProblem({ ...plan, window: null }, context)).toBeNull();
    expect(weeklyPlanProblem({ ...plan, startDate: d('2026-12-31') }, context)).toEqual({
      field: 'startDate',
      code: 'weekly_start_past',
    });
    expect(weeklyPlanProblem({ ...plan, startDate: d('2028-01-01') }, context)).toBeNull();
    expect(weeklyPlanProblem({ ...plan, startDate: d('2028-01-02') }, context)).toEqual({
      field: 'startDate',
      code: 'weekly_start_too_far',
    });
    expect(weeklyPlanProblem({ ...plan, weekday: 0 }, context)).toEqual({
      field: 'weekday',
      code: 'weekly_day_closed',
    });
    // La fascia del sabato il giovedì no; quella di sempre il sabato no.
    expect(weeklyPlanProblem({ ...plan, window: { start: 540, end: 720 } }, context)).toEqual({
      field: 'window',
      code: 'weekly_window_not_that_day',
    });
    expect(weeklyPlanProblem({ ...plan, weekday: 6 }, context)).toEqual({
      field: 'window',
      code: 'weekly_window_not_that_day',
    });
    expect(
      weeklyPlanProblem({ ...plan, weekday: 6, window: { start: 540, end: 720 } }, context),
    ).toBeNull();
  });

  it('la prima consegna non cade in una chiusura (le altre saltano da sole)', () => {
    expect(weeklyPlanProblem({ ...plan, startDate: d('2027-01-08') }, context)).toEqual({
      field: 'startDate',
      code: 'weekly_first_closed',
    });
    expect(weeklyPlanProblem({ ...plan, startDate: d('2027-01-15') }, context)).toBeNull();
  });

  it('dalla richiesta «Flores cada semana»: giorno, fascia, da quando e durata', () => {
    const today = d('2027-01-01');
    expect(
      weeklyPlanFromRequest({
        answers: {
          weekday: 4,
          windowStartMinutes: 600,
          windowEndMinutes: 840,
          duration: 'SIX_MONTHS',
        },
        preferredDate: JAN_7,
        today,
      }),
    ).toEqual({
      weekday: 4,
      window: { start: 600, end: 840 },
      startDate: JAN_7,
      duration: 'SIX_MONTHS',
      mode: 'DELIVERY',
    });
    // Un giorno chiesto già passato (o oggi) parte da domani; senza fascia, a qualsiasi ora.
    expect(
      weeklyPlanFromRequest({
        answers: { weekday: 4, duration: 'OPEN' },
        preferredDate: today,
        today,
      }),
    ).toMatchObject({ window: null, startDate: d('2027-01-02'), duration: 'OPEN' });
    expect(
      weeklyPlanFromRequest({ answers: { duration: 'OPEN' }, preferredDate: JAN_7, today }),
    ).toBeNull();
    expect(
      weeklyPlanFromRequest({ answers: { weekday: 4 }, preferredDate: JAN_7, today }),
    ).toBeNull();
  });
});

describe('l’ordine 2 giorni prima e i cambi di chi compra fino a 3 giorni prima', () => {
  it('il giorno dell’ordine e quando deve esserci', () => {
    expect(toIsoDate(subscriptionOrderDay(JAN_7))).toBe('2027-01-05');
    expect(isSubscriptionOrderDue(JAN_7, d('2027-01-04'))).toBe(false);
    expect(isSubscriptionOrderDue(JAN_7, d('2027-01-05'))).toBe(true);
    expect(isSubscriptionOrderDue(JAN_7, JAN_7)).toBe(true);
    expect(isSubscriptionOrderDue(JAN_7, d('2027-01-08'))).toBe(false);
  });

  it('chi compra salta o rimette fino al giorno di 3 giorni prima, compreso', () => {
    expect(toIsoDate(buyerChangeDeadline(JAN_7))).toBe('2027-01-04');
    expect(buyerCanChangeDelivery(JAN_7, d('2027-01-04'))).toBe(true);
    expect(buyerCanChangeDelivery(JAN_7, d('2027-01-05'))).toBe(false);
    // Il salto si chiude prima che nasca l'ordine: i due non si incrociano mai.
    expect(DELIVERY_SUBSCRIPTION_LIMITS.buyerChangeDaysBefore).toBeGreaterThan(
      DELIVERY_SUBSCRIPTION_LIMITS.orderDaysBefore,
    );
  });
});

describe('le consegne da fare oggi (il lavoro di ogni giorno)', () => {
  const due = (over: Partial<Parameters<typeof subscriptionDeliveriesDue>[0]>) => {
    const result = subscriptionDeliveriesDue({
      schedule: thursdays(),
      today: d('2027-01-05'),
      skips: [],
      orderedDates: [],
      closed: OPEN,
      pauses: [],
      ...over,
    });
    return { order: iso(result.order), closed: iso(result.closed) };
  };

  it('2 giorni prima nasce l’ordine; prima no; il giorno stesso recupera un giro saltato', () => {
    expect(due({})).toEqual({ order: ['2027-01-07'], closed: [] });
    expect(due({ today: d('2027-01-04') })).toEqual({ order: [], closed: [] });
    expect(due({ today: JAN_7 })).toEqual({ order: ['2027-01-07'], closed: [] });
    expect(due({ today: d('2027-01-08') })).toEqual({ order: [], closed: [] });
    // Prima della partenza niente; dopo la fine niente.
    expect(due({ schedule: thursdays({ startDate: d('2027-01-08') }) })).toEqual({
      order: [],
      closed: [],
    });
    expect(due({ schedule: thursdays({ endDate: d('2027-01-06') }) })).toEqual({
      order: [],
      closed: [],
    });
  });

  it('mai due volte: con l’ordine fatto o un salto valido non c’è niente da fare', () => {
    expect(due({ orderedDates: [JAN_7] })).toEqual({ order: [], closed: [] });
    expect(due({ skips: [skip('2027-01-07', 'BUYER')] })).toEqual({ order: [], closed: [] });
    expect(due({ skips: [skip('2027-01-07', 'SHOP')] })).toEqual({ order: [], closed: [] });
    // Un salto annullato non conta più.
    expect(due({ skips: [skip('2027-01-07', 'BUYER', true)] })).toEqual({
      order: ['2027-01-07'],
      closed: [],
    });
  });

  it('un giorno chiuso salta, a meno che la fioreria non l’abbia rimesso a mano', () => {
    const closed: DeliveryClosedRules = {
      closedWeekdays: [],
      closures: [{ startDate: JAN_7, endDate: JAN_7 }],
    };
    expect(due({ closed })).toEqual({ order: [], closed: ['2027-01-07'] });
    expect(due({ closed: { closedWeekdays: [THURSDAY], closures: [] } })).toEqual({
      order: [],
      closed: ['2027-01-07'],
    });
    expect(due({ closed, skips: [skip('2027-01-07', 'CLOSED', true)] })).toEqual({
      order: ['2027-01-07'],
      closed: [],
    });
    // Il salto di chi compra annullato non apre un giorno chiuso.
    expect(due({ closed, skips: [skip('2027-01-07', 'BUYER', true)] })).toEqual({
      order: [],
      closed: ['2027-01-07'],
    });
  });
});

describe('le prossime consegne con lo stato e i pulsanti', () => {
  const view = (over: Partial<Parameters<typeof subscriptionDeliveries>[0]>) =>
    subscriptionDeliveries({
      schedule: thursdays(),
      today: d('2027-01-01'),
      skips: [],
      orderedDates: [],
      closed: OPEN,
      pauses: [],
      count: 3,
      ...over,
    }).map((delivery) => ({ ...delivery, date: toIsoDate(delivery.date) }));

  it('in programma: chi compra salta fino a 3 giorni prima, la fioreria finché non c’è l’ordine', () => {
    expect(view({})).toEqual([
      {
        date: '2027-01-07',
        state: 'SCHEDULED',
        skipReason: null,
        buyerCanSkip: true,
        buyerCanUndo: false,
        shopCanSkip: true,
        shopCanUndo: false,
      },
      expect.objectContaining({ date: '2027-01-14', state: 'SCHEDULED' }),
      expect.objectContaining({ date: '2027-01-21', state: 'SCHEDULED' }),
    ]);
    expect(view({ today: d('2027-01-05') })[0]).toMatchObject({
      date: '2027-01-07',
      buyerCanSkip: false,
      shopCanSkip: true,
    });
    expect(view({})).toHaveLength(3);
    expect(
      subscriptionDeliveries({
        schedule: thursdays(),
        today: JAN_7,
        skips: [],
        orderedDates: [],
        closed: OPEN,
        pauses: [],
      }),
    ).toHaveLength(DELIVERY_SUBSCRIPTION_LIMITS.upcoming);
  });

  it('con l’ordine fatto niente pulsanti; i salti con chi li ha decisi', () => {
    const rows = view({
      orderedDates: [JAN_7],
      skips: [skip('2027-01-14', 'BUYER'), skip('2027-01-21', 'SHOP')],
    });
    expect(rows[0]).toMatchObject({ state: 'ORDERED', shopCanSkip: false, buyerCanSkip: false });
    expect(rows[1]).toMatchObject({
      state: 'SKIPPED',
      skipReason: 'BUYER',
      buyerCanUndo: true,
      shopCanUndo: true,
    });
    expect(rows[2]).toMatchObject({
      state: 'SKIPPED',
      skipReason: 'SHOP',
      buyerCanUndo: false,
      shopCanUndo: true,
    });
    // Il salto di chi compra si rimette solo in tempo.
    expect(view({ today: d('2027-01-12'), skips: [skip('2027-01-14', 'BUYER')] })[0]).toMatchObject(
      { date: '2027-01-14', state: 'SKIPPED', buyerCanUndo: false, shopCanUndo: true },
    );
  });

  it('un giorno chiuso si vede prima che il lavoro lo salti; rimesso a mano torna in programma', () => {
    const closed: DeliveryClosedRules = {
      closedWeekdays: [],
      closures: [{ startDate: d('2027-01-14'), endDate: d('2027-01-14') }],
    };
    expect(view({ closed })[1]).toMatchObject({
      date: '2027-01-14',
      state: 'CLOSED',
      buyerCanSkip: false,
      shopCanSkip: false,
    });
    expect(view({ closed, skips: [skip('2027-01-14', 'CLOSED')] })[1]).toMatchObject({
      state: 'SKIPPED',
      skipReason: 'CLOSED',
      shopCanUndo: true,
      buyerCanUndo: false,
    });
    expect(view({ closed, skips: [skip('2027-01-14', 'CLOSED', true)] })[1]).toMatchObject({
      state: 'SCHEDULED',
    });
  });
});

describe('le consegne in programma nella capienza', () => {
  it('senza quelle con l’ordine, saltate o nei giorni chiusi; con la loro fascia', () => {
    const planned = plannedSubscriptionDeliveries({
      schedule: thursdays(),
      from: d('2027-01-01'),
      to: d('2027-01-31'),
      skips: [skip('2027-01-14', 'BUYER')],
      orderedDates: [JAN_7],
      closed: {
        closedWeekdays: [],
        closures: [{ startDate: d('2027-01-21'), endDate: d('2027-01-21') }],
      },
      pauses: [],
      window: { startMinutes: 600, endMinutes: 840 },
    });
    expect(planned.map((delivery) => toIsoDate(delivery.date))).toEqual(['2027-01-28']);
    expect(planned[0]?.window).toEqual({ startMinutes: 600, endMinutes: 840 });
  });

  it('l’avviso delle chiusure: le consegne che salteranno, non quelle già decise', () => {
    // La chiusura dal 7 al 31 gennaio: 4 giovedì. Il 7 ha l'ordine, il 14 è saltato da chi compra,
    // il 21 la fioreria l'ha rimesso a mano: salta solo il 28.
    const dates = deliveriesInClosure({
      schedule: thursdays(),
      from: JAN_7,
      to: d('2027-01-31'),
      skips: [skip('2027-01-14', 'BUYER'), skip('2027-01-21', 'CLOSED', true)],
      orderedDates: [JAN_7],
      pauses: [],
    });
    expect(iso(dates)).toEqual(['2027-01-28']);
    // Un salto annullato da chi compra torna fra quelle che salteranno.
    expect(
      iso(
        deliveriesInClosure({
          schedule: thursdays({ endDate: d('2027-01-20') }),
          from: JAN_7,
          to: d('2027-01-31'),
          skips: [skip('2027-01-14', 'BUYER', true)],
          orderedDates: [],
          pauses: [],
        }),
      ),
    ).toEqual(['2027-01-07', '2027-01-14']);
  });

  it('si sommano ai conti dei giorni: il giorno e la fascia (a qualsiasi ora solo il giorno)', () => {
    const loads = addPlannedLoads(
      [
        {
          date: d('2027-01-28'),
          total: 2,
          windows: [{ startMinutes: 600, endMinutes: 840, count: 1 }],
        },
      ],
      [
        { date: d('2027-01-28'), window: { startMinutes: 600, endMinutes: 840 } },
        { date: d('2027-01-28'), window: { startMinutes: 900, endMinutes: 1080 } },
        { date: d('2027-01-29'), window: null },
        { date: d('2027-01-27'), window: null },
      ],
    );
    expect(loads.map((load) => ({ ...load, date: toIsoDate(load.date) }))).toEqual([
      { date: '2027-01-27', total: 1, windows: [] },
      {
        date: '2027-01-28',
        total: 4,
        windows: [
          { startMinutes: 600, endMinutes: 840, count: 2 },
          { startMinutes: 900, endMinutes: 1080, count: 1 },
        ],
      },
      { date: '2027-01-29', total: 1, windows: [] },
    ]);
    expect(addPlannedLoads([], [])).toEqual([]);
  });
});

describe('i moduli della fioreria e di chi compra', () => {
  it('«Conferma l’abbonamento», una consegna, «Salta» e «Termina»', () => {
    expect(
      deliverySubscriptionCreateSchema.parse({ customerAddressId: '', customerNotified: 'on' }),
    ).toEqual({ customerAddressId: null, customerNotified: true });
    expect(subscriptionDeliveryDateSchema.parse({ date: '2027-01-07' })).toEqual({ date: JAN_7 });
    expect(subscriptionDeliveryDateSchema.safeParse({ date: 'x' }).success).toBe(false);
    expect(subscriptionShopSkipSchema.parse({ date: '2027-01-07', note: '  ' })).toEqual({
      date: JAN_7,
      note: null,
      customerNotified: false,
    });
    const longNote = subscriptionShopSkipSchema.safeParse({
      date: '2027-01-07',
      note: 'x'.repeat(DELIVERY_SUBSCRIPTION_LIMITS.skipNote + 1),
    });
    expect(longNote.success ? {} : toFieldErrors(longNote.error)).toEqual({ note: 'too_long' });
    expect(deliverySubscriptionEndSchema.parse({ message: ' Gracias ' })).toEqual({
      message: 'Gracias',
      customerNotified: false,
    });
  });

  it('i filtri dell’elenco: attivi di default', () => {
    expect(parseDeliverySubscriptionFilter('ended')).toBe('ended');
    expect(parseDeliverySubscriptionFilter('active')).toBe('active');
    expect(parseDeliverySubscriptionFilter('all')).toBe('active');
    expect(parseDeliverySubscriptionFilter(undefined)).toBe('active');
  });

  it('i giorni si contano nel calendario della fioreria, senza fusi', () => {
    expect(toIsoDate(addDays(d('2027-03-13'), 1))).toBe('2027-03-14');
    expect(iso(nextWeeklyDeliveries(thursdays({ weekday: 0 }), d('2027-03-01'), 3))).toEqual([
      '2027-03-07',
      '2027-03-14',
      '2027-03-21',
    ]);
  });
});

describe('la pausa (M7-2)', () => {
  const pause = (start: string, resume: string | null) => ({
    startDate: d(start),
    resumeDate: resume === null ? null : d(resume),
  });

  it('una pausa va dalla prima consegna al primo giorno fuori; senza fine finché si riprende', () => {
    const pauses = [pause('2027-01-14', '2027-01-28')];
    expect(pausedOn(pauses, JAN_7)).toBe(false);
    expect(pausedOn(pauses, d('2027-01-14'))).toBe(true);
    expect(pausedOn(pauses, d('2027-01-21'))).toBe(true);
    expect(pausedOn(pauses, d('2027-01-28'))).toBe(false);
    expect(pausedOn([pause('2027-01-14', null)], d('2027-12-30'))).toBe(true);
    // Annullata prima di cominciare: vuota, non ferma niente.
    expect(pausedOn([pause('2027-01-14', '2027-01-14')], d('2027-01-14'))).toBe(false);
  });

  it('la pausa in corso o in programma; finite e vuote non contano', () => {
    const today = d('2027-01-10');
    const current = pause('2027-01-07', '2027-01-21');
    const next = pause('2027-02-04', null);
    expect(currentOrNextPause([pause('2026-12-03', '2026-12-17'), next, current], today)).toEqual(
      current,
    );
    expect(currentOrNextPause([next], today)).toEqual(next);
    expect(currentOrNextPause([pause('2027-01-07', '2027-01-10')], today)).toBeNull();
    expect(currentOrNextPause([pause('2027-01-14', '2027-01-14')], today)).toBeNull();
  });

  it('in pausa non nasce niente: né l’ordine né il salto per la chiusura', () => {
    const closed = { closedWeekdays: [], closures: [{ startDate: JAN_7, endDate: JAN_7 }] };
    const due = subscriptionDeliveriesDue({
      schedule: thursdays(),
      today: d('2027-01-05'),
      skips: [],
      orderedDates: [],
      closed,
      pauses: [pause('2027-01-07', '2027-01-14')],
    });
    expect(due).toEqual({ order: [], closed: [] });
  });

  it('le consegne in pausa: lo stato, niente pulsanti, fuori dalla capienza e dalle chiusure', () => {
    const pauses = [pause('2027-01-14', '2027-01-28')];
    const views = subscriptionDeliveries({
      schedule: thursdays(),
      today: d('2027-01-01'),
      skips: [skip('2027-01-21', 'BUYER')],
      orderedDates: [],
      closed: OPEN,
      pauses,
      count: 4,
    });
    expect(views.map((view) => [toIsoDate(view.date), view.state])).toEqual([
      ['2027-01-07', 'SCHEDULED'],
      ['2027-01-14', 'PAUSED'],
      // Un salto vale anche in pausa (si vede il salto: resta se la pausa finisce prima).
      ['2027-01-21', 'SKIPPED'],
      ['2027-01-28', 'SCHEDULED'],
    ]);
    expect(views[1]).toMatchObject({
      buyerCanSkip: false,
      buyerCanUndo: false,
      shopCanSkip: false,
      shopCanUndo: false,
    });
    const planned = plannedSubscriptionDeliveries({
      schedule: thursdays(),
      from: JAN_7,
      to: d('2027-01-31'),
      skips: [],
      orderedDates: [],
      closed: OPEN,
      pauses,
      window: null,
    });
    expect(iso(planned.map((delivery) => delivery.date))).toEqual(['2027-01-07', '2027-01-28']);
    expect(
      iso(
        deliveriesInClosure({
          schedule: thursdays(),
          from: JAN_7,
          to: d('2027-01-31'),
          skips: [],
          orderedDates: [],
          pauses,
        }),
      ),
    ).toEqual(['2027-01-07', '2027-01-28']);
  });

  it('da quando: chi compra con 3 giorni di preavviso, la fioreria finché l’ordine non c’è', () => {
    const context = (actor: 'SHOP' | 'BUYER', today: string, ordered: string[] = []) => ({
      schedule: thursdays({ endDate: d('2027-03-31') }),
      today: d(today),
      actor,
      orderedDates: ordered.map(d),
    });
    const input = (start: string, resume: string | null = null) => ({
      startDate: d(start),
      resumeDate: resume === null ? null : d(resume),
    });
    expect(
      subscriptionPauseProblem(input('2027-01-14'), context('BUYER', '2027-01-11')),
    ).toBeNull();
    expect(subscriptionPauseProblem(input('2027-01-14'), context('BUYER', '2027-01-12'))).toEqual({
      field: 'startDate',
      code: 'pause_too_late',
    });
    expect(subscriptionPauseProblem(input('2027-01-14'), context('SHOP', '2027-01-13'))).toBeNull();
    // L'ordine è già nato: nemmeno la fioreria.
    expect(
      subscriptionPauseProblem(input('2027-01-14'), context('SHOP', '2027-01-13', ['2027-01-14'])),
    ).toEqual({ field: 'startDate', code: 'pause_too_late' });
    expect(subscriptionPauseProblem(input('2027-01-15'), context('SHOP', '2027-01-10'))).toEqual({
      field: 'startDate',
      code: 'pause_not_a_delivery',
    });
    expect(subscriptionPauseProblem(input('2027-04-01'), context('SHOP', '2027-01-10'))).toEqual({
      field: 'startDate',
      code: 'pause_after_end',
    });
    expect(
      subscriptionPauseProblem(input('2027-01-14', '2027-01-14'), context('SHOP', '2027-01-10')),
    ).toEqual({ field: 'resumeDate', code: 'pause_resume_before_start' });
    expect(
      subscriptionPauseProblem(input('2027-01-14', '2027-02-04'), context('SHOP', '2027-01-10')),
    ).toBeNull();
    expect(toIsoDate(pauseEarliestDate('BUYER', d('2027-01-10')))).toBe('2027-01-13');
    expect(toIsoDate(pauseEarliestDate('SHOP', d('2027-01-10')))).toBe('2027-01-10');
  });

  it('riprendere: la fioreria da oggi, chi compra fra 3 giorni; prima della partenza è vuota', () => {
    const running = pause('2027-01-07', null);
    expect(toIsoDate(pauseResumeDate(running, 'SHOP', d('2027-01-12')))).toBe('2027-01-12');
    expect(toIsoDate(pauseResumeDate(running, 'BUYER', d('2027-01-12')))).toBe('2027-01-15');
    // In programma: annullarla la rende vuota.
    const later = pause('2027-02-04', '2027-02-18');
    expect(toIsoDate(pauseResumeDate(later, 'SHOP', d('2027-01-12')))).toBe('2027-02-04');
    // Chi compra non sposta un ritorno già più vicino.
    const ending = pause('2027-01-07', '2027-01-14');
    expect(toIsoDate(pauseResumeDate(ending, 'BUYER', d('2027-01-12')))).toBe('2027-01-14');
  });

  it('il modulo: fino a vuoto = finché non si riprende', () => {
    expect(
      subscriptionPauseSchema.parse({
        startDate: '2027-01-14',
        resumeDate: '',
        customerNotified: 'on',
      }),
    ).toEqual({ startDate: d('2027-01-14'), resumeDate: null, customerNotified: true });
    const bad = subscriptionPauseSchema.safeParse({
      startDate: '2027-01-14',
      resumeDate: '2027-02-30',
    });
    expect(bad.success).toBe(false);
  });
});

describe('le consegne in pausa nel Report (M7-2)', () => {
  it('del periodo, senza quelle con l’ordine o saltate', () => {
    const dates = pausedDeliveriesBetween({
      schedule: thursdays(),
      from: d('2027-01-01'),
      to: d('2027-01-31'),
      skips: [skip('2027-01-21', 'BUYER')],
      orderedDates: [JAN_7],
      pauses: [{ startDate: JAN_7, resumeDate: null }],
    });
    expect(iso(dates)).toEqual(['2027-01-14', '2027-01-28']);
  });
});
