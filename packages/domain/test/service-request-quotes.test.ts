import { describe, expect, it } from 'vitest';
import {
  SERVICE_REQUEST_FILTER_STATUSES,
  SERVICE_REQUEST_OPEN_STATUSES,
  SERVICE_REQUEST_TODO_STATUSES,
  canBuyerCancelServiceRequest,
  canPrepareServiceQuote,
  canShopCloseServiceRequest,
  canShopDeclineServiceRequest,
  isServiceRequestOpen,
  serviceQuoteAcceptSchema,
  serviceQuoteAnswerProblem,
  serviceQuoteDeclineSchema,
  serviceRequestMessageProblem,
  serviceRequestMessagesOpen,
  serviceRequestStatusForQuote,
} from '../src';

const DAY = 24 * 60 * 60 * 1000;

describe('richieste e preventivo (M5-2)', () => {
  it('lo stato della richiesta segue quello effettivo del preventivo', () => {
    expect(serviceRequestStatusForQuote('SENT')).toBe('QUOTED');
    expect(serviceRequestStatusForQuote('ACCEPTED')).toBe('ACCEPTED');
    for (const status of ['DRAFT', 'REJECTED', 'CANCELLED', 'EXPIRED'] as const) {
      expect(serviceRequestStatusForQuote(status)).toBe('NEW');
    }
  });

  it('aperte: nuove, con preventivo e accettate; chi compra annulla solo prima di accettare', () => {
    expect([...SERVICE_REQUEST_OPEN_STATUSES]).toEqual(['NEW', 'QUOTED', 'ACCEPTED']);
    expect(isServiceRequestOpen('ACCEPTED')).toBe(true);
    expect(isServiceRequestOpen('CLOSED')).toBe(false);
    expect(canBuyerCancelServiceRequest('ACCEPTED')).toBe(false);
    expect(canShopDeclineServiceRequest('ACCEPTED')).toBe(false);
    expect(canShopDeclineServiceRequest('QUOTED')).toBe(true);
    expect(canShopCloseServiceRequest('ACCEPTED')).toBe(true);
    expect(canShopCloseServiceRequest('DECLINED')).toBe(false);
    expect(canPrepareServiceQuote('NEW')).toBe(true);
    expect(canPrepareServiceQuote('QUOTED')).toBe(true);
    expect(canPrepareServiceQuote('ACCEPTED')).toBe(false);
  });

  it('filtri: «accettate» a parte, le chiuse senza le accettate; il menu = nuove + accettate', () => {
    expect(SERVICE_REQUEST_FILTER_STATUSES.accepted).toEqual(['ACCEPTED']);
    expect(SERVICE_REQUEST_FILTER_STATUSES.closed).toEqual(['DECLINED', 'CANCELLED', 'CLOSED']);
    expect(SERVICE_REQUEST_FILTER_STATUSES.open).toEqual(SERVICE_REQUEST_OPEN_STATUSES);
    expect([...SERVICE_REQUEST_TODO_STATUSES]).toEqual(['NEW', 'ACCEPTED']);
    // Ogni stato è in un filtro «aperte» o «chiuse», mai in tutti e due.
    const open = new Set<string>(SERVICE_REQUEST_FILTER_STATUSES.open);
    for (const status of SERVICE_REQUEST_FILTER_STATUSES.closed) {
      expect(open.has(status)).toBe(false);
    }
    expect(open.size + SERVICE_REQUEST_FILTER_STATUSES.closed.length).toBe(
      SERVICE_REQUEST_FILTER_STATUSES.all.length,
    );
  });

  it('risposta di chi compra: solo alla versione vista, inviata e ancora valida', () => {
    const version = new Date('2026-11-28T10:00:00.000Z');
    const sent = { status: 'SENT' as const, version };
    expect(
      serviceQuoteAnswerProblem({ requestStatus: 'QUOTED', quote: sent, seenVersion: version }),
    ).toBeNull();
    expect(
      serviceQuoteAnswerProblem({ requestStatus: 'NEW', quote: sent, seenVersion: version }),
    ).toBe('service_quote_unavailable');
    expect(
      serviceQuoteAnswerProblem({ requestStatus: 'QUOTED', quote: null, seenVersion: version }),
    ).toBe('service_quote_unavailable');
    expect(
      serviceQuoteAnswerProblem({
        requestStatus: 'QUOTED',
        quote: sent,
        seenVersion: new Date(version.getTime() - 1000),
      }),
    ).toBe('service_quote_changed');
    expect(
      serviceQuoteAnswerProblem({
        requestStatus: 'QUOTED',
        quote: { status: 'EXPIRED', version },
        seenVersion: version,
      }),
    ).toBe('service_quote_expired');
    expect(
      serviceQuoteAnswerProblem({
        requestStatus: 'QUOTED',
        quote: { status: 'ACCEPTED', version },
        seenVersion: version,
      }),
    ).toBe('service_quote_changed');
  });

  it('schemi della risposta: ID, versione ISO e motivo facoltativo fino a 300', () => {
    const quoteId = '0193f6a0-0000-7000-8000-000000000001';
    const version = '2026-11-28T10:00:00.000Z';
    const parsed = serviceQuoteAcceptSchema.parse({ quoteId, version });
    expect(parsed.version.toISOString()).toBe(version);
    expect(serviceQuoteAcceptSchema.safeParse({ quoteId, version: 'ieri' }).success).toBe(false);
    expect(serviceQuoteAcceptSchema.safeParse({ quoteId: 'x', version }).success).toBe(false);
    expect(serviceQuoteDeclineSchema.parse({ quoteId, version, reason: '  ' }).reason).toBeNull();
    expect(
      serviceQuoteDeclineSchema.safeParse({ quoteId, version, reason: 'a'.repeat(301) }).success,
    ).toBe(false);
  });

  it('messaggi: aperta, o fino a 7 giorni dopo la chiusura; mai senza chi compra', () => {
    const now = new Date('2026-11-28T12:00:00.000Z');
    const base = { status: 'NEW' as const, statusChangedAt: now, buyerUserId: 'u' };
    expect(serviceRequestMessagesOpen(base, now)).toBe(true);
    expect(serviceRequestMessagesOpen({ ...base, buyerUserId: null }, now)).toBe(false);
    const closed = { ...base, status: 'CLOSED' as const };
    expect(
      serviceRequestMessagesOpen(
        { ...closed, statusChangedAt: new Date(now.getTime() - 7 * DAY) },
        now,
      ),
    ).toBe(true);
    expect(
      serviceRequestMessagesOpen(
        { ...closed, statusChangedAt: new Date(now.getTime() - 7 * DAY - 1000) },
        now,
      ),
    ).toBe(false);
    expect(serviceRequestMessageProblem({ request: base, body: '  ', hasPhoto: false, now })).toBe(
      'service_request_message_empty',
    );
    expect(
      serviceRequestMessageProblem({ request: base, body: '', hasPhoto: true, now }),
    ).toBeNull();
    expect(
      serviceRequestMessageProblem({
        request: { ...closed, statusChangedAt: new Date(now.getTime() - 8 * DAY) },
        body: 'Hola',
        hasPhoto: false,
        now,
      }),
    ).toBe('service_request_message_closed');
  });
});
