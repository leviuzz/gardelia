/**
 * Dati di prova, seconda parte (richiesta del founder, 02/12/2026): quello che serve per provare
 * staging senza preparare tutto a mano. Floral Care pronto con un contratto confermato, consegne,
 * negozio online con ramos online, ordini al banco e preventivi in stati diversi.
 *
 * Come la prima parte (`test-data.ts`, ADR-049): passa dai servizi veri con il contesto
 * dell'operatore (validazione, permessi, RLS, registro), non manda email (nessun mailer) e
 * rilanciata non duplica nulla. In più non sovrascrive mai quello che la fioreria ha già
 * impostato: tariffe, fasce, costo di consegna, descrizione e forme di pagamento si scrivono solo
 * se mancano; la sede e il suo indirizzo non si toccano. Ogni parte va per conto suo: se una
 * fallisce (o il piano non la include) le altre si fanno lo stesso.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  addDays,
  minorToDecimalString,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
  type CareFrequency,
  type CatalogOccasion,
  type CurrencyCode,
  type OrderStatus,
} from '@floral/domain';
import type { TenantContext } from '../context';
import { AppError, ConflictError, PlanRequiredError } from '../errors';
import { logger } from '../logger';
import { addCarePlant, confirmCareContract, createCareContract } from '../services/care-contracts';
import { createCareSlot, getCareSettings, updateCareSettings } from '../services/care-settings';
import { createCatalogItem, setCatalogItemOnline } from '../services/catalog';
import { addCustomerAddress } from '../services/customers';
import {
  addDeliveryWindow,
  getDeliverySettings,
  updateDeliverySettings,
} from '../services/delivery-settings';
import {
  getOnlineStoreSettings,
  setOnlineStorePublished,
  updateOnlineOrderSettings,
  updateOnlineStore,
} from '../services/online-store';
import {
  addCatalogItemToOrder,
  changeOrderStatus,
  confirmDraftOrder,
  createDraftOrder,
  recordOrderPayment,
} from '../services/orders';
import {
  addCatalogItemToQuote,
  addCustomLineToQuote,
  changeQuoteStatus,
  createQuote,
  updateQuoteDetails,
} from '../services/quotes';
import { addRecipeLine, getRecipe } from '../services/recipes';
import { setCatalogItemFeatured } from '../services/storefront-tools';
import { updateTenantProfile } from '../services/tenants';

/**
 * Esito di una parte:
 * - `done`: ha aggiunto qualcosa (`created` dice quante cose);
 * - `existing`: c'era già tutto, niente di nuovo;
 * - `no_plan`: il piano della fioreria non include la funzione (Floral Care);
 * - `failed`: un errore (nel log, con il codice): le altre parti vanno avanti.
 */
export interface TestPartOutcome {
  readonly status: 'done' | 'existing' | 'no_plan' | 'failed';
  readonly created: number;
  /** Il codice dell'errore (mai testi dei dati), solo con `failed`. */
  readonly error?: string;
}

export interface TestShopFlowsResult {
  readonly care: TestPartOutcome;
  readonly delivery: TestPartOutcome;
  readonly store: TestPartOutcome;
  readonly orders: TestPartOutcome;
  readonly quotes: TestPartOutcome;
}

/** Nota dei contratti di prova (interna): si riconoscono e non si creano due volte. */
export const TEST_CONTRACT_NOTE = 'Contrato de prueba (datos inventados).';
/** Nota interna degli ordini di prova. */
export const TEST_ORDER_NOTE = 'Pedido de prueba (datos inventados).';
/** Inizio del titolo dei preventivi di prova. */
export const TEST_QUOTE_TITLE = 'Cotización de prueba';
/** Telefono di prova della fioreria (numeri 555, che non esistono), solo se manca. */
export const TEST_SHOP_PHONE = '449 555 0100';

/** Le tariffe di Floral Care di prova (prezzi INDICATIVI in MXN), solo se mai salvate. */
const TEST_CARE_SETTINGS = {
  visitFee: '450',
  careFeeSmall: '10',
  careFeeMedium: '20',
  careFeeLarge: '40',
  frequencies: ['MONTHLY_1', 'MONTHLY_2', 'WEEKLY'],
  maxDistanceKm: '',
  minNoticeHours: '24',
  missedVisitPolicy: 'COUNTS',
  deadPlantPolicy: 'QUOTE',
  paymentDueDays: '10',
  termsText: 'Términos de prueba: escribe aquí los términos de tu servicio de Floral Care.',
} as const;

/** Le fasce di visita di prova: lunedì, mercoledì e venerdì, 2 posti. */
const TEST_CARE_SLOTS = [
  { weekday: '1', start: '09:00', end: '12:00', capacity: '2' },
  { weekday: '3', start: '15:00', end: '18:00', capacity: '2' },
  { weekday: '5', start: '09:00', end: '12:00', capacity: '2' },
] as const;

/** Le piante del contratto di prova (specie della nostra lista, se ci sono). */
const TEST_CARE_PLANTS = [
  { name: 'Monstera de la recepción', species: 'monstera', quantity: '1', size: 'LARGE' },
  { name: 'Teléfono en repisa', species: 'telefono', quantity: '3', size: 'MEDIUM' },
  { name: 'Lengua de suegra', species: 'lengua-de-suegra', quantity: '2', size: 'SMALL' },
  { name: 'Ficus lira', species: 'ficus-lira', quantity: '1', size: 'LARGE' },
] as const;

/** Le fasce di consegna di prova, solo se la fioreria non ne ha. */
const TEST_DELIVERY_WINDOWS = [
  { start: '09:00', end: '12:00' },
  { start: '12:00', end: '15:00' },
  { start: '15:00', end: '18:00' },
] as const;

const TEST_STORE_DESCRIPTION =
  'Florería de prueba: ramos, flores y plantas para todas las ocasiones. Los datos son inventados.';
const TEST_PAYMENT_INSTRUCTIONS =
  'Transferencia a la CLABE de prueba 000 000 0000 0000 0000 (no es real) o efectivo al recoger.';

export interface TestBouquet {
  readonly sku: string;
  readonly name: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly costMinor: number;
  readonly occasions: readonly CatalogOccasion[];
  readonly featured: boolean;
  /** Ingredienti: SKU dei prodotti di prova (`TEST_CATALOG`) e quantità. */
  readonly recipe: readonly { readonly sku: string; readonly quantity: number }[];
}

/** Ramos di prova, con la ricetta fatta dei fiori di prova (prezzi INDICATIVI in MXN). */
export const TEST_BOUQUETS: readonly TestBouquet[] = [
  {
    sku: 'PRB-RAMO-CLASICO',
    name: 'Ramo Clásico de rosas rojas',
    description: '12 rosas rojas con eucalipto, envueltas en papel coreano.',
    priceMinor: 89000,
    costMinor: 30000,
    occasions: ['LOVE', 'ANNIVERSARY'],
    featured: true,
    recipe: [
      { sku: 'PRB-ROSA-ROJA', quantity: 12 },
      { sku: 'PRB-EUCALIPTO', quantity: 3 },
      { sku: 'PRB-PAPEL-COREANO', quantity: 1 },
      { sku: 'PRB-LISTON-SATIN', quantity: 1 },
    ],
  },
  {
    sku: 'PRB-RAMO-PRIMAVERA',
    name: 'Ramo Primavera',
    description: 'Tulipanes amarillos, gerberas y nube, en papel kraft.',
    priceMinor: 75000,
    costMinor: 28000,
    occasions: ['BIRTHDAY', 'THANK_YOU'],
    featured: true,
    recipe: [
      { sku: 'PRB-TULIPAN', quantity: 6 },
      { sku: 'PRB-GERBERA', quantity: 4 },
      { sku: 'PRB-NUBE', quantity: 2 },
      { sku: 'PRB-PAPEL-KRAFT', quantity: 1 },
    ],
  },
  {
    sku: 'PRB-RAMO-GIRASOLES',
    name: 'Ramo de girasoles',
    description: '5 girasoles con ruscus, alegres y luminosos.',
    priceMinor: 52000,
    costMinor: 15000,
    occasions: ['BIRTHDAY', 'GET_WELL', 'GRADUATION'],
    featured: false,
    recipe: [
      { sku: 'PRB-GIRASOL', quantity: 5 },
      { sku: 'PRB-RUSCUS', quantity: 3 },
      { sku: 'PRB-PAPEL-KRAFT', quantity: 1 },
    ],
  },
  {
    sku: 'PRB-RAMO-BLANCO',
    name: 'Ramo Blanco elegante',
    description: 'Rosas y lilium blancos con eucalipto, para un detalle sereno.',
    priceMinor: 98000,
    costMinor: 38000,
    occasions: ['SYMPATHY', 'NEW_BABY'],
    featured: false,
    recipe: [
      { sku: 'PRB-ROSA-BLANCA', quantity: 8 },
      { sku: 'PRB-LILIUM', quantity: 3 },
      { sku: 'PRB-EUCALIPTO', quantity: 3 },
      { sku: 'PRB-PAPEL-COREANO', quantity: 1 },
    ],
  },
];

/** Un indirizzo inventato ad Aguascalientes per i clienti di prova. */
function testAddress(number: number) {
  return {
    label: 'Prueba',
    recipientName: '',
    recipientPhone: '',
    addressLine1: `Av. de Prueba ${number}`,
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryNotes: 'Dirección inventada para pruebas.',
    isDefault: 'on',
  };
}

/** Il codice di un errore per il risultato e il log (mai messaggi con dati). */
function errorCode(error: unknown): string {
  if (error instanceof ConflictError) return error.reason;
  if (error instanceof AppError) return error.code;
  return 'unexpected';
}

/** Esegue una parte: un errore non ferma le altre e finisce nel log con il suo codice. */
async function part(
  ctx: TenantContext,
  name: string,
  work: () => Promise<number>,
): Promise<TestPartOutcome> {
  try {
    const created = await work();
    return { status: created > 0 ? 'done' : 'existing', created };
  } catch (error) {
    if (error instanceof PlanRequiredError) return { status: 'no_plan', created: 0 };
    const code = errorCode(error);
    logger.warn(
      { err: error, tenantId: ctx.tenantId, part: name, code },
      'dati di prova: parte non riuscita',
    );
    return { status: 'failed', created: 0, error: code };
  }
}

/** Gli ID dei clienti attivi con questi nomi (i clienti di prova), dal più vecchio. */
async function activeCustomersByName(
  ctx: TenantContext,
  names: readonly string[],
): Promise<Map<string, string>> {
  const rows = await withTenantContext(getDb(), ctx, (tx) =>
    tx.customer.findMany({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE', displayName: { in: [...names] } },
      select: { id: true, displayName: true },
      orderBy: { createdAt: 'asc' },
    }),
  );
  const byName = new Map<string, string>();
  for (const row of rows) if (!byName.has(row.displayName)) byName.set(row.displayName, row.id);
  return byName;
}

/** L'indirizzo attivo predefinito (o il primo) del cliente; se non ne ha, uno inventato. */
async function ensureAddress(
  ctx: TenantContext,
  customerId: string,
  number: number,
): Promise<{ id: string; created: boolean }> {
  const existing = await withTenantContext(getDb(), ctx, (tx) =>
    tx.customerAddress.findFirst({
      where: { tenantId: ctx.tenantId, customerId, status: 'ACTIVE' },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: { id: true },
    }),
  );
  if (existing) return { id: existing.id, created: false };
  const added = await addCustomerAddress(ctx, customerId, testAddress(number));
  return { id: added.id, created: true };
}

/** Gli ID dei prodotti attivi con questi SKU. */
async function itemsBySku(
  ctx: TenantContext,
  skus: readonly string[],
): Promise<Map<string, string>> {
  const rows = await withTenantContext(getDb(), ctx, (tx) =>
    tx.catalogItem.findMany({
      where: { tenantId: ctx.tenantId, status: 'ACTIVE', sku: { in: [...skus] } },
      select: { id: true, sku: true },
    }),
  );
  return new Map(rows.flatMap((row) => (row.sku ? [[row.sku, row.id] as const] : [])));
}

/** La frequenza del contratto di prova fra quelle offerte: ogni settimana se c'è. */
function contractFrequency(offered: readonly CareFrequency[]): CareFrequency | null {
  if (offered.includes('WEEKLY')) return 'WEEKLY';
  return offered.find((frequency) => frequency !== 'CUSTOM') ?? null;
}

// ---------------------------------------------------------------------------------------------
// 1. Floral Care

async function fillCare(
  ctx: TenantContext,
  selfCustomerId: string | null,
  today: CalendarDate,
): Promise<number> {
  let created = 0;
  let settings = await getCareSettings(ctx);
  if (!settings.configured) {
    await updateCareSettings(ctx, TEST_CARE_SETTINGS);
    created += 1;
    settings = await getCareSettings(ctx);
  }
  if (!settings.slots.some((slot) => slot.active)) {
    for (const slot of TEST_CARE_SLOTS) {
      await createCareSlot(ctx, slot);
      created += 1;
    }
    settings = await getCareSettings(ctx);
  }
  if (!selfCustomerId) return created;

  const contracts = await withTenantContext(getDb(), ctx, (tx) =>
    tx.customerSubscription.findMany({
      where: {
        tenantId: ctx.tenantId,
        customerId: selfCustomerId,
        kind: 'CARE',
        status: { in: ['DRAFT', 'ACTIVE', 'PAUSED'] },
      },
      select: { id: true, status: true, notes: true },
    }),
  );
  // Un contratto aperto c'è già: niente di nuovo. Una bozza nostra (un giro interrotto) si
  // riprende; una bozza della fioreria non si tocca.
  if (contracts.some((contract) => contract.status !== 'DRAFT')) return created;
  if (contracts.some((contract) => contract.notes !== TEST_CONTRACT_NOTE)) return created;
  let contractId = contracts[0]?.id ?? null;

  if (!contractId) {
    const frequency = contractFrequency(settings.frequencies);
    const slot = settings.slots.find((candidate) => candidate.active);
    if (!frequency || !slot) return created;
    const address = await ensureAddress(ctx, selfCustomerId, 100);
    if (address.created) created += 1;
    const watering = settings.services
      .filter((service) => service.active && service.presetKey === 'watering')
      .map((service) => service.id);
    contractId = (
      await createCareContract(ctx, selfCustomerId, {
        customerAddressId: address.id,
        frequency,
        slotIds: [slot.id],
        startDate: toIsoDate(today),
        seats: '',
        serviceIds: watering,
        contactName: 'Recepción',
        contactPhone: '',
        accessNotes: 'Datos inventados para pruebas.',
        notes: TEST_CONTRACT_NOTE,
        outOfRangeConfirmed: '',
      })
    ).id;
    created += 1;
  }

  const plants = await withTenantContext(getDb(), ctx, async (tx) => ({
    count: await tx.carePlant.count({
      where: { tenantId: ctx.tenantId, subscriptionId: contractId, status: 'ACTIVE' },
    }),
    species: new Map(
      (
        await tx.canonicalFlower.findMany({
          where: { slug: { in: TEST_CARE_PLANTS.map((plant) => plant.species) } },
          select: { id: true, slug: true },
        })
      ).map((flower) => [flower.slug, flower.id]),
    ),
  }));
  if (plants.count === 0) {
    for (const plant of TEST_CARE_PLANTS) {
      await addCarePlant(ctx, contractId, {
        name: plant.name,
        canonicalFlowerId: plants.species.get(plant.species) ?? '',
        quantity: plant.quantity,
        size: plant.size,
        location: '',
        light: '',
        watering: '',
        instructions: '',
      });
      created += 1;
    }
  }
  await confirmCareContract(ctx, contractId);
  return created + 1;
}

// ---------------------------------------------------------------------------------------------
// 2. Consegne

async function fillDelivery(ctx: TenantContext): Promise<number> {
  let created = 0;
  const delivery = await getDeliverySettings(ctx);
  if (delivery.windows.length === 0) {
    for (const window of TEST_DELIVERY_WINDOWS) {
      await addDeliveryWindow(ctx, window);
      created += 1;
    }
  }
  if (delivery.defaultFeeMinor === 0 && delivery.feeTiers.length === 0) {
    // Solo il costo: giorni chiusi e ordini al giorno restano quelli della fioreria.
    await updateDeliverySettings(ctx, {
      closedWeekdays: delivery.closedWeekdays.map(String),
      defaultFee: '80',
      dailyCapacity: delivery.dailyCapacity === null ? '' : String(delivery.dailyCapacity),
    });
    created += 1;
  }
  return created;
}

// ---------------------------------------------------------------------------------------------
// 3. Negozio online

async function fillStore(ctx: TenantContext): Promise<number> {
  let created = 0;

  // Il telefono serve per pubblicare e per gli ordini online: uno di prova solo se manca.
  const profile = await withTenantContext(getDb(), ctx, (tx) =>
    tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { displayName: true, contactEmail: true, contactPhone: true, timezone: true },
    }),
  );
  if (!profile.contactPhone) {
    await updateTenantProfile(ctx, {
      displayName: profile.displayName,
      contactEmail: profile.contactEmail ?? '',
      contactPhone: TEST_SHOP_PHONE,
      timezone: profile.timezone,
    });
    created += 1;
  }

  const store = await getOnlineStoreSettings(ctx);
  if (!store.description || store.paymentMethods.length === 0 || !store.paymentInstructions) {
    await updateOnlineStore(ctx, {
      description: store.description ?? TEST_STORE_DESCRIPTION,
      paymentMethods:
        store.paymentMethods.length > 0 ? [...store.paymentMethods] : ['TRANSFER', 'CASH'],
      paymentInstructions: store.paymentInstructions ?? TEST_PAYMENT_INSTRUCTIONS,
    });
    created += 1;
  }

  // I ramos: creati una volta, con la ricetta, online e (i primi due) in evidenza. Un ramo che la
  // fioreria ha già tolto dal negozio non torna online.
  const ingredients = await itemsBySku(
    ctx,
    TEST_BOUQUETS.flatMap((bouquet) => bouquet.recipe.map((line) => line.sku)),
  );
  const existing = await itemsBySku(
    ctx,
    TEST_BOUQUETS.map((bouquet) => bouquet.sku),
  );
  for (const bouquet of TEST_BOUQUETS) {
    if (existing.has(bouquet.sku)) continue;
    const item = await createCatalogItem(ctx, {
      type: 'BOUQUET',
      name: bouquet.name,
      description: bouquet.description,
      sku: bouquet.sku,
      canonicalFlowerId: null,
      variety: null,
      colors: [],
      saleUnit: 'PIECE',
      priceMinor: bouquet.priceMinor,
      costMinor: bouquet.costMinor,
      availability: 'AVAILABLE',
      prepMinutes: 30,
      heightCm: 50,
      widthCm: null,
      tags: ['prueba'],
      occasions: [...bouquet.occasions],
    });
    created += 1;
    for (const line of bouquet.recipe) {
      const ingredientItemId = ingredients.get(line.sku);
      if (!ingredientItemId) continue;
      await addRecipeLine(ctx, item.id, { ingredientItemId, quantity: line.quantity });
    }
    await setCatalogItemOnline(ctx, item.id, true);
    if (bouquet.featured) {
      try {
        await setCatalogItemFeatured(ctx, item.id, true);
      } catch (error) {
        // Già 8 prodotti in evidenza: il ramo resta online, senza la stella.
        if (!(error instanceof ConflictError)) throw error;
      }
    }
  }

  // Ordini online accesi (dopo telefono e pagamenti) e negozio pubblicato.
  const current = await getOnlineStoreSettings(ctx);
  if (!current.ordersEnabled) {
    await updateOnlineOrderSettings(ctx, {
      ordersEnabled: 'on',
      minLeadDays: String(Math.max(1, current.minLeadDays)),
      staffCanAccept: current.staffCanAccept ? 'on' : '',
    });
    created += 1;
  }
  if (!current.isPublished) {
    await setOnlineStorePublished(ctx, true);
    created += 1;
  }
  return created;
}

/** Quanti ramos di prova ci sono con la ricetta (per le prove). */
export async function testBouquetRecipeLines(ctx: TenantContext, sku: string): Promise<number> {
  const item = (await itemsBySku(ctx, [sku])).get(sku);
  if (!item) return 0;
  return (await getRecipe(ctx, item)).lines.length;
}

// ---------------------------------------------------------------------------------------------
// 4. Ordini al banco

interface TestOrderSpec {
  readonly customer: string;
  readonly inDays: number;
  readonly mode: 'DELIVERY' | 'PICKUP' | 'DRAFT';
  readonly lines: readonly { readonly sku: string; readonly quantity: number }[];
  readonly steps: readonly OrderStatus[];
  readonly payment: 'FULL' | 'HALF' | 'NONE';
  readonly cardMessage?: string;
}

/** Gli ordini di prova: oggi, domani e i giorni dopo, in stati diversi. */
export const TEST_ORDERS: readonly TestOrderSpec[] = [
  {
    customer: 'María José Ramírez',
    inDays: 0,
    mode: 'PICKUP',
    lines: [{ sku: 'PRB-RAMO-CLASICO', quantity: 1 }],
    steps: ['READY', 'PICKED_UP'],
    payment: 'FULL',
  },
  {
    customer: 'Fernanda Castillo',
    inDays: 0,
    mode: 'DELIVERY',
    lines: [
      { sku: 'PRB-RAMO-PRIMAVERA', quantity: 1 },
      { sku: 'PRB-GIRASOL', quantity: 3 },
    ],
    steps: ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED'],
    payment: 'FULL',
    cardMessage: '¡Feliz cumpleaños!',
  },
  {
    customer: 'Alejandro Gutiérrez',
    inDays: 0,
    mode: 'DELIVERY',
    lines: [{ sku: 'PRB-RAMO-BLANCO', quantity: 1 }],
    steps: ['IN_PREPARATION'],
    payment: 'HALF',
    cardMessage: 'Con cariño, de parte de todos.',
  },
  {
    customer: 'Daniela Morales',
    inDays: 1,
    mode: 'DELIVERY',
    lines: [{ sku: 'PRB-RAMO-GIRASOLES', quantity: 2 }],
    steps: [],
    payment: 'NONE',
    cardMessage: '¡Felicidades por tu graduación!',
  },
  {
    customer: 'Ricardo Vega',
    inDays: 2,
    mode: 'PICKUP',
    lines: [{ sku: 'PRB-ROSA-ROJA', quantity: 24 }],
    steps: [],
    payment: 'NONE',
  },
  {
    customer: 'Sofía Herrera',
    inDays: 3,
    mode: 'DRAFT',
    lines: [{ sku: 'PRB-RAMO-PRIMAVERA', quantity: 1 }],
    steps: [],
    payment: 'NONE',
  },
];

async function orderTotalMinor(ctx: TenantContext, orderId: string): Promise<number> {
  const order = await withTenantContext(getDb(), ctx, (tx) =>
    tx.order.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: orderId },
      select: { totalMinor: true },
    }),
  );
  return order.totalMinor;
}

async function fillOrders(ctx: TenantContext, today: CalendarDate): Promise<number> {
  const already = await withTenantContext(getDb(), ctx, (tx) =>
    tx.order.count({ where: { tenantId: ctx.tenantId, notes: TEST_ORDER_NOTE } }),
  );
  if (already > 0) return 0;
  const customers = await activeCustomersByName(
    ctx,
    TEST_ORDERS.map((order) => order.customer),
  );
  const items = await itemsBySku(
    ctx,
    TEST_ORDERS.flatMap((order) => order.lines.map((line) => line.sku)),
  );
  const currency = ctx.currency as CurrencyCode;
  let created = 0;
  for (const [index, spec] of TEST_ORDERS.entries()) {
    const customerId = customers.get(spec.customer);
    const lines = spec.lines.flatMap((line) => {
      const catalogItemId = items.get(line.sku);
      return catalogItemId ? [{ catalogItemId, quantity: String(line.quantity) }] : [];
    });
    if (!customerId || lines.length === 0) continue;

    const { id } = await createDraftOrder(ctx, { customerId });
    created += 1;
    for (const line of lines) await addCatalogItemToOrder(ctx, id, line);
    if (spec.mode === 'DRAFT') continue;

    const address =
      spec.mode === 'DELIVERY' ? await ensureAddress(ctx, customerId, 200 + index) : null;
    await confirmDraftOrder(ctx, id, {
      fulfillmentMode: spec.mode,
      scheduledDate: toIsoDate(addDays(today, spec.inDays)),
      windowStart: '10:00',
      windowEnd: '13:00',
      customerAddressId: address?.id ?? '',
      recipientName: '',
      recipientPhone: '',
      deliveryNotes: '',
      cardMessage: spec.cardMessage ?? '',
      cardSignature: '',
      deliveryFee: spec.mode === 'DELIVERY' ? '80' : '',
      notes: TEST_ORDER_NOTE,
    });
    for (const step of spec.steps) {
      await changeOrderStatus(ctx, id, step, { confirmShortage: true });
    }
    if (spec.payment !== 'NONE') {
      const total = await orderTotalMinor(ctx, id);
      const amount = spec.payment === 'FULL' ? total : Math.floor(total / 2);
      await recordOrderPayment(ctx, id, {
        amount: minorToDecimalString(amount, currency),
        method: spec.payment === 'FULL' ? 'CASH' : 'TRANSFER',
        kind: spec.payment === 'FULL' ? 'BALANCE' : 'DEPOSIT',
        paidOn: '',
        reference: '',
      });
    }
  }
  return created;
}

// ---------------------------------------------------------------------------------------------
// 5. Preventivi

interface TestQuoteSpec {
  readonly customer: string;
  readonly items: readonly { readonly sku: string; readonly quantity: number }[];
  readonly custom: readonly {
    readonly description: string;
    readonly quantity: number;
    readonly unitPrice: string;
  }[];
  readonly steps: readonly ('SENT' | 'ACCEPTED')[];
}

/** I preventivi di prova: una bozza, uno inviato, uno accettato. */
export const TEST_QUOTES: readonly TestQuoteSpec[] = [
  {
    customer: 'Valeria Navarro',
    items: [{ sku: 'PRB-RAMO-CLASICO', quantity: 1 }],
    custom: [],
    steps: [],
  },
  {
    customer: 'Hotel Quinta Real Aguascalientes',
    items: [{ sku: 'PRB-RAMO-BLANCO', quantity: 4 }],
    custom: [{ description: 'Centros de mesa para evento', quantity: 10, unitPrice: '650' }],
    steps: ['SENT'],
  },
  {
    customer: 'Restaurante La Huerta',
    items: [{ sku: 'PRB-RAMO-GIRASOLES', quantity: 3 }],
    custom: [{ description: 'Arreglo para la barra', quantity: 1, unitPrice: '1200' }],
    steps: ['SENT', 'ACCEPTED'],
  },
];

async function fillQuotes(ctx: TenantContext): Promise<number> {
  const already = await withTenantContext(getDb(), ctx, (tx) =>
    tx.quote.count({
      where: { tenantId: ctx.tenantId, title: { startsWith: TEST_QUOTE_TITLE } },
    }),
  );
  if (already > 0) return 0;
  const customers = await activeCustomersByName(
    ctx,
    TEST_QUOTES.map((quote) => quote.customer),
  );
  const items = await itemsBySku(
    ctx,
    TEST_QUOTES.flatMap((quote) => quote.items.map((line) => line.sku)),
  );
  let created = 0;
  for (const [index, spec] of TEST_QUOTES.entries()) {
    const customerId = customers.get(spec.customer);
    if (!customerId) continue;
    const { id } = await createQuote(ctx, { customerId });
    created += 1;
    for (const line of spec.items) {
      const catalogItemId = items.get(line.sku);
      if (catalogItemId) {
        await addCatalogItemToQuote(ctx, id, { catalogItemId, quantity: String(line.quantity) });
      }
    }
    for (const line of spec.custom) {
      await addCustomLineToQuote(ctx, id, {
        description: line.description,
        quantity: String(line.quantity),
        unitPrice: line.unitPrice,
      });
    }
    await updateQuoteDetails(ctx, id, {
      title: `${TEST_QUOTE_TITLE} ${index + 1}`,
      notes: 'Datos inventados para pruebas.',
      discount: '',
      validUntil: '',
    });
    for (const step of spec.steps) await changeQuoteStatus(ctx, id, step);
  }
  return created;
}

// ---------------------------------------------------------------------------------------------

/**
 * Le parti nuove, in quest'ordine: Floral Care, consegne, negozio (i ramos servono agli ordini e
 * ai preventivi), ordini, preventivi. `selfCustomerId` è «Cliente de prueba (tú)», il cliente del
 * contratto di Floral Care.
 */
export async function fillTestShopFlows(
  ctx: TenantContext,
  selfCustomerId: string | null,
  now: Date,
): Promise<TestShopFlowsResult> {
  const today = todayInTimeZone(ctx.timezone, now);
  const care = await part(ctx, 'care', () => fillCare(ctx, selfCustomerId, today));
  const delivery = await part(ctx, 'delivery', () => fillDelivery(ctx));
  const store = await part(ctx, 'store', () => fillStore(ctx));
  const orders = await part(ctx, 'orders', () => fillOrders(ctx, today));
  const quotes = await part(ctx, 'quotes', () => fillQuotes(ctx));
  return { care, delivery, store, orders, quotes };
}
