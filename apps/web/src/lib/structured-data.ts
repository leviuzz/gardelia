import type { PublicStoreDto, PublicStoreItemDto } from '@floral/core';
import { formatTimeOfDay, isCurrencyCode, minorToDecimalString } from '@floral/domain';

/**
 * Dati strutturati per Google (schema.org, M1-2, ADR-087): la fioreria con indirizzo, telefono,
 * orari e (M8-2) la media delle opinioni; il prodotto con prezzo e disponibilità. Solo dati che la pagina mostra già. Regole pure,
 * provate in `test/structured-data.test.ts`.
 */

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const AVAILABILITY: Readonly<Record<PublicStoreItemDto['availability'], string>> = {
  AVAILABLE: 'https://schema.org/InStock',
  LIMITED: 'https://schema.org/LimitedAvailability',
  OUT_OF_STOCK: 'https://schema.org/OutOfStock',
  ON_REQUEST: 'https://schema.org/PreOrder',
};

type StoreFacts = Pick<
  PublicStoreDto,
  'name' | 'description' | 'phone' | 'address' | 'openingHours' | 'currency' | 'reviews'
>;

export function storeStructuredData(
  store: StoreFacts,
  links: { readonly url: string; readonly imageUrl: string | null },
) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Florist',
    name: store.name,
    url: links.url,
    ...(store.description ? { description: store.description } : {}),
    ...(links.imageUrl ? { image: links.imageUrl } : {}),
    ...(store.phone ? { telephone: store.phone } : {}),
    ...(store.address
      ? {
          address: {
            '@type': 'PostalAddress',
            streetAddress: store.address.line,
            addressLocality: store.address.city,
            addressRegion: store.address.region,
          },
        }
      : {}),
    ...(store.openingHours
      ? {
          openingHoursSpecification: store.openingHours.flatMap((day) =>
            day.ranges.map((range) => ({
              '@type': 'OpeningHoursSpecification',
              dayOfWeek: `https://schema.org/${DAY_NAMES[day.weekday]}`,
              opens: formatTimeOfDay(range.start),
              closes: formatTimeOfDay(range.end),
            })),
          ),
        }
      : {}),
    // M8-2: la media e il numero delle opinioni visibili, come in pagina (dalla terza).
    ...(store.reviews
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: store.reviews.average,
            reviewCount: store.reviews.count,
            bestRating: 5,
            worstRating: 1,
          },
        }
      : {}),
  };
}

export function productStructuredData(
  item: Pick<PublicStoreItemDto, 'name' | 'description' | 'priceMinor' | 'availability'> & {
    /** I tamaños (M2-1): con più di uno, un'offerta da-a (`AggregateOffer`). */
    readonly sizes?: readonly {
      readonly priceMinor: number;
      readonly availability: PublicStoreItemDto['availability'];
    }[];
  },
  store: Pick<PublicStoreDto, 'name' | 'currency'>,
  links: { readonly url: string; readonly imageUrls: readonly string[] },
) {
  // Prezzo in decimali (bordo del sistema): con una valuta sconosciuta niente offerta.
  const sizes = item.sizes ?? [];
  const currency = store.currency;
  const offer = !isCurrencyCode(currency)
    ? {}
    : sizes.length > 1
      ? {
          offers: {
            '@type': 'AggregateOffer',
            url: links.url,
            lowPrice: minorToDecimalString(
              Math.min(...sizes.map((size) => size.priceMinor)),
              currency,
            ),
            highPrice: minorToDecimalString(
              Math.max(...sizes.map((size) => size.priceMinor)),
              currency,
            ),
            offerCount: sizes.length,
            priceCurrency: currency,
            availability: sizes.some((size) => size.availability !== 'OUT_OF_STOCK')
              ? AVAILABILITY.AVAILABLE
              : AVAILABILITY.OUT_OF_STOCK,
            seller: { '@type': 'Florist', name: store.name },
          },
        }
      : {
          offers: {
            '@type': 'Offer',
            url: links.url,
            price: minorToDecimalString(item.priceMinor, currency),
            priceCurrency: currency,
            availability: AVAILABILITY[item.availability],
            seller: { '@type': 'Florist', name: store.name },
          },
        };
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: item.name,
    ...(item.description ? { description: item.description } : {}),
    ...(links.imageUrls.length > 0 ? { image: links.imageUrls } : {}),
    ...offer,
  };
}

/**
 * Il JSON per `<script type="application/ld+json">`: `<`, `>` e `&` (e i separatori di riga) in
 * forma `\u…`, così un nome o una descrizione scritti dalla fioreria non chiudono lo script.
 */
export function serializeStructuredData(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
