import { describe, expect, it } from 'vitest';
import {
  ORDER_LINK_DAYS_AFTER_DELIVERY,
  PUBLIC_LINK_DAYS,
  orderLinkDeliveryExpiry,
  orderLinkExpiry,
  publicLinkExpiry,
  quoteLinkValidityExpiry,
} from '../src/index';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-25T18:00:00Z');

describe('scadenza del link di un ordine (M0)', () => {
  it('senza giorno di consegna, i soliti 60 giorni', () => {
    expect(orderLinkExpiry(now, null)).toEqual(publicLinkExpiry(now));
    expect(publicLinkExpiry(now).getTime() - now.getTime()).toBe(PUBLIC_LINK_DAYS * DAY);
  });

  it('una consegna vicina non accorcia i 60 giorni', () => {
    const delivery = new Date('2026-11-27T00:00:00Z');
    expect(orderLinkExpiry(now, delivery)).toEqual(publicLinkExpiry(now));
  });

  it('una consegna lontana tiene il link fino a 30 giorni dopo, giorno compreso', () => {
    const delivery = new Date('2027-01-20T00:00:00Z');
    const expiry = orderLinkExpiry(now, delivery);
    expect(expiry > publicLinkExpiry(now)).toBe(true);
    expect(expiry).toEqual(
      new Date(delivery.getTime() + (ORDER_LINK_DAYS_AFTER_DELIVERY + 1) * DAY),
    );
    // Il trentesimo giorno dopo la consegna il link vale ancora.
    const lastDay = new Date(delivery.getTime() + ORDER_LINK_DAYS_AFTER_DELIVERY * DAY);
    expect(lastDay < expiry).toBe(true);
    expect(orderLinkDeliveryExpiry(delivery)).toEqual(expiry);
  });
});

describe('il link del preventivo mandato per email (ADR-096)', () => {
  it('vale fino alla fine dell’ultimo giorno di validità anche a Città del Messico', () => {
    const validUntil = new Date('2027-02-23T00:00:00Z');
    const expiry = quoteLinkValidityExpiry(validUntil);
    // Le 23:59 del 23 febbraio a Città del Messico (UTC-6) sono le 05:59 UTC del 24.
    expect(new Date('2027-02-24T05:59:00Z') < expiry).toBe(true);
    // Un preventivo valido 90 giorni ha il link oltre i soliti 60.
    expect(expiry > publicLinkExpiry(now)).toBe(true);
  });
});
