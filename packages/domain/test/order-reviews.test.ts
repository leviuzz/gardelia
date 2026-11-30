import { describe, expect, it } from 'vitest';
import {
  ORDER_REVIEW_LIMITS,
  orderReviewAskDue,
  orderReviewDeadline,
  orderReviewModerationSchema,
  orderReviewProblem,
  orderReviewReplySchema,
  orderReviewReportSchema,
  orderReviewSchema,
  orderReviewSummary,
  orderReviewsToAnswerSince,
  parseOrderReviewFilter,
  reviewAuthorLabel,
} from '../src/order-reviews';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const delivered = new Date('2026-12-01T18:00:00Z');

describe('chi può scrivere un’opinione e fino a quando', () => {
  it('solo dopo la consegna o il ritiro, una per ordine, fino a 30 giorni dopo', () => {
    const at = (ms: number) => new Date(delivered.getTime() + ms);
    expect(
      orderReviewProblem({
        status: 'DELIVERED',
        handedOverAt: delivered,
        hasReview: false,
        now: at(DAY),
      }),
    ).toBeNull();
    expect(
      orderReviewProblem({
        status: 'PICKED_UP',
        handedOverAt: delivered,
        hasReview: false,
        now: at(30 * DAY),
      }),
    ).toBeNull();
    expect(
      orderReviewProblem({
        status: 'DELIVERED',
        handedOverAt: delivered,
        hasReview: false,
        now: at(30 * DAY + 1),
      }),
    ).toBe('review_window_closed');
    expect(
      orderReviewProblem({
        status: 'DELIVERED',
        handedOverAt: delivered,
        hasReview: true,
        now: at(DAY),
      }),
    ).toBe('review_exists');
    for (const status of [
      'PENDING_ACCEPTANCE',
      'CONFIRMED',
      'OUT_FOR_DELIVERY',
      'CANCELLED',
    ] as const) {
      expect(
        orderReviewProblem({ status, handedOverAt: delivered, hasReview: false, now: at(DAY) }),
      ).toBe('review_not_delivered');
    }
    expect(orderReviewDeadline(delivered).toISOString()).toBe('2026-12-31T18:00:00.000Z');
  });

  it('di un abbonamento (M7-1) solo la prima consegna riceve l’opinione', () => {
    const base = { handedOverAt: delivered, now: new Date(delivered.getTime() + DAY) };
    expect(
      orderReviewProblem({
        ...base,
        status: 'DELIVERED',
        hasReview: false,
        laterSubscriptionDelivery: false,
      }),
    ).toBeNull();
    expect(
      orderReviewProblem({
        ...base,
        status: 'DELIVERED',
        hasReview: false,
        laterSubscriptionDelivery: true,
      }),
    ).toBe('review_subscription_later');
    // Gli altri motivi vengono prima: non consegnato, o l'opinione c'è già.
    expect(
      orderReviewProblem({
        ...base,
        status: 'CONFIRMED',
        hasReview: false,
        laterSubscriptionDelivery: true,
      }),
    ).toBe('review_not_delivered');
    expect(
      orderReviewProblem({
        ...base,
        status: 'PICKED_UP',
        hasReview: true,
        laterSubscriptionDelivery: true,
      }),
    ).toBe('review_exists');
  });
});

describe('i moduli', () => {
  it('le stelle sono obbligatorie, da 1 a 5; il commento è facoltativo e fino a 500', () => {
    expect(orderReviewSchema.parse({ rating: '5', comment: '  ' })).toEqual({
      rating: 5,
      comment: null,
    });
    expect(orderReviewSchema.parse({ rating: '1', comment: ' Llegó tarde. ' })).toEqual({
      rating: 1,
      comment: 'Llegó tarde.',
    });
    for (const rating of ['', '0', '6', '4.5', 'x']) {
      expect(orderReviewSchema.safeParse({ rating, comment: '' }).success).toBe(false);
    }
    expect(
      orderReviewSchema.safeParse({
        rating: '4',
        comment: 'a'.repeat(ORDER_REVIEW_LIMITS.comment + 1),
      }).success,
    ).toBe(false);
  });

  it('la risposta vuota toglie quella che c’era', () => {
    expect(orderReviewReplySchema.parse({ reply: '' })).toEqual({ reply: null });
    expect(orderReviewReplySchema.parse({ reply: ' ¡Gracias, Lucía! ' })).toEqual({
      reply: '¡Gracias, Lucía!',
    });
    expect(orderReviewReplySchema.safeParse({ reply: 'a'.repeat(501) }).success).toBe(false);
  });

  it('la segnalazione vuole un motivo pronto, e con «Altro motivo» la nota', () => {
    expect(orderReviewReportSchema.parse({ reason: 'OFFENSIVE', note: '' })).toEqual({
      reason: 'OFFENSIVE',
      note: null,
    });
    const other = orderReviewReportSchema.safeParse({ reason: 'OTHER', note: '' });
    expect(other.success).toBe(false);
    expect(other.error?.issues[0]).toMatchObject({ path: ['note'], message: 'required' });
    expect(
      orderReviewReportSchema.parse({ reason: 'OTHER', note: 'Es de otra florería.' }).note,
    ).toBe('Es de otra florería.');
    expect(orderReviewReportSchema.safeParse({ reason: 'SPAM', note: '' }).success).toBe(false);
  });

  it('la decisione di Gardelia: nascondi o tieni', () => {
    expect(orderReviewModerationSchema.parse({ decision: 'HIDE', note: '' })).toEqual({
      decision: 'HIDE',
      note: null,
    });
    expect(orderReviewModerationSchema.safeParse({ decision: 'DELETE' }).success).toBe(false);
  });

  it('il filtro dell’elenco: sconosciuto vale «Tutte»', () => {
    expect(parseOrderReviewFilter('to_answer')).toBe('to_answer');
    expect(parseOrderReviewFilter('reported')).toBe('reported');
    expect(parseOrderReviewFilter('nope')).toBe('all');
    expect(parseOrderReviewFilter(undefined)).toBe('all');
  });
});

describe('cosa si vede in pubblico', () => {
  it('il nome e l’iniziale dell’ultimo cognome, mai il nome intero', () => {
    expect(reviewAuthorLabel('Lucía Pérez')).toBe('Lucía P.');
    expect(reviewAuthorLabel('  lucía   pérez   lópez ')).toBe('lucía L.');
    expect(reviewAuthorLabel('Ángel')).toBe('Ángel');
    expect(reviewAuthorLabel('María Ñúñez')).toBe('María Ñ.');
    expect(reviewAuthorLabel('')).toBeNull();
    expect(reviewAuthorLabel(null)).toBeNull();
    expect(Array.from(reviewAuthorLabel(`${'A'.repeat(60)} Z`) ?? '')).toHaveLength(
      ORDER_REVIEW_LIMITS.authorLabel,
    );
  });

  it('media e numero dalla terza opinione, con un decimale', () => {
    expect(orderReviewSummary({ count: 0, ratingSum: 0 })).toBeNull();
    expect(orderReviewSummary({ count: 2, ratingSum: 10 })).toBeNull();
    expect(orderReviewSummary({ count: 3, ratingSum: 13 })).toEqual({ count: 3, average: 4.3 });
    expect(orderReviewSummary({ count: 23, ratingSum: 110 })).toEqual({ count: 23, average: 4.8 });
  });

  it('«Da rispondere» guarda gli ultimi 30 giorni', () => {
    const now = new Date('2026-12-31T12:00:00Z');
    expect(orderReviewsToAnswerSince(now).toISOString()).toBe('2026-12-01T12:00:00.000Z');
  });
});

describe('l’email «¿Cómo te fue?»', () => {
  it('parte dal giorno dopo: fra 12 ore e 7 giorni dalla consegna', () => {
    const at = (ms: number) => new Date(delivered.getTime() + ms);
    expect(orderReviewAskDue(delivered, at(11 * HOUR))).toBe(false);
    expect(orderReviewAskDue(delivered, at(12 * HOUR))).toBe(true);
    expect(orderReviewAskDue(delivered, at(3 * DAY))).toBe(true);
    expect(orderReviewAskDue(delivered, at(7 * DAY))).toBe(true);
    expect(orderReviewAskDue(delivered, at(7 * DAY + 1))).toBe(false);
  });
});
