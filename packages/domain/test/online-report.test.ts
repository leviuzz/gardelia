import { describe, expect, it } from 'vitest';
import {
  MARKETPLACE_EXPIRED_REASON,
  MARKETPLACE_UNCONFIRMED_REASON,
  MARKETPLACE_WITHDRAWN_REASON,
} from '../src/marketplace-order';
import {
  onlineOrderOutcome,
  ratingDistribution,
  responseMinutes,
  responseTimeSummary,
  salesChannel,
} from '../src/online-report';

describe('i canali delle vendite', () => {
  it('banco, negozio online e richieste dei servizi', () => {
    expect(salesChannel({ placedOnline: false, quoteId: null })).toBe('COUNTER');
    // Un preventivo fatto in negozio resta del banco.
    expect(salesChannel({ placedOnline: false, quoteId: 'q' })).toBe('COUNTER');
    expect(salesChannel({ placedOnline: true, quoteId: null })).toBe('ONLINE');
    expect(salesChannel({ placedOnline: true, quoteId: 'q' })).toBe('REQUEST');
    // M7-1: gli ordini di un abbonamento sono un canale loro, del banco o del negozio online.
    expect(salesChannel({ placedOnline: true, quoteId: null, subscriptionId: 's' })).toBe(
      'SUBSCRIPTION',
    );
    expect(salesChannel({ placedOnline: false, quoteId: null, subscriptionId: 's' })).toBe(
      'SUBSCRIPTION',
    );
    expect(salesChannel({ placedOnline: true, quoteId: null, subscriptionId: null })).toBe(
      'ONLINE',
    );
  });
});

describe('gli esiti degli ordini online', () => {
  it('da accettare, accettati e annullati dopo', () => {
    expect(
      onlineOrderOutcome({ status: 'PENDING_ACCEPTANCE', cancelReason: null, wasAccepted: false }),
    ).toBe('PENDING');
    for (const status of ['CONFIRMED', 'IN_PREPARATION', 'DELIVERED', 'PICKED_UP'] as const) {
      expect(onlineOrderOutcome({ status, cancelReason: null, wasAccepted: true })).toBe(
        'ACCEPTED',
      );
    }
    expect(
      onlineOrderOutcome({
        status: 'CANCELLED',
        cancelReason: 'Se nos acabaron',
        wasAccepted: true,
      }),
    ).toBe('CANCELLED_AFTER');
  });

  it('rifiutati, scaduti (anche senza la conferma dei cambi) e annullati da chi compra', () => {
    expect(
      onlineOrderOutcome({ status: 'CANCELLED', cancelReason: 'No llegamos', wasAccepted: false }),
    ).toBe('DECLINED');
    expect(
      onlineOrderOutcome({
        status: 'CANCELLED',
        cancelReason: MARKETPLACE_EXPIRED_REASON,
        wasAccepted: false,
      }),
    ).toBe('EXPIRED');
    expect(
      onlineOrderOutcome({
        status: 'CANCELLED',
        cancelReason: MARKETPLACE_UNCONFIRMED_REASON,
        wasAccepted: false,
      }),
    ).toBe('EXPIRED');
    expect(
      onlineOrderOutcome({
        status: 'CANCELLED',
        cancelReason: MARKETPLACE_WITHDRAWN_REASON,
        wasAccepted: false,
      }),
    ).toBe('WITHDRAWN');
  });
});

describe('il tempo di risposta', () => {
  it('in minuti, mai negativo, null senza risposta', () => {
    const created = new Date('2026-12-01T10:00:00Z');
    expect(responseMinutes(created, null)).toBeNull();
    expect(responseMinutes(created, new Date('2026-12-01T11:30:20Z'))).toBe(90);
    expect(responseMinutes(created, new Date('2026-12-01T09:59:00Z'))).toBe(0);
  });

  it('la mediana (anche con un numero pari) e quante entro un giorno', () => {
    expect(responseTimeSummary([])).toEqual({ answered: 0, medianMinutes: null, withinDay: 0 });
    expect(responseTimeSummary([30, 5000, 60])).toEqual({
      answered: 3,
      medianMinutes: 60,
      withinDay: 2,
    });
    expect(responseTimeSummary([10, 20, 31, 1440])).toEqual({
      answered: 4,
      medianMinutes: 26,
      withinDay: 4,
    });
  });
});

describe('le opinioni per stelle', () => {
  it('conta da 1 a 5 e salta il resto', () => {
    expect(ratingDistribution([5, 5, 4, 1, 7, 0])).toEqual({ 1: 1, 2: 0, 3: 0, 4: 1, 5: 2 });
  });
});
