/**
 * Pagina pubblica della fioreria, lato cliente (marketplace, blocco C2, ADR-065). Chi visita non ha
 * sessione: lo slug diventa una fioreria SOLO se la sua tienda è pubblicata e la fioreria è attiva
 * (funzione SQL `app_public_store_tenant`), poi i dati si leggono nel contesto di quella fioreria
 * con la RLS attiva, mai con un contesto di sistema. Si espone solo ciò che il cliente deve
 * vedere: prodotti attivi con "Visible en línea", prezzi di vendita, contatto, consegne. Niente
 * costi, codici interni, note o dati di clienti.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  ARRANGE_ITEM_TYPES,
  ARRANGE_LIMITS,
  MX_REGIONS,
  arrangeProblem,
  ONLINE_ITEM_TYPES,
  arrangePaperColors,
  careBookingPriceFrom,
  colorChoiceLines,
  deliveryFeeSummary,
  deliveryZoneKm,
  firstOrderableDate,
  formatTimeOfDay,
  hasOpeningHours,
  isArrangePaper,
  isStoreImageKind,
  isUuid,
  orderSizeOptions,
  parseStorefrontQuery,
  pickSizeOption,
  planStorefront,
  recipeLineShownOnline,
  resolveLocale,
  sizeGroupSummary,
  storefrontServiceAvailable,
  toIsoDate,
  type Availability,
  type CartArrange,
  type CartLine,
  type StoreDesign,
  type CatalogColor,
  type ColorChoice,
  type CatalogOccasion,
  type CatalogItemType,
  type DeliveryFeeSummary,
  type OpeningDay,
  type SaleUnit,
  type StorefrontCategory,
  type StorefrontQuery,
  type StorePaymentMethod,
  type StorefrontServiceKind,
  type SupportedLocale,
  type OrderReviewSummary,
} from '@floral/domain';
import { loadOrderDaysTx, nextClosureDto, windowDto, type WindowDto } from './delivery-calendar';
import { NotFoundError } from './errors';
import { logger } from './logger';
import { loadOpeningHours } from './services/opening-hours';
import {
  PLANT_SPECIES_SELECT,
  plantSpeciesDto,
  type PlantSpeciesDto,
} from './services/plant-species';
import { readStoredImage, type StoredImage } from './media/stored-files';
import { careFeesOf, loadCareSettings } from './services/care-internals';
import {
  careOfferReadyTx,
  serviceNeedsReadiness,
  serviceReadinessTx,
} from './services/storefront-services';
import { designCartSummaryTx, storeDesignerAvailableTx } from './storefront-designer';
import {
  latestStoreReviewsTx,
  readPublicReviewsPageTx,
  type PublicReviewDto,
  type PublicReviewsPage,
} from './public-reviews';
import { visibleReviewSummaryTx } from './services/order-reviews';

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export interface PublicStoreItemDto {
  readonly id: string;
  readonly type: CatalogItemType;
  readonly name: string;
  readonly description: string | null;
  readonly priceMinor: number;
  readonly saleUnit: SaleUnit;
  readonly availability: Availability;
  readonly colors: readonly string[];
  readonly heightCm: number | null;
  readonly widthCm: number | null;
  /** Prima foto (copertina), o null. */
  readonly photoId: string | null;
  /** «In evidenza» nella vetrina (M1). */
  readonly featured: boolean;
  /**
   * Tamaños (M2-1): il gruppo del prodotto, o null per un prodotto da solo. Con un gruppo il prezzo
   * è quello «desde» (il più basso fra i non esauriti) e la scheda dice «Elegir».
   */
  readonly sizeGroup: { readonly count: number; readonly priceVaries: boolean } | null;
}

export interface PublicStoreDto {
  readonly slug: string;
  readonly name: string;
  readonly locale: SupportedLocale;
  /** Il fuso della fioreria (M8-2: il mese di un'opinione è quello della fioreria). */
  readonly timezone: string;
  readonly currency: string;
  /** Fioreria di prova: la pagina lo dice. */
  readonly isDemo: boolean;
  readonly description: string | null;
  /** Telefono per WhatsApp e chiamate (E.164), o null. */
  readonly phone: string | null;
  /** ID del logo e della copertina (nell'indirizzo dell'immagine), o null. */
  readonly logoId: string | null;
  readonly coverId: string | null;
  /** Dove si ritira (indirizzo della tienda principale), o null. */
  readonly address: {
    readonly line: string;
    readonly neighborhood: string | null;
    readonly city: string;
    readonly region: string;
  } | null;
  /** Orari di apertura, da domenica (0) a sabato; null se la fioreria non li ha indicati. */
  readonly openingHours: readonly OpeningDay[] | null;
  readonly delivery: {
    /** Le fasce con i loro giorni della settimana (M4-1). */
    readonly windows: readonly WindowDto[];
    readonly closedWeekdays: readonly number[];
    /** Come consegna la fioreria (M4-1): a domicilio, ritiro in negozio, o tutti e due. */
    readonly offersDelivery: boolean;
    readonly offersPickup: boolean;
    /** Fino a che ora si prendono gli ordini per oggi ("HH:MM"), solo con l'anticipo 0 (M4-1). */
    readonly sameDayCutoff: string | null;
    /**
     * La prossima chiusura per data che tocca i prossimi 60 giorni (M4-1), solo le date: chi compra
     * non vede la nota della fioreria. Null se non ce n'è.
     */
    readonly nextClosure: { readonly startDate: string; readonly endDate: string } | null;
    /** Costo di consegna abituale (0 = da concordare o gratis: la pagina non promette nulla). */
    readonly defaultFeeMinor: number;
    /** Costo per distanza (ADR-069), dalla fascia più vicina; vuoto se la fioreria non lo usa. */
    readonly feeTiers: readonly { readonly maxKm: number; readonly feeMinor: number }[];
    /**
     * La zona di consegna (M4-2, `deliveryZoneKm`): fin dove arriva l'ultima fascia di costo, se no
     * il raggio della sede; null = nessuna zona («Entregamos hasta» non si dice).
     */
    readonly zoneKm: number | null;
    /** Il costo in una riga per la testata (M1): mai «gratis» per un costo a 0. */
    readonly feeSummary: DeliveryFeeSummary;
    /**
     * Primo giorno che si può scegliere in un ordine online (`YYYY-MM-DD`, ora della fioreria),
     * saltando i giorni chiusi, le chiusure per data e oggi dopo l'ora limite (M4-1); null se non
     * ce n'è uno nei prossimi 60 giorni.
     */
    readonly firstDate: string | null;
    /** Oggi nell'ora della fioreria (`YYYY-MM-DD`): «desde hoy», «desde mañana». */
    readonly today: string;
  };
  /**
   * Solo le forme di pagamento: i dati per pagare (CLABE, conto) arrivano a chi compra quando la
   * fioreria accetta l'ordine, mai nella vetrina (M3-3).
   */
  readonly paymentMethods: readonly StorePaymentMethod[];
  /** Chi compra può fare l'ordine dalla pagina (ADR-067). */
  readonly ordersEnabled: boolean;
  /** Politiche della fioreria (M1): testi suoi, null se non le ha scritte. */
  readonly policies: {
    readonly changes: string | null;
    readonly cancellations: string | null;
    readonly substitutions: string | null;
  };
  /** «★ 4,8 · 23 opiniones» (M8-2): dalla terza opinione visibile; null prima. */
  readonly reviews: OrderReviewSummary | null;
}

/**
 * Il carrello di chi compra (cookie, M1) ai prezzi di oggi: solo i prodotti ancora ordinabili.
 * Serve alla barra «Tu pedido»; il modulo d'ordine e il server rifanno sempre tutto.
 */
export interface PublicCartSummaryDto {
  /** Prodotti diversi e pezzi in tutto. */
  readonly lines: number;
  readonly units: number;
  readonly subtotalMinor: number;
}

/** La vetrina (M1): scheda, ricerca, ordine e pagina scelti da chi compra. */
export interface PublicStorefrontDto {
  readonly store: PublicStoreDto;
  readonly query: StorefrontQuery;
  /** Schede con prodotti, su tutta la vetrina. */
  readonly categories: readonly {
    readonly category: StorefrontCategory;
    readonly count: number;
  }[];
  /** Occasioni con prodotti, su tutta la vetrina (M1-2). */
  readonly occasions: readonly {
    readonly occasion: CatalogOccasion;
    readonly count: number;
  }[];
  /** Prodotti che corrispondono ai filtri; tutti quelli online della fioreria. */
  readonly total: number;
  readonly onlineCount: number;
  readonly page: number;
  readonly pageCount: number;
  readonly items: readonly PublicStoreItemDto[];
  /** Riga «Destacados» (solo la prima pagina senza filtri). */
  readonly featured: readonly PublicStoreItemDto[];
  /** Il carrello di chi guarda, o null se è vuoto. */
  readonly cart: PublicCartSummaryDto | null;
  /** Sezione «Servicios» (M5): i servizi pubblicati, nell'ordine della fioreria. */
  readonly services: readonly PublicStoreServiceDto[];
  /** La scheda «Diseña tu ramo» (M9-1): accesa e con almeno un fiore offerto. */
  readonly designerAvailable: boolean;
  /** Sezione «Opiniones» (M8-2): le ultime con un commento, dalla terza opinione visibile. */
  readonly latestReviews: readonly PublicReviewDto[];
}

/** Un servizio in vetrina (M5, ADR-089): la scheda della sezione «Servicios». */
export interface PublicStoreServiceDto {
  readonly id: string;
  readonly kind: StorefrontServiceKind;
  /** Solo i servizi della fioreria; i predefiniti hanno il nome dalla lingua della pagina. */
  readonly name: string | null;
  readonly description: string | null;
  readonly priceFromMinor: number | null;
  /** La prima foto, o null. */
  readonly photoId: string | null;
}

/** La pagina di un servizio: le foto, cosa include e cosa chiede il modulo. */
export interface PublicStoreServiceDetailDto {
  readonly store: PublicStoreDto;
  readonly cart: PublicCartSummaryDto | null;
  readonly service: PublicStoreServiceDto & {
    readonly includes: string | null;
    readonly photoIds: readonly string[];
    readonly askDate: boolean;
    readonly askAddress: boolean;
  };
}

/** Un tamaño della pagina del prodotto (M2-1), il principale compreso. */
export interface PublicStoreSizeDto {
  readonly id: string;
  readonly label: string;
  readonly priceMinor: number;
  readonly availability: Availability;
}

/** Una riga della ricetta di cui chi compra sceglie il colore (M2-1). */
export interface PublicColorChoiceDto {
  /** Le ultime 8 cifre dell'ingrediente: la chiave della scelta nel carrello. */
  readonly tag: string;
  readonly name: string;
  readonly colors: readonly CatalogColor[];
}

export interface PublicStoreItemDetailDto {
  readonly store: PublicStoreDto;
  /** Il carrello di chi guarda, o null se è vuoto. */
  readonly cart: PublicCartSummaryDto | null;
  /**
   * L'indirizzo chiesto era quello di un tamaño (M2-1): la pagina è quella del principale, e la web
   * rimanda a `/p/<principale>?tamano=<tamaño>`.
   */
  readonly requestedSizeId: string | null;
  readonly item: PublicStoreItemDto & {
    /**
     * Il prodotto da mettere nel carrello: il tamaño scelto (M2-1) o il prodotto. Prezzo,
     * disponibilità, «Incluye» e colori sono i suoi; `id` resta quello della pagina (il principale).
     */
    readonly orderItemId: string;
    /** I tamaños in ordine di prezzo, il principale compreso; vuoto per un prodotto da solo. */
    readonly sizes: readonly PublicStoreSizeDto[];
    /** Tutte le foto, nell'ordine del catalogo: quelle del tamaño, o del principale se non ne ha. */
    readonly photoIds: readonly string[];
    /** Il prodotto delle foto (per il loro indirizzo). */
    readonly photoItemId: string;
    /**
     * Di cosa è fatto un ramo (dalla sua distinta), senza costi: le righe accese dal fiorista e
     * quelle di cui chi compra sceglie il colore (M2-1).
     */
    readonly includes: readonly { readonly name: string; readonly quantity: number }[];
    /** Le righe con il colore a scelta (M2-1), al massimo 3; vuoto senza scelte. */
    readonly colorChoices: readonly PublicColorChoiceDto[];
    /**
     * Il prodotto scelto è già nel carrello di chi guarda: la scatola parte dalla sua quantità e
     * dai suoi colori, e li aggiorna invece di sommare (M2-1).
     */
    readonly cartLine: {
      readonly quantity: number;
      readonly choices: readonly ColorChoice[];
      /** La confezione chiesta (M2-2), o null. */
      readonly arrange: CartArrange | null;
    } | null;
    /**
     * Solo per le piante con la specie: luce, acqua e cani e gatti dai nostri dati, con la fonte
     * (ADR-085). Null se mancano: la pagina allora non dice niente (mai «sicura»).
     */
    readonly species: PlantSpeciesDto | null;
    /**
     * «Complementos» (M2-2): quelli del principale che sono nel negozio e non esauriti, nell'ordine
     * della fioreria, come le schede della griglia.
     */
    readonly extras: readonly PublicStoreItemDto[];
    /** «Ármalo en ramo» (M2-2): solo per i fiori a stelo, con la confezione accesa. */
    readonly arrange: PublicArrangeDto | null;
    /** «¿Te la cuidamos?» (M2-2): solo per le piante, se la fioreria offre Floral Care in vetrina. */
    readonly careUpsell: CareUpsellDto | null;
  };
}

/** La confezione dei fiori a stelo come la vede chi compra (prezzo dal server, M2-2). */
export interface PublicArrangeDto {
  readonly feeMinor: number;
  /** I colori della carta fra cui scegliere; vuoto = sceglie la fioreria. */
  readonly paperColors: readonly CatalogColor[];
  /** Steli minimi per i fiori venduti a stelo; null per i manojos. */
  readonly minStems: number | null;
}

/** Floral Care in vetrina (M2-2): il servizio e il suo «desde» (visita + una pianta chica). */
export interface CareUpsellDto {
  /** La vetrina della fioreria: il link porta alla pagina del servizio. */
  readonly shopSlug: string;
  readonly serviceId: string;
  readonly priceFromMinor: number;
}

/** La confezione accesa nelle Impostazioni del negozio, con la carta se è ancora una carta attiva. */
export interface StoreArrangeDto {
  readonly feeMinor: number;
  readonly paperItemId: string | null;
  readonly paperColors: readonly CatalogColor[];
}

/**
 * Fioreria con la tienda pubblicata, o null (slug sconosciuto, tienda non pubblicata, sospesa).
 * Interna al core (la usa anche l'ordine del cliente, `marketplace-orders.ts`).
 */
/** L'indirizzo pubblico della vetrina, per le email (`/f/<slug>`, M8-1). */
export function storefrontUrl(appUrl: string, slug: string): string {
  return `${appUrl.replace(/\/+$/, '')}/f/${encodeURIComponent(slug)}`;
}

export async function publishedTenantId(slug: unknown): Promise<string | null> {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) return null;
  const rows = await getDb().$queryRaw<{ id: string | null }[]>`
    SELECT app_public_store_tenant(${slug}) AS id`;
  return rows[0]?.id ?? null;
}

async function withPublishedStore<T>(
  slug: unknown,
  fn: (tx: TransactionClient, tenantId: string) => Promise<T>,
): Promise<T | null> {
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  return withTenantContext(getDb(), { tenantId, userId: null }, (tx) => fn(tx, tenantId));
}

/** Prodotti che chi compra vede (e può ordinare): attivi, "visible en línea", di un tipo da vendere. */
export const onlineItemWhere = (tenantId: string) => ({
  tenantId,
  isOnline: true,
  status: 'ACTIVE' as const,
  type: { in: [...ONLINE_ITEM_TYPES] },
});

/**
 * Prodotti che chi compra può ordinare (M2-1): quelli online, più i tamaños attivi di un
 * principale online e attivo (un tamaño non è mai online da solo). Vale per carrello, foto, modulo
 * d'ordine e invio; la griglia mostra solo quelli di `onlineItemWhere`.
 */
export const orderableItemWhere = (tenantId: string): Prisma.CatalogItemWhereInput => ({
  tenantId,
  status: 'ACTIVE',
  type: { in: [...ONLINE_ITEM_TYPES] },
  OR: [{ isOnline: true }, { sizeOf: { is: { tenantId, isOnline: true, status: 'ACTIVE' } } }],
});

/** I tamaños attivi dei principali dati, per la griglia e la pagina del prodotto. */
async function activeSizesTx(tx: TransactionClient, tenantId: string, mainIds: readonly string[]) {
  if (mainIds.length === 0) return [];
  return tx.catalogItem.findMany({
    where: { tenantId, status: 'ACTIVE', sizeOfItemId: { in: [...mainIds] } },
    select: {
      id: true,
      sizeOfItemId: true,
      sizeLabel: true,
      priceMinor: true,
      availability: true,
    },
  });
}

const ITEM_SELECT = {
  id: true,
  type: true,
  name: true,
  description: true,
  priceMinor: true,
  saleUnit: true,
  availability: true,
  colors: true,
  heightCm: true,
  widthCm: true,
  featuredAt: true,
  sizeLabel: true,
} as const;

const COVER_PHOTO = {
  where: { status: 'ACTIVE' as const },
  orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }],
  take: 1,
  select: { id: true },
};

function itemDto(item: {
  readonly id: string;
  readonly type: CatalogItemType;
  readonly name: string;
  readonly description: string | null;
  readonly priceMinor: number;
  readonly saleUnit: SaleUnit;
  readonly availability: Availability;
  readonly colors: string[];
  readonly heightCm: number | null;
  readonly widthCm: number | null;
  readonly featuredAt: Date | null;
  readonly sizeLabel: string | null;
  readonly photos: readonly { readonly id: string }[];
}): PublicStoreItemDto {
  const { photos, featuredAt, sizeLabel: _sizeLabel, ...rest } = item;
  return {
    ...rest,
    photoId: photos[0]?.id ?? null,
    featured: featuredAt !== null,
    sizeGroup: null,
  };
}

type GroupRows = Map<
  string,
  {
    readonly id: string;
    readonly sizeLabel: string | null;
    priceMinor: number;
    availability: Availability;
  }[]
>;

/** I gruppi dei principali (il principale e i suoi tamaños attivi), per il «desde» della griglia. */
async function sizeGroupsTx(
  tx: TransactionClient,
  tenantId: string,
  mains: readonly {
    readonly id: string;
    readonly sizeLabel: string | null;
    readonly priceMinor: number;
    readonly availability: Availability;
  }[],
): Promise<GroupRows> {
  const withLabel = mains.filter((main) => main.sizeLabel !== null);
  const sizes = await activeSizesTx(
    tx,
    tenantId,
    withLabel.map((main) => main.id),
  );
  const groups: GroupRows = new Map();
  for (const main of withLabel) {
    const members = sizes.filter((size) => size.sizeOfItemId === main.id);
    if (members.length === 0) continue;
    groups.set(main.id, [main, ...members]);
  }
  return groups;
}

/** Una scheda della griglia con il «desde» del suo gruppo di tamaños, se ce l'ha. */
function withSizeGroup(
  dto: PublicStoreItemDto,
  summary: ReturnType<typeof sizeGroupSummary> | undefined,
): PublicStoreItemDto {
  return summary
    ? {
        ...dto,
        priceMinor: summary.fromMinor,
        availability: (summary.soldOut ? 'OUT_OF_STOCK' : summary.availability) as Availability,
        sizeGroup: { count: summary.count, priceVaries: summary.priceVaries },
      }
    : dto;
}

/**
 * Le schede della griglia dei prodotti dati, nell'ordine dato: solo quelli online (principali e
 * prodotti soli), con il «desde» dei gruppi. La usano i complementi della pagina del prodotto e i
 * suggeriti del modulo d'ordine (M2-2).
 */
export async function gridItemsTx(
  tx: TransactionClient,
  tenantId: string,
  ids: readonly string[],
): Promise<PublicStoreItemDto[]> {
  if (ids.length === 0) return [];
  const details = await tx.catalogItem.findMany({
    where: { ...onlineItemWhere(tenantId), id: { in: [...ids] } },
    select: { ...ITEM_SELECT, photos: COVER_PHOTO },
  });
  const groups = await sizeGroupsTx(tx, tenantId, details);
  const byId = new Map(
    details.map((item) => {
      const members = groups.get(item.id);
      return [
        item.id,
        withSizeGroup(
          itemDto(item),
          members ? (sizeGroupSummary(members) ?? undefined) : undefined,
        ),
      ] as const;
    }),
  );
  return ids.flatMap((id) => {
    const item = byId.get(id);
    return item ? [item] : [];
  });
}

/** La confezione «Ármalo en ramo» (M2-2), o null se è spenta. */
export async function readStoreArrangeTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<StoreArrangeDto | null> {
  const store = await tx.onlineStore.findUnique({
    where: { tenantId },
    select: {
      arrangeEnabled: true,
      arrangeFeeMinor: true,
      arrangePaper: { select: { id: true, type: true, status: true, colors: true } },
    },
  });
  if (!store?.arrangeEnabled || store.arrangeFeeMinor === null) return null;
  // Una carta archiviata (o diventata altro) vale come nessuna carta.
  const paper =
    store.arrangePaper && isArrangePaper(store.arrangePaper) ? store.arrangePaper : null;
  return {
    feeMinor: store.arrangeFeeMinor,
    paperItemId: paper?.id ?? null,
    paperColors: paper ? arrangePaperColors(paper.colors) : [],
  };
}

/**
 * La testata pubblica della fioreria: chi è, dove, consegne, pagamenti e politiche. La usa anche
 * l'anteprima della fioreria (M1-2) nel suo contesto, dove il negozio può non essere ancora
 * configurato: senza la riga del negozio valgono i valori iniziali.
 */
export async function readStoreHeaderTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<PublicStoreDto> {
  const [tenant, store, location, days, feeTiers, openingHours, reviews] = await Promise.all([
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: {
        slug: true,
        displayName: true,
        defaultLocale: true,
        currency: true,
        timezone: true,
        mode: true,
        contactPhone: true,
        deliveryClosedWeekdays: true,
        defaultDeliveryFeeMinor: true,
      },
    }),
    tx.onlineStore.findUnique({ where: { tenantId } }),
    tx.location.findFirst({
      where: { tenantId, isPrimary: true },
      select: {
        addressLine1: true,
        neighborhood: true,
        city: true,
        region: true,
        deliveryRadiusKm: true,
      },
    }),
    // M4-1: le regole dei giorni, le stesse del modulo d'ordine.
    loadOrderDaysTx(tx, tenantId),
    tx.deliveryFeeTier.findMany({
      where: { tenantId },
      orderBy: { maxMeters: 'asc' },
      select: { maxMeters: true, feeMinor: true },
    }),
    loadOpeningHours(tx, tenantId),
    // M8-2: media e numero delle opinioni visibili, dalla terza.
    visibleReviewSummaryTx(tx, tenantId),
  ]);
  const region = (code: string) => MX_REGIONS.find((item) => item.code === code)?.name ?? code;
  const today = days.rules.today;
  // M4-2: «Entrega desde …» salta anche i giorni pieni.
  const firstDate = firstOrderableDate(today, days.rules, days.capacity);
  return {
    slug: tenant.slug,
    name: tenant.displayName,
    locale: resolveLocale(tenant.defaultLocale),
    timezone: tenant.timezone,
    currency: tenant.currency,
    isDemo: tenant.mode === 'DEMO',
    phone: tenant.contactPhone,
    logoId: store?.logoId ?? null,
    coverId: store?.coverId ?? null,
    description: store?.description ?? null,
    address: location
      ? {
          line: location.addressLine1,
          neighborhood: location.neighborhood,
          city: location.city,
          region: region(location.region),
        }
      : null,
    openingHours: hasOpeningHours(openingHours) ? openingHours : null,
    delivery: {
      windows: days.windows.map(windowDto),
      closedWeekdays: tenant.deliveryClosedWeekdays,
      offersDelivery: days.offersDelivery,
      offersPickup: days.offersPickup,
      sameDayCutoff:
        days.rules.minLeadDays === 0 && days.rules.sameDayCutoffMinutes !== null
          ? formatTimeOfDay(days.rules.sameDayCutoffMinutes)
          : null,
      nextClosure: nextClosureDto(days),
      defaultFeeMinor: tenant.defaultDeliveryFeeMinor,
      feeTiers: feeTiers.map((tier) => ({
        maxKm: tier.maxMeters / 1000,
        feeMinor: tier.feeMinor,
      })),
      zoneKm: deliveryZoneKm({ tiers: feeTiers, radiusKm: location?.deliveryRadiusKm ?? null }),
      feeSummary: deliveryFeeSummary({
        defaultFeeMinor: tenant.defaultDeliveryFeeMinor,
        tierFeesMinor: feeTiers.map((tier) => tier.feeMinor),
      }),
      firstDate: firstDate ? toIsoDate(firstDate) : null,
      today: toIsoDate(today),
    },
    paymentMethods: (store?.paymentMethods ?? []) as StorePaymentMethod[],
    ordersEnabled: store?.ordersEnabled ?? false,
    policies: {
      changes: store?.policyChanges ?? null,
      cancellations: store?.policyCancellations ?? null,
      substitutions: store?.policySubstitutions ?? null,
    },
    reviews,
  };
}

/** La testata della fioreria (pagine del prodotto, del modulo d'ordine, prodotto tolto). */
export async function getPublicStore(slug: unknown): Promise<PublicStoreDto | null> {
  return withPublishedStore(slug, (tx, tenantId) => readStoreHeaderTx(tx, tenantId));
}

/**
 * Le righe leggere di tutti i prodotti online e i dettagli dei soli prodotti da mostrare. La usa
 * anche l'anteprima della fioreria (M1-2), nel contesto della fioreria.
 */
export async function readStorefrontTx(
  tx: TransactionClient,
  tenantId: string,
  query: StorefrontQuery,
) {
  const online = await tx.catalogItem.findMany({
    where: onlineItemWhere(tenantId),
    select: {
      id: true,
      type: true,
      name: true,
      priceMinor: true,
      availability: true,
      featuredAt: true,
      occasions: true,
      sizeLabel: true,
    },
  });
  // Un prodotto con tamaños (M2-1) compare una volta, al prezzo «desde»: l'ordine per prezzo e gli
  // esauriti in fondo seguono il gruppo, che è esaurito solo se lo sono tutti.
  const groups = await sizeGroupsTx(tx, tenantId, online);
  const summaries = new Map(
    [...groups].map(([id, members]) => [id, sizeGroupSummary(members)!] as const),
  );
  const rows = online.map((row) => {
    const summary = summaries.get(row.id);
    return summary
      ? {
          ...row,
          priceMinor: summary.fromMinor,
          availability: summary.soldOut ? 'OUT_OF_STOCK' : summary.availability,
        }
      : row;
  });
  const plan = planStorefront(rows, query);
  const ids = [...plan.featuredIds, ...plan.itemIds];
  const details =
    ids.length === 0
      ? []
      : await tx.catalogItem.findMany({
          where: { ...onlineItemWhere(tenantId), id: { in: ids } },
          select: { ...ITEM_SELECT, photos: COVER_PHOTO },
        });
  const byId = new Map(
    details.map((item) => [item.id, withSizeGroup(itemDto(item), summaries.get(item.id))]),
  );
  const pick = (list: readonly string[]) =>
    list.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    });
  return {
    categories: plan.categories,
    occasions: plan.occasions,
    total: plan.total,
    onlineCount: rows.length,
    page: plan.page,
    pageCount: plan.pageCount,
    items: pick(plan.itemIds),
    featured: pick(plan.featuredIds),
    services: await readStoreServicesTx(tx, tenantId),
  };
}

/**
 * Le ultime opinioni della sezione «Opiniones», dal riepilogo già letto nella testata (una sola
 * lettura per pagina: revisione di M8).
 */
export async function readStoreLatestReviewsTx(
  tx: TransactionClient,
  tenantId: string,
  store: Pick<PublicStoreDto, 'reviews'>,
): Promise<readonly PublicReviewDto[]> {
  return latestStoreReviewsTx(tx, tenantId, store.reviews);
}

/** Servizi che chi compra vede: pubblicati e attivi (Floral Care solo con l'offerta pronta). */
const publishedServiceWhere = (tenantId: string) => ({
  tenantId,
  isPublished: true,
  status: 'ACTIVE' as const,
});

/**
 * Floral Care offerto in vetrina (M2-2): il servizio pubblicato con l'offerta pronta, e il suo
 * «desde» calcolato dalle tariffe come nella prenotazione (visita + una pianta chica). Null se la
 * fioreria non lo offre: l'invito non si mostra. Fuori dalla vetrina (link di stato, email) vale
 * solo con il negozio pubblicato (`publishedStore`), se no il link porterebbe a una pagina chiusa.
 */
export async function careUpsellTx(
  tx: TransactionClient,
  tenantId: string,
  options: { readonly publishedStore?: boolean } = {},
): Promise<CareUpsellDto | null> {
  const [service, store] = await Promise.all([
    tx.storefrontService.findFirst({
      where: { ...publishedServiceWhere(tenantId), kind: 'CARE' },
      select: { id: true, tenant: { select: { slug: true } } },
    }),
    options.publishedStore
      ? tx.onlineStore.findUnique({ where: { tenantId }, select: { isPublished: true } })
      : null,
  ]);
  if (!service || (options.publishedStore && !store?.isPublished)) return null;
  if (!(await careOfferReadyTx(tx, tenantId))) return null;
  const settings = await loadCareSettings(tx, tenantId);
  if (!settings) return null;
  return {
    shopSlug: service.tenant.slug,
    serviceId: service.id,
    priceFromMinor: careBookingPriceFrom({
      visitFeeMinor: settings.visitFeeMinor,
      careFees: careFeesOf(settings),
    }),
  };
}

const SERVICE_PHOTOS = {
  where: { status: 'ACTIVE' },
  orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  select: { id: true },
} satisfies Prisma.StorefrontService$photosArgs;

const SERVICE_SELECT = {
  id: true,
  kind: true,
  name: true,
  description: true,
  priceFromMinor: true,
} as const;

/**
 * Il servizio pubblicato (o null), con le foto: Floral Care sparisce se l'offerta non è più pronta
 * (tariffe o fasce tolte dopo averlo acceso). La usa anche la richiesta di chi compra.
 */
export async function readPublishedServiceTx(
  tx: TransactionClient,
  tenantId: string,
  serviceId: string,
) {
  const service = await tx.storefrontService.findFirst({
    where: { ...publishedServiceWhere(tenantId), id: serviceId },
    select: {
      ...SERVICE_SELECT,
      includes: true,
      askDate: true,
      askAddress: true,
      photos: SERVICE_PHOTOS,
    },
  });
  if (!service) return null;
  const kind = service.kind as StorefrontServiceKind;
  if (
    serviceNeedsReadiness(kind) &&
    !storefrontServiceAvailable(kind, await serviceReadinessTx(tx, tenantId))
  ) {
    return null;
  }
  return { ...service, kind };
}

/** La sezione «Servicios» della vetrina (anche nell'anteprima della fioreria). */
export async function readStoreServicesTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<PublicStoreServiceDto[]> {
  const rows = await tx.storefrontService.findMany({
    where: publishedServiceWhere(tenantId),
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { ...SERVICE_SELECT, photos: { ...SERVICE_PHOTOS, take: 1 } },
  });
  const readiness = rows.some((row) => serviceNeedsReadiness(row.kind as StorefrontServiceKind))
    ? await serviceReadinessTx(tx, tenantId)
    : { careReady: false, weeklyIncluded: false };
  return rows
    .filter((row) => storefrontServiceAvailable(row.kind as StorefrontServiceKind, readiness))
    .map(({ photos, ...row }) => ({
      ...row,
      kind: row.kind as StorefrontServiceKind,
      photoId: photos[0]?.id ?? null,
    }));
}

/**
 * Il carrello ai prezzi di oggi, solo con i prodotti ancora ordinabili (non esauriti), più il ramo
 * disegnato nel pedido (M9-1), contato come una riga con i suoi rami.
 */
async function readCartSummaryTx(
  tx: TransactionClient,
  tenantId: string,
  cart: readonly CartLine[],
  design: StoreDesign | null = null,
): Promise<PublicCartSummaryDto | null> {
  const designed = design ? await designCartSummaryTx(tx, tenantId, design) : null;
  if (cart.length === 0 && !designed) return null;
  const items =
    cart.length > 0
      ? await tx.catalogItem.findMany({
          where: {
            ...orderableItemWhere(tenantId),
            availability: { not: 'OUT_OF_STOCK' },
            id: { in: cart.map((line) => line.itemId) },
          },
          select: { id: true, priceMinor: true, type: true, saleUnit: true },
        })
      : [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const valid = cart.filter((line) => byId.has(line.itemId));
  if (valid.length === 0 && !designed) return null;
  // «Ármalo en ramo» (M2-2): il prezzo per mazzo delle Impostazioni, una volta per riga di fiori
  // che si può confezionare, come lo conterà l'invio (`draftLines`).
  const arrange = valid.some((line) => line.arrange)
    ? await readStoreArrangeTx(tx, tenantId)
    : null;
  const arranged = arrange
    ? valid.filter(
        (line) => line.arrange && arrangeProblem(byId.get(line.itemId)!, line.quantity) === null,
      ).length
    : 0;
  return {
    lines: valid.length + (designed ? 1 : 0),
    units: valid.reduce((sum, line) => sum + line.quantity, 0) + (designed?.bouquets ?? 0),
    subtotalMinor:
      valid.reduce((sum, line) => sum + byId.get(line.itemId)!.priceMinor * line.quantity, 0) +
      arranged * (arrange?.feeMinor ?? 0) +
      (designed ? designed.bouquets * designed.totalMinor : 0),
  };
}

/** La vetrina della fioreria: testata e prodotti della scheda, ricerca, ordine e pagina scelti. */
export async function getPublicStorefront(
  slug: unknown,
  rawQuery: unknown,
  options: { readonly cart?: readonly CartLine[]; readonly design?: StoreDesign | null } = {},
): Promise<PublicStorefrontDto | null> {
  const query = parseStorefrontQuery(rawQuery);
  return withPublishedStore(slug, async (tx, tenantId) => {
    const [store, catalog, cart, designerAvailable] = await Promise.all([
      readStoreHeaderTx(tx, tenantId),
      readStorefrontTx(tx, tenantId, query),
      readCartSummaryTx(tx, tenantId, options.cart ?? [], options.design ?? null),
      storeDesignerAvailableTx(tx, tenantId),
    ]);
    const latestReviews = await readStoreLatestReviewsTx(tx, tenantId, store);
    return { store, query, ...catalog, latestReviews, cart, designerAvailable };
  });
}

/** `/f/<slug>/opiniones` (M8-2): la testata e una pagina delle opinioni con un commento. */
export interface PublicStoreReviewsDto extends PublicReviewsPage {
  readonly store: PublicStoreDto;
}

export async function getPublicStoreReviews(
  slug: unknown,
  query: { readonly pagina?: unknown } = {},
): Promise<PublicStoreReviewsDto | null> {
  return withPublishedStore(slug, async (tx, tenantId) => {
    const store = await readStoreHeaderTx(tx, tenantId);
    const page = await readPublicReviewsPageTx(tx, tenantId, store.reviews, query.pagina);
    return { store, ...page };
  });
}

const PAGE_SELECT = {
  ...ITEM_SELECT,
  photos: {
    where: { status: 'ACTIVE' as const },
    orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }],
    select: { id: true },
  },
  canonicalFlower: { select: PLANT_SPECIES_SELECT },
  recipe: {
    select: {
      lines: {
        orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }],
        select: {
          quantity: true,
          customerPicksColor: true,
          showOnline: true,
          ingredient: { select: { id: true, name: true, status: true, colors: true } },
        },
      },
    },
  },
} satisfies Prisma.CatalogItemSelect;

/**
 * Un prodotto della vetrina con le foto, di cosa è fatto e (per le piante) la cura; null se non è
 * online. Con tamaños (M2-1) la pagina è quella del principale con il tamaño scelto (`?tamano=`, se
 * no il primo ordinabile per prezzo); l'indirizzo di un tamaño dà la pagina del principale con quel
 * tamaño e `requestedSizeId`. La usa anche l'anteprima della fioreria (M1-2), nel suo contesto.
 */
export async function readStoreItemTx(
  tx: TransactionClient,
  tenantId: string,
  itemId: string,
  cartLines: readonly CartLine[],
  options: { readonly sizeId?: unknown; readonly design?: StoreDesign | null } = {},
): Promise<PublicStoreItemDetailDto | null> {
  const asked = await tx.catalogItem.findFirst({
    where: { ...orderableItemWhere(tenantId), id: itemId },
    select: { id: true, sizeOfItemId: true },
  });
  if (!asked) return null;
  const mainId = asked.sizeOfItemId ?? asked.id;
  const main = await tx.catalogItem.findFirst({
    where: { ...onlineItemWhere(tenantId), id: mainId },
    select: PAGE_SELECT,
  });
  if (!main) return null;
  const sizes = main.sizeLabel !== null ? await activeSizesTx(tx, tenantId, [main.id]) : [];
  const sizeOptions =
    sizes.length > 0
      ? orderSizeOptions([
          {
            id: main.id,
            sizeLabel: main.sizeLabel,
            priceMinor: main.priceMinor,
            availability: main.availability,
          },
          ...sizes,
        ])
      : [];
  const wanted = asked.sizeOfItemId !== null ? asked.id : options.sizeId;
  const picked = sizeOptions.length > 0 ? pickSizeOption(sizeOptions, wanted) : null;
  const selected =
    picked && picked.id !== main.id
      ? await tx.catalogItem.findFirst({
          where: { ...orderableItemWhere(tenantId), id: picked.id },
          select: PAGE_SELECT,
        })
      : main;
  if (!selected) return null;

  const [store, cart, extraLinks, arrange] = await Promise.all([
    readStoreHeaderTx(tx, tenantId),
    readCartSummaryTx(tx, tenantId, cartLines, options.design ?? null),
    // I complementi del principale (M2-2): un gruppo di tamaños usa quelli del principale.
    tx.catalogItemExtra.findMany({
      where: { tenantId, itemId: main.id },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { extraItemId: true },
    }),
    readStoreArrangeTx(tx, tenantId),
  ]);
  const extras = (
    await gridItemsTx(
      tx,
      tenantId,
      extraLinks.map((link) => link.extraItemId),
    )
  ).filter((extra) => extra.availability !== 'OUT_OF_STOCK');
  const species =
    main.type === 'PLANT' && main.canonicalFlower
      ? plantSpeciesDto(main.canonicalFlower, store.locale)
      : null;
  const recipeLines = selected.recipe?.lines ?? [];
  // Le foto del tamaño; se non ne ha, quelle del principale.
  const photoSource = selected.photos.length > 0 ? selected : main;
  const { recipe: _recipe, canonicalFlower: _flower, ...mainRest } = main;
  return {
    store,
    cart,
    requestedSizeId: asked.sizeOfItemId !== null ? asked.id : null,
    item: {
      ...itemDto({ ...mainRest, photos: photoSource.photos }),
      priceMinor: selected.priceMinor,
      availability: selected.availability,
      description: selected.description ?? main.description,
      heightCm: selected.heightCm,
      widthCm: selected.widthCm,
      sizeGroup:
        sizeOptions.length > 0
          ? {
              count: sizeOptions.length,
              priceVaries: new Set(sizeOptions.map((option) => option.priceMinor)).size > 1,
            }
          : null,
      orderItemId: selected.id,
      sizes: sizeOptions.map((option) => ({
        id: option.id,
        label: option.sizeLabel ?? '',
        priceMinor: option.priceMinor,
        availability: option.availability,
      })),
      photoIds: photoSource.photos.map((photo) => photo.id),
      photoItemId: photoSource.id,
      includes: recipeLines.filter(recipeLineShownOnline).map((line) => ({
        name: line.ingredient.name,
        quantity: line.quantity,
      })),
      colorChoices: colorChoiceLines(recipeLines).map((line) => ({
        tag: line.tag,
        name: line.name,
        colors: line.colors,
      })),
      cartLine: (() => {
        const line = cartLines.find((entry) => entry.itemId === selected.id);
        return line
          ? { quantity: line.quantity, choices: line.choices ?? [], arrange: line.arrange ?? null }
          : null;
      })(),
      // Senza dati di cura non si dice niente (né «tossica» né «sicura»).
      species: species?.care ? species : null,
      extras,
      arrange:
        arrange && (ARRANGE_ITEM_TYPES as readonly string[]).includes(selected.type)
          ? {
              feeMinor: arrange.feeMinor,
              paperColors: arrange.paperColors,
              minStems: selected.saleUnit === 'STEM' ? ARRANGE_LIMITS.minStems : null,
            }
          : null,
      careUpsell: main.type === 'PLANT' ? await careUpsellTx(tx, tenantId) : null,
    },
  };
}

/** Un prodotto della pagina, con le foto e (per i ramos) di cosa è fatto. */
export async function getPublicStoreItem(
  slug: unknown,
  itemId: unknown,
  options: {
    readonly cart?: readonly CartLine[];
    readonly sizeId?: unknown;
    readonly design?: StoreDesign | null;
  } = {},
): Promise<PublicStoreItemDetailDto | null> {
  if (!isUuid(itemId)) return null;
  return withPublishedStore(slug, (tx, tenantId) =>
    readStoreItemTx(tx, tenantId, itemId, options.cart ?? [], {
      sizeId: options.sizeId,
      design: options.design ?? null,
    }),
  );
}

/** Foto di un prodotto visibile della pagina (`thumb` = miniatura). */
export async function getPublicStoreItemPhoto(
  slug: unknown,
  itemId: unknown,
  photoId: unknown,
  size: 'full' | 'thumb',
): Promise<StoredImage | null> {
  if (!isUuid(itemId) || !isUuid(photoId)) return null;
  const photo = await withPublishedStore(slug, (tx, tenantId) =>
    tx.catalogItemPhoto.findFirst({
      where: {
        id: photoId,
        tenantId,
        catalogItemId: itemId,
        status: 'ACTIVE',
        // Anche le foto di un tamaño (M2-1), che si ordina dalla pagina del principale.
        catalogItem: orderableItemWhere(tenantId),
      },
      select: { storageKey: true, thumbKey: true, contentType: true },
    }),
  );
  if (!photo) return null;
  try {
    return await readStoredImage(
      size === 'thumb' ? photo.thumbKey : photo.storageKey,
      photo.contentType,
      'CatalogItemPhoto',
    );
  } catch (error) {
    // File mancante nell'archivio (già registrato): per il cliente la foto semplicemente non c'è.
    if (error instanceof NotFoundError) return null;
    logger.error({ err: error }, 'tienda pública: errore nella lettura di una foto');
    return null;
  }
}

/** La pagina di un servizio in vetrina (M5); null se non è pubblicato. */
export async function getPublicStoreService(
  slug: unknown,
  serviceId: unknown,
  options: { readonly cart?: readonly CartLine[]; readonly design?: StoreDesign | null } = {},
): Promise<PublicStoreServiceDetailDto | null> {
  if (!isUuid(serviceId)) return null;
  return withPublishedStore(slug, async (tx, tenantId) => {
    const service = await readPublishedServiceTx(tx, tenantId, serviceId);
    if (!service) return null;
    const [store, cart] = await Promise.all([
      readStoreHeaderTx(tx, tenantId),
      readCartSummaryTx(tx, tenantId, options.cart ?? [], options.design ?? null),
    ]);
    const { photos, ...rest } = service;
    return {
      store,
      cart,
      service: {
        ...rest,
        photoId: photos[0]?.id ?? null,
        photoIds: photos.map((photo) => photo.id),
      },
    };
  });
}

/** Una foto di un servizio pubblicato (`thumb` = miniatura). */
export async function getPublicStoreServicePhoto(
  slug: unknown,
  serviceId: unknown,
  photoId: unknown,
  size: 'full' | 'thumb',
): Promise<StoredImage | null> {
  if (!isUuid(serviceId) || !isUuid(photoId)) return null;
  const photo = await withPublishedStore(slug, async (tx, tenantId) => {
    const row = await tx.storefrontServicePhoto.findFirst({
      where: {
        id: photoId,
        tenantId,
        serviceId,
        status: 'ACTIVE',
        service: publishedServiceWhere(tenantId),
      },
      select: {
        storageKey: true,
        thumbKey: true,
        contentType: true,
        service: { select: { kind: true } },
      },
    });
    // Floral Care resta fuori dalla vetrina finché l'offerta non è pronta, «Fiori ogni settimana»
    // finché il livello non lo comprende (ADR-102): anche le loro foto.
    const kind = row?.service.kind as StorefrontServiceKind | undefined;
    if (
      kind &&
      serviceNeedsReadiness(kind) &&
      !storefrontServiceAvailable(kind, await serviceReadinessTx(tx, tenantId))
    ) {
      return null;
    }
    return row;
  });
  if (!photo) return null;
  try {
    return await readStoredImage(
      size === 'thumb' ? photo.thumbKey : photo.storageKey,
      photo.contentType,
      'StorefrontServicePhoto',
    );
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    logger.error({ err: error }, 'tienda pública: errore nella lettura della foto di un servizio');
    return null;
  }
}

/** Logo o copertina di una tienda pubblicata; l'ID deve essere quello attuale. */
export async function getPublicStoreImage(
  slug: unknown,
  kind: unknown,
  imageId: unknown,
): Promise<StoredImage | null> {
  if (!isStoreImageKind(kind) || !isUuid(imageId)) return null;
  const key = await withPublishedStore(slug, async (tx, tenantId) => {
    const store = await tx.onlineStore.findUniqueOrThrow({ where: { tenantId } });
    if (kind === 'LOGO') return store.logoId === imageId ? store.logoKey : null;
    return store.coverId === imageId ? store.coverKey : null;
  });
  if (!key) return null;
  try {
    return await readStoredImage(key, 'image/jpeg', 'OnlineStore');
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    logger.error({ err: error }, 'tienda pública: errore nella lettura del logo o della copertina');
    return null;
  }
}
