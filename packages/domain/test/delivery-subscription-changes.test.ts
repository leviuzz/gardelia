import { describe, expect, it } from 'vitest';
import {
  SUBSCRIPTION_CHANGE_LIMITS,
  parseSubscriptionChangeForm,
  parseSubscriptionTerms,
  subscriptionChangeAcceptSchema,
  subscriptionChangeAfter,
  subscriptionChangeDeclineSchema,
  subscriptionChangeEffectiveDate,
  subscriptionTermsDiff,
  subscriptionTermsEqual,
  toIsoDate,
  type CalendarDate,
  type SubscriptionTerms,
} from '../src/index';

/**
 * «Cambia l'abbonamento» (marketplace M7-2, ADR-095): il modulo della fioreria, le condizioni dopo
 * il cambio, prima e dopo per chi compra.
 */

const d = (iso: string): CalendarDate => {
  const [year, month, day] = iso.split('-').map(Number);
  return { year: year!, month: month!, day: day! };
};

const RAMO = '0190a6f0-0000-7000-8000-000000000001';
const FLORERO = '0190a6f0-0000-7000-8000-000000000002';
const HOME = { id: '0190a6f0-0000-7000-8000-0000000000aa', label: 'Casa · Av. Universidad 940' };
const OFFICE = { id: '0190a6f0-0000-7000-8000-0000000000bb', label: 'Oficina · Convención 1914' };
// Giovedì; la fioreria il giovedì ha 09:00–12:00 e 16:00–19:00.
const THURSDAY = 4;
const WINDOWS = [
  { startMinutes: 540, endMinutes: 720, weekdays: [1, 2, 3, 4, 5, 6] },
  { startMinutes: 960, endMinutes: 1140, weekdays: [4] },
];

/** Ramo $650 + florero $120, envío $80: $850 por entrega, 09:00–12:00 a domicilio. */
const BEFORE: SubscriptionTerms = {
  lines: [
    {
      ref: RAMO,
      kind: 'CUSTOM',
      description: 'Ramo de la semana',
      quantity: 1,
      unitPriceMinor: 65000,
      lineTotalMinor: 65000,
    },
    {
      ref: FLORERO,
      kind: 'CATALOG_ITEM',
      description: 'Florero de vidrio',
      quantity: 1,
      unitPriceMinor: 12000,
      lineTotalMinor: 12000,
    },
  ],
  subtotalMinor: 77000,
  discountMinor: 0,
  deliveryFeeMinor: 8000,
  taxMinor: 0,
  totalMinor: 85000,
  window: { start: 540, end: 720 },
  mode: 'DELIVERY',
  address: HOME,
};

const form = (over: Record<string, unknown> = {}) => ({
  qty: { [RAMO]: '1', [FLORERO]: '1' },
  price: { [RAMO]: '650', [FLORERO]: '120' },
  discount: '',
  deliveryFee: '80',
  window: '09:00-12:00',
  mode: 'DELIVERY',
  customerAddressId: HOME.id,
  ...over,
});

const parse = (values: Record<string, unknown>) =>
  parseSubscriptionChangeForm(values, { lineRefs: [RAMO, FLORERO], currency: 'MXN' });

function after(values: Record<string, unknown>, address = HOME as SubscriptionTerms['address']) {
  const parsed = parse(values);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.fieldErrors));
  return subscriptionChangeAfter(BEFORE, parsed.value, {
    weekday: THURSDAY,
    windows: WINDOWS,
    address,
  });
}

describe('il modulo «Cambia l’abbonamento»', () => {
  it('le voci di adesso, quelle tolte e quelle nuove (le righe vuote si saltano)', () => {
    const parsed = parse(
      form({
        price: { [RAMO]: '700', [FLORERO]: '120' },
        remove: { [FLORERO]: 'on' },
        newDescription: { 0: 'Tarjeta escrita a mano', 1: '' },
        newQuantity: { 0: '1', 1: '' },
        newPrice: { 0: '25', 1: '' },
        message: 'Subió el precio de las rosas.',
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        lines: [
          { ref: RAMO, quantity: 1, unitPriceMinor: 70000, remove: false },
          { ref: FLORERO, quantity: 1, unitPriceMinor: 0, remove: true },
        ],
        newLines: [{ description: 'Tarjeta escrita a mano', quantity: 1, unitPriceMinor: 2500 }],
        discountMinor: 0,
        deliveryFeeMinor: 8000,
        window: { start: 540, end: 720 },
        mode: 'DELIVERY',
        customerAddressId: HOME.id,
        message: 'Subió el precio de las rosas.',
        customerNotified: false,
      },
    });
  });

  it('i campi piatti valgono come quelli annidati; gli errori hanno il nome del campo', () => {
    const flat = parse({
      [`qty.${RAMO}`]: '0',
      [`price.${RAMO}`]: 'abc',
      [`qty.${FLORERO}`]: '2',
      [`price.${FLORERO}`]: '120',
      'newDescription.3': 'Globo',
      mode: 'DELIVERY',
    });
    expect(flat).toEqual({
      ok: false,
      fieldErrors: {
        [`qty.${RAMO}`]: 'out_of_range',
        [`price.${RAMO}`]: 'invalid_money',
        'newQuantity.3': 'required',
        'newPrice.3': 'required',
      },
    });
  });

  it('al ritiro niente costo né indirizzo; la fascia vuota è «a qualsiasi ora»', () => {
    const parsed = parse(form({ mode: 'PICKUP', window: '', deliveryFee: '80' }));
    expect(parsed.ok && parsed.value).toMatchObject({
      mode: 'PICKUP',
      deliveryFeeMinor: 0,
      customerAddressId: null,
      window: null,
    });
    expect(parse(form({ mode: '' }))).toEqual({ ok: false, fieldErrors: { mode: 'required' } });
  });

  it('solo le voci di adesso: un id che non è dell’abbonamento non entra', () => {
    const stranger = '0190a6f0-0000-7000-8000-0000000000ff';
    const parsed = parse(form({ qty: { [RAMO]: '1', [FLORERO]: '1', [stranger]: '9' } }));
    expect(parsed.ok && parsed.value.lines.map((line) => line.ref)).toEqual([RAMO, FLORERO]);
  });

  it(`fino a ${SUBSCRIPTION_CHANGE_LIMITS.newLines} voci nuove`, () => {
    const many = Object.fromEntries(
      Array.from({ length: SUBSCRIPTION_CHANGE_LIMITS.newLines + 2 }, (_, index) => [
        index,
        'Extra',
      ]),
    );
    const parsed = parse(
      form({
        newDescription: many,
        newQuantity: Object.fromEntries(Object.keys(many).map((key) => [key, '1'])),
        newPrice: Object.fromEntries(Object.keys(many).map((key) => [key, '10'])),
      }),
    );
    expect(parsed.ok && parsed.value.newLines).toHaveLength(SUBSCRIPTION_CHANGE_LIMITS.newLines);
  });
});

describe('le condizioni dopo il cambio', () => {
  it('il prezzo che sale: voci, totali e prima e dopo per chi compra', () => {
    const result = after(form({ price: { [RAMO]: '700', [FLORERO]: '120' } }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.terms).toMatchObject({
      subtotalMinor: 82000,
      deliveryFeeMinor: 8000,
      totalMinor: 90000,
      window: { start: 540, end: 720 },
      address: HOME,
    });
    expect(result.terms.lines[0]).toEqual({
      ...BEFORE.lines[0],
      unitPriceMinor: 70000,
      lineTotalMinor: 70000,
    });
    const diff = subscriptionTermsDiff(BEFORE, result.terms);
    expect(diff.lines.map((line) => [line.description, line.changed])).toEqual([
      ['Ramo de la semana', true],
      ['Florero de vidrio', false],
    ]);
    expect(diff).toMatchObject({ totalChanged: true, windowChanged: false, addressChanged: false });
  });

  it('una voce tolta e una nuova; la fascia di quel giorno, un altro indirizzo', () => {
    const result = after(
      form({
        remove: { [FLORERO]: 'on' },
        newDescription: { 0: 'Tarjeta' },
        newQuantity: { 0: '2' },
        newPrice: { 0: '15' },
        window: '16:00-19:00',
        customerAddressId: OFFICE.id,
      }),
      OFFICE,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.terms.lines.map((line) => [line.ref, line.kind, line.lineTotalMinor])).toEqual([
      [RAMO, 'CUSTOM', 65000],
      [null, 'CUSTOM', 3000],
    ]);
    expect(result.terms.totalMinor).toBe(65000 + 3000 + 8000);
    const diff = subscriptionTermsDiff(BEFORE, result.terms);
    expect(
      diff.lines.map((line) => [line.description, line.before !== null, line.after !== null]),
    ).toEqual([
      ['Ramo de la semana', true, true],
      ['Florero de vidrio', true, false],
      ['Tarjeta', false, true],
    ]);
    expect(diff).toMatchObject({ windowChanged: true, addressChanged: true, modeChanged: false });
  });

  it('niente cambiato, niente voci, sconto troppo alto, fascia non di quel giorno, senza indirizzo', () => {
    expect(after(form())).toEqual({
      ok: false,
      problem: { field: null, code: 'subscription_change_nothing' },
    });
    expect(after(form({ remove: { [RAMO]: 'on', [FLORERO]: 'on' } }))).toEqual({
      ok: false,
      problem: { field: null, code: 'subscription_change_no_lines' },
    });
    expect(after(form({ discount: '900' }))).toEqual({
      ok: false,
      problem: { field: 'discount', code: 'discount_exceeds_subtotal' },
    });
    // 16:00–19:00 c'è solo il giovedì: un altro giorno no; una fascia che non esiste no.
    expect(after(form({ window: '13:00-15:00' }))).toEqual({
      ok: false,
      problem: { field: 'window', code: 'weekly_window_not_that_day' },
    });
    expect(after(form({ deliveryFee: '90' }), null)).toEqual({
      ok: false,
      problem: { field: 'customerAddressId', code: 'required' },
    });
  });

  it('la fascia di adesso resta anche se la fioreria non la offre più', () => {
    const old: SubscriptionTerms = { ...BEFORE, window: { start: 480, end: 540 } };
    const parsed = parse(form({ window: '08:00-09:00', deliveryFee: '100' }));
    if (!parsed.ok) throw new Error('modulo');
    const result = subscriptionChangeAfter(old, parsed.value, {
      weekday: THURSDAY,
      windows: WINDOWS,
      address: HOME,
    });
    expect(result.ok && result.terms.window).toEqual({ start: 480, end: 540 });
  });

  it('dalla consegna al ritiro: niente costo né indirizzo', () => {
    const result = after(form({ mode: 'PICKUP', window: '' }), null);
    expect(result.ok && result.terms).toMatchObject({
      mode: 'PICKUP',
      deliveryFeeMinor: 0,
      totalMinor: 77000,
      address: null,
      window: null,
    });
  });
});

describe('il JSON del cambio, la risposta e da quando vale', () => {
  it('le condizioni si rileggono uguali; un JSON rovinato non vale', () => {
    expect(parseSubscriptionTerms(JSON.parse(JSON.stringify(BEFORE)))).toEqual(BEFORE);
    expect(subscriptionTermsEqual(BEFORE, parseSubscriptionTerms(BEFORE)!)).toBe(true);
    expect(parseSubscriptionTerms({ ...BEFORE, lines: [] })).toBeNull();
    expect(parseSubscriptionTerms({ ...BEFORE, totalMinor: -1 })).toBeNull();
    expect(parseSubscriptionTerms('nope')).toBeNull();
  });

  it('il sì e il no con il cambio visto; il motivo facoltativo fino a 300', () => {
    const id = '0190a6f0-0000-7000-8000-0000000000cc';
    expect(subscriptionChangeAcceptSchema.parse({ changeId: id })).toEqual({ changeId: id });
    expect(subscriptionChangeDeclineSchema.parse({ changeId: id, reason: '' })).toEqual({
      changeId: id,
      reason: null,
    });
    expect(
      subscriptionChangeDeclineSchema.safeParse({ changeId: id, reason: 'x'.repeat(301) }).success,
    ).toBe(false);
  });

  it('vale dalla prima delle prossime consegne senza ordine', () => {
    expect(
      toIsoDate(
        subscriptionChangeEffectiveDate([
          { date: d('2027-01-07'), ordered: true },
          { date: d('2027-01-21'), ordered: false },
          { date: d('2027-01-14'), ordered: false },
        ])!,
      ),
    ).toBe('2027-01-14');
    expect(subscriptionChangeEffectiveDate([{ date: d('2027-01-07'), ordered: true }])).toBeNull();
  });
});
