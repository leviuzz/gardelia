/**
 * Opzioni di consegna per i form degli ordini (ADR-055): fasce della fioreria come scelte rapide,
 * giorni di chiusura e chiusure per data (M4-1) per l'avviso, costo proposto per i nuovi ordini a domicilio e, se la fioreria
 * ha le fasce di distanza e la posizione della tienda, il calcolo per distanza (ADR-069). Lato server.
 */
import { getTranslations } from 'next-intl/server';
import {
  getDeliveryLoad,
  getDeliverySettings,
  type CustomerAddressDto,
  type TenantContext,
} from '@floral/core';
import { minorToDecimalString } from '@floral/domain';
import type { SavedAddressOption } from '@/app/app/[tenantSlug]/orders/order-forms';

export async function deliveryFormOptions(
  ctx: TenantContext,
  options: {
    /** M4-2: l'ordine che si sta cambiando non conta negli avvisi della capienza. */
    readonly excludeOrderId?: string;
  } = {},
) {
  const [settings, load] = await Promise.all([
    getDeliverySettings(ctx),
    getDeliveryLoad(ctx, { excludeOrderId: options.excludeOrderId }),
  ]);
  const t = await getTranslations('orders');
  return {
    windows: settings.windows.map((window) => ({
      start: window.start,
      end: window.end,
      label: t('window', { start: window.start, end: window.end }),
      // M4-1: i giorni in cui la fioreria offre la fascia, per l'avviso al banco.
      weekdays: window.weekdays,
    })),
    closedWeekdays: settings.closedWeekdays,
    /** M4-1: le chiusure per data da oggi in poi, per l'avviso al banco (non bloccano). */
    closures: settings.closures.map(({ startDate, endDate }) => ({ startDate, endDate })),
    /** M4-2: limiti e conti degli ordini, per l'avviso al banco (non bloccano). */
    load,
    /** Per i nuovi ordini; vuoto se la fioreria non ne ha uno. */
    defaultFee:
      settings.defaultFeeMinor > 0
        ? minorToDecimalString(settings.defaultFeeMinor, ctx.currency)
        : '',
    /** "Calcular por distancia": solo con le fasce e la posizione (ancora valida) della tienda. */
    distance:
      settings.origin && settings.feeTiers.length > 0
        ? {
            origin: settings.origin,
            tiers: settings.feeTiers.map((tier) => ({
              maxMeters: Math.round(tier.maxKm * 1000),
              feeMinor: tier.feeMinor,
            })),
            defaultFeeMinor: settings.defaultFeeMinor,
          }
        : null,
  };
}

/** Indirizzi salvati del cliente come scelte del form, con la posizione per il calcolo. */
export function savedAddressOptions(
  addresses: readonly CustomerAddressDto[],
): SavedAddressOption[] {
  return addresses.map((address) => ({
    id: address.id,
    label: [address.label, address.addressLine1, address.neighborhood].filter(Boolean).join(' · '),
    coordinates: address.coordinates,
  }));
}
