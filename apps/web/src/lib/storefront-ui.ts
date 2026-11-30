import 'server-only';
import type { getFormatter, getTranslations } from 'next-intl/server';
import type { PublicStoreDto } from '@floral/core';
import {
  MARKETPLACE_ORDER_LIMITS,
  daysBetween,
  parseIsoDate,
  type DeliveryFeeSummary,
} from '@floral/domain';
import { money } from './format';

type Translator = Awaited<ReturnType<typeof getTranslations<'publicStore'>>>;
type Formatter = Awaited<ReturnType<typeof getFormatter>>;

export type StoreFactKind = 'orders' | 'firstDay' | 'fee' | 'pickup' | 'closure';

/**
 * Le cose utili in alto nella vetrina (M1): ordini online, primo giorno di consegna, costo e
 * ritiro. Testi nella lingua del negozio; il costo a 0 è sempre «por confirmar», mai «gratis».
 */
export function storeFacts(
  store: PublicStoreDto,
  t: Translator,
  format: Formatter,
): { readonly kind: StoreFactKind; readonly label: string }[] {
  const facts: { kind: StoreFactKind; label: string }[] = [];
  const { offersDelivery, offersPickup } = store.delivery;
  const canOrder = store.ordersEnabled && store.delivery.firstDate !== null;
  if (canOrder) facts.push({ kind: 'orders', label: t('factOrders') });
  const firstDay = firstDayLabel(store.delivery, t, format, offersDelivery ? 'delivery' : 'pickup');
  if (canOrder && firstDay) facts.push({ kind: 'firstDay', label: firstDay });
  const fmt = (minor: number) => money(minor, store.currency, store.locale);
  // M4-1: solo i modi che la fioreria offre.
  if (offersDelivery) {
    facts.push({ kind: 'fee', label: feeSummaryLabel(store.delivery.feeSummary, fmt, t) });
  }
  if (offersPickup && store.address) {
    facts.push({ kind: 'pickup', label: offersDelivery ? t('factPickup') : t('factPickupOnly') });
  } else if (!offersPickup) {
    facts.push({ kind: 'pickup', label: t('factDeliveryOnly') });
  }
  const closure = closureRangeLabel(store.delivery.nextClosure, t, format);
  if (closure) facts.push({ kind: 'closure', label: t('factClosure', { range: closure }) });
  return facts;
}

/** «del 24 al 26 de diciembre» o «el 25 de diciembre» di una chiusura (solo le date), o null. */
export function closureRangeLabel(
  closure: { readonly startDate: string; readonly endDate: string } | null,
  t: Translator,
  format: Formatter,
): string | null {
  const start = parseIsoDate(closure?.startDate);
  const end = parseIsoDate(closure?.endDate);
  if (!start || !end) return null;
  const label = (date: typeof start) =>
    format.dateTime(new Date(Date.UTC(date.year, date.month - 1, date.day, 12)), {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  return closure!.startDate === closure!.endDate
    ? t('closureDay', { date: label(start) })
    : t('closureRange', { from: label(start), to: label(end) });
}

/** Il costo di consegna in una riga (testata della vetrina, schede della ricerca). */
export function feeSummaryLabel(
  fee: DeliveryFeeSummary,
  fmt: (minor: number) => string,
  t: Translator,
): string {
  return fee.kind === 'fixed'
    ? t('factFeeFixed', { fee: fmt(fee.feeMinor) })
    : fee.kind === 'range'
      ? fee.minMinor > 0
        ? t('factFeeRange', { min: fmt(fee.minMinor), max: fmt(fee.maxMinor) })
        : t('factFeeUpTo', { max: fmt(fee.maxMinor) })
      : t('factFeeConfirm');
}

/**
 * «Entrega desde hoy / mañana / el jueves 27 de noviembre» (o «Recoge desde…» per chi offre solo il
 * ritiro, M4-1), o null senza un giorno.
 */
export function firstDayLabel(
  delivery: { readonly firstDate: string | null; readonly today: string },
  t: Translator,
  format: Formatter,
  mode: 'delivery' | 'pickup' = 'delivery',
) {
  const first = parseIsoDate(delivery.firstDate);
  const today = parseIsoDate(delivery.today);
  if (!first || !today) return null;
  const days = daysBetween(today, first);
  if (days <= 0) return mode === 'pickup' ? t('factPickupFirstToday') : t('factFirstToday');
  if (days === 1) return mode === 'pickup' ? t('factPickupFirstTomorrow') : t('factFirstTomorrow');
  return t(mode === 'pickup' ? 'factPickupFirstDate' : 'factFirstDate', {
    date: format.dateTime(new Date(Date.UTC(first.year, first.month - 1, first.day, 12)), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }),
  });
}

/** Le politiche scritte dalla fioreria, nell'ordine della pagina; vuoto se non ce ne sono. */
export function storePolicies(
  store: Pick<PublicStoreDto, 'policies'>,
  t: Translator,
): { readonly title: string; readonly text: string }[] {
  return [
    { title: t('policyChanges'), text: store.policies.changes },
    { title: t('policyCancellations'), text: store.policies.cancellations },
    { title: t('policySubstitutions'), text: store.policies.substitutions },
  ].filter((policy): policy is { title: string; text: string } => policy.text !== null);
}

/** Cosa mostra la pagina del modulo d'ordine (M1, M9-1). */
export type CheckoutView = 'pending_limit' | 'no_items' | 'no_dates' | 'form';

/**
 * Il limite degli ordini in attesa, niente da ordinare, nessun giorno libero, oppure il modulo. Il
 * ramo disegnato nel pedido basta da solo (M9-1): una fioreria può vendere solo con «Diseña tu ramo»,
 * senza prodotti nel negozio.
 */
export function checkoutView(form: {
  readonly pendingCount: number;
  readonly items: readonly unknown[];
  readonly design: unknown;
  readonly delivery: { readonly firstDate: unknown };
}): CheckoutView {
  if (form.pendingCount >= MARKETPLACE_ORDER_LIMITS.pendingPerStore) return 'pending_limit';
  if (form.items.length === 0 && form.design === null) return 'no_items';
  if (form.delivery.firstDate === null) return 'no_dates';
  return 'form';
}
