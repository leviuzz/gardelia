import { describe, expect, it } from 'vitest';
import {
  CARE_PAUSE_LIMITS,
  addDays,
  carePauseLastDay,
  carePauseProblem,
  carePauseResumeDate,
  carePauseResumeOf,
  carePauseSchema,
  carePauseView,
  careVisitOwed,
  parseDateInput,
  withoutPausedDates,
  type CalendarDate,
} from '../src/index';

/**
 * La pausa di un contratto di Floral Care (ADR-097): un periodo dal primo giorno senza visite
 * (compreso) al primo giorno in cui tornano (escluso), senza fine finché la fioreria non la
 * riprende; le date della pausa non si generano; «Riprendi» da oggi, «Annulla la pausa» prima che
 * cominci.
 */

function d(value: string): CalendarDate {
  const parsed = parseDateInput(value);
  if (!parsed) throw new Error(`data non valida: ${value}`);
  return parsed;
}

const today = d('2027-01-10');
const context = { today, endDate: null, lastWorkedDate: null };

describe('il modulo «Metti in pausa»', () => {
  it('dal e fino al (compreso); vuoto = senza fine; l’avviso', () => {
    expect(
      carePauseSchema.parse({
        startDate: '2027-01-14',
        untilDate: '2027-02-03',
        customerNotified: 'on',
      }),
    ).toEqual({ startDate: d('2027-01-14'), untilDate: d('2027-02-03'), customerNotified: true });
    expect(carePauseSchema.parse({ startDate: '2027-01-14', untilDate: '' })).toEqual({
      startDate: d('2027-01-14'),
      untilDate: null,
      customerNotified: false,
    });
    expect(carePauseSchema.safeParse({ startDate: '', untilDate: '' }).success).toBe(false);
    expect(carePauseSchema.safeParse({ startDate: '2027-01-14', untilDate: 'ieri' }).success).toBe(
      false,
    );
  });

  it('il primo giorno fuori dalla pausa è quello dopo l’ultimo (e torna indietro per mostrarlo)', () => {
    expect(carePauseResumeOf(d('2027-02-03'))).toEqual(d('2027-02-04'));
    expect(carePauseResumeOf(null)).toBeNull();
    expect(carePauseLastDay({ startDate: d('2027-01-14'), resumeDate: d('2027-02-04') })).toEqual(
      d('2027-02-03'),
    );
    expect(carePauseLastDay({ startDate: d('2027-01-14'), resumeDate: null })).toBeNull();
  });
});

describe('quando si può mettere in pausa', () => {
  it('da oggi a 12 mesi, non dopo la fine del contratto', () => {
    expect(carePauseProblem({ startDate: today, untilDate: null }, context)).toBeNull();
    expect(carePauseProblem({ startDate: addDays(today, -1), untilDate: null }, context)).toEqual({
      field: 'startDate',
      code: 'care_pause_past',
    });
    const last = addDays(today, CARE_PAUSE_LIMITS.startDaysMax);
    expect(carePauseProblem({ startDate: last, untilDate: null }, context)).toBeNull();
    expect(carePauseProblem({ startDate: addDays(last, 1), untilDate: null }, context)).toEqual({
      field: 'startDate',
      code: 'care_pause_too_far',
    });
    const ending = { ...context, endDate: d('2027-03-31') };
    expect(carePauseProblem({ startDate: d('2027-03-31'), untilDate: null }, ending)).toBeNull();
    expect(carePauseProblem({ startDate: d('2027-04-01'), untilDate: null }, ending)).toEqual({
      field: 'startDate',
      code: 'care_pause_after_end',
    });
  });

  it('non dal giorno di una visita già fatta (o prima): quelle restano com’erano', () => {
    const worked = { ...context, lastWorkedDate: d('2027-01-12') };
    expect(carePauseProblem({ startDate: d('2027-01-12'), untilDate: null }, worked)).toEqual({
      field: 'startDate',
      code: 'care_pause_after_visit',
    });
    expect(carePauseProblem({ startDate: d('2027-01-13'), untilDate: null }, worked)).toBeNull();
  });

  it('la fine dopo l’inizio (anche un giorno solo) e al massimo 12 mesi', () => {
    const start = d('2027-01-14');
    expect(carePauseProblem({ startDate: start, untilDate: start }, context)).toBeNull();
    expect(carePauseProblem({ startDate: start, untilDate: addDays(start, -1) }, context)).toEqual({
      field: 'untilDate',
      code: 'care_pause_until_before_start',
    });
    const longest = addDays(start, CARE_PAUSE_LIMITS.lengthDaysMax - 1);
    expect(carePauseProblem({ startDate: start, untilDate: longest }, context)).toBeNull();
    expect(carePauseProblem({ startDate: start, untilDate: addDays(longest, 1) }, context)).toEqual(
      { field: 'untilDate', code: 'care_pause_too_long' },
    );
  });
});

describe('«Riprendi» e «Annulla la pausa»', () => {
  it('in corso: le visite tornano da oggi; in programma: la pausa diventa vuota', () => {
    const running = { startDate: d('2027-01-05'), resumeDate: d('2027-02-04') };
    expect(carePauseResumeDate(running, today)).toEqual(today);
    expect(carePauseResumeDate({ ...running, resumeDate: null }, today)).toEqual(today);
    const scheduled = { startDate: d('2027-01-14'), resumeDate: d('2027-02-04') };
    expect(carePauseResumeDate(scheduled, today)).toEqual(d('2027-01-14'));
    // Comincia oggi: vuota anche lei (nessun giorno di pausa).
    expect(carePauseResumeDate({ startDate: today, resumeDate: null }, today)).toEqual(today);
  });
});

describe('le date della generazione e la pausa da mostrare', () => {
  const weeks = [d('2027-01-07'), d('2027-01-14'), d('2027-01-21'), d('2027-02-04')];

  it('le date della pausa non si generano; fuori (anche il giorno della ripresa) sì', () => {
    expect(
      withoutPausedDates(weeks, [{ startDate: d('2027-01-14'), resumeDate: d('2027-02-04') }]),
    ).toEqual([d('2027-01-07'), d('2027-02-04')]);
    expect(withoutPausedDates(weeks, [{ startDate: d('2027-01-14'), resumeDate: null }])).toEqual([
      d('2027-01-07'),
    ]);
    // Una pausa vuota (annullata prima di cominciare) non toglie niente.
    expect(
      withoutPausedDates(weeks, [{ startDate: d('2027-01-14'), resumeDate: d('2027-01-14') }]),
    ).toEqual(weeks);
    expect(withoutPausedDates(weeks, [])).toEqual(weeks);
  });

  it('in corso o in programma, con l’ultimo giorno; finita o vuota no', () => {
    expect(
      carePauseView([{ startDate: d('2027-01-05'), resumeDate: d('2027-02-04') }], today),
    ).toEqual({ startDate: d('2027-01-05'), lastDay: d('2027-02-03'), running: true });
    expect(carePauseView([{ startDate: d('2027-01-14'), resumeDate: null }], today)).toEqual({
      startDate: d('2027-01-14'),
      lastDay: null,
      running: false,
    });
    expect(
      carePauseView([{ startDate: d('2026-12-01'), resumeDate: d('2027-01-10') }], today),
    ).toBeNull();
    expect(
      carePauseView([{ startDate: d('2027-01-14'), resumeDate: d('2027-01-14') }], today),
    ).toBeNull();
  });
});

describe('le visite in pausa non si pagano', () => {
  it('annullata dalla pausa: non dovuta', () => {
    expect(
      careVisitOwed({
        status: 'CANCELLED',
        cancelReason: 'PAUSE',
        cancelCharged: null,
        notDoneCause: null,
      }),
    ).toBe(false);
  });
});
