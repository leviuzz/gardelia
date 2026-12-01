/**
 * Report → «Clienti» (BI-01 P1, ADR-103): chi torna e quanto vale un cliente. Regole pure sulle
 * righe «cliente, giorno, ordini, totale» degli ordini consegnati o ritirati (il giorno di consegna
 * è un giorno del calendario della fioreria: niente fusi).
 *
 *  - **Nuovo** nel periodo: il suo primo ordine consegnato o ritirato è nel periodo; gli altri
 *    clienti che hanno comprato nel periodo **tornano**.
 *  - **Quanti tornano** (le coorti): i clienti per mese del primo ordine, e quanti hanno ricomprato
 *    (un ordine in un giorno dopo il primo) entro 90, 180 e 365 giorni. Una finestra non ancora
 *    finita per tutti i clienti del mese si dice «finora».
 *  - **Valore:** tutti gli ordini fino alla fine del periodo, diviso i clienti che hanno comprato.
 *  - Contano solo gli ordini: Floral Care resta nella scheda Vendite.
 */
import { addDays, parseIsoDate, toIsoDate, type CalendarDate } from './calendar';

/** Le finestre del ritorno, in giorni dal primo ordine. */
export const COHORT_WINDOWS = [90, 180, 365] as const;
/** Quanti mesi di primi ordini mostrare (fino alla fine del periodo). */
export const COHORT_MONTHS = 12;
/** I clienti migliori del periodo. */
export const TOP_CUSTOMERS = 10;

export interface CustomerOrderRow {
  readonly customerId: string;
  /** Il giorno di consegna, «AAAA-MM-GG». */
  readonly date: string;
  /** Ordini consegnati o ritirati del cliente in quel giorno. */
  readonly orders: number;
  readonly totalMinor: number;
}

/** Il periodo come giorni «AAAA-MM-GG»: `from` incluso, `to` escluso. */
export interface IsoRange {
  readonly from: string;
  readonly to: string;
}

/** Il primo giorno con un ordine di ogni cliente (su tutte le righe date). */
export function firstOrderDates(rows: readonly CustomerOrderRow[]): Map<string, string> {
  const first = new Map<string, string>();
  for (const row of rows) {
    const current = first.get(row.customerId);
    if (current === undefined || row.date < current) first.set(row.customerId, row.date);
  }
  return first;
}

const inRange = (date: string, range: IsoRange) => date >= range.from && date < range.to;

export interface PeriodCustomers {
  /** Clienti con almeno un ordine nel periodo. */
  readonly customers: number;
  readonly newCustomers: number;
  readonly returningCustomers: number;
  readonly salesMinor: number;
  readonly newSalesMinor: number;
  readonly returningSalesMinor: number;
  /** Vendite del periodo diviso i clienti; null senza clienti. */
  readonly averagePerCustomerMinor: number | null;
}

/** I clienti del periodo: nuovi (primo ordine nel periodo) e che tornano. */
export function periodCustomers(
  rows: readonly CustomerOrderRow[],
  period: IsoRange,
): PeriodCustomers {
  const first = firstOrderDates(rows);
  const sales = new Map<string, number>();
  for (const row of rows) {
    if (!inRange(row.date, period)) continue;
    sales.set(row.customerId, (sales.get(row.customerId) ?? 0) + row.totalMinor);
  }
  let newCustomers = 0;
  let newSalesMinor = 0;
  let salesMinor = 0;
  for (const [customerId, total] of sales) {
    salesMinor += total;
    const firstDate = first.get(customerId);
    if (firstDate !== undefined && inRange(firstDate, period)) {
      newCustomers += 1;
      newSalesMinor += total;
    }
  }
  return {
    customers: sales.size,
    newCustomers,
    returningCustomers: sales.size - newCustomers,
    salesMinor,
    newSalesMinor,
    returningSalesMinor: salesMinor - newSalesMinor,
    averagePerCustomerMinor: sales.size > 0 ? Math.round(salesMinor / sales.size) : null,
  };
}

export interface CohortWindow {
  readonly days: (typeof COHORT_WINDOWS)[number];
  /** Quanti clienti del mese hanno ricomprato entro la finestra (finora, se non è finita). */
  readonly returned: number;
  /** Su tutti i clienti del mese, in percento intero; null senza clienti. */
  readonly percent: number | null;
  /** La finestra è finita per tutti i clienti del mese (se no il numero vale «finora»). */
  readonly complete: boolean;
}

export interface CustomerCohort {
  /** «AAAA-MM»: il mese del primo ordine. */
  readonly month: string;
  /** Clienti con il primo ordine in quel mese. */
  readonly customers: number;
  readonly windows: readonly CohortWindow[];
}

const monthOf = (date: string) => date.slice(0, 7);

function shiftMonth(month: string, delta: number): string {
  const year = Number(month.slice(0, 4));
  const index = year * 12 + (Number(month.slice(5, 7)) - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** L'ultimo giorno di un mese «AAAA-MM». */
function lastDayOf(month: string): CalendarDate {
  const firstOfNext = parseIsoDate(`${shiftMonth(month, 1)}-01`);
  if (!firstOfNext) throw new Error(`Mese non valido: ${month}`);
  return addDays(firstOfNext, -1);
}

/**
 * Le coorti dei `COHORT_MONTHS` mesi che finiscono con l'ultimo mese del periodo (`period.to`
 * escluso), ma mai dopo il mese di oggi: l'anno in corso non mostra i mesi che devono ancora venire.
 * Dal più recente. `rows` sono tutti gli ordini fino a oggi: un ritorno dopo la fine del periodo
 * conta (si segue il cliente nel tempo). `today` decide se una finestra è finita.
 */
export function customerCohorts(
  rows: readonly CustomerOrderRow[],
  period: IsoRange,
  today: CalendarDate,
): CustomerCohort[] {
  const todayIso = toIsoDate(today);
  const periodLastMonth = shiftMonth(monthOf(period.to), -1);
  const todayMonth = monthOf(todayIso);
  // «AAAA-MM» si confronta come testo.
  const lastMonth = periodLastMonth < todayMonth ? periodLastMonth : todayMonth;
  const months = Array.from({ length: COHORT_MONTHS }, (_, index) => shiftMonth(lastMonth, -index));
  const first = firstOrderDates(rows);
  const dates = new Map<string, string[]>();
  for (const row of rows) {
    const list = dates.get(row.customerId) ?? [];
    list.push(row.date);
    dates.set(row.customerId, list);
  }
  const byMonth = new Map<string, string[]>();
  for (const [customerId, firstDate] of first) {
    const month = monthOf(firstDate);
    const list = byMonth.get(month) ?? [];
    list.push(customerId);
    byMonth.set(month, list);
  }
  return months.map((month) => {
    const customers = byMonth.get(month) ?? [];
    const lastDay = lastDayOf(month);
    const windows = COHORT_WINDOWS.map((days) => {
      let returned = 0;
      for (const customerId of customers) {
        const firstDate = first.get(customerId);
        const start = firstDate ? parseIsoDate(firstDate) : null;
        if (!firstDate || !start) continue;
        const limit = toIsoDate(addDays(start, days));
        if ((dates.get(customerId) ?? []).some((date) => date > firstDate && date <= limit)) {
          returned += 1;
        }
      }
      return {
        days,
        returned,
        percent: customers.length > 0 ? Math.round((returned / customers.length) * 100) : null,
        // Finita quando anche chi ha comprato l'ultimo giorno del mese ha avuto tutti i giorni.
        complete: toIsoDate(addDays(lastDay, days)) < todayIso,
      };
    });
    return { month, customers: customers.length, windows };
  });
}

export interface CustomerValue {
  /** Clienti con almeno un ordine fino alla fine del periodo. */
  readonly customers: number;
  /** Quanto ha speso in media un cliente da quando compra; null senza clienti. */
  readonly averageValueMinor: number | null;
  /** Ordini in media per cliente (un decimale); null senza clienti. */
  readonly averageOrders: number | null;
}

/** Il valore dei clienti: tutti gli ordini prima della fine del periodo. */
export function customerValue(rows: readonly CustomerOrderRow[], period: IsoRange): CustomerValue {
  const customers = new Set<string>();
  let total = 0;
  let orders = 0;
  for (const row of rows) {
    if (row.date >= period.to) continue;
    customers.add(row.customerId);
    total += row.totalMinor;
    orders += row.orders;
  }
  const count = customers.size;
  return {
    customers: count,
    averageValueMinor: count > 0 ? Math.round(total / count) : null,
    averageOrders: count > 0 ? Math.round((orders / count) * 10) / 10 : null,
  };
}

export interface TopCustomer {
  readonly customerId: string;
  /** Ordini nel periodo. */
  readonly orders: number;
  /** Speso nel periodo. */
  readonly salesMinor: number;
  /** Speso da sempre: tutti gli ordini consegnati o ritirati, anche dopo il periodo. */
  readonly lifetimeMinor: number;
  /** Il giorno del primo ordine, «AAAA-MM-GG». */
  readonly firstDate: string;
}

/**
 * I clienti che hanno speso di più nel periodo (a parità, più ordini; poi l'id, stabile), con quanto
 * hanno speso da sempre su tutte le righe date (il servizio passa tutti gli ordini fino a oggi).
 */
export function topCustomers(
  rows: readonly CustomerOrderRow[],
  period: IsoRange,
  limit: number = TOP_CUSTOMERS,
): TopCustomer[] {
  const first = firstOrderDates(rows);
  const stats = new Map<string, { orders: number; sales: number; lifetime: number }>();
  for (const row of rows) {
    const stat = stats.get(row.customerId) ?? { orders: 0, sales: 0, lifetime: 0 };
    stat.lifetime += row.totalMinor;
    if (inRange(row.date, period)) {
      stat.orders += row.orders;
      stat.sales += row.totalMinor;
    }
    stats.set(row.customerId, stat);
  }
  return [...stats]
    .filter(([, stat]) => stat.orders > 0)
    .map(([customerId, stat]) => ({
      customerId,
      orders: stat.orders,
      salesMinor: stat.sales,
      lifetimeMinor: stat.lifetime,
      firstDate: first.get(customerId) ?? period.from,
    }))
    .sort(
      (a, b) =>
        b.salesMinor - a.salesMinor ||
        b.orders - a.orders ||
        a.customerId.localeCompare(b.customerId),
    )
    .slice(0, limit);
}

/** I clienti nuovi del periodo (primo ordine nel periodo). */
export function newCustomerIds(rows: readonly CustomerOrderRow[], period: IsoRange): string[] {
  return [...firstOrderDates(rows)]
    .filter(([, date]) => inRange(date, period))
    .map(([customerId]) => customerId);
}

/** «Da Gardelia» (D-24) o il canale scritto nel cliente; senza, «non indicato». */
export type CustomerChannelKey = string;
export const CUSTOMER_CHANNEL_GARDELIA = 'gardelia';
export const CUSTOMER_CHANNEL_UNKNOWN = 'unknown';

export function customerChannel(customer: {
  readonly acquisitionSource: string;
  readonly acquisitionChannel: string | null;
}): CustomerChannelKey {
  if (customer.acquisitionSource === 'MARKETPLACE_B2C') return CUSTOMER_CHANNEL_GARDELIA;
  return customer.acquisitionChannel ?? CUSTOMER_CHANNEL_UNKNOWN;
}

/** Quanti clienti per canale, dal più usato («non indicato» sempre per ultimo). */
export function channelCounts(
  customers: readonly {
    readonly acquisitionSource: string;
    readonly acquisitionChannel: string | null;
  }[],
): { readonly channel: CustomerChannelKey; readonly customers: number }[] {
  const counts = new Map<string, number>();
  for (const customer of customers) {
    const channel = customerChannel(customer);
    counts.set(channel, (counts.get(channel) ?? 0) + 1);
  }
  return [...counts]
    .map(([channel, count]) => ({ channel, customers: count }))
    .sort((a, b) => {
      if (a.channel === CUSTOMER_CHANNEL_UNKNOWN) return 1;
      if (b.channel === CUSTOMER_CHANNEL_UNKNOWN) return -1;
      return b.customers - a.customers || a.channel.localeCompare(b.channel);
    });
}
