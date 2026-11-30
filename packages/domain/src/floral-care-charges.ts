/**
 * Floral Care, blocco 3 (ADR-082): cargos e pagamenti dei contratti. Regole pure, senza I/O.
 *
 * Una regola sola, per visita (docs/FLORAL_CARE_PLAN.md §3):
 *  - una visita del calendario è DOVUTA se non è "Por reprogramar" e non l'ha tolta la fioreria
 *    (cancellata dalla fioreria, cambio di calendario, fine del contratto, "No pudimos ir");
 *  - all'emissione del mese P si confronta "dovuta" con "cobrada": le dovute del mese entrano come
 *    visite del mese al prezzo di P; quelle dovute dei mesi prima e mai cobrate come debito; quelle
 *    cobrate e non più dovute come credito. Così ogni variazione va sul cargo del mese dopo e il
 *    cargo emesso non cambia più;
 *  - una visita chiusa (hecha, no se pudo, cancelada) con lo stato pari non si guarda più;
 *  - le visite extra fatte con la tariffa per visita e i servizi "una sola vez" fatti si cobrano una
 *    volta, nel cargo dopo la visita;
 *  - con il contratto attivo un cargo non va sotto zero: l'eccedenza passa al cargo dopo. Nel cargo
 *    finale di un contratto chiuso resta "a favor" e si chiude con una devolución;
 *  - blocco 3b: un "Ajuste para el próximo cargo" di chi gestisce entra una volta nel cargo dopo;
 *    un incasso alla visita resta "Por registrar" finché chi gestisce lo conferma (distribuito sui
 *    cargos più vecchi) o lo rifiuta; una visita mancata per il cliente, in un contratto con «Se
 *    agenda otra visita», resta "Por recuperar" finché non ha la sua visita di recupero gratis.
 *
 * Importi in unità minime, calcolati solo dal server: dal browser arriva solo quanto ha pagato il
 * cliente, e il server lo ricontrolla. Il cargo non è una factura: "Precios finales, sin impuestos"
 * (O-06).
 */
import { z } from 'zod';
import { zonedDateTime } from './ai';
import {
  addDays,
  addMonths,
  compareDates,
  daysInMonth,
  toIsoDate,
  type CalendarDate,
} from './calendar';
import type { CareVisitCancelReason, CareVisitStatus, MissedVisitPolicy } from './floral-care';
import type { CareExtraFee } from './floral-care-extras';
import { MAX_AMOUNT_MINOR, multiplyMinor, type CurrencyCode } from './money';
import { PAYMENT_METHODS, optionalUuidField } from './order';
import { parseDateInput } from './quote';
import {
  moneyField,
  optionalInteger,
  optionalText,
  requiredText,
  toTrimmedString,
} from './validation';

export const CARE_CHARGE_LIMITS = {
  /** "Días para pagar" della fioreria: da 1 a 90, 10 se non li sceglie. */
  dueDaysMin: 1,
  dueDaysMax: 90,
  dueDaysDefault: 10,
  paymentReference: 80,
  paymentNote: 300,
  /** Mesi emessi per contratto in un giro del lavoro (un contratto rimasto indietro recupera). */
  catchUpMonths: 3,
  /** Contratti per giro della manutenzione (una transazione per mese di ogni contratto). */
  jobBatch: 100,
  /**
   * Tetto di tempo dei cargos in un giro: la route di manutenzione ha 60 s in tutto (con le foto,
   * 20 s, e le email, 15 s). Quello che resta lo prende il giro dopo; la scadenza conta dal giorno
   * in cui il cargo nasce.
   */
  budgetMs: 15_000,
  /** Estado de cuenta: i cargos degli ultimi 12 mesi, più tutti quelli ancora aperti. */
  statementMonths: 12,
  /** Cargos aperti di un cliente su cui si distribuisce un pagamento. */
  allocationCharges: 120,
  /** Motivo di un ajuste: diventa l'etichetta della riga del cargo. */
  adjustmentReason: 120,
  /** Motivo del rifiuto di un incasso "por registrar". */
  rejectReason: 300,
  /** Ajustes in attesa per contratto: oltre è un errore, non un uso normale. */
  pendingAdjustments: 20,
  /**
   * Cancelación del cliente (decisione del founder del 24/11): si paga se arriva con meno di
   * queste ore di preavviso. La fioreria le sceglie, da 0 (mai) a 168 (una settimana); 12 se non
   * le sceglie.
   */
  lateCancelHoursMax: 168,
  lateCancelHoursDefault: 12,
} as const;

/** Numero del cargo: CAR-0001 (per fioreria). */
export function formatCareChargeNumber(value: number): string {
  return `CAR-${String(value).padStart(4, '0')}`;
}

// -----------------------------------------------------------------------------
// Vocabolari
// -----------------------------------------------------------------------------

/**
 * Le righe di un cargo:
 *  - VISITS: le visite del mese, insieme ("4 visitas × $490");
 *  - VISIT_DEBIT: una visita dovuta di un mese prima che non era nel suo cargo;
 *  - VISIT_CREDIT: una visita cobrada che non è più dovuta;
 *  - EXTRA_VISIT: una visita extra fatta con la tariffa per visita;
 *  - ONE_TIME_SERVICE: un servizio "una sola vez" fatto;
 *  - CREDIT_CARRIED_OUT / CREDIT_CARRIED_IN: il saldo a favore che passa al cargo dopo;
 *  - ADJUSTMENT: un ajuste di chi gestisce (blocco 3b);
 *  - ASSISTANT: l'Asistente de plantas (M6-3): il canone di un mese o un pacchetto di domande.
 */
export const CARE_CHARGE_LINE_KINDS = [
  'VISITS',
  'VISIT_DEBIT',
  'VISIT_CREDIT',
  'EXTRA_VISIT',
  'ONE_TIME_SERVICE',
  'CREDIT_CARRIED_IN',
  'CREDIT_CARRIED_OUT',
  'ADJUSTMENT',
  'ASSISTANT',
] as const;
export type CareChargeLineKind = (typeof CARE_CHARGE_LINE_KINDS)[number];

/** Perché una visita cobrada torna come credito. */
export const CARE_CREDIT_REASONS = [
  'TO_RESCHEDULE',
  'SHOP',
  'SCHEDULE_CHANGE',
  'CONTRACT_END',
  'NOT_DONE',
  /** Il cliente l'ha cancellata in tempo (o la fioreria non la cobra, "No cobrar esta vez"). */
  'CUSTOMER',
  /** Il contratto era in pausa quel giorno (ADR-097). */
  'PAUSE',
] as const;
export type CareCreditReason = (typeof CARE_CREDIT_REASONS)[number];

/** "No se pudo": il cliente non ha aperto (si paga) o la fioreria non è potuta andare (credito). */
export const CARE_NOT_DONE_CAUSES = ['CUSTOMER', 'SHOP'] as const;
export type CareNotDoneCause = (typeof CARE_NOT_DONE_CAUSES)[number];

/**
 * Un movimento di soldi del cliente: pagamento (positivo), storno di un movimento sbagliato
 * ("Anular", di segno opposto) o devolución di un saldo a favore (negativa).
 */
export const CARE_PAYMENT_KINDS = ['PAYMENT', 'REVERSAL', 'REFUND'] as const;
export type CarePaymentKind = (typeof CARE_PAYMENT_KINDS)[number];

/** Un incasso segnato dallo staff alla visita resta "Por registrar" finché chi gestisce decide. */
export const CARE_PAYMENT_STATUSES = ['RECORDED', 'PENDING', 'REJECTED'] as const;
export type CarePaymentStatus = (typeof CARE_PAYMENT_STATUSES)[number];

/**
 * Stato di un cargo, calcolato in lettura (mai salvato: "vencido" dipende dal giorno):
 *  - PENDING, PARTIAL, OVERDUE: il cliente deve ancora pagare (OVERDUE dopo la scadenza);
 *  - PAID: pagato; NO_BALANCE: il cargo vale 0;
 *  - IN_FAVOR: il cargo finale è a favore del cliente e la devolución manca; REFUNDED: fatta.
 */
export const CARE_CHARGE_STATUSES = [
  'PENDING',
  'PARTIAL',
  'OVERDUE',
  'PAID',
  'NO_BALANCE',
  'IN_FAVOR',
  'REFUNDED',
] as const;
export type CareChargeStatus = (typeof CARE_CHARGE_STATUSES)[number];

/** Il cliente deve ancora pagare qualcosa. */
export function isCareChargeOpen(status: CareChargeStatus): boolean {
  return status === 'PENDING' || status === 'PARTIAL' || status === 'OVERDUE';
}

/** Pestañas di "Cobros": por cobrar (anche vencidos), vencidos, pagados, a favor del cliente. */
export const CARE_CHARGE_VIEWS = ['open', 'overdue', 'paid', 'credit'] as const;
export type CareChargeView = (typeof CARE_CHARGE_VIEWS)[number];
export const CARE_CHARGE_PAGE_SIZE = 20;

// -----------------------------------------------------------------------------
// Mesi
// -----------------------------------------------------------------------------

/** Il mese di un giorno, come il suo primo giorno (così si salva `CareCharge.period`). */
export function carePeriodOf(date: CalendarDate): CalendarDate {
  return { year: date.year, month: date.month, day: 1 };
}

/** L'ultimo giorno del mese. */
export function carePeriodEnd(period: CalendarDate): CalendarDate {
  return { year: period.year, month: period.month, day: daysInMonth(period.year, period.month) };
}

/** Il mese `count` mesi dopo (o prima). */
export function addCarePeriods(period: CalendarDate, count: number): CalendarDate {
  return carePeriodOf(addMonths(carePeriodOf(period), count));
}

export function sameCarePeriod(a: CalendarDate, b: CalendarDate): boolean {
  return a.year === b.year && a.month === b.month;
}

/** "2026-11": la chiave di un mese (filtri, prezzi dei mesi già cobrati). */
export function carePeriodKey(date: CalendarDate): string {
  return toIsoDate(carePeriodOf(date)).slice(0, 7);
}

/** "AAAA-MM" → il primo giorno del mese, o null. */
export function parseCarePeriodKey(value: unknown): CalendarDate | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return null;
  return parseDateInput(`${value}-01`);
}

/**
 * I mesi da emettere per un contratto, in ordine: dal mese dopo l'ultimo emesso (o dal mese in
 * cui inizia) fino a quello in corso, al massimo `max` (un contratto rimasto indietro recupera un
 * po' a ogni giro). Vuoto se è già tutto emesso o il contratto parte più avanti.
 */
export function careBillingPeriods(input: {
  readonly firstPeriod: CalendarDate;
  readonly chargedThrough: CalendarDate | null;
  readonly currentPeriod: CalendarDate;
  readonly max: number;
}): CalendarDate[] {
  let next = input.chargedThrough
    ? addCarePeriods(input.chargedThrough, 1)
    : carePeriodOf(input.firstPeriod);
  if (compareDates(next, carePeriodOf(input.firstPeriod)) < 0) {
    next = carePeriodOf(input.firstPeriod);
  }
  const periods: CalendarDate[] = [];
  const last = carePeriodOf(input.currentPeriod);
  while (compareDates(next, last) <= 0 && periods.length < input.max) {
    periods.push(next);
    next = addCarePeriods(next, 1);
  }
  return periods;
}

// -----------------------------------------------------------------------------
// Visite dovute
// -----------------------------------------------------------------------------

/** I campi di una visita che servono ai cargos. */
export interface CareBillableVisit {
  readonly id: string;
  readonly isExtra: boolean;
  readonly status: CareVisitStatus;
  readonly cancelReason: CareVisitCancelReason | null;
  /** Solo per una cancellata dal cliente: true se si paga (meno preavviso del limite). */
  readonly cancelCharged: boolean | null;
  /** Solo per "No se pudo"; null (visite del blocco 2) vale "el cliente no abrió". */
  readonly notDoneCause: CareNotDoneCause | null;
  readonly scheduledDate: CalendarDate | null;
  readonly originalDate: CalendarDate;
  readonly extraFee: CareExtraFee | null;
  readonly extraFeeMinor: number | null;
  /** Quanto è cobrado adesso per questa visita; null = niente. */
  readonly billedMinor: number | null;
}

/** Il giorno di una visita per i cargos: quello programmato, o quello originale se non ce l'ha. */
export function careVisitDay(visit: {
  readonly scheduledDate: CalendarDate | null;
  readonly originalDate: CalendarDate;
}): CalendarDate {
  return visit.scheduledDate ?? visit.originalDate;
}

/** Hecha, no se pudo o cancelada: lo stato non cambia più. */
export function isCareVisitFinal(status: CareVisitStatus): boolean {
  return status === 'DONE' || status === 'NOT_DONE' || status === 'CANCELLED';
}

/**
 * Una visita del calendario è dovuta? Sì se è programmata (anche se nessuno l'ha chiusa), in
 * corso, fatta, "No se pudo" perché il cliente non ha aperto (decisione del founder del 24/11: si
 * paga anche se poi si recupera) o cancellata dal cliente con meno preavviso del limite della
 * fioreria (decisione del founder del 24/11, `careCancellationCharged`). No se è "Por
 * reprogramar", se l'ha tolta la fioreria, se la fioreria non è potuta andare o se il cliente l'ha
 * cancellata in tempo.
 */
export function careVisitOwed(visit: {
  readonly status: CareVisitStatus;
  readonly cancelReason: CareVisitCancelReason | null;
  readonly cancelCharged: boolean | null;
  readonly notDoneCause: CareNotDoneCause | null;
}): boolean {
  switch (visit.status) {
    case 'SCHEDULED':
    case 'IN_PROGRESS':
    case 'DONE':
      return true;
    case 'NOT_DONE':
      return visit.notDoneCause !== 'SHOP';
    case 'CANCELLED':
      return visit.cancelReason === 'CUSTOMER' && visit.cancelCharged === true;
    case 'TO_RESCHEDULE':
      return false;
  }
}

/**
 * Si paga una visita che il cliente cancella adesso? Sì se all'inizio della visita mancano meno
 * delle ore di preavviso del contratto (anche quando l'ora è già passata). Mai con 0 ore, né per
 * una visita senza giorno e ora ("Por reprogramar"). La fioreria può comunque non cobrarla
 * ("No cobrar esta vez", PROPOSTO): per un avviso arrivato in tempo e registrato tardi.
 */
export function careCancellationCharged(input: {
  readonly visitStart: Date | null;
  readonly lateCancelHours: number;
  readonly now: Date;
}): boolean {
  if (input.lateCancelHours <= 0 || !input.visitStart) return false;
  return input.visitStart.getTime() - input.now.getTime() < input.lateCancelHours * 3_600_000;
}

/** L'inizio di una visita, giorno e ora nel fuso della fioreria; null senza giorno o senza ora. */
export function careVisitStartAt(
  date: CalendarDate | null,
  startMinutes: number | null,
  timeZone: string,
): Date | null {
  if (!date || startMinutes === null) return null;
  return zonedDateTime(date, startMinutes, timeZone);
}

/**
 * Fino a quando il cliente può cancellare senza pagare: l'inizio della visita meno le ore del
 * contratto. Null se non si paga mai (0 ore) o se la visita non ha giorno e ora.
 */
export function careFreeCancelUntil(visitStart: Date | null, lateCancelHours: number): Date | null {
  if (lateCancelHours <= 0 || !visitStart) return null;
  return new Date(visitStart.getTime() - lateCancelHours * 3_600_000);
}

/** Quanto si cobra una visita extra: la tariffa per visita, solo se fatta; il resto non si cobra. */
export function careExtraVisitCharge(visit: {
  readonly status: CareVisitStatus;
  readonly extraFee: CareExtraFee | null;
  readonly extraFeeMinor: number | null;
}): number {
  if (visit.status !== 'DONE' || visit.extraFee !== 'VISIT_FEE') return 0;
  return Math.max(0, visit.extraFeeMinor ?? 0);
}

/** Perché una visita cobrada non è più dovuta (la riga di credito lo ricorda). */
export function careCreditReason(visit: {
  readonly status: CareVisitStatus;
  readonly cancelReason: CareVisitCancelReason | null;
}): CareCreditReason {
  if (visit.status === 'TO_RESCHEDULE') return 'TO_RESCHEDULE';
  if (visit.status === 'NOT_DONE') return 'NOT_DONE';
  if (visit.cancelReason === 'SCHEDULE_CHANGE') return 'SCHEDULE_CHANGE';
  if (visit.cancelReason === 'CONTRACT_END') return 'CONTRACT_END';
  if (visit.cancelReason === 'CUSTOMER') return 'CUSTOMER';
  if (visit.cancelReason === 'PAUSE') return 'PAUSE';
  return 'SHOP';
}

/**
 * Le visite di recupero ancora valide: una programmata, in corso, fatta o da riprogrammare. Se la
 * visita di recupero si cancella o non si può fare, la visita mancata torna "Por recuperar".
 */
export const CARE_LIVE_RECOVERY_STATUSES = [
  'SCHEDULED',
  'IN_PROGRESS',
  'DONE',
  'TO_RESCHEDULE',
] as const satisfies readonly CareVisitStatus[];

/**
 * Una visita si può recuperare con una visita gratis (decisione del founder del 24/11): è del
 * calendario, "No se pudo" perché il cliente non ha aperto (le visite di prima senza causa valgono
 * così) e il contratto dice «Se agenda otra visita». La visita mancata resta cobrada.
 */
export function careVisitRecoverable(
  visit: {
    readonly isExtra: boolean;
    readonly status: CareVisitStatus;
    readonly notDoneCause: CareNotDoneCause | null;
  },
  policy: MissedVisitPolicy | null,
): boolean {
  return (
    !visit.isExtra &&
    visit.status === 'NOT_DONE' &&
    visit.notDoneCause !== 'SHOP' &&
    policy === 'RECOVER'
  );
}

// -----------------------------------------------------------------------------
// Le righe di un cargo
// -----------------------------------------------------------------------------

/** Un servizio "una sola vez" fatto in una visita hecha e non ancora cobrado. */
export interface CareOneTimeServiceDone {
  readonly serviceResultId: string;
  readonly serviceId: string;
  /** Nome copiato quando la squadra l'ha segnato. */
  readonly name: string;
  /** Prezzo copiato quando la squadra l'ha segnato. */
  readonly priceMinor: number;
  /** Il giorno della visita. */
  readonly day: CalendarDate;
}

/** Un "Ajuste para el próximo cargo" non ancora entrato in un cargo (blocco 3b). */
export interface CarePendingAdjustment {
  readonly id: string;
  /** Con il segno: negativo a favore del cliente, positivo a suo carico. */
  readonly amountMinor: number;
  /** Il motivo, che diventa l'etichetta della riga. */
  readonly reason: string;
}

/**
 * M6-3: domande dell'assistente con un prezzo per il cliente non ancora in un cargo: il canone di un
 * mese (`MONTHLY`, con il suo mese) o un pacchetto approvato (`PACK`).
 */
export interface CareAssistantBillable {
  /** L'allocazione dei crediti che la riga porta nel cargo (una volta sola). */
  readonly id: string;
  readonly kind: 'MONTHLY' | 'PACK';
  /** Il mese delle domande (solo `MONTHLY`). */
  readonly period: CalendarDate | null;
  readonly priceMinor: number;
  readonly createdAt: Date;
}

/** Un saldo a favore di un cargo precedente da portare in questo. */
export interface CareCarriedCredit {
  readonly chargeId: string;
  /** Quanto è uscito da quel cargo (positivo). */
  readonly amountMinor: number;
}

export interface CareChargePlanInput {
  /** Il mese del cargo (primo giorno). */
  readonly period: CalendarDate;
  /** Il prezzo di una visita per questo mese: quello del contratto adesso. */
  readonly unitPriceMinor: number;
  /** Il prezzo di una visita nei cargos già emessi, per mese ("2026-11" → unità minime). */
  readonly pastPrices: ReadonlyMap<string, number>;
  /** Le visite non ancora sistemate del contratto (le altre non servono). */
  readonly visits: readonly CareBillableVisit[];
  readonly oneTimeServices: readonly CareOneTimeServiceDone[];
  readonly carriedIn: readonly CareCarriedCredit[];
  /** Gli ajustes in attesa: entrano tutti, senza guardare il mese. */
  readonly adjustments?: readonly CarePendingAdjustment[];
  /**
   * M6-3: canoni e pacchetti dell'assistente non ancora cobrati. Un canone entra nel cargo del suo
   * mese o dopo (mai in uno di un mese prima); un pacchetto nel primo cargo che nasce.
   */
  readonly assistant?: readonly CareAssistantBillable[];
  /**
   * Il contratto è finito: si guardano tutte le visite (non c'è un mese dopo) e il cargo può
   * restare a favore del cliente, da chiudere con una devolución.
   */
  readonly final: boolean;
}

export interface PlannedCareChargeLine {
  readonly kind: CareChargeLineKind;
  readonly visitId: string | null;
  readonly visitDate: CalendarDate | null;
  readonly serviceResultId: string | null;
  readonly serviceId: string | null;
  /** CREDIT_CARRIED_IN: il cargo da cui viene il saldo. */
  readonly sourceChargeId: string | null;
  /** ADJUSTMENT: l'ajuste che la riga porta nel cargo. */
  readonly adjustmentId: string | null;
  /** ASSISTANT: l'allocazione dei crediti (canone o pacchetto) che la riga porta nel cargo. */
  readonly assistantAllocationId: string | null;
  readonly creditReason: CareCreditReason | null;
  /** Nome copiato (servizio "una sola vez") o motivo dell'ajuste. */
  readonly label: string | null;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  /** Con il segno: i crediti sono negativi. */
  readonly amountMinor: number;
}

/** Cosa cambia per una visita dopo il cargo: quanto è cobrado e se è sistemata per sempre. */
export interface CareVisitBillingUpdate {
  readonly visitId: string;
  readonly billedMinor: number | null;
  readonly stable: boolean;
}

export type CareChargePlan =
  | {
      readonly ok: true;
      readonly lines: readonly PlannedCareChargeLine[];
      readonly billing: readonly CareVisitBillingUpdate[];
      /** Visite del mese nella riga VISITS. */
      readonly visitCount: number;
      readonly totalMinor: number;
    }
  | { readonly ok: false; readonly error: 'amount_too_large' };

function line(
  kind: CareChargeLineKind,
  values: Partial<Omit<PlannedCareChargeLine, 'kind'>> & {
    readonly unitPriceMinor: number;
    readonly amountMinor: number;
  },
): PlannedCareChargeLine {
  return {
    kind,
    visitId: null,
    visitDate: null,
    serviceResultId: null,
    serviceId: null,
    sourceChargeId: null,
    adjustmentId: null,
    assistantAllocationId: null,
    creditReason: null,
    label: null,
    quantity: 1,
    ...values,
  };
}

function byDayThenId(a: CareBillableVisit, b: CareBillableVisit): number {
  return compareDates(careVisitDay(a), careVisitDay(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Le righe del cargo del mese e cosa cambia per ogni visita. Le visite di un mese dopo P si
 * lasciano ai mesi loro (salvo nel cargo finale). Restituisce righe vuote se non c'è nulla da
 * cobrar: allora il cargo non nasce.
 */
export function planCareChargeLines(input: CareChargePlanInput): CareChargePlan {
  const periodEnd = carePeriodEnd(input.period);
  const within = (day: CalendarDate) => input.final || compareDates(day, periodEnd) <= 0;
  const debits: PlannedCareChargeLine[] = [];
  const extras: PlannedCareChargeLine[] = [];
  const credits: PlannedCareChargeLine[] = [];
  const billing: CareVisitBillingUpdate[] = [];
  let visitCount = 0;

  const visits = [...input.visits].sort(byDayThenId);
  for (const visit of visits) {
    const day = careVisitDay(visit);
    if (!within(day)) continue;
    const final = isCareVisitFinal(visit.status);
    if (visit.isExtra) {
      const fee = careExtraVisitCharge(visit);
      if (fee > 0 && visit.billedMinor === null) {
        extras.push(
          line('EXTRA_VISIT', {
            visitId: visit.id,
            visitDate: day,
            unitPriceMinor: fee,
            amountMinor: fee,
          }),
        );
        billing.push({ visitId: visit.id, billedMinor: fee, stable: final });
      } else if (final) {
        billing.push({ visitId: visit.id, billedMinor: visit.billedMinor, stable: true });
      }
      continue;
    }
    const owed = careVisitOwed(visit);
    if (owed && visit.billedMinor === null) {
      let price = input.unitPriceMinor;
      if (sameCarePeriod(day, input.period)) {
        visitCount += 1;
      } else {
        price = input.pastPrices.get(carePeriodKey(day)) ?? input.unitPriceMinor;
        if (price > 0) {
          debits.push(
            line('VISIT_DEBIT', {
              visitId: visit.id,
              visitDate: day,
              unitPriceMinor: price,
              amountMinor: price,
            }),
          );
        }
      }
      billing.push({ visitId: visit.id, billedMinor: price, stable: final });
    } else if (!owed && visit.billedMinor !== null) {
      if (visit.billedMinor > 0) {
        credits.push(
          line('VISIT_CREDIT', {
            visitId: visit.id,
            visitDate: day,
            creditReason: careCreditReason(visit),
            unitPriceMinor: visit.billedMinor,
            amountMinor: -visit.billedMinor,
          }),
        );
      }
      billing.push({ visitId: visit.id, billedMinor: null, stable: final });
    } else if (final) {
      billing.push({ visitId: visit.id, billedMinor: visit.billedMinor, stable: true });
    }
  }

  // Un servizio "una sola vez" si cobra una volta per contratto (anche se segnato due volte).
  const services: PlannedCareChargeLine[] = [];
  const seen = new Set<string>();
  const done = [...input.oneTimeServices].sort(
    (a, b) => compareDates(a.day, b.day) || (a.serviceResultId < b.serviceResultId ? -1 : 1),
  );
  for (const service of done) {
    if (!within(service.day) || service.priceMinor <= 0 || seen.has(service.serviceId)) continue;
    seen.add(service.serviceId);
    services.push(
      line('ONE_TIME_SERVICE', {
        visitDate: service.day,
        serviceResultId: service.serviceResultId,
        serviceId: service.serviceId,
        label: service.name,
        unitPriceMinor: service.priceMinor,
        amountMinor: service.priceMinor,
      }),
    );
  }

  // Gli ajustes entrano nel primo cargo che nasce, qualunque sia il mese; l'importo è già col segno.
  const adjustments = (input.adjustments ?? [])
    .filter((adjustment) => adjustment.amountMinor !== 0)
    .map((adjustment) =>
      line('ADJUSTMENT', {
        adjustmentId: adjustment.id,
        label: adjustment.reason,
        unitPriceMinor: Math.abs(adjustment.amountMinor),
        amountMinor: adjustment.amountMinor,
      }),
    );

  // M6-3: l'assistente, una riga per canone o pacchetto (il mese del canone come giorno della riga).
  const assistant = (input.assistant ?? [])
    .filter(
      (item) =>
        item.priceMinor > 0 &&
        (input.final ||
          item.period === null ||
          compareDates(carePeriodOf(item.period), input.period) <= 0),
    )
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map((item) =>
      line('ASSISTANT', {
        assistantAllocationId: item.id,
        visitDate: item.period ? carePeriodOf(item.period) : null,
        unitPriceMinor: item.priceMinor,
        amountMinor: item.priceMinor,
      }),
    );

  const carried = input.carriedIn
    .filter((credit) => credit.amountMinor > 0)
    .map((credit) =>
      line('CREDIT_CARRIED_IN', {
        sourceChargeId: credit.chargeId,
        unitPriceMinor: credit.amountMinor,
        amountMinor: -credit.amountMinor,
      }),
    );

  const lines: PlannedCareChargeLine[] = [];
  if (visitCount > 0) {
    let amount: number;
    try {
      amount = multiplyMinor(input.unitPriceMinor, visitCount);
    } catch {
      return { ok: false, error: 'amount_too_large' };
    }
    lines.push(
      line('VISITS', {
        quantity: visitCount,
        unitPriceMinor: input.unitPriceMinor,
        amountMinor: amount,
      }),
    );
  }
  lines.push(
    ...debits,
    ...extras,
    ...services,
    ...assistant,
    ...adjustments,
    ...credits,
    ...carried,
  );

  let total = 0;
  for (const item of lines) {
    if (Math.abs(item.amountMinor) > MAX_AMOUNT_MINOR)
      return { ok: false, error: 'amount_too_large' };
    total += item.amountMinor;
  }
  if (lines.length > 0 && total < 0 && !input.final) {
    // Il saldo a favore passa al cargo dopo: questo resta a 0.
    lines.push(line('CREDIT_CARRIED_OUT', { unitPriceMinor: -total, amountMinor: -total }));
    total = 0;
  }
  if (Math.abs(total) > MAX_AMOUNT_MINOR) return { ok: false, error: 'amount_too_large' };
  return { ok: true, lines, billing, visitCount, totalMinor: total };
}

// -----------------------------------------------------------------------------
// Scadenza e stato
// -----------------------------------------------------------------------------

/**
 * La scadenza: dal primo del mese (o dal giorno in cui il cargo nasce, se nasce dopo: un lavoro
 * in ritardo o un contratto confermato a metà mese) più i "Días para pagar" della fioreria.
 */
export function careChargeDueDate(
  period: CalendarDate,
  issuedOn: CalendarDate,
  dueDays: number,
): CalendarDate {
  const from = compareDates(issuedOn, period) > 0 ? issuedOn : period;
  return addDays(from, dueDays);
}

/** Quanto manca da pagare: positivo, il cliente deve; negativo, la fioreria deve restituire. */
export function careChargeBalance(totalMinor: number, paidMinor: number): number {
  return totalMinor - paidMinor;
}

/** Lo stato del cargo oggi (calendario della fioreria). */
export function careChargeStatus(input: {
  readonly totalMinor: number;
  readonly paidMinor: number;
  readonly dueDate: CalendarDate;
  readonly today: CalendarDate;
}): CareChargeStatus {
  const { totalMinor, paidMinor } = input;
  if (totalMinor === 0) return 'NO_BALANCE';
  if (totalMinor < 0) return paidMinor <= totalMinor ? 'REFUNDED' : 'IN_FAVOR';
  if (paidMinor >= totalMinor) return 'PAID';
  if (compareDates(input.today, input.dueDate) > 0) return 'OVERDUE';
  return paidMinor > 0 ? 'PARTIAL' : 'PENDING';
}

// -----------------------------------------------------------------------------
// Pagamenti
// -----------------------------------------------------------------------------

/** Un cargo con saldo da pagare, per distribuire un pagamento. */
export interface CareOpenCharge {
  readonly id: string;
  readonly period: CalendarDate;
  readonly number: number;
  readonly balanceMinor: number;
}

export type CareAllocationResult =
  | {
      readonly ok: true;
      readonly allocations: readonly { readonly chargeId: string; readonly amountMinor: number }[];
    }
  | { readonly ok: false; readonly error: 'payment_exceeds_balance' };

/**
 * Un pagamento sull'estado de cuenta (decisione del founder del 24/11): va ai cargos più vecchi
 * con saldo, mai oltre il saldo di ognuno. Se supera tutto quanto c'è da pagare si rifiuta.
 */
export function allocateCarePayment(
  amountMinor: number,
  charges: readonly CareOpenCharge[],
): CareAllocationResult {
  const open = charges
    .filter((charge) => charge.balanceMinor > 0)
    .sort((a, b) => compareDates(a.period, b.period) || a.number - b.number);
  let left = amountMinor;
  const allocations: { chargeId: string; amountMinor: number }[] = [];
  for (const charge of open) {
    if (left <= 0) break;
    const amount = Math.min(left, charge.balanceMinor);
    allocations.push({ chargeId: charge.id, amountMinor: amount });
    left -= amount;
  }
  if (amountMinor <= 0 || left > 0) return { ok: false, error: 'payment_exceeds_balance' };
  return { ok: true, allocations };
}

// -----------------------------------------------------------------------------
// Moduli
// -----------------------------------------------------------------------------

/** Un importo maggiore di 0 (`moneyField` accetta anche 0). */
function positiveMoneyField(currency: CurrencyCode) {
  return moneyField(currency).refine((value) => value > 0, { error: 'care_payment_zero' });
}

/** Il giorno del pagamento; vuoto = oggi. Che non sia nel futuro lo controlla il server. */
const paidOnField = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    if (value === '') return null;
    const parsed = parseDateInput(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'invalid_date' });
      return z.NEVER;
    }
    return parsed;
  }),
);

/**
 * "Registrar pago" (su un cargo o sull'estado de cuenta) e "Registrar devolución": quanto, come,
 * quando, referencia e nota. La referencia e la nota non vanno mai nel registro di audit.
 * `submitKey`: la chiave del modulo aperto, così lo stesso invio arrivato due volte (rete lenta,
 * doppio tocco) non raddoppia il pagamento.
 */
export function carePaymentSchema(currency: CurrencyCode) {
  return z.object({
    amount: positiveMoneyField(currency),
    method: z.preprocess(toTrimmedString, z.enum(PAYMENT_METHODS, { error: 'required' })),
    paidOn: paidOnField,
    reference: optionalText(CARE_CHARGE_LIMITS.paymentReference),
    note: optionalText(CARE_CHARGE_LIMITS.paymentNote),
    submitKey: optionalUuidField,
  });
}
export type CarePaymentInput = z.infer<ReturnType<typeof carePaymentSchema>>;

/**
 * "Cobré en la visita" (blocco 3b): chi fa la visita segna quanto gli ha dato il cliente, come e
 * una nota. Resta "Por registrar"; il giorno è quello in cui lo segna. Niente referencia: la mette
 * chi lo conferma, se serve.
 */
export function careVisitCollectionSchema(currency: CurrencyCode) {
  return z.object({
    amount: positiveMoneyField(currency),
    method: z.preprocess(toTrimmedString, z.enum(PAYMENT_METHODS, { error: 'required' })),
    note: optionalText(CARE_CHARGE_LIMITS.paymentNote),
    submitKey: optionalUuidField,
  });
}
export type CareVisitCollectionInput = z.infer<ReturnType<typeof careVisitCollectionSchema>>;

/**
 * "Confirmar" un incasso "por registrar": l'importo che entra davvero (non oltre quello segnato,
 * lo controlla il server) e la referencia. Il resto (forma, giorno, nota) resta quello segnato.
 */
export function careCollectionConfirmSchema(currency: CurrencyCode) {
  return z.object({
    amount: positiveMoneyField(currency),
    reference: optionalText(CARE_CHARGE_LIMITS.paymentReference),
  });
}
export type CareCollectionConfirmInput = z.infer<ReturnType<typeof careCollectionConfirmSchema>>;

/** "Rechazar" un incasso "por registrar": il motivo è obbligatorio (lo vede chi l'ha segnato). */
export const careCollectionRejectSchema = z.object({
  reason: requiredText(CARE_CHARGE_LIMITS.rejectReason),
});
export type CareCollectionRejectInput = z.infer<typeof careCollectionRejectSchema>;

/** Un ajuste va a favore del cliente (resta dal cargo) o a suo carico (si somma). */
export const CARE_ADJUSTMENT_DIRECTIONS = ['CREDIT', 'DEBIT'] as const;
export type CareAdjustmentDirection = (typeof CARE_ADJUSTMENT_DIRECTIONS)[number];

/**
 * "Ajuste para el próximo cargo" (blocco 3b): per correggere un errore o fare uno sconto. Il verso
 * si sceglie a parte, così nessuno scrive importi negativi; il motivo diventa la riga del cargo.
 */
export function careAdjustmentSchema(currency: CurrencyCode) {
  return z
    .object({
      direction: z.preprocess(
        toTrimmedString,
        z.enum(CARE_ADJUSTMENT_DIRECTIONS, { error: 'required' }),
      ),
      amount: positiveMoneyField(currency),
      reason: requiredText(CARE_CHARGE_LIMITS.adjustmentReason),
    })
    .transform((value) => ({
      amountMinor: value.direction === 'CREDIT' ? -value.amount : value.amount,
      reason: value.reason,
    }));
}
export type CareAdjustmentInput = z.infer<ReturnType<typeof careAdjustmentSchema>>;

/** Il campo "Días para pagar" di Ajustes → Floral Care: vuoto = 10. */
export const careDueDaysField = optionalInteger({
  min: CARE_CHARGE_LIMITS.dueDaysMin,
  max: CARE_CHARGE_LIMITS.dueDaysMax,
}).transform((value) => value ?? CARE_CHARGE_LIMITS.dueDaysDefault);

/** Ore di preavviso per cancellare senza pagare: vuoto = 12, 0 = non si paga mai. */
export const careLateCancelHoursField = optionalInteger({
  min: 0,
  max: CARE_CHARGE_LIMITS.lateCancelHoursMax,
}).transform((value) => value ?? CARE_CHARGE_LIMITS.lateCancelHoursDefault);

/** "No se pudo": perché. Vuoto vale "El cliente no abrió", la scelta proposta. */
export const careNotDoneCauseField = z.preprocess(
  toTrimmedString,
  z.union([z.literal('').transform(() => 'CUSTOMER' as const), z.enum(CARE_NOT_DONE_CAUSES)], {
    error: 'invalid_option',
  }),
);

/** Filtri di "Cobros": pestaña, mese ("AAAA-MM"), ricerca e pagina. */
export const careChargeListFiltersSchema = z.object({
  view: z.preprocess(toTrimmedString, z.enum(CARE_CHARGE_VIEWS).catch('open')),
  month: z.preprocess(
    toTrimmedString,
    z
      .string()
      .catch('')
      .transform((value) => parseCarePeriodKey(value)),
  ),
  q: z.preprocess(toTrimmedString, z.string().max(80).catch('')),
  page: z.preprocess(
    (value) => (typeof value === 'string' ? Number(value) : value),
    z.int().min(1).max(10_000).catch(1),
  ),
});
export type CareChargeListFilters = z.infer<typeof careChargeListFiltersSchema>;
