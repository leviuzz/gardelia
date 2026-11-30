/**
 * Il riassunto del giorno per la squadra (ADR-096): ogni mattina, con il lavoro di ogni giorno,
 * un'email per persona e per fioreria con gli ordini e le visite di oggi, i numeri di domani e le
 * date speciali dei clienti dei prossimi 7 giorni. Acceso di default per proprietario e gerente,
 * spento per lo staff (PROPOSTO); ognuno lo cambia in «Le mie notifiche» o con un clic dall'email.
 *
 * Qui le regole pure: chi lo riceve, cosa vede secondo il suo ruolo, quando non c'è niente da dire.
 * I dati della fioreria li legge il lavoro (`core`), una volta per fioreria.
 */
import { z } from 'zod';
import type { OccasionType } from './customer';
import type { FulfillmentMode } from './order';
import { can, type MembershipRole } from './permissions';
import { checkboxField } from './validation';

export const DAILY_SUMMARY_LIMITS = {
  /** Tentativi di un riassunto non partito (come le altre email del lavoro di ogni giorno). */
  attempts: 3,
  /** Un riassunto «in invio» da più di un'ora si chiude senza rimandarlo (forse è partito). */
  staleMinutes: 60,
  /** Fiorerie per giro del lavoro di ogni giorno, e il suo tetto di tempo. */
  tenantsPerRun: 200,
  budgetMs: 8_000,
  /** Le date speciali dei clienti: da oggi a 7 giorni. */
  occasionDays: 7,
  /** Righe al massimo per sezione (oltre, «y N más» con il link alla pagina). */
  listMax: 25,
} as const;

/** Acceso di default per chi gestisce la fioreria; lo staff lo accende se vuole (PROPOSTO). */
export function dailySummaryDefault(role: MembershipRole): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}

/** `setting` vuoto (null) = il default del ruolo; altrimenti la scelta della persona. */
export function dailySummaryEnabled(role: MembershipRole, setting: boolean | null): boolean {
  return setting ?? dailySummaryDefault(role);
}

/** Il modulo di «Le mie notifiche»: la casella del riassunto del giorno. */
export const dailySummarySettingsSchema = z.object({ dailySummary: checkboxField() });
export type DailySummarySettingsInput = z.infer<typeof dailySummarySettingsSchema>;

/** Le parti del riassunto che una persona vede: solo quello che il suo ruolo può leggere. */
export interface DailySummarySections {
  readonly orders: boolean;
  readonly visits: boolean;
  readonly occasions: boolean;
}

export function dailySummarySections(
  role: MembershipRole,
  options: { readonly floralCare: boolean },
): DailySummarySections {
  return {
    orders: can(role, 'orders:read'),
    // Le visite solo con Floral Care nel piano della fioreria (come l'Agenda).
    visits: options.floralCare && can(role, 'subscriptions:read'),
    occasions: can(role, 'customers:read'),
  };
}

/** Un ordine di oggi ancora da fare. */
export interface DailySummaryOrderRow {
  readonly numberLabel: string;
  readonly windowStartMinutes: number | null;
  readonly windowEndMinutes: number | null;
  readonly mode: FulfillmentMode;
  /** La colonia (o la città) della consegna; null per il ritiro. */
  readonly zone: string | null;
  /** Ordine online ancora da accettare: «por aceptar». */
  readonly pendingAcceptance: boolean;
  readonly assignedMembershipId: string | null;
}

/** Una visita di Floral Care di oggi. */
export interface DailySummaryVisitRow {
  readonly startMinutes: number | null;
  readonly endMinutes: number | null;
  readonly customerName: string;
  /** Il nome di chi la fa, o null se non è assegnata. */
  readonly assigneeName: string | null;
  readonly assignedMembershipId: string | null;
}

/** Una data speciale di un cliente nei prossimi giorni. */
export interface DailySummaryOccasionRow {
  readonly daysUntil: number;
  readonly month: number;
  readonly day: number;
  readonly type: OccasionType;
  readonly label: string | null;
  /** Di chi è la data, se non è del cliente stesso (es. la mamma). */
  readonly personName: string | null;
  readonly customerName: string;
}

/** I dati di una fioreria per il giorno: li legge il lavoro una volta, valgono per tutti. */
export interface DailySummaryShopData {
  readonly ordersToday: readonly DailySummaryOrderRow[];
  readonly visitsToday: readonly DailySummaryVisitRow[];
  readonly ordersTomorrow: { readonly deliveries: number; readonly pickups: number };
  readonly visitsTomorrow: number;
  readonly occasions: readonly DailySummaryOccasionRow[];
}

export interface DailySummary {
  /** Null se il ruolo non vede gli ordini; le righe possono essere vuote («Hoy no hay pedidos»). */
  readonly orders: {
    readonly rows: readonly (DailySummaryOrderRow & { readonly mine: boolean })[];
    readonly total: number;
    readonly deliveries: number;
    readonly pickups: number;
    readonly pending: number;
    readonly mine: number;
  } | null;
  readonly visits: {
    readonly rows: readonly (DailySummaryVisitRow & { readonly mine: boolean })[];
    readonly total: number;
    readonly mine: number;
  } | null;
  /** I numeri di domani; null per le parti che il ruolo non vede. */
  readonly tomorrow: {
    readonly deliveries: number | null;
    readonly pickups: number | null;
    readonly visits: number | null;
  };
  readonly occasions: {
    readonly rows: readonly DailySummaryOccasionRow[];
    readonly total: number;
  } | null;
}

function byWindow(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/**
 * Il riassunto di una persona, o null se per lei non c'è niente da dire (niente ordini né visite
 * oggi e domani, nessuna data speciale nei prossimi giorni): in quel caso l'email non parte.
 */
export function buildDailySummary(
  data: DailySummaryShopData,
  recipient: {
    readonly role: MembershipRole;
    readonly membershipId: string;
    readonly floralCare: boolean;
  },
): DailySummary | null {
  const sections = dailySummarySections(recipient.role, { floralCare: recipient.floralCare });
  const max = DAILY_SUMMARY_LIMITS.listMax;

  const orders = sections.orders
    ? (() => {
        const all = [...data.ordersToday]
          .sort(
            (a, b) =>
              byWindow(a.windowStartMinutes, b.windowStartMinutes) ||
              byWindow(a.windowEndMinutes, b.windowEndMinutes) ||
              a.numberLabel.localeCompare(b.numberLabel),
          )
          .map((row) => ({ ...row, mine: row.assignedMembershipId === recipient.membershipId }));
        return {
          rows: all.slice(0, max),
          total: all.length,
          deliveries: all.filter((row) => row.mode === 'DELIVERY').length,
          pickups: all.filter((row) => row.mode === 'PICKUP').length,
          pending: all.filter((row) => row.pendingAcceptance).length,
          mine: all.filter((row) => row.mine).length,
        };
      })()
    : null;

  const visits = sections.visits
    ? (() => {
        const all = [...data.visitsToday]
          .sort(
            (a, b) =>
              byWindow(a.startMinutes, b.startMinutes) ||
              a.customerName.localeCompare(b.customerName),
          )
          .map((row) => ({ ...row, mine: row.assignedMembershipId === recipient.membershipId }));
        return {
          rows: all.slice(0, max),
          total: all.length,
          mine: all.filter((row) => row.mine).length,
        };
      })()
    : null;

  const occasions = sections.occasions
    ? (() => {
        const all = data.occasions
          .filter((row) => row.daysUntil >= 0 && row.daysUntil <= DAILY_SUMMARY_LIMITS.occasionDays)
          .sort(
            (a, b) => a.daysUntil - b.daysUntil || a.customerName.localeCompare(b.customerName),
          );
        return { rows: all.slice(0, max), total: all.length };
      })()
    : null;

  const tomorrow = {
    deliveries: sections.orders ? data.ordersTomorrow.deliveries : null,
    pickups: sections.orders ? data.ordersTomorrow.pickups : null,
    visits: sections.visits ? data.visitsTomorrow : null,
  };

  const somethingToSay =
    (orders?.total ?? 0) > 0 ||
    (visits?.total ?? 0) > 0 ||
    (occasions?.total ?? 0) > 0 ||
    (tomorrow.deliveries ?? 0) > 0 ||
    (tomorrow.pickups ?? 0) > 0 ||
    (tomorrow.visits ?? 0) > 0;
  return somethingToSay ? { orders, visits, tomorrow, occasions } : null;
}
