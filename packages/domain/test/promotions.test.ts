import { describe, expect, it } from 'vitest';
import {
  PROMO_CODE_ALPHABET,
  checkoutPromoCodeField,
  duePromoOccurrences,
  onlinePromoCodeProblem,
  promoCodeDiscountMinor,
  formatDiscount,
  formatPromoCode,
  normalizePromoCode,
  occasionPromoFormSchema,
  promoDiscountFiltersSchema,
  promoDiscountStatus,
  promoRedemptionSchema,
  promoSendDate,
  toFieldErrors,
  toIsoDate,
} from '../src';

const schema = occasionPromoFormSchema('MXN');

function errorsOf(input: Record<string, unknown>) {
  const parsed = schema.safeParse(input);
  return parsed.success ? null : toFieldErrors(parsed.error);
}

describe('modulo della promo delle date speciali', () => {
  it('percentuale o importo fisso, validando solo il campo del tipo scelto', () => {
    expect(schema.parse({ enabled: 'on', kind: 'PERCENT', percent: '15', amount: 'x' })).toEqual({
      enabled: true,
      kind: 'PERCENT',
      value: 15,
    });
    expect(schema.parse({ kind: 'AMOUNT', percent: '200', amount: '150.50' })).toEqual({
      enabled: false,
      kind: 'AMOUNT',
      value: 15_050,
    });
  });

  it('attivarla richiede uno sconto; spenta può restare senza', () => {
    expect(errorsOf({ enabled: 'on', kind: 'PERCENT', percent: '' })).toEqual({
      percent: 'required',
    });
    expect(errorsOf({ enabled: 'on', kind: 'AMOUNT', amount: '' })).toEqual({
      amount: 'required',
    });
    expect(schema.parse({ kind: 'PERCENT', percent: '' })).toEqual({
      enabled: false,
      kind: 'PERCENT',
      value: null,
    });
  });

  it('rifiuta percentuali fuori 1–90, importi a zero e tipi sconosciuti', () => {
    expect(errorsOf({ enabled: 'on', kind: 'PERCENT', percent: '95' })).toEqual({
      percent: 'out_of_range',
    });
    expect(errorsOf({ kind: 'PERCENT', percent: '0' })).toEqual({ percent: 'out_of_range' });
    expect(errorsOf({ kind: 'PERCENT', percent: 'diez' })).toEqual({ percent: 'invalid_number' });
    expect(errorsOf({ enabled: 'on', kind: 'AMOUNT', amount: '0' })).toEqual({
      amount: 'out_of_range',
    });
    expect(errorsOf({ kind: 'AMOUNT', amount: '12,345.6.7' })).toEqual({
      amount: 'invalid_money',
    });
    expect(errorsOf({ kind: 'GRATIS', percent: '10' })).toEqual({ kind: 'invalid_option' });
  });
});

describe('sconto scritto per il cliente', () => {
  it('percentuale nella sua lingua, importo nella valuta della fioreria', () => {
    expect(formatDiscount({ kind: 'PERCENT', value: 15 }, 'MXN', 'es-MX')).toBe('15%');
    expect(formatDiscount({ kind: 'AMOUNT', value: 10_000 }, 'MXN', 'es-MX')).toBe('$100.00');
  });
});

describe('giorni di invio della promo', () => {
  const today = { year: 2026, month: 12, day: 7 };
  const occasion = (id: string, month: number, day: number, remindDaysBefore = 7) => ({
    id,
    month,
    day,
    remindDaysBefore,
  });

  it('parte quando la data cade entro il suo preavviso, oggi compreso', () => {
    const due = duePromoOccurrences(
      [
        occasion('a', 12, 14), // fra 7 giorni: sì
        occasion('b', 12, 15), // fra 8 giorni: non ancora
        occasion('c', 12, 7, 0), // oggi, senza preavviso: sì
        occasion('d', 12, 6), // ieri: la prossima è fra un anno
        occasion('e', 12, 31, 30), // preavviso lungo: sì
      ],
      today,
    );
    expect(due.map((entry) => [entry.occasion.id, toIsoDate(entry.date), entry.daysUntil])).toEqual(
      [
        ['a', '2026-12-14', 7],
        ['c', '2026-12-07', 0],
        ['e', '2026-12-31', 24],
      ],
    );
  });

  it("guarda oltre la fine dell'anno e porta il 29 febbraio al 28", () => {
    const due = duePromoOccurrences(
      [occasion('capodanno', 1, 2), occasion('bisestile', 2, 29, 30)],
      { year: 2026, month: 12, day: 30 },
    );
    expect(due.map((entry) => toIsoDate(entry.date))).toEqual(['2027-01-02']);
    const leap = duePromoOccurrences([occasion('bisestile', 2, 29, 30)], {
      year: 2027,
      month: 2,
      day: 1,
    });
    expect(leap.map((entry) => toIsoDate(entry.date))).toEqual(['2027-02-28']);
  });

  it('il giorno di invio è la data meno il preavviso', () => {
    expect(toIsoDate(promoSendDate({ year: 2027, month: 1, day: 3 }, 7))).toBe('2026-12-27');
  });
});

describe('codici degli sconti', () => {
  it('si scrivono come si vuole e si leggono sempre uguali', () => {
    expect(normalizePromoCode('K7M-4QH')).toBe('K7M4QH');
    expect(normalizePromoCode(' k7m 4qh ')).toBe('K7M4QH');
    expect(formatPromoCode('K7M4QH')).toBe('K7M-4QH');
  });

  it('niente caratteri che si confondono, lunghezza giusta', () => {
    for (const char of '01OI') expect(PROMO_CODE_ALPHABET).not.toContain(char);
    expect(normalizePromoCode('K7M-4Q0')).toBeNull();
    expect(normalizePromoCode('K7M-4Q')).toBeNull();
    expect(normalizePromoCode('María')).toBeNull();
    expect(normalizePromoCode(42)).toBeNull();
  });
});

describe('stato di uno sconto inviato', () => {
  const validUntil = { year: 2026, month: 12, day: 14 };

  it('vale fino al giorno della data compreso, poi scade; usato vince su tutto', () => {
    expect(promoDiscountStatus({ redeemed: false, validUntil }, { ...validUntil, day: 13 })).toBe(
      'VALID',
    );
    expect(promoDiscountStatus({ redeemed: false, validUntil }, validUntil)).toBe('VALID');
    expect(promoDiscountStatus({ redeemed: false, validUntil }, { ...validUntil, day: 15 })).toBe(
      'EXPIRED',
    );
    expect(promoDiscountStatus({ redeemed: true, validUntil }, { ...validUntil, day: 15 })).toBe(
      'USED',
    );
  });

  it('filtri e nota hanno valori sicuri', () => {
    expect(promoDiscountFiltersSchema.parse({ q: ' K7M ', status: 'USED', page: '2' })).toEqual({
      q: 'K7M',
      status: 'USED',
      page: 2,
    });
    expect(promoDiscountFiltersSchema.parse({ status: 'GRATIS', page: 'x' })).toEqual({
      q: '',
      status: null,
      page: 1,
    });
    expect(promoRedemptionSchema.parse({ note: '  ' })).toEqual({ note: null });
    expect(promoRedemptionSchema.safeParse({ note: 'x'.repeat(201) }).success).toBe(false);
  });
});

describe('codici usati nel negozio online (M8-1)', () => {
  it('lo sconto sui prodotti: percentuale arrotondata, importo al massimo pari ai prodotti', () => {
    expect(promoCodeDiscountMinor({ kind: 'PERCENT', value: 15 }, 60_000)).toBe(9_000);
    // 15% di 333.33 = 49.9995 → 50.00
    expect(promoCodeDiscountMinor({ kind: 'PERCENT', value: 15 }, 33_333)).toBe(5_000);
    expect(promoCodeDiscountMinor({ kind: 'AMOUNT', value: 10_000 }, 60_000)).toBe(10_000);
    expect(promoCodeDiscountMinor({ kind: 'AMOUNT', value: 10_000 }, 6_000)).toBe(6_000);
    expect(promoCodeDiscountMinor({ kind: 'PERCENT', value: 90 }, 0)).toBe(0);
  });

  const today = { year: 2026, month: 5, day: 10 };
  const code = {
    sent: true,
    customerActive: true,
    customerEmail: 'Ana@Ejemplo.test',
    currency: 'MXN',
    validUntil: today,
    redeemed: false,
    order: null,
  };
  const input = { buyerEmail: 'ana@ejemplo.test ', currency: 'MXN', today };

  it('vale per il conto con l’email del cliente, fino al giorno della data compreso', () => {
    expect(onlinePromoCodeProblem(code, input)).toBeNull();
    expect(onlinePromoCodeProblem(code, { ...input, today: { ...today, day: 11 } })).toBe(
      'checkout_promo_expired',
    );
  });

  it('un codice di un altro, non partito o di un cliente archiviato risponde come uno che non c’è', () => {
    expect(onlinePromoCodeProblem(null, input)).toBe('checkout_promo_invalid');
    expect(onlinePromoCodeProblem(code, { ...input, buyerEmail: 'otra@ejemplo.test' })).toBe(
      'checkout_promo_invalid',
    );
    expect(onlinePromoCodeProblem({ ...code, sent: false }, input)).toBe('checkout_promo_invalid');
    expect(onlinePromoCodeProblem({ ...code, customerActive: false }, input)).toBe(
      'checkout_promo_invalid',
    );
    expect(onlinePromoCodeProblem({ ...code, customerEmail: null }, input)).toBe(
      'checkout_promo_invalid',
    );
    expect(onlinePromoCodeProblem({ ...code, currency: 'USD' }, input)).toBe(
      'checkout_promo_invalid',
    );
  });

  it('usato al banco o in un ordine accettato; in un altro ordine da accettare', () => {
    expect(onlinePromoCodeProblem({ ...code, redeemed: true }, input)).toBe('checkout_promo_used');
    const accepted = { ...code, order: { id: 'o-1', pending: false } };
    const pending = { ...code, order: { id: 'o-1', pending: true } };
    expect(onlinePromoCodeProblem(accepted, input)).toBe('checkout_promo_used');
    expect(onlinePromoCodeProblem(pending, input)).toBe('checkout_promo_in_order');
    // L'ordine che ha già il codice (il ricalcolo dei cambi) non è «un altro ordine».
    expect(onlinePromoCodeProblem(pending, { ...input, orderId: 'o-1' })).toBeNull();
  });

  it('il campo del modulo: vuoto = nessun codice, scritto come nell’email', () => {
    expect(checkoutPromoCodeField.parse('')).toBeNull();
    expect(checkoutPromoCodeField.parse(undefined)).toBeNull();
    expect(checkoutPromoCodeField.parse('k7m 4qh')).toBe('K7M4QH');
    const wrong = checkoutPromoCodeField.safeParse('K7M-4Q0');
    expect(wrong.success).toBe(false);
    expect(wrong.error!.issues[0]!.message).toBe('checkout_promo_invalid');
  });
});

describe('stato di uno sconto con un ordine online (M8-1)', () => {
  const validUntil = { year: 2027, month: 5, day: 10 };
  const today = { year: 2027, month: 5, day: 1 };

  it('nell’ordine finché è da accettare, usato quando la fioreria lo accetta', () => {
    expect(
      promoDiscountStatus(
        { redeemed: false, validUntil, order: { id: 'o', pending: true } },
        today,
      ),
    ).toBe('IN_ORDER');
    expect(
      promoDiscountStatus(
        { redeemed: false, validUntil, order: { id: 'o', pending: false } },
        today,
      ),
    ).toBe('USED');
    // Annullato l'ordine (niente ordine vivo) torna valido, o scaduto dopo la data.
    expect(promoDiscountStatus({ redeemed: false, validUntil, order: null }, today)).toBe('VALID');
    expect(
      promoDiscountStatus({ redeemed: false, validUntil, order: null }, { ...validUntil, day: 11 }),
    ).toBe('EXPIRED');
  });
});
