import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { todayInTimeZone } from '@floral/domain';
import {
  ForbiddenError,
  addCatalogItemToOrder,
  addCatalogItemToQuote,
  addCustomLineToOrder,
  cancelOrder,
  changeOrderStatus,
  changeQuoteStatus,
  confirmDraftOrder,
  createCatalogItem,
  createCustomer,
  createDraftOrder,
  createOrderFromQuote,
  createQuote,
  exportReport,
  getCustomerReport,
  getMarginReport,
  getQuoteReport,
  getSalesReport,
  type CatalogItemDto,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Report P1 (BI-01, ADR-103): «Margini» per prodotto e per ordine, «Preventivi» dal preventivo
 * all'ordine (con le richieste della vetrina), «Clienti» nuovi e che tornano, il loro valore, le
 * coorti e i canali, e i CSV. Solo chi gestisce; ogni fioreria vede solo i suoi numeri (A↔B).
 *
 * I dati di maggio 2026 (A):
 *  - Ana compra a marzo (1 rosa) e torna a maggio (2 rose + «Montaje» senza costo);
 *  - Luis, arrivato da Gardelia, compra a maggio la prima volta (1 rosa + 1 globo);
 *  - Marta ha un ordine solo confermato e uno annullato (non contano);
 *  - cinque preventivi fatti a maggio (uno diventato ordine, dalla richiesta della vetrina; uno
 *    rifiutato; una bozza; uno annullato dopo l'invio; uno in attesa) e uno di aprile;
 *  - quattro richieste della vetrina arrivate a maggio e una di aprile.
 */

const db = getDb();
let shop: TestShop;
let other: TestShop;
let rose: CatalogItemDto;
let balloon: CatalogItemDto;
const ids = { ana: '', luis: '', marta: '', q1: '', q2: '', q3: '', q4: '', q5: '', q6: '' };

function tomorrow(): string {
  const today = todayInTimeZone('America/Mexico_City');
  return new Date(Date.UTC(today.year, today.month - 1, today.day + 1)).toISOString().slice(0, 10);
}

const pickup = () => ({
  fulfillmentMode: 'PICKUP',
  scheduledDate: tomorrow(),
  windowStart: '',
  windowEnd: '',
  customerAddressId: '',
  recipientName: '',
  recipientPhone: '',
  deliveryNotes: '',
  cardMessage: '',
  cardSignature: '',
  deliveryFee: '',
  notes: '',
});

async function customer(target: TestShop, displayName: string, channel: string | null) {
  return (
    await createCustomer(target.owner, {
      type: 'PERSON',
      displayName,
      legalName: null,
      taxId: null,
      email: null,
      phone: null,
      notes: null,
      preferences: null,
      restrictions: null,
      tags: [],
      acquisitionChannel: channel,
      marketingConsent: false,
    })
  ).id;
}

/** Un pedido con le righe date, portato allo stato e spostato al giorno (anche nel passato). */
async function order(
  target: TestShop,
  customerId: string,
  options: {
    readonly items: readonly { readonly item: CatalogItemDto; readonly quantity: number }[];
    readonly custom?: string;
    readonly date: string;
    readonly status: 'PICKED_UP' | 'CONFIRMED' | 'CANCELLED';
  },
): Promise<string> {
  const { id } = await createDraftOrder(target.owner, { customerId });
  for (const line of options.items) {
    await addCatalogItemToOrder(target.owner, id, {
      catalogItemId: line.item.id,
      quantity: String(line.quantity),
    });
  }
  if (options.custom) {
    await addCustomLineToOrder(target.owner, id, {
      description: 'Montaje',
      quantity: '1',
      unitPrice: options.custom,
    });
  }
  await confirmDraftOrder(target.owner, id, pickup());
  if (options.status === 'PICKED_UP') {
    await changeOrderStatus(target.owner, id, 'IN_PREPARATION');
    await changeOrderStatus(target.owner, id, 'READY', { confirmShortage: true });
    await changeOrderStatus(target.owner, id, 'PICKED_UP');
  }
  if (options.status === 'CANCELLED') {
    await cancelOrder(target.owner, id, { reason: 'Prueba de reporte' });
  }
  await withTenantContext(db, target.owner, (tx) =>
    tx.order.updateMany({
      where: { tenantId: target.owner.tenantId, id },
      data: { scheduledDate: new Date(`${options.date}T00:00:00Z`) },
    }),
  );
  return id;
}

/** Un preventivo con una rosa, portato agli stati dati. */
async function quote(
  target: TestShop,
  customerId: string,
  item: CatalogItemDto,
  steps: readonly ('SENT' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED')[],
): Promise<string> {
  const { id } = await createQuote(target.owner, { customerId });
  if (steps.length > 0) {
    await addCatalogItemToQuote(target.owner, id, { catalogItemId: item.id, quantity: '1' });
  }
  for (const step of steps) await changeQuoteStatus(target.owner, id, step);
  return id;
}

/** Sposta la nascita (e, se dati, l'invio e l'ultimo cambio) di un preventivo. */
async function moveQuote(
  target: TestShop,
  id: string,
  times: { readonly createdAt: string; readonly sentAt?: string; readonly changedAt?: string },
) {
  await withTenantContext(db, target.owner, (tx) =>
    tx.quote.updateMany({
      where: { tenantId: target.owner.tenantId, id },
      data: {
        createdAt: new Date(times.createdAt),
        ...(times.sentAt ? { sentAt: new Date(times.sentAt) } : {}),
        ...(times.changedAt ? { statusChangedAt: new Date(times.changedAt) } : {}),
      },
    }),
  );
}

beforeAll(async () => {
  shop = await createTestShop('Florería Informes');
  other = await createTestShop('Florería Informes Ajena');
  rose = await createCatalogItem(
    shop.owner,
    itemInput({ name: 'Rosa informes', priceMinor: 10000, costMinor: 4000 }),
  );
  balloon = await createCatalogItem(
    shop.owner,
    itemInput({ name: 'Globo informes', priceMinor: 5000, costMinor: 2000 }),
  );
  ids.ana = await customer(shop, 'Ana Informes', 'instagram');
  ids.luis = await customer(shop, 'Luis Informes', null);
  ids.marta = await customer(shop, 'Marta Informes', null);
  // Luis è arrivato da Gardelia (il marketplace).
  await withTenantContext(db, shop.owner, (tx) =>
    tx.customer.updateMany({
      where: { tenantId: shop.owner.tenantId, id: ids.luis },
      data: { acquisitionSource: 'MARKETPLACE_B2C' },
    }),
  );

  await order(shop, ids.ana, {
    items: [{ item: rose, quantity: 1 }],
    date: '2026-03-05',
    status: 'PICKED_UP',
  });
  await order(shop, ids.ana, {
    items: [{ item: rose, quantity: 2 }],
    custom: '50',
    date: '2026-05-10',
    status: 'PICKED_UP',
  });
  await order(shop, ids.luis, {
    items: [
      { item: rose, quantity: 1 },
      { item: balloon, quantity: 1 },
    ],
    date: '2026-05-12',
    status: 'PICKED_UP',
  });
  await order(shop, ids.marta, {
    items: [{ item: rose, quantity: 1 }],
    date: '2026-05-20',
    status: 'CONFIRMED',
  });
  await order(shop, ids.marta, {
    items: [{ item: rose, quantity: 3 }],
    date: '2026-05-21',
    status: 'CANCELLED',
  });

  // I preventivi di maggio (e uno di aprile).
  ids.q1 = await quote(shop, ids.ana, rose, ['SENT', 'ACCEPTED']);
  await createOrderFromQuote(shop.owner, ids.q1, pickup());
  ids.q2 = await quote(shop, ids.ana, rose, ['SENT', 'REJECTED']);
  ids.q3 = await quote(shop, ids.luis, rose, []);
  ids.q4 = await quote(shop, ids.luis, rose, ['SENT', 'CANCELLED']);
  ids.q5 = await quote(shop, ids.marta, rose, ['SENT']);
  ids.q6 = await quote(shop, ids.marta, rose, ['SENT', 'ACCEPTED']);
  await moveQuote(shop, ids.q1, {
    createdAt: '2026-05-01T18:00:00Z',
    sentAt: '2026-05-02T16:00:00Z',
    changedAt: '2026-05-03T16:00:00Z',
  });
  for (const id of [ids.q2, ids.q3, ids.q4, ids.q5]) {
    await moveQuote(shop, id, { createdAt: '2026-05-02T18:00:00Z' });
  }
  await moveQuote(shop, ids.q6, { createdAt: '2026-04-20T18:00:00Z' });

  // Le richieste della vetrina (scritte come le lascerebbe il servizio): una chiusa con il
  // preventivo diventato ordine, una nuova, una rifiutata, una chiusa a mano; e una di aprile.
  await withSystemContext(
    db,
    { reason: 'test fixture: storefront requests for reports' },
    async (tx) => {
      const service = await tx.storefrontService.create({
        data: { tenantId: shop.owner.tenantId, kind: 'EVENT', isPublished: true },
        select: { id: true },
      });
      const request = (number: number, status: string, createdAt: string, declined = false) =>
        tx.serviceRequest.create({
          data: {
            tenantId: shop.owner.tenantId,
            number,
            serviceId: service.id,
            kind: 'EVENT',
            status,
            currency: 'MXN',
            contactPhone: '449 555 0101',
            submitKey: crypto.randomUUID(),
            createdAt: new Date(createdAt),
            ...(declined ? { declineReasonCode: 'OTHER', declineReason: 'No llegamos' } : {}),
          },
          select: { id: true },
        });
      const closedWithOrder = await request(1, 'CLOSED', '2026-05-01T17:00:00Z');
      await request(2, 'NEW', '2026-05-04T17:00:00Z');
      await request(3, 'DECLINED', '2026-05-05T17:00:00Z', true);
      await request(4, 'CLOSED', '2026-05-06T17:00:00Z');
      await request(5, 'NEW', '2026-04-30T17:00:00Z');
      await tx.quote.update({
        where: { id: ids.q1 },
        data: { serviceRequestId: closedWithOrder.id },
      });
    },
  );

  // L'altra fioreria a maggio: un cliente, una vendita, un preventivo. Non deve comparire in A.
  const foreignRose = await createCatalogItem(
    other.owner,
    itemInput({ name: 'Rosa ajena informes', priceMinor: 99900, costMinor: 100 }),
  );
  const foreignCustomer = await customer(other, 'Cliente ajeno informes', 'whatsapp');
  await order(other, foreignCustomer, {
    items: [{ item: foreignRose, quantity: 2 }],
    date: '2026-05-15',
    status: 'PICKED_UP',
  });
  const foreignQuote = await quote(other, foreignCustomer, foreignRose, ['SENT']);
  await moveQuote(other, foreignQuote, { createdAt: '2026-05-07T18:00:00Z' });
});

afterAll(async () => {
  await disconnectDb();
});

const MAY = { mes: '2026-05' };

describe('chi vede i report P1', () => {
  it('solo owner e manager, anche per i CSV', async () => {
    await expect(getMarginReport(shop.staff, MAY)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getQuoteReport(shop.staff, MAY)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getCustomerReport(shop.staff, MAY)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(exportReport(shop.staff, 'customers', MAY)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getMarginReport(shop.manager, MAY)).resolves.toBeDefined();
    await expect(exportReport(shop.manager, 'sales', MAY)).resolves.toBeDefined();
  });
});

describe('Margini', () => {
  it('per prodotto: solo i costi noti, con quanti pezzi; il margine del periodo come Vendite', async () => {
    const report = await getMarginReport(shop.owner, MAY);
    expect(report.period).toMatchObject({ kind: 'month', param: '2026-05' });
    expect(
      report.products.map((product) => [
        product.name,
        product.quantity,
        product.salesMinor,
        product.costMinor,
        product.marginMinor,
        product.marginPercent,
      ]),
    ).toEqual([
      ['Rosa informes', 3, 30000, 12000, 18000, 60],
      ['Globo informes', 1, 5000, 2000, 3000, 60],
      ['Montaje', 1, 5000, 0, null, null],
    ]);
    expect(report.productCount).toBe(3);
    const sales = await getSalesReport(shop.owner, MAY);
    expect(report.summary).toEqual(sales.margin);
    expect(report.summary).toMatchObject({
      productSalesMinor: 40000,
      coveredSalesMinor: 35000,
      costMinor: 14000,
      marginMinor: 21000,
      coveragePercent: 88,
      linesWithoutCost: 1,
    });
  });

  it('per ordine: dal totale più alto; niente margine se manca un costo; la consegna a parte', async () => {
    const report = await getMarginReport(shop.owner, MAY);
    expect(report.orderCount).toBe(2);
    expect(
      report.orders.map((row) => [
        row.customerName,
        row.date,
        row.totalMinor,
        row.productSalesMinor,
        row.costMinor,
        row.linesWithoutCost,
        row.marginMinor,
      ]),
    ).toEqual([
      ['Ana Informes', '2026-05-10', 25000, 25000, 8000, 1, null],
      ['Luis Informes', '2026-05-12', 15000, 15000, 6000, 0, 9000],
    ]);
    expect(report.orders[0]!.number).toMatch(/^PED-\d{4}$/);
  });
});

describe('Preventivi', () => {
  it('fatti nel periodo: inviati, accettati, ordini, esiti e origini', async () => {
    const report = await getQuoteReport(shop.owner, MAY);
    const { funnel } = report;
    expect(funnel.created).toEqual({ count: 5, valueMinor: 40000 });
    expect(funnel.sent).toEqual({ count: 4, valueMinor: 40000 });
    expect(funnel.accepted).toEqual({ count: 1, valueMinor: 10000 });
    expect(funnel.ordered).toEqual({ count: 1, valueMinor: 10000 });
    expect(funnel.acceptRate).toBe(25);
    expect(
      Object.fromEntries(Object.entries(funnel.outcomes).map(([key, step]) => [key, step.count])),
    ).toEqual({
      DRAFT: 1,
      WAITING: 1,
      ACCEPTED: 0,
      ORDERED: 1,
      REJECTED: 1,
      EXPIRED: 0,
      CANCELLED: 1,
    });
    expect(funnel.byOrigin.REQUEST).toMatchObject({
      created: { count: 1 },
      ordered: { count: 1 },
      acceptRate: 100,
    });
    expect(funnel.byOrigin.COUNTER).toMatchObject({
      created: { count: 4 },
      sent: { count: 3 },
      acceptRate: 0,
    });
    // Il sì un giorno dopo l'invio.
    expect(report.decision).toEqual({ decided: 1, medianHours: 24, withinFastDays: 1 });
  });

  it('le richieste della vetrina arrivate nel periodo, con quella chiusa dall’ordine', async () => {
    const { requests } = await getQuoteReport(shop.owner, MAY);
    expect(requests.arrived).toBe(4);
    expect(requests.outcomes).toMatchObject({
      ORDERED: 1,
      NEW: 1,
      DECLINED: 1,
      CLOSED: 1,
      QUOTED: 0,
    });
  });

  it('aprile ha solo il suo preventivo', async () => {
    const april = await getQuoteReport(shop.owner, { mes: '2026-04' });
    expect(april.funnel.created.count).toBe(1);
    expect(april.funnel.accepted.count).toBe(1);
    expect(april.requests.arrived).toBe(1);
  });
});

describe('Clienti', () => {
  it('nuovi e che tornano, valore, migliori e canali dei nuovi', async () => {
    const report = await getCustomerReport(shop.owner, MAY);
    expect(report.customers).toEqual({
      customers: 2,
      newCustomers: 1,
      returningCustomers: 1,
      salesMinor: 40000,
      newSalesMinor: 15000,
      returningSalesMinor: 25000,
      averagePerCustomerMinor: 20000,
    });
    expect(report.value).toEqual({ customers: 2, averageValueMinor: 25000, averageOrders: 1.5 });
    expect(
      report.top.map((row) => [
        row.name,
        row.orders,
        row.salesMinor,
        row.lifetimeMinor,
        row.firstDate,
      ]),
    ).toEqual([
      ['Ana Informes', 1, 25000, 35000, '2026-03-05'],
      ['Luis Informes', 1, 15000, 15000, '2026-05-12'],
    ]);
    expect(report.channels).toEqual([{ channel: 'gardelia', customers: 1 }]);
  });

  it('le coorti: Ana di marzo è tornata entro 90 giorni, Luis di maggio non ancora', async () => {
    const { cohorts } = await getCustomerReport(shop.owner, MAY);
    expect(cohorts[0]!.month).toBe('2026-05');
    const march = cohorts.find((cohort) => cohort.month === '2026-03')!;
    expect(march.customers).toBe(1);
    expect(march.windows[0]).toMatchObject({ days: 90, returned: 1, percent: 100, complete: true });
    const may = cohorts.find((cohort) => cohort.month === '2026-05')!;
    expect(may.customers).toBe(1);
    expect(may.windows[0]).toMatchObject({ returned: 0, percent: 0 });
  });
});

describe('CSV', () => {
  const lines = (csv: string) => csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');

  it('vendite per giorno, margini per prodotto e per ordine', async () => {
    const sales = await exportReport(shop.owner, 'sales', MAY);
    expect(sales.fileName).toBe('ventas-2026-05.csv');
    expect(sales.csv.startsWith('\uFEFF')).toBe(true);
    const salesLines = lines(sales.csv);
    expect(salesLines[0]).toBe('Día,Pedidos entregados,Ventas');
    expect(salesLines).toHaveLength(32);
    expect(salesLines).toContain('2026-05-10,1,250.00');
    expect(salesLines).toContain('2026-05-12,1,150.00');

    const products = lines((await exportReport(shop.owner, 'products', MAY)).csv);
    expect(products[0]).toBe(
      'Producto,Tipo,Cantidad,Ventas (con descuento),Cantidad con costo,Costo,Margen,Margen %',
    );
    expect(products[1]).toBe('Rosa informes,Catálogo,3,300.00,3,120.00,180.00,60');
    expect(products[3]).toBe('Montaje,Concepto libre,1,50.00,0,0.00,,');

    const orders = lines((await exportReport(shop.owner, 'orders', MAY)).csv);
    expect(orders).toHaveLength(3);
    expect(orders[2]).toMatch(
      /^PED-\d{4},2026-05-12,Luis Informes,150.00,0.00,150.00,60.00,0,90.00,60$/,
    );
  });

  it('preventivi con l’invio e l’esito, clienti con nuovo e canale', async () => {
    const quotes = lines((await exportReport(shop.owner, 'quotes', MAY)).csv);
    expect(quotes[0]).toBe('Cotización,Creada,Enviada,Cliente,Origen,Resultado,Total');
    expect(quotes).toHaveLength(6);
    expect(quotes).toContainEqual(
      expect.stringMatching(
        /^COT-\d{4},2026-05-01,2026-05-02,Ana Informes,Solicitud de la tienda en línea,Pedido creado,100.00$/,
      ),
    );
    expect(quotes).toContainEqual(
      expect.stringMatching(
        /^COT-\d{4},2026-05-02,,Luis Informes,De la florería,Borrador \(sin enviar\),0.00$/,
      ),
    );

    const customers = lines((await exportReport(shop.owner, 'customers', MAY)).csv);
    expect(customers).toEqual([
      'Cliente,Pedidos del periodo,Compras del periodo,Compras desde siempre,Primer pedido,Nuevo en el periodo,Cómo nos conoció',
      'Ana Informes,1,250.00,350.00,2026-03-05,no,Instagram',
      'Luis Informes,1,150.00,150.00,2026-05-12,sí,Gardelia (marketplace)',
    ]);
  });
});

describe('isolamento fra fiorerie (A↔B)', () => {
  it('ogni fioreria vede solo i suoi ordini, preventivi e clienti', async () => {
    const theirsMargins = await getMarginReport(other.owner, MAY);
    expect(theirsMargins.products.map((product) => product.name)).toEqual(['Rosa ajena informes']);
    const mineMargins = await getMarginReport(shop.owner, MAY);
    expect(mineMargins.products.map((product) => product.name)).not.toContain(
      'Rosa ajena informes',
    );

    expect((await getQuoteReport(other.owner, MAY)).funnel.created.count).toBe(1);
    expect((await getQuoteReport(other.owner, MAY)).requests.arrived).toBe(0);

    const theirsCustomers = await getCustomerReport(other.owner, MAY);
    expect(theirsCustomers.top.map((row) => row.name)).toEqual(['Cliente ajeno informes']);
    expect(theirsCustomers.channels).toEqual([{ channel: 'whatsapp', customers: 1 }]);
    const mineCustomers = await getCustomerReport(shop.owner, MAY);
    expect(mineCustomers.top.map((row) => row.name)).not.toContain('Cliente ajeno informes');

    const theirsCsv = (await exportReport(other.owner, 'customers', MAY)).csv;
    expect(theirsCsv).not.toContain('Ana Informes');
    expect((await exportReport(shop.owner, 'orders', MAY)).csv).not.toContain('Cliente ajeno');
  });
});
