/**
 * Le regole dei giorni degli ordini online di una fioreria (marketplace M4-1, ADR-093), lette in un
 * posto solo, dentro la transazione di chi le usa: modulo d'ordine, invio, vetrina, anteprima,
 * ricerca, pagina dell'ordine, lavoro di ogni giorno. Le regole vere sono nel dominio
 * (`marketplaceDateProblem`, `marketplaceWindowProblem`, `orderCalendar`, `pendingOrderDeadline`);
 * qui si leggono i dati della fioreria che servono, con l'ora di adesso nel suo fuso.
 */
import type { TransactionClient } from '@floral/db';
import {
  MARKETPLACE_ORDER_LIMITS,
  addDays,
  formatTimeOfDay,
  isWeekday,
  orderCalendar,
  toIsoDate,
  zonedClock,
  type DeliveryClosureRule,
  type DeliveryWindowRule,
  type MarketplaceDayRules,
  type OrderDayStatus,
  type Weekday,
} from '@floral/domain';
import { dateToParts, partsToDate } from './services/quote-internals';

/**
 * I giorni per accettare un ordine online della fioreria (1–3, `OnlineStore.acceptDays`): 3 se la
 * fioreria non ha ancora salvato il negozio online. Le funzioni SQL della scadenza leggono la stessa
 * colonna con lo stesso valore di riserva.
 */
export async function shopAcceptDaysTx(tx: TransactionClient, tenantId: string): Promise<number> {
  const store = await tx.onlineStore.findUnique({
    where: { tenantId },
    select: { acceptDays: true },
  });
  return store?.acceptDays ?? MARKETPLACE_ORDER_LIMITS.acceptDays;
}

/** Le regole dei giorni di una fioreria, adesso. */
export interface ShopOrderDays {
  readonly timezone: string;
  /** Oggi e l'ora di adesso nel fuso della fioreria, anticipo, giorni chiusi, chiusure, ora limite. */
  readonly rules: MarketplaceDayRules & {
    readonly closures: readonly DeliveryClosureRule[];
    readonly sameDayCutoffMinutes: number | null;
  };
  /** Le fasce della fioreria con i loro giorni, in ordine di orario. */
  readonly windows: readonly DeliveryWindowRule[];
  readonly acceptDays: number;
  readonly offersDelivery: boolean;
  readonly offersPickup: boolean;
}

/**
 * Le regole dei giorni della fioreria per gli ordini online, con le chiusure che toccano i prossimi
 * 60 giorni (gli unici che si possono scegliere). Senza la riga del negozio valgono i valori
 * iniziali (anticipo 1, tutti e due i modi, 3 giorni per accettare).
 */
export async function loadOrderDaysTx(
  tx: TransactionClient,
  tenantId: string,
  now: Date = new Date(),
): Promise<ShopOrderDays> {
  const [tenant, store, windows] = await Promise.all([
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true, deliveryClosedWeekdays: true },
    }),
    tx.onlineStore.findUnique({
      where: { tenantId },
      select: {
        minLeadDays: true,
        sameDayCutoffMinutes: true,
        acceptDays: true,
        offersDelivery: true,
        offersPickup: true,
      },
    }),
    tx.deliveryWindow.findMany({
      where: { tenantId },
      orderBy: [{ startMinutes: 'asc' }, { endMinutes: 'asc' }],
      select: { startMinutes: true, endMinutes: true, weekdays: true },
    }),
  ]);
  const clock = zonedClock(now, tenant.timezone);
  const closures = await tx.deliveryClosure.findMany({
    where: {
      tenantId,
      endDate: { gte: partsToDate(clock.today) },
      startDate: {
        lte: partsToDate(addDays(clock.today, MARKETPLACE_ORDER_LIMITS.scheduleDaysMax)),
      },
    },
    orderBy: [{ startDate: 'asc' }, { endDate: 'asc' }],
    select: { startDate: true, endDate: true },
  });
  return {
    timezone: tenant.timezone,
    rules: {
      today: clock.today,
      nowMinutes: clock.minutes,
      minLeadDays: store?.minLeadDays ?? 1,
      closedWeekdays: tenant.deliveryClosedWeekdays,
      closures: closures.map((closure) => ({
        startDate: dateToParts(closure.startDate)!,
        endDate: dateToParts(closure.endDate)!,
      })),
      sameDayCutoffMinutes: store?.sameDayCutoffMinutes ?? null,
    },
    windows,
    acceptDays: store?.acceptDays ?? MARKETPLACE_ORDER_LIMITS.acceptDays,
    offersDelivery: store?.offersDelivery ?? true,
    offersPickup: store?.offersPickup ?? true,
  };
}

/** Una fascia come la mostra chi compra: l'orario e i giorni in cui vale. */
export interface WindowDto {
  /** "HH:MM" nel fuso della fioreria. */
  readonly start: string;
  readonly end: string;
  /** 0 = domenica … 6 = sabato. */
  readonly weekdays: readonly Weekday[];
}

export function windowDto(window: DeliveryWindowRule): WindowDto {
  return {
    start: formatTimeOfDay(window.startMinutes),
    end: formatTimeOfDay(window.endMinutes),
    weekdays: window.weekdays.filter(isWeekday),
  };
}

/** Un giorno del calendario del modulo d'ordine (M4-1). */
export interface OrderCalendarDayDto {
  /** "AAAA-MM-GG". */
  readonly date: string;
  readonly status: OrderDayStatus;
  /** Le fasce che si possono scegliere quel giorno ("HH:MM"). */
  readonly windows: readonly { readonly start: string; readonly end: string }[];
}

/** I 60 giorni del calendario di chi compra, con lo stato e le fasce di ciascuno. */
export function orderCalendarDto(days: ShopOrderDays): OrderCalendarDayDto[] {
  return orderCalendar(days.rules, days.windows).map((day) => ({
    date: toIsoDate(day.date),
    status: day.status,
    windows: day.windows.map((window) => ({
      start: formatTimeOfDay(window.startMinutes),
      end: formatTimeOfDay(window.endMinutes),
    })),
  }));
}

/** La prima chiusura che non è ancora finita, nei prossimi 60 giorni (solo le date), o null. */
export function nextClosureDto(
  days: ShopOrderDays,
): { readonly startDate: string; readonly endDate: string } | null {
  const [first] = days.rules.closures;
  return first
    ? { startDate: toIsoDate(first.startDate), endDate: toIsoDate(first.endDate) }
    : null;
}
