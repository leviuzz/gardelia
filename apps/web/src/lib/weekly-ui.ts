/**
 * «Fiori ogni settimana» (M7-1, ADR-095): come si scrivono il piano e le consegne nelle pagine,
 * nella lingua di chi guarda (fioreria) o del mercato (chi compra). Modulo puro: client e server.
 */
import type { DeliverySubscriptionEndReason, SubscriptionDeliveryState } from '@floral/domain';

/** Il giorno della settimana per esteso («giovedì», «jueves», «Thursday»): 0 = domenica. */
export function weekdayName(weekday: number, locale: string): string {
  // Il 4 gennaio 1970 era una domenica.
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(1970, 0, 4 + weekday)),
  );
}

/** Il colore dello stato di una prossima consegna, uguale per la fioreria e per chi compra. */
export const DELIVERY_STATE_BADGE: Readonly<
  Record<SubscriptionDeliveryState, 'info' | 'success' | 'muted' | 'warning'>
> = {
  SCHEDULED: 'info',
  ORDERED: 'success',
  SKIPPED: 'muted',
  PAUSED: 'muted',
  CLOSED: 'warning',
};

/** Il motivo della fine come chiave dei testi (`…endReasons.TERM`); uno sconosciuto vale «SHOP». */
export function endReasonKey(reason: string | null): DeliverySubscriptionEndReason {
  return reason === 'TERM' || reason === 'BUYER' || reason === 'ACCOUNT_DELETED' ? reason : 'SHOP';
}
