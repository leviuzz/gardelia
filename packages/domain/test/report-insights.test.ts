import { describe, expect, it } from 'vitest';
import {
  COHORT_MONTHS,
  QUOTE_OUTCOMES,
  SERVICE_REQUEST_OUTCOMES,
  channelCounts,
  customerChannel,
  customerCohorts,
  customerValue,
  firstOrderDates,
  marginByOrder,
  marginByProduct,
  marginSummary,
  netLineMinor,
  newCustomerIds,
  periodCustomers,
  quoteDecisionSummary,
  quoteFunnel,
  quoteOrigin,
  quoteOutcome,
  serviceRequestOutcome,
  serviceRequestOutcomes,
  topCustomers,
  wasQuoteSent,
  type CustomerOrderRow,
  type ReportLine,
  type ReportQuote,
} from '../src/index';

/**
 * Report P1 (BI-01, ADR-103): margini per prodotto e per ordine, il percorso dal preventivo
 * all'ordine, i clienti nuovi e che tornano, le coorti e il valore dei clienti.
 */

const today = { year: 2026, month: 12, day: 1 };

const line = (overrides: Partial<ReportLine>): ReportLine => ({
  orderId: 'o1',
  catalogItemId: 'rosa',
  kind: 'CATALOG_ITEM',
  description: 'Rosa roja',
  quantity: 1,
  lineTotalMinor: 10_000,
  unitCostMinor: 4_000,
  ...overrides,
});

describe('margini per prodotto', () => {
  it('lo sconto si ripartisce come nel margine del periodo; i costi per pezzo', () => {
    const orders = new Map([
      ['o1', { subtotalMinor: 20_000, discountMinor: 2_000 }],
      ['o2', { subtotalMinor: 10_000, discountMinor: 0 }],
    ]);
    const lines = [
      line({ quantity: 2, lineTotalMinor: 20_000, unitCostMinor: 4_000 }),
      line({ orderId: 'o2', quantity: 1, lineTotalMinor: 10_000, unitCostMinor: 4_000 }),
    ];
    const [rosa] = marginByProduct(lines, orders);
    // 20 000 × 0,9 + 10 000 = 28 000; costo 3 × 4 000 = 12 000.
    expect(rosa).toMatchObject({
      key: 'rosa',
      quantity: 3,
      salesMinor: 28_000,
      coveredQuantity: 3,
      coveredSalesMinor: 28_000,
      costMinor: 12_000,
      marginMinor: 16_000,
      marginPercent: 57,
    });
    // Le stesse vendite del margine del periodo.
    expect(marginSummary(lines, orders).productSalesMinor).toBe(28_000);
    expect(netLineMinor(lines[0]!, orders.get('o1'))).toBe(18_000);
    expect(netLineMinor(lines[0]!, undefined)).toBe(20_000);
    // Uno sconto più grande del subtotale si ferma lì: la riga vale zero, mai meno.
    expect(netLineMinor(lines[0]!, { subtotalMinor: 20_000, discountMinor: 50_000 })).toBe(0);
  });

  it('costi in parte: il margine solo sulle vendite con il costo e su quanti pezzi', () => {
    const lines = [
      line({ quantity: 2, lineTotalMinor: 20_000, unitCostMinor: 5_000 }),
      line({ orderId: 'o2', quantity: 3, lineTotalMinor: 30_000, unitCostMinor: null }),
    ];
    const [rosa] = marginByProduct(lines, new Map());
    expect(rosa).toMatchObject({
      quantity: 5,
      salesMinor: 50_000,
      coveredQuantity: 2,
      coveredSalesMinor: 20_000,
      costMinor: 10_000,
      marginMinor: 10_000,
      marginPercent: 50,
    });
  });

  it('senza nessun costo niente margine («Manca il costo»)', () => {
    const [rosa] = marginByProduct([line({ unitCostMinor: null })], new Map());
    expect(rosa).toMatchObject({ coveredQuantity: 0, marginMinor: null, marginPercent: null });
  });

  it('i disegni del Designer insieme, le voci libere per descrizione; in ordine di vendite', () => {
    const products = marginByProduct(
      [
        line({
          catalogItemId: null,
          kind: 'BUILDER',
          description: 'Ramo de Ana',
          lineTotalMinor: 5_000,
        }),
        line({
          catalogItemId: null,
          kind: 'BUILDER',
          description: 'Ramo de Luis',
          lineTotalMinor: 7_000,
        }),
        line({
          catalogItemId: null,
          kind: 'CUSTOM',
          description: 'Arco ',
          lineTotalMinor: 30_000,
          unitCostMinor: null,
        }),
        line({
          catalogItemId: null,
          kind: 'CUSTOM',
          description: 'arco',
          lineTotalMinor: 10_000,
          unitCostMinor: null,
        }),
        line({ lineTotalMinor: 1_000 }),
      ],
      new Map(),
    );
    expect(products.map((product) => [product.key, product.salesMinor, product.quantity])).toEqual([
      ['custom:arco', 40_000, 2],
      ['builder', 12_000, 2],
      ['rosa', 1_000, 1],
    ]);
  });
});

describe('margini per ordine', () => {
  it('margine solo se ogni voce con un importo ha il costo; la consegna fuori', () => {
    const orders = new Map([
      ['o1', { subtotalMinor: 30_000, discountMinor: 3_000 }],
      ['o2', { subtotalMinor: 30_000, discountMinor: 0 }],
    ]);
    const result = marginByOrder(
      [
        line({ lineTotalMinor: 20_000, unitCostMinor: 8_000 }),
        line({ catalogItemId: 'globo', lineTotalMinor: 10_000, unitCostMinor: 2_000 }),
        // Un regalo a zero senza costo non ferma il margine (come il margine del periodo).
        line({ catalogItemId: 'tarjeta', lineTotalMinor: 0, unitCostMinor: null }),
        line({ orderId: 'o2', lineTotalMinor: 20_000, unitCostMinor: 8_000 }),
        line({
          orderId: 'o2',
          catalogItemId: null,
          kind: 'CUSTOM',
          description: 'Montaje',
          lineTotalMinor: 10_000,
          unitCostMinor: null,
        }),
      ],
      orders,
    );
    expect(result.get('o1')).toEqual({
      orderId: 'o1',
      productSalesMinor: 27_000,
      costMinor: 10_000,
      linesWithoutCost: 0,
      marginMinor: 17_000,
      marginPercent: 63,
    });
    expect(result.get('o2')).toMatchObject({
      productSalesMinor: 30_000,
      costMinor: 8_000,
      linesWithoutCost: 1,
      marginMinor: null,
      marginPercent: null,
    });
  });

  it('un ordine senza nessuna riga con il costo non ha margine', () => {
    const result = marginByOrder([line({ unitCostMinor: null, lineTotalMinor: 0 })], new Map());
    expect(result.get('o1')).toMatchObject({ linesWithoutCost: 0, marginMinor: null });
  });
});

const quote = (overrides: Partial<ReportQuote>): ReportQuote => ({
  status: 'SENT',
  validUntil: null,
  sentAt: new Date('2026-11-10T15:00:00Z'),
  statusChangedAt: new Date('2026-11-10T15:00:00Z'),
  totalMinor: 100_000,
  fromRequest: false,
  fromCare: false,
  ordered: false,
  ...overrides,
});

describe('esito e origine di un preventivo', () => {
  it('ogni stato ha il suo esito; un inviato oltre la validità è scaduto', () => {
    expect(quoteOutcome(quote({ status: 'DRAFT', sentAt: null }), today)).toBe('DRAFT');
    expect(quoteOutcome(quote({}), today)).toBe('WAITING');
    expect(quoteOutcome(quote({ validUntil: { year: 2026, month: 11, day: 30 } }), today)).toBe(
      'EXPIRED',
    );
    expect(quoteOutcome(quote({ validUntil: { year: 2026, month: 12, day: 1 } }), today)).toBe(
      'WAITING',
    );
    expect(quoteOutcome(quote({ status: 'ACCEPTED' }), today)).toBe('ACCEPTED');
    expect(quoteOutcome(quote({ status: 'ACCEPTED', ordered: true }), today)).toBe('ORDERED');
    expect(quoteOutcome(quote({ status: 'REJECTED' }), today)).toBe('REJECTED');
    expect(quoteOutcome(quote({ status: 'EXPIRED' }), today)).toBe('EXPIRED');
    expect(quoteOutcome(quote({ status: 'CANCELLED' }), today)).toBe('CANCELLED');
  });

  it('inviato: la data dell’invio o un esito che c’è solo dopo; annullato dopo l’invio resta inviato', () => {
    expect(wasQuoteSent({ sentAt: null }, 'DRAFT')).toBe(false);
    expect(wasQuoteSent({ sentAt: null }, 'CANCELLED')).toBe(false);
    expect(wasQuoteSent({ sentAt: new Date() }, 'CANCELLED')).toBe(true);
    expect(wasQuoteSent({ sentAt: new Date() }, 'DRAFT')).toBe(true);
    for (const outcome of ['WAITING', 'ACCEPTED', 'ORDERED', 'REJECTED', 'EXPIRED'] as const) {
      expect(wasQuoteSent({ sentAt: null }, outcome), outcome).toBe(true);
    }
  });

  it('origine: la richiesta prima di Floral Care, se no il banco', () => {
    expect(quoteOrigin({ fromRequest: true, fromCare: true })).toBe('REQUEST');
    expect(quoteOrigin({ fromRequest: false, fromCare: true })).toBe('CARE');
    expect(quoteOrigin({ fromRequest: false, fromCare: false })).toBe('COUNTER');
  });
});

describe('dal preventivo all’ordine', () => {
  it('fatti, inviati, accettati e ordini con i valori; il tasso sugli inviati; per origine', () => {
    const funnel = quoteFunnel(
      [
        quote({ status: 'DRAFT', sentAt: null, totalMinor: 10_000 }),
        quote({ totalMinor: 20_000 }),
        quote({ status: 'ACCEPTED', totalMinor: 30_000 }),
        quote({ status: 'ACCEPTED', ordered: true, totalMinor: 40_000, fromRequest: true }),
        quote({ status: 'REJECTED', totalMinor: 50_000, fromCare: true }),
        quote({ status: 'CANCELLED', sentAt: null, totalMinor: 60_000 }),
      ],
      today,
    );
    expect(funnel.created).toEqual({ count: 6, valueMinor: 210_000 });
    expect(funnel.sent).toEqual({ count: 4, valueMinor: 140_000 });
    expect(funnel.accepted).toEqual({ count: 2, valueMinor: 70_000 });
    expect(funnel.ordered).toEqual({ count: 1, valueMinor: 40_000 });
    expect(funnel.acceptRate).toBe(50);
    expect(Object.keys(funnel.outcomes)).toEqual([...QUOTE_OUTCOMES]);
    expect(funnel.outcomes.CANCELLED).toEqual({ count: 1, valueMinor: 60_000 });
    expect(funnel.outcomes.EXPIRED).toEqual({ count: 0, valueMinor: 0 });
    expect(funnel.byOrigin.REQUEST).toMatchObject({
      created: { count: 1 },
      ordered: { count: 1 },
      acceptRate: 100,
    });
    expect(funnel.byOrigin.CARE).toMatchObject({ sent: { count: 1 }, acceptRate: 0 });
    expect(funnel.byOrigin.COUNTER.created.count).toBe(4);
  });

  it('senza inviati il tasso non c’è', () => {
    const funnel = quoteFunnel([quote({ status: 'DRAFT', sentAt: null })], today);
    expect(funnel.acceptRate).toBeNull();
    expect(quoteFunnel([], today).created).toEqual({ count: 0, valueMinor: 0 });
  });

  it('il cliente decide in: mediana in ore dall’invio al sì e quanti entro 3 giorni', () => {
    const sent = new Date('2026-11-10T12:00:00Z');
    const after = (hours: number) => new Date(sent.getTime() + hours * 3_600_000);
    const summary = quoteDecisionSummary(
      [
        quote({ status: 'ACCEPTED', sentAt: sent, statusChangedAt: after(2) }),
        quote({ status: 'ACCEPTED', ordered: true, sentAt: sent, statusChangedAt: after(30) }),
        quote({ status: 'ACCEPTED', sentAt: sent, statusChangedAt: after(100) }),
        quote({ status: 'ACCEPTED', sentAt: sent, statusChangedAt: after(73) }),
        // Non contano: rifiutato, senza invio, sì prima dell'invio ricostruito.
        quote({ status: 'REJECTED', sentAt: sent, statusChangedAt: after(1) }),
        quote({ status: 'ACCEPTED', sentAt: null, statusChangedAt: after(1) }),
        quote({ status: 'ACCEPTED', sentAt: sent, statusChangedAt: after(-5) }),
      ],
      today,
    );
    // Ore: 2, 30, 73, 100 → mediana (30 + 73) / 2 = 51,5 → 52.
    expect(summary).toEqual({ decided: 4, medianHours: 52, withinFastDays: 2 });
    expect(quoteDecisionSummary([], today)).toEqual({
      decided: 0,
      medianHours: null,
      withinFastDays: 0,
    });
  });

  it('richieste della vetrina: chiusa con l’ordine o senza, ogni esito contato', () => {
    expect(serviceRequestOutcome({ status: 'CLOSED', ordered: true })).toBe('ORDERED');
    expect(serviceRequestOutcome({ status: 'CLOSED', ordered: false })).toBe('CLOSED');
    expect(serviceRequestOutcome({ status: 'QUOTED', ordered: false })).toBe('QUOTED');
    const result = serviceRequestOutcomes([
      { status: 'NEW', ordered: false },
      { status: 'CLOSED', ordered: true },
      { status: 'CLOSED', ordered: false },
      { status: 'DECLINED', ordered: false },
    ]);
    expect(result.arrived).toBe(4);
    expect(Object.keys(result.outcomes)).toEqual([...SERVICE_REQUEST_OUTCOMES]);
    expect(result.outcomes).toMatchObject({
      NEW: 1,
      ORDERED: 1,
      CLOSED: 1,
      DECLINED: 1,
      QUOTED: 0,
    });
  });
});

const row = (
  customerId: string,
  date: string,
  totalMinor = 10_000,
  orders = 1,
): CustomerOrderRow => ({
  customerId,
  date,
  orders,
  totalMinor,
});

const november = { from: '2026-11-01', to: '2026-12-01' };

describe('clienti del periodo', () => {
  const rows = [
    row('ana', '2026-03-05', 50_000),
    row('ana', '2026-11-14', 20_000),
    row('luis', '2026-11-02', 30_000),
    row('luis', '2026-11-20', 10_000, 2),
    row('marta', '2026-12-03', 99_000),
  ];

  it('nuovi (primo ordine nel periodo) e che tornano, con le vendite e la media', () => {
    expect(periodCustomers(rows, november)).toEqual({
      customers: 2,
      newCustomers: 1,
      returningCustomers: 1,
      salesMinor: 60_000,
      newSalesMinor: 40_000,
      returningSalesMinor: 20_000,
      averagePerCustomerMinor: 30_000,
    });
    expect(newCustomerIds(rows, november)).toEqual(['luis']);
    expect(firstOrderDates(rows).get('ana')).toBe('2026-03-05');
  });

  it('valore: tutti gli ordini prima della fine del periodo, ordini medi con un decimale', () => {
    // Ana 70 000 in 2 ordini, Luis 40 000 in 3 ordini; Marta (dicembre) fuori.
    expect(customerValue(rows, november)).toEqual({
      customers: 2,
      averageValueMinor: 55_000,
      averageOrders: 2.5,
    });
    expect(customerValue([], november)).toEqual({
      customers: 0,
      averageValueMinor: null,
      averageOrders: null,
    });
  });

  it('i migliori del periodo: speso nel periodo, poi ordini; «da sempre» anche dopo il periodo', () => {
    // Ana ricompra a dicembre: conta in «da sempre», non nel periodo né nel suo ordine.
    expect(topCustomers([...rows, row('ana', '2026-12-10', 5_000)], november)).toEqual([
      {
        customerId: 'luis',
        orders: 3,
        salesMinor: 40_000,
        lifetimeMinor: 40_000,
        firstDate: '2026-11-02',
      },
      {
        customerId: 'ana',
        orders: 1,
        salesMinor: 20_000,
        lifetimeMinor: 75_000,
        firstDate: '2026-03-05',
      },
    ]);
    expect(topCustomers(rows, november, 1)).toHaveLength(1);
    expect(periodCustomers([], november).averagePerCustomerMinor).toBeNull();
  });
});

describe('quanti tornano (coorti)', () => {
  it('12 mesi fino all’ultimo mese del periodo, dal più recente', () => {
    const cohorts = customerCohorts([], november, today);
    expect(cohorts).toHaveLength(COHORT_MONTHS);
    expect(cohorts[0]!.month).toBe('2026-11');
    expect(cohorts.at(-1)!.month).toBe('2025-12');
    const year = customerCohorts([], { from: '2026-01-01', to: '2027-01-01' }, today);
    expect(year[0]!.month).toBe('2026-12');
    expect(year.at(-1)!.month).toBe('2026-01');
    expect(cohorts[0]!.windows.map((window) => window.percent)).toEqual([null, null, null]);
  });

  it('l’anno in corso finisce con il mese di oggi: niente mesi che devono ancora venire', () => {
    const june = { year: 2027, month: 6, day: 10 };
    const cohorts = customerCohorts([], { from: '2027-01-01', to: '2028-01-01' }, june);
    expect(cohorts).toHaveLength(COHORT_MONTHS);
    expect(cohorts[0]!.month).toBe('2027-06');
    expect(cohorts.at(-1)!.month).toBe('2026-07');
    // Il mese in corso (giugno 2027 visto il 10 giugno) resta il primo.
    expect(customerCohorts([], { from: '2027-06-01', to: '2027-07-01' }, june)[0]!.month).toBe(
      '2027-06',
    );
  });

  it('ritorno entro 90, 180 e 365 giorni dal primo ordine; lo stesso giorno non conta', () => {
    const rows = [
      // Marzo: tre clienti nuovi.
      row('ana', '2026-03-05'),
      row('ana', '2026-03-05'),
      row('ana', '2026-05-01'), // 57 giorni dopo: entro 90.
      row('luis', '2026-03-20'),
      row('luis', '2026-08-10'), // 143 giorni dopo: entro 180.
      row('marta', '2026-03-31'),
      row('marta', '2026-03-31'), // lo stesso giorno: non è un ritorno.
    ];
    const march = customerCohorts(rows, november, today).find(
      (cohort) => cohort.month === '2026-03',
    )!;
    expect(march.customers).toBe(3);
    expect(march.windows).toEqual([
      { days: 90, returned: 1, percent: 33, complete: true },
      { days: 180, returned: 2, percent: 67, complete: true },
      // 31 marzo + 365 giorni = 31 marzo 2027: la finestra non è finita, il numero vale «finora».
      { days: 365, returned: 2, percent: 67, complete: false },
    ]);
  });

  it('una finestra è finita quando anche l’ultimo giorno del mese ha avuto tutti i giorni', () => {
    // Agosto: 31 agosto + 90 = 29 novembre, prima di oggi (1 dicembre) → finita.
    // Settembre: 30 settembre + 90 = 29 dicembre → non ancora.
    const rows = [row('ana', '2026-08-31'), row('luis', '2026-09-01')];
    const cohorts = customerCohorts(rows, november, today);
    const august = cohorts.find((cohort) => cohort.month === '2026-08')!;
    const september = cohorts.find((cohort) => cohort.month === '2026-09')!;
    expect(august.windows[0]).toMatchObject({ returned: 0, percent: 0, complete: true });
    expect(september.windows[0]).toMatchObject({ complete: false });
    // Il ritorno dopo la fine del periodo conta (si segue il cliente fino a oggi).
    const later = customerCohorts(
      [row('ana', '2026-10-01'), row('ana', '2026-11-30')],
      { from: '2026-10-01', to: '2026-11-01' },
      today,
    );
    expect(later[0]).toMatchObject({ month: '2026-10', customers: 1 });
    expect(later[0]!.windows[0]).toMatchObject({ returned: 1, percent: 100 });
  });
});

describe('fine della finestra', () => {
  it('il giorno in cui finisce la finestra non è ancora finita (un ordine può arrivare oggi)', () => {
    // Agosto: 31 agosto + 90 giorni = 29 novembre.
    const rows = [row('ana', '2026-08-31')];
    const august = (day: number) =>
      customerCohorts(rows, november, { year: 2026, month: 11, day }).find(
        (cohort) => cohort.month === '2026-08',
      )!.windows[0]!.complete;
    expect(august(29)).toBe(false);
    expect(august(30)).toBe(true);
  });
});

describe('come ti hanno conosciuto', () => {
  it('da Gardelia prima del canale; senza canale «non indicato», sempre per ultimo', () => {
    expect(
      customerChannel({ acquisitionSource: 'MARKETPLACE_B2C', acquisitionChannel: 'online_store' }),
    ).toBe('gardelia');
    expect(
      customerChannel({ acquisitionSource: 'MERCHANT_DIRECT', acquisitionChannel: 'instagram' }),
    ).toBe('instagram');
    expect(customerChannel({ acquisitionSource: 'IMPORT', acquisitionChannel: null })).toBe(
      'unknown',
    );
    expect(
      channelCounts([
        { acquisitionSource: 'MERCHANT_DIRECT', acquisitionChannel: null },
        { acquisitionSource: 'MERCHANT_DIRECT', acquisitionChannel: null },
        { acquisitionSource: 'MERCHANT_DIRECT', acquisitionChannel: null },
        { acquisitionSource: 'MERCHANT_DIRECT', acquisitionChannel: 'whatsapp' },
        { acquisitionSource: 'MARKETPLACE_B2C', acquisitionChannel: null },
        { acquisitionSource: 'MERCHANT_DIRECT', acquisitionChannel: 'whatsapp' },
      ]),
    ).toEqual([
      { channel: 'whatsapp', customers: 2 },
      { channel: 'gardelia', customers: 1 },
      { channel: 'unknown', customers: 3 },
    ]);
  });
});
