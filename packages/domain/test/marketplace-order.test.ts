import { describe, expect, it } from 'vitest';
import {
  MARKETPLACE_DATE_ERRORS,
  MARKETPLACE_ORDER_LIMITS,
  checkoutOccasion,
  ORDER_LIMITS,
  earliestMarketplaceDate,
  isPendingOrderExpired,
  marketplaceDateProblem,
  marketplaceLinesFromForm,
  marketplaceOrderSchema,
  onlineOrderAcceptSchema,
  onlineOrderNeedsFreeDeliveryConfirmation,
  onlineOrderRejectSchema,
  onlineRejectReasonText,
  pendingOrderDeadline,
  pendingOrderDeadlineShown,
  pendingOrderClockStart,
  pendingOrderNeedsReminder,
  pendingReminderAlreadySent,
} from '../src/index';

/** Ordine del cliente online (ADR-067). */
const today = { year: 2026, month: 11, day: 23 }; // lunedì

describe('righe dal modulo', () => {
  it('solo i campi qty.<id> con una quantità maggiore di zero', () => {
    expect(
      marketplaceLinesFromForm({
        'qty.a1': '2',
        'qty.b2': '0',
        'qty.c3': '',
        other: '5',
      }),
    ).toEqual([{ itemId: 'a1', quantity: 2 }]);
    // Forma annidata di formDataToObject.
    expect(marketplaceLinesFromForm({ qty: { a1: '3', b2: '0' } })).toEqual([
      { itemId: 'a1', quantity: 3 },
    ]);
  });

  it('quantità strane non spariscono: le rifiuta lo schema', () => {
    const lines = marketplaceLinesFromForm({ qty: { a1: '1.5', b2: 'abc', c3: '-1' } });
    expect(lines).toHaveLength(3);
    const parsed = marketplaceOrderSchema('MX').safeParse({
      lines: lines.map((line) => ({ ...line, itemId: '0192f5c1-6b2f-7000-8000-000000000001' })),
      fulfillmentMode: 'PICKUP',
      scheduledDate: '2026-11-25',
      contactPhone: '449 555 0101',
    });
    expect(parsed.success).toBe(false);
  });
});

describe('colori scelti nelle righe (M2-1)', () => {
  const id = '0192f5c1-6b2f-7000-8000-000000000001';
  const base = {
    fulfillmentMode: 'PICKUP',
    scheduledDate: '2026-11-25',
    contactPhone: '449 555 0101',
  };

  it('`choices.<id>` accanto a `qty.<id>`, piatti o annidati', () => {
    expect(
      marketplaceLinesFromForm({ 'qty.a1': '2', 'choices.a1': 'aaaaaaa1pink', 'choices.b2': 'x' }),
    ).toEqual([{ itemId: 'a1', quantity: 2, choices: 'aaaaaaa1pink' }]);
    expect(
      marketplaceLinesFromForm({ qty: { a1: '1' }, choices: { a1: 'aaaaaaa1white' } }),
    ).toEqual([{ itemId: 'a1', quantity: 1, choices: 'aaaaaaa1white' }]);
  });

  it('lo schema tiene le scelte valide e scarta le altre senza errori', () => {
    const parsed = marketplaceOrderSchema('MX').parse({
      ...base,
      lines: marketplaceLinesFromForm({
        [`qty.${id}`]: '1',
        [`choices.${id}`]: 'aaaaaaa1pink_rotto_aaaaaaa2nonexiste_aaaaaaa1white',
      }),
    });
    expect(parsed.lines).toEqual([
      { itemId: id, quantity: 1, choices: [{ tag: 'aaaaaaa1', color: 'pink' }], arrange: null },
    ]);
    // Senza il campo: nessuna scelta (decide la fioreria).
    expect(
      marketplaceOrderSchema('MX').parse({ ...base, lines: [{ itemId: id, quantity: 1 }] }).lines,
    ).toEqual([{ itemId: id, quantity: 1, choices: [], arrange: null }]);
    // Già come elenco (dal server): le voci strane si scartano.
    expect(
      marketplaceOrderSchema('MX').parse({
        ...base,
        lines: [
          {
            itemId: id,
            quantity: 1,
            choices: [{ tag: 'aaaaaaa2', color: 'gold' }, { tag: 'no', color: 'pink' }, 'x', null],
          },
        ],
      }).lines,
    ).toEqual([
      { itemId: id, quantity: 1, choices: [{ tag: 'aaaaaaa2', color: 'gold' }], arrange: null },
    ]);
  });
});

describe('confezione nelle righe (M2-2)', () => {
  const id = '0192f5c1-6b2f-7000-8000-000000000001';
  const base = {
    fulfillmentMode: 'PICKUP',
    scheduledDate: '2026-11-25',
    contactPhone: '449 555 0101',
  };

  it('`arrange.<id>` accanto a `qty.<id>`: 1 = sceglie la fioreria, un colore = quel colore', () => {
    expect(marketplaceLinesFromForm({ 'qty.a1': '12', 'arrange.a1': 'pink' })).toEqual([
      { itemId: 'a1', quantity: 12, arrange: 'pink' },
    ]);
    const parsed = marketplaceOrderSchema('MX').parse({
      ...base,
      lines: marketplaceLinesFromForm({
        qty: { [id]: '6' },
        arrange: { [id]: '1' },
      }),
    });
    expect(parsed.lines).toEqual([
      { itemId: id, quantity: 6, choices: [], arrange: { color: null } },
    ]);
    // Un colore sconosciuto vale «sceglie la fioreria»; il campo vuoto, niente confezione.
    expect(
      marketplaceOrderSchema('MX').parse({
        ...base,
        lines: [{ itemId: id, quantity: 6, arrange: 'viola' }],
      }).lines[0]?.arrange,
    ).toEqual({ color: null });
    expect(
      marketplaceOrderSchema('MX').parse({
        ...base,
        lines: [{ itemId: id, quantity: 6, arrange: '' }],
      }).lines[0]?.arrange,
    ).toBeNull();
  });
});

describe('modulo', () => {
  const valid = {
    lines: [{ itemId: '0192f5c1-6b2f-7000-8000-000000000001', quantity: 1 }],
    fulfillmentMode: 'DELIVERY',
    scheduledDate: '2026-11-25',
    window: '09:00-12:00',
    buyerAddressId: '',
    contactPhone: '449 555 0101',
  };

  it('fascia, telefono e righe; il costo di consegna non esiste nel modulo', () => {
    const parsed = marketplaceOrderSchema('MX').parse({ ...valid, deliveryFee: '0' });
    expect(parsed.window).toEqual({ start: 540, end: 720 });
    expect(parsed.contactPhone).toBe('+524495550101');
    expect(parsed.buyerAddressId).toBeNull();
    expect('deliveryFee' in parsed).toBe(false);
  });

  it('senza prodotti, senza telefono o con una fascia sbagliata non va', () => {
    const errors = marketplaceOrderSchema('MX').safeParse({
      ...valid,
      lines: [],
      contactPhone: '',
      window: '12:00-09:00',
    });
    expect(errors.success).toBe(false);
    const paths = errors.error!.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['lines', 'contactPhone', 'window']));
    // Testi nel modulo della compra (`checkout.validation.no_items`).
    expect(errors.error!.issues.find((issue) => issue.path[0] === 'lines')!.message).toBe(
      'checkout_no_items',
    );
    expect(
      marketplaceOrderSchema('MX').safeParse({
        ...valid,
        lines: [{ itemId: valid.lines[0]!.itemId, quantity: 51 }],
      }).success,
    ).toBe(false);
  });

  it('M8-1: senza le caselle nuove nessun codice, nessun consenso, nessuna data', () => {
    const parsed = marketplaceOrderSchema('MX').parse(valid);
    expect(parsed.promoCode).toBeNull();
    expect(parsed.marketingConsent).toBe(false);
    expect(parsed.addressLabel).toBeNull();
    expect(checkoutOccasion(parsed)).toBeNull();
  });

  it('M8-1: il codice si legge come nell’email; uno che non può essere un codice è un errore', () => {
    expect(marketplaceOrderSchema('MX').parse({ ...valid, promoCode: ' k7m-4qh ' }).promoCode).toBe(
      'K7M4QH',
    );
    const wrong = marketplaceOrderSchema('MX').safeParse({ ...valid, promoCode: 'HOLA' });
    expect(wrong.success).toBe(false);
    expect(wrong.error!.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['promoCode', 'checkout_promo_invalid'],
    ]);
  });

  it('M8-1: il telefono di chi ordina può essere di un altro paese', () => {
    const parsed = marketplaceOrderSchema('MX').parse({
      ...valid,
      contactPhone: '+1 512 555 0134',
    });
    expect(parsed.contactPhone).toBe('+15125550134');
  });

  it('M8-1: «Recordármela» vuole il giorno, il mese e il tipo; una personalizzata il nome', () => {
    const missing = marketplaceOrderSchema('MX').safeParse({ ...valid, occasionRemind: 'on' });
    expect(missing.success).toBe(false);
    expect(missing.error!.issues.map((issue) => issue.path.join('.')).sort()).toEqual([
      'occasionDay',
      'occasionMonth',
      'occasionType',
    ]);
    const custom = marketplaceOrderSchema('MX').safeParse({
      ...valid,
      occasionRemind: 'on',
      occasionType: 'CUSTOM',
      occasionMonth: '2',
      occasionDay: '30',
    });
    expect(custom.error!.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['occasionDay', 'invalid_date'],
      ['occasionLabel', 'required'],
    ]);
  });

  it('M8-1: la data dell’ordine, solo per chi compra o anche per la fioreria con il consenso', () => {
    const date = {
      ...valid,
      occasionType: 'BIRTHDAY',
      occasionPerson: ' Mamá ',
      occasionMonth: '5',
      occasionDay: '10',
      occasionLabel: 'ignorato',
    };
    const remindOnly = marketplaceOrderSchema('MX').parse({ ...date, occasionRemind: 'on' });
    expect(checkoutOccasion(remindOnly)).toEqual({
      type: 'BIRTHDAY',
      label: null,
      personName: 'Mamá',
      month: 5,
      day: 10,
      remind: true,
      share: false,
    });
    // Senza il consenso la data non va alla fioreria (e senza promemoria non c'è nessuna data).
    const shareWithoutConsent = marketplaceOrderSchema('MX').parse({
      ...date,
      occasionShare: 'on',
    });
    expect(checkoutOccasion(shareWithoutConsent)).toBeNull();
    const shared = marketplaceOrderSchema('MX').parse({
      ...date,
      occasionShare: 'on',
      marketingConsent: 'on',
    });
    expect(shared.marketingConsent).toBe(true);
    expect(checkoutOccasion(shared)).toMatchObject({ remind: false, share: true, day: 10 });
    // Un tipo strano senza caselle non è un errore: la data non c'è.
    expect(
      marketplaceOrderSchema('MX').safeParse({ ...valid, occasionType: 'PARTY' }).success,
    ).toBe(true);
  });
});

describe('giorno della consegna', () => {
  const rules = { today, minLeadDays: 1, closedWeekdays: [0] };

  it("rispetta l'anticipo, il limite e i giorni di chiusura", () => {
    expect(earliestMarketplaceDate(today, 1)).toEqual({ year: 2026, month: 11, day: 24 });
    expect(marketplaceDateProblem(today, rules)).toBe('too_soon');
    expect(marketplaceDateProblem({ year: 2026, month: 11, day: 24 }, rules)).toBeNull();
    // Domenica 29: chiuso.
    expect(marketplaceDateProblem({ year: 2026, month: 11, day: 29 }, rules)).toBe('closed_day');
    expect(marketplaceDateProblem({ year: 2027, month: 2, day: 1 }, rules)).toBe('too_far');
    // Anticipo 0: anche oggi.
    expect(marketplaceDateProblem(today, { ...rules, minLeadDays: 0 })).toBeNull();
    expect(MARKETPLACE_DATE_ERRORS.closed_day).toBe('checkout_closed_day');
  });
});

describe('impostazioni degli ordini online', () => {
  it('anticipo fra 0 e 14 giorni; servono un modo di pagare e il telefono', async () => {
    const { onlineOrderSettingsSchema, onlineOrdersBlockers } = await import('../src/index');
    expect(onlineOrderSettingsSchema.parse({ ordersEnabled: 'on', minLeadDays: '0' })).toEqual({
      ordersEnabled: true,
      minLeadDays: 0,
      // M3-3: lo staff accetta solo se la fioreria lo accende (spento di default).
      staffCanAccept: false,
    });
    expect(
      onlineOrderSettingsSchema.parse({ minLeadDays: '1', staffCanAccept: 'on' }).staffCanAccept,
    ).toBe(true);
    expect(onlineOrderSettingsSchema.safeParse({ minLeadDays: '15' }).success).toBe(false);
    expect(onlineOrdersBlockers({ paymentMethods: [], contactPhone: null })).toEqual([
      'store_needs_payment',
      'store_needs_contact',
    ]);
    expect(
      onlineOrdersBlockers({ paymentMethods: ['CASH'], contactPhone: '+524495550101' }),
    ).toEqual([]);
  });
});

describe('«Aceptar pedido» con la consegna a 0 (M0)', () => {
  it('chiede la conferma solo a domicilio con il costo a 0', () => {
    expect(
      onlineOrderNeedsFreeDeliveryConfirmation({
        fulfillmentMode: 'DELIVERY',
        deliveryFeeMinor: 0,
      }),
    ).toBe(true);
    expect(
      onlineOrderNeedsFreeDeliveryConfirmation({
        fulfillmentMode: 'DELIVERY',
        deliveryFeeMinor: 9000,
      }),
    ).toBe(false);
    expect(
      onlineOrderNeedsFreeDeliveryConfirmation({ fulfillmentMode: 'PICKUP', deliveryFeeMinor: 0 }),
    ).toBe(false);
  });

  it('la casella del modulo: accesa solo con «on»', () => {
    expect(onlineOrderAcceptSchema.parse({ freeDeliveryConfirmed: 'on' })).toEqual({
      freeDeliveryConfirmed: true,
    });
    expect(onlineOrderAcceptSchema.parse({})).toEqual({ freeDeliveryConfirmed: false });
  });
});

describe('scadenza di un ordine da accettare (M3-1)', () => {
  const zone = 'America/Mexico_City';
  const createdAt = new Date('2026-11-23T20:00:00Z');

  it('3 giorni dopo l’invio, se il giorno di consegna è più avanti', () => {
    const deadline = pendingOrderDeadline(
      { createdAt, scheduledDate: { year: 2026, month: 12, day: 10 } },
      zone,
    );
    expect(deadline).toEqual(
      new Date(createdAt.getTime() + MARKETPLACE_ORDER_LIMITS.acceptDays * 24 * 60 * 60 * 1000),
    );
  });

  it('al più tardi alla fine del giorno di consegna, nel fuso della fioreria', () => {
    const deadline = pendingOrderDeadline(
      { createdAt, scheduledDate: { year: 2026, month: 11, day: 24 } },
      zone,
    );
    // Fine del 24 novembre a Città del Messico (UTC−6) = 25 novembre 06:00 UTC.
    expect(deadline).toEqual(new Date('2026-11-25T06:00:00Z'));
    const order = { createdAt, scheduledDate: { year: 2026, month: 11, day: 24 } };
    expect(isPendingOrderExpired(order, new Date('2026-11-25T05:59:59Z'), zone)).toBe(false);
    expect(isPendingOrderExpired(order, new Date('2026-11-25T06:00:00Z'), zone)).toBe(true);
  });

  it('il promemoria: la scadenza arriva entro il prossimo giro (24 ore), non è già passata', () => {
    const deadline = new Date('2026-11-26T20:00:00Z');
    expect(pendingOrderNeedsReminder(deadline, new Date('2026-11-26T15:00:00Z'))).toBe(true);
    expect(pendingOrderNeedsReminder(deadline, new Date('2026-11-25T19:00:00Z'))).toBe(false);
    expect(pendingOrderNeedsReminder(deadline, new Date('2026-11-26T20:00:00Z'))).toBe(false);
  });

  it('si mostra l’ultimo minuto utile: mezzanotte diventa 23:59 del giorno prima', () => {
    // 25 novembre 06:00 UTC = mezzanotte a Città del Messico → «24 novembre, 23:59».
    expect(pendingOrderDeadlineShown(new Date('2026-11-25T06:00:00Z'))).toEqual(
      new Date('2026-11-25T05:59:00Z'),
    );
  });
});

describe('scadenza con i cambi da confermare (M3-2)', () => {
  const zone = 'America/Mexico_City';
  const createdAt = new Date('2026-11-23T20:00:00Z');
  const later = { year: 2026, month: 12, day: 10 };
  const day = 24 * 60 * 60 * 1000;

  it('il conto riparte dalla richiesta più recente o dalla risposta di chi compra', () => {
    const askedAt = new Date('2026-11-25T18:00:00Z');
    const answeredAt = new Date('2026-11-26T09:00:00Z');
    expect(pendingOrderClockStart({ createdAt })).toEqual(createdAt);
    expect(pendingOrderClockStart({ createdAt, changeAskedAt: askedAt })).toEqual(askedAt);
    expect(
      pendingOrderClockStart({ createdAt, changeAskedAt: askedAt, changeAnsweredAt: answeredAt }),
    ).toEqual(answeredAt);
    // Una data più vecchia dell'invio non accorcia mai il conto.
    expect(
      pendingOrderClockStart({ createdAt, changeAskedAt: new Date('2026-11-01T00:00:00Z') }),
    ).toEqual(createdAt);
    expect(
      pendingOrderDeadline({ createdAt, scheduledDate: later, changeAskedAt: askedAt }, zone),
    ).toEqual(new Date(askedAt.getTime() + MARKETPLACE_ORDER_LIMITS.acceptDays * day));
  });

  it('il tetto resta la fine del giorno di consegna, anche quello nuovo', () => {
    const askedAt = new Date('2026-11-25T18:00:00Z');
    const deadline = pendingOrderDeadline(
      { createdAt, scheduledDate: { year: 2026, month: 11, day: 26 }, changeAskedAt: askedAt },
      zone,
    );
    expect(deadline).toEqual(new Date('2026-11-27T06:00:00Z'));
    expect(
      isPendingOrderExpired(
        { createdAt, scheduledDate: later, changeAskedAt: askedAt },
        new Date(createdAt.getTime() + MARKETPLACE_ORDER_LIMITS.acceptDays * day),
        zone,
      ),
    ).toBe(false);
  });

  it('un promemoria per scadenza: dopo una richiesta o una risposta ne può partire un altro', () => {
    const clock = new Date('2026-11-25T18:00:00Z');
    expect(pendingReminderAlreadySent(null, clock)).toBe(false);
    expect(pendingReminderAlreadySent(new Date('2026-11-24T15:00:00Z'), clock)).toBe(false);
    expect(pendingReminderAlreadySent(new Date('2026-11-26T15:00:00Z'), clock)).toBe(true);
  });
});

describe('«Rifiuta» con un motivo pronto (M3-1)', () => {
  it('la frase pronta nella lingua del mercato, più il dettaglio facoltativo', () => {
    expect(onlineOrderRejectSchema.parse({ reasonCode: 'NO_AVAILABILITY', detail: '' })).toEqual({
      reasonCode: 'NO_AVAILABILITY',
      detail: null,
    });
    expect(onlineRejectReasonText('NO_AVAILABILITY', null)).toBe(
      'No tenemos disponibilidad para ese día.',
    );
    expect(onlineRejectReasonText('OUT_OF_STOCK', ' No hay girasoles. ')).toBe(
      'Se nos terminó un producto de tu pedido. No hay girasoles.',
    );
  });

  it('«Altro motivo» chiede il testo; niente motivi sconosciuti né testi troppo lunghi', () => {
    expect(
      onlineOrderRejectSchema.safeParse({ reasonCode: 'OTHER', detail: '' }).error?.issues,
    ).toEqual([expect.objectContaining({ path: ['detail'], message: 'required' })]);
    expect(
      onlineOrderRejectSchema.parse({ reasonCode: 'OTHER', detail: 'Cerramos por obra' }),
    ).toEqual({ reasonCode: 'OTHER', detail: 'Cerramos por obra' });
    expect(onlineRejectReasonText('OTHER', 'Cerramos por obra')).toBe('Cerramos por obra');
    expect(onlineOrderRejectSchema.safeParse({ reasonCode: 'NOPE', detail: '' }).success).toBe(
      false,
    );
    const long = 'a'.repeat(ORDER_LIMITS.cancelReason - 10);
    expect(
      onlineOrderRejectSchema.safeParse({ reasonCode: 'OUT_OF_AREA', detail: long }).error?.issues,
    ).toEqual([expect.objectContaining({ path: ['detail'], message: 'too_long' })]);
  });
});
