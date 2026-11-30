/**
 * Ordine del cliente dalla tienda en línea (marketplace, blocco C4, ADR-067).
 *
 * Chi compra ha un conto (sessione, `BuyerContext`) ma NON è membro della fioreria: lo slug diventa
 * una fioreria solo se la sua tienda è pubblicata (`app_public_store_tenant`), poi tutto avviene nel
 * contesto di quella fioreria con la RLS attiva (`withTenantContext` con l'utente di chi compra,
 * che rende leggibili anche i SUOI indirizzi salvati), mai con un contesto di sistema.
 *
 * Il modulo manda solo prodotti, quantità, consegna e tarjeta: prezzi, costo di consegna e totali li
 * decide il server dal catalogo e dalle impostazioni della fioreria. L'ordine nasce "Por aceptar"
 * (`PENDING_ACCEPTANCE`): lo accetta o lo rifiuta la fioreria (`services/orders.ts`), o si annulla
 * da solo se nessuno risponde (`expireUnacceptedOrders`).
 */
import { createHash } from 'node:crypto';
import {
  getDb,
  isUniqueViolation,
  withTenantContext,
  withUserContext,
  type TransactionClient,
} from '@floral/db';
import {
  ARRANGE_ITEM_TYPES,
  ARRANGE_LIMITS,
  AUDIT_ACTIONS,
  EMPTY_PLACE,
  LEGAL_VERSION,
  MARKETPLACE_DATE_ERRORS,
  CAPACITY_ERRORS,
  MARKETPLACE_WINDOW_ERRORS,
  MARKETPLACE_ORDER_LIMITS,
  MARKETPLACE_WITHDRAWN_REASON,
  addDays,
  arrangeLineDescription,
  arrangeProblem,
  canBeExtra,
  catalogItemDisplayName,
  colorChoiceLines,
  effectiveSizeLabel,
  deliveryAddressSchema,
  earliestMarketplaceDate,
  firstOrderableDate,
  formatOrderNumber,
  freshCoordinates,
  formatTimeOfDay,
  isUuid,
  isWeekday,
  marketplaceDateProblem,
  marketplaceWindowProblem,
  marketplaceLinesFromForm,
  marketplaceOrderSchema,
  checkoutOccasion,
  checkoutPromoCodeField,
  formatPromoCode,
  todayInTimeZone,
  type Discount,
  nextStoredPlace,
  orderPaymentStatus,
  orderWaitsForBuyer,
  pendingOrderClockStart,
  pendingOrderDeadline,
  pendingOrderNeedsReminder,
  priceOrder,
  orderLinkExpiry,
  capacityProblem,
  quoteDeliveryFee,
  resolveArrangeColor,
  resolveLocale,
  suggestedExtras,
  toFieldErrors,
  toIsoDate,
  type Availability,
  type CartArrange,
  type CartLine,
  type CatalogColor,
  type DesignLine,
  type CatalogItemType,
  type Coordinates,
  type DeliveryAddressInput,
  type FulfillmentMode,
  type OrderChangeStatus,
  type OrderStatus,
  type SaleUnit,
  type StoreDesign,
  type StorePaymentMethod,
  type StoredPlace,
  type ColorChoice,
  type SupportedLocale,
} from '@floral/domain';
import type { RequestMeta } from './context';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import { deleteUnusedFiles, storeOptionalFile } from './media/stored-files';
import {
  buyerOrderMail,
  changeReminderMailTx,
  newOrderMailsForShop,
  pendingReminderMailsForShop,
  sendOrderMails,
  withdrawnOrderMailsForShop,
  type OrderMailDeps,
} from './order-mail';
import { linkBuyerCustomerTx, shareBuyerOccasionTx } from './buyer-customer';
import { checkOnlinePromoCodeTx, promoOrderFields } from './online-promo-codes';
import { rememberCheckoutOccasion } from './services/buyer-occasions';
import {
  loadOrderDaysTx,
  orderCalendarDto,
  shopAcceptDaysTx,
  windowDto,
  type OrderCalendarDayDto,
  type WindowDto,
} from './delivery-calendar';
import { withBuyerOrder } from './buyer-orders';
import { expirePendingOrderIfDueTx } from './order-expiry';
import { claimReminderNoticeTx } from './order-message-internals';
import { createPublicLinkToken, publicLinkUrl } from './public-links';
import {
  orderableItemWhere,
  publishedTenantId,
  readStoreArrangeTx,
  type PublicColorChoiceDto,
} from './public-store';
import { addBuyerAddress, type BuyerAddressDto, type BuyerContext } from './services/buyer-account';
import { loadDeliveryPricing } from './services/delivery-settings';
import {
  designComponentsDto,
  designSketchSpecTx,
  prepareDesignForOrder,
  readStoreDesignerStateTx,
  resolveDesignTx,
  storefrontDesignLineTx,
  type DesignComponentDto,
} from './storefront-designer';
import { catalogLineDraft, lineRowData, type LineDraft } from './services/line-internals';
import {
  dateToParts,
  formatDateParts,
  nextTenantCounter,
  partsToDate,
} from './services/quote-internals';

// -----------------------------------------------------------------------------
// Modulo d'ordine
// -----------------------------------------------------------------------------

export interface CheckoutItemDto {
  readonly id: string;
  readonly type: CatalogItemType;
  /** Il nome da mostrare, con il tamaño (M2-1): «Ramo Clásico · Mediano». */
  readonly name: string;
  readonly priceMinor: number;
  readonly saleUnit: SaleUnit;
  readonly availability: Availability;
  /** La foto del prodotto, o del suo principale se è un tamaño senza foto (M2-1). */
  readonly photoId: string | null;
  readonly photoItemId: string;
  /** La pagina del prodotto: quella del principale per un tamaño (M2-1, «Cambiar»). */
  readonly productId: string;
  /** Il prodotto è un tamaño di un gruppo (il principale compreso). */
  readonly inSizeGroup: boolean;
  /** Le righe della ricetta di cui chi compra sceglie il colore (M2-1). */
  readonly colorChoices: readonly PublicColorChoiceDto[];
  /** Fiori a stelo: si possono confezionare (M2-2), se la confezione è accesa. */
  readonly arrangeable: boolean;
}

const CHECKOUT_COVER = {
  where: { status: 'ACTIVE' as const },
  orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }],
  take: 1,
  select: { id: true },
};

export interface CheckoutFormDto {
  readonly store: {
    readonly slug: string;
    readonly name: string;
    readonly locale: SupportedLocale;
    readonly currency: string;
    readonly logoId: string | null;
    readonly isDemo: boolean;
    /** Telefono di contatto (E.164), o null. */
    readonly phone: string | null;
    /** Dove si ritira (sede principale), o null. */
    readonly pickupAddress: string | null;
    /** Solo le forme: i dati per pagare arrivano quando la fioreria accetta (M3-3). */
    readonly paymentMethods: readonly StorePaymentMethod[];
    /** Politiche della fioreria (M1), nel riepilogo prima di inviare; null se non le ha scritte. */
    readonly policies: {
      readonly changes: string | null;
      readonly cancellations: string | null;
      readonly substitutions: string | null;
    };
  };
  readonly delivery: {
    /** Fasce proposte dalla fioreria ("HH:MM") con i loro giorni (M4-1); nessuna = in giornata. */
    readonly windows: readonly WindowDto[];
    readonly closedWeekdays: readonly number[];
    /**
     * Il calendario di chi compra (M4-1): i 60 giorni con lo stato (aperto, troppo presto, chiuso,
     * dopo l'ora limite) e le fasce che si possono scegliere ogni giorno. Il server ricontrolla
     * tutto all'invio con le stesse regole.
     */
    readonly calendar: readonly OrderCalendarDayDto[];
    /** Come consegna la fioreria (M4-1): almeno uno dei due. */
    readonly offersDelivery: boolean;
    readonly offersPickup: boolean;
    /** Fino a che ora si prendono gli ordini per oggi ("HH:MM"), solo con l'anticipo 0. */
    readonly sameDayCutoff: string | null;
    /** In quanti giorni la fioreria risponde, prima che l'ordine si annulli da solo (1–3). */
    readonly acceptDays: number;
    /** Costo di consegna abituale (0 = lo conferma la fioreria accettando). */
    readonly feeMinor: number;
    /**
     * Costo per distanza (ADR-069), dalla fascia più vicina, e posizione della tienda da cui si
     * misura: il modulo mostra lo stesso calcolo che rifà il server. Senza posizione, vale `feeMinor`.
     */
    readonly feeTiers: readonly { readonly maxKm: number; readonly feeMinor: number }[];
    readonly origin: Coordinates | null;
    /** M4-2: senza fasce di costo, il raggio della sede (km), la stessa zona dell'invio. */
    readonly radiusKm: number | null;
    /**
     * Primo e ultimo giorno che si possono scegliere ("AAAA-MM-GG"). Il primo salta i giorni chiusi
     * (M1); `firstDate` è null se nei prossimi 60 giorni la fioreria non apre mai.
     */
    readonly minDate: string;
    readonly maxDate: string;
    readonly firstDate: string | null;
  };
  /** Prodotti visibili e non esauriti, in ordine di nome. */
  readonly items: readonly CheckoutItemDto[];
  /**
   * «Agrega a tu pedido» (M2-2): i complementi dei prodotti del carrello, ordinabili e non già nel
   * carrello, al massimo 6 (ID di `items`).
   */
  readonly suggestedIds: readonly string[];
  /** «Ármalo en ramo» (M2-2): prezzo per ramo e colori della carta; null se è spenta. */
  readonly arrange: {
    readonly feeMinor: number;
    readonly paperColors: readonly CatalogColor[];
    readonly minStems: number;
  } | null;
  /**
   * Il carrello di chi compra (cookie, M1) riconciliato con i prodotti ordinabili: le righe che
   * valgono, nell'ordine del carrello, e quante se ne sono tolte (tolte dalla vetrina o esaurite).
   */
  readonly cart: {
    readonly lines: readonly CartLine[];
    readonly dropped: number;
  };
  /**
   * Il ramo disegnato da chi compra (M9-1, cookie del disegno) rifatto sugli articoli offerti di
   * adesso: le righe che valgono con nome, prezzo e colore, il totale per ramo e quante righe si
   * sono scartate. Null senza disegno nel pedido o con «Disegna il tuo ramo» spento.
   */
  readonly design: CheckoutDesignDto | null;
  readonly buyer: {
    readonly name: string;
    readonly email: string;
    readonly phone: string | null;
    /** Con le coordinate ancora valide, per il costo per distanza (o null). */
    readonly addresses: readonly (BuyerAddressDto & { readonly coordinates: Coordinates | null })[];
  };
  /** Ordini di questa persona ancora da accettare in questa fioreria (limite: `pendingPerStore`). */
  readonly pendingCount: number;
}

export interface CheckoutDesignDto {
  /** Quanti rami così (1–10). */
  readonly bouquets: number;
  /** Le righe che valgono, nel formato del cookie (per riscriverlo e per il campo `design`). */
  readonly lines: readonly DesignLine[];
  readonly components: readonly DesignComponentDto[];
  /** Righe scartate: articoli non più offerti, archiviati o esauriti. */
  readonly dropped: number;
  /** Perché così non si può ordinare (manca un fiore, due carte…), o null. */
  readonly problem: string | null;
  /** Totale per ramo con la manodopera, e la manodopera; null con un problema. */
  readonly unitTotalMinor: number | null;
  readonly laborMinor: number | null;
  /** Il boceto si può disegnare (ritagli pronti, fino a 24 steli). */
  readonly sketchPossible: boolean;
}

function assertBuyer(buyer: BuyerContext): void {
  if (!isUuid(buyer.userId)) throw new TypeError('BuyerContext senza un utente valido');
}

/**
 * Tutto ciò che serve al modulo "Hacer pedido": prodotti ordinabili, regole di consegna e i dati di
 * chi compra. Null se la tienda non esiste, non è pubblicata o non riceve ordini online.
 */
export async function getCheckoutForm(
  buyer: BuyerContext,
  slug: unknown,
  options: { readonly cart?: readonly CartLine[]; readonly design?: StoreDesign } = {},
): Promise<CheckoutFormDto | null> {
  assertBuyer(buyer);
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  return withTenantContext(getDb(), { tenantId, userId: buyer.userId }, async (tx) => {
    const store = await tx.onlineStore.findUnique({ where: { tenantId } });
    if (!store?.ordersEnabled) return null;
    const [tenant, location, days, items, user, profile, addresses, pendingCount] =
      await Promise.all([
        tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: {
            slug: true,
            displayName: true,
            defaultLocale: true,
            currency: true,
            mode: true,
            timezone: true,
            contactPhone: true,
            deliveryClosedWeekdays: true,
            defaultDeliveryFeeMinor: true,
          },
        }),
        tx.location.findFirst({
          where: { tenantId, isPrimary: true },
          select: { addressLine1: true, neighborhood: true, city: true },
        }),
        // M4-1: le regole dei giorni (anticipo, chiusure, ora limite, fasce per giorno, modi).
        loadOrderDaysTx(tx, tenantId),
        // Tutti gli ordinabili (al massimo 500 online per fioreria, M1, più i loro tamaños): niente
        // tagli.
        tx.catalogItem.findMany({
          where: { ...orderableItemWhere(tenantId), availability: { not: 'OUT_OF_STOCK' } },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            type: true,
            name: true,
            sizeLabel: true,
            sizeOfItemId: true,
            // Un principale è «in un gruppo» solo con tamaños attivi (revisione M2).
            _count: { select: { sizes: { where: { status: 'ACTIVE' } } } },
            priceMinor: true,
            saleUnit: true,
            availability: true,
            photos: CHECKOUT_COVER,
            sizeOf: { select: { id: true, photos: CHECKOUT_COVER } },
            recipe: {
              select: {
                lines: {
                  orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
                  select: {
                    customerPicksColor: true,
                    ingredient: { select: { id: true, name: true, status: true, colors: true } },
                  },
                },
              },
            },
          },
        }),
        tx.user.findUniqueOrThrow({
          where: { id: buyer.userId },
          select: { name: true, email: true },
        }),
        tx.buyerProfile.findUnique({ where: { userId: buyer.userId }, select: { phone: true } }),
        tx.buyerAddress.findMany({
          where: { userId: buyer.userId, status: 'ACTIVE' },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
          select: {
            id: true,
            label: true,
            recipientName: true,
            recipientPhone: true,
            addressLine1: true,
            addressLine2: true,
            neighborhood: true,
            city: true,
            region: true,
            postalCode: true,
            deliveryNotes: true,
            isDefault: true,
            placeId: true,
            latitude: true,
            longitude: true,
            coordinatesAt: true,
          },
        }),
        tx.order.count({
          where: { tenantId, buyerUserId: buyer.userId, status: 'PENDING_ACCEPTANCE' },
        }),
      ]);
    const today = days.rules.today;
    const pricing = await loadDeliveryPricing(tx, tenantId);
    const now = new Date();
    // M4-2: il primo giorno salta anche i giorni pieni.
    const firstDate = firstOrderableDate(today, days.rules, days.capacity);
    // Il carrello vale solo per i prodotti ordinabili di QUESTA fioreria (RLS + tenantId sopra).
    const orderable = new Set(items.map((item) => item.id));
    const cart = options.cart ?? [];
    const cartLines = cart.filter((line) => orderable.has(line.itemId));
    // I complementi (M2-2) sono del principale: per un tamaño nel carrello valgono i suoi.
    const ownerOf = new Map(items.map((item) => [item.id, item.sizeOfItemId ?? item.id]));
    const owners = [...new Set(cartLines.map((line) => ownerOf.get(line.itemId) ?? line.itemId))];
    const [arrange, extraLinks] = await Promise.all([
      readStoreArrangeTx(tx, tenantId),
      owners.length === 0
        ? Promise.resolve([])
        : tx.catalogItemExtra.findMany({
            where: { tenantId, itemId: { in: owners } },
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
            select: { itemId: true, extraItemId: true },
          }),
    ]);
    const extrasOfOwner = new Map<string, string[]>();
    for (const link of extraLinks) {
      extrasOfOwner.set(link.itemId, [...(extrasOfOwner.get(link.itemId) ?? []), link.extraItemId]);
    }
    const suggestedIds = suggestedExtras({
      cartItemIds: cartLines.map((line) => line.itemId),
      extrasByOwner: new Map(
        cartLines.map((line) => [
          line.itemId,
          extrasOfOwner.get(ownerOf.get(line.itemId) ?? line.itemId) ?? [],
        ]),
      ),
      // Solo prodotti da soli o principali, del tipo giusto, ordinabili e non esauriti.
      orderable: new Set(
        items
          .filter((item) => item.sizeOfItemId === null && canBeExtra(item.type))
          .map((item) => item.id),
      ),
    });
    return {
      store: {
        slug: tenant.slug,
        name: tenant.displayName,
        locale: resolveLocale(tenant.defaultLocale),
        currency: tenant.currency,
        logoId: store.logoId,
        isDemo: tenant.mode === 'DEMO',
        phone: tenant.contactPhone,
        pickupAddress: location
          ? [location.addressLine1, location.neighborhood, location.city].filter(Boolean).join(', ')
          : null,
        paymentMethods: store.paymentMethods as StorePaymentMethod[],
        policies: {
          changes: store.policyChanges,
          cancellations: store.policyCancellations,
          substitutions: store.policySubstitutions,
        },
      },
      delivery: {
        windows: days.windows.map(windowDto),
        closedWeekdays: tenant.deliveryClosedWeekdays.filter(isWeekday),
        calendar: orderCalendarDto(days),
        offersDelivery: days.offersDelivery,
        offersPickup: days.offersPickup,
        sameDayCutoff:
          days.rules.minLeadDays === 0 && days.rules.sameDayCutoffMinutes !== null
            ? formatTimeOfDay(days.rules.sameDayCutoffMinutes)
            : null,
        acceptDays: days.acceptDays,
        feeMinor: tenant.defaultDeliveryFeeMinor,
        feeTiers: pricing.tiers.map((tier) => ({
          maxKm: tier.maxMeters / 1000,
          feeMinor: tier.feeMinor,
        })),
        origin: pricing.origin,
        // M4-2: senza fasce, oltre il raggio della sede solo ritiro (lo ricontrolla l'invio).
        radiusKm: pricing.tiers.length === 0 ? pricing.radiusKm : null,
        // Il calendario parte da un giorno aperto (prima poteva partire da uno chiuso).
        minDate: toIsoDate(firstDate ?? earliestMarketplaceDate(today, store.minLeadDays)),
        maxDate: toIsoDate(addDays(today, MARKETPLACE_ORDER_LIMITS.scheduleDaysMax)),
        firstDate: firstDate ? toIsoDate(firstDate) : null,
      },
      items: items.map((item): CheckoutItemDto => {
        // Un tamaño senza foto mostra quella del principale (M2-1).
        const own = item.photos[0]?.id ?? null;
        const mainPhoto = item.sizeOf?.photos[0]?.id ?? null;
        return {
          id: item.id,
          type: item.type,
          name: catalogItemDisplayName({ ...item, activeSizes: item._count.sizes }),
          priceMinor: item.priceMinor,
          saleUnit: item.saleUnit,
          availability: item.availability,
          photoId: own ?? mainPhoto,
          photoItemId: own === null && mainPhoto !== null && item.sizeOf ? item.sizeOf.id : item.id,
          productId: item.sizeOfItemId ?? item.id,
          // Un tamaño, o un principale con tamaños attivi: «Cambiar» riapre la scelta.
          inSizeGroup: effectiveSizeLabel({ ...item, activeSizes: item._count.sizes }) !== null,
          colorChoices: colorChoiceLines(item.recipe?.lines ?? []).map((line) => ({
            tag: line.tag,
            name: line.name,
            colors: line.colors,
          })),
          arrangeable: (ARRANGE_ITEM_TYPES as readonly string[]).includes(item.type),
        };
      }),
      suggestedIds,
      arrange: arrange
        ? {
            feeMinor: arrange.feeMinor,
            paperColors: arrange.paperColors,
            minStems: ARRANGE_LIMITS.minStems,
          }
        : null,
      cart: { lines: cartLines, dropped: cart.length - cartLines.length },
      design: await checkoutDesignTx(tx, tenantId, options.design),
      buyer: {
        name: user.name,
        email: user.email,
        phone: profile?.phone ?? null,
        addresses: addresses.map(({ latitude, longitude, coordinatesAt, ...address }) => ({
          ...address,
          coordinates: freshCoordinates({ latitude, longitude, coordinatesAt }, now),
        })),
      },
      pendingCount,
    };
  });
}

// -----------------------------------------------------------------------------
// Invio dell'ordine
// -----------------------------------------------------------------------------

export interface PlaceOrderOptions {
  /** Chi compra è arrivato dalla ricerca di Gardelia (origine MARKETPLACE_B2C, fee D-24). */
  readonly fromSearch: boolean;
  readonly request?: RequestMeta;
}

export interface PlacedOrderDto {
  readonly orderId: string;
  readonly numberLabel: string;
  /** Percorso della pagina di tracciamento (`/pedido/<token>`). */
  readonly trackingPath: string;
}

function placeFields(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

/**
 * Errore di un ordine con prodotti non più ordinabili: il messaggio generale e, accanto a ogni
 * prodotto della lista, il suo (`qty.<id>`, la riga del modulo), così chi compra sa quale togliere
 * (M0). Gli ID sono quelli del modulo, già controllati come UUID.
 */
function unavailableLinesError(itemIds: readonly string[]): ValidationError {
  return new ValidationError({
    lines: 'checkout_item_unavailable',
    ...Object.fromEntries(itemIds.map((id) => [`qty.${id}`, 'checkout_item_gone'])),
  });
}

/**
 * Righe pronte, con i prezzi del catalogo; un prodotto non più ordinabile ferma tutto. Una
 * confezione (M2-2) diventa una riga libera subito dopo i suoi fiori, al prezzo delle Impostazioni
 * di adesso; se non vale più (spenta, meno steli, non sono fiori) l'invio si ferma con il motivo
 * accanto al prodotto, perché cambierebbe il prezzo che chi compra ha visto.
 */
async function draftLines(
  tx: TransactionClient,
  tenantId: string,
  lines: readonly {
    readonly itemId: string;
    readonly quantity: number;
    readonly choices: readonly ColorChoice[];
    readonly arrange: CartArrange | null;
  }[],
  locale: SupportedLocale,
): Promise<{ draft: LineDraft; quantity: number }[]> {
  const ids = lines.map((line) => line.itemId);
  const orderable = await tx.catalogItem.findMany({
    where: {
      ...orderableItemWhere(tenantId),
      id: { in: ids },
      availability: { not: 'OUT_OF_STOCK' },
    },
    select: { id: true, type: true, saleUnit: true },
  });
  const allowed = new Map(orderable.map((item) => [item.id, item]));
  const gone = ids.filter((id) => !allowed.has(id));
  if (gone.length > 0) throw unavailableLinesError(gone);
  const arrange = lines.some((line) => line.arrange !== null)
    ? await readStoreArrangeTx(tx, tenantId)
    : null;
  const arrangeErrors: Record<string, string> = {};
  for (const line of lines) {
    if (!line.arrange) continue;
    const problem = arrange
      ? arrangeProblem(allowed.get(line.itemId)!, line.quantity)
      : 'arrange_unavailable';
    if (problem) arrangeErrors[`qty.${line.itemId}`] = problem;
  }
  if (Object.keys(arrangeErrors).length > 0) {
    throw new ValidationError({ lines: 'checkout_arrange_problem', ...arrangeErrors });
  }
  const result: { draft: LineDraft; quantity: number }[] = [];
  for (const line of lines) {
    let draft: LineDraft;
    try {
      // I colori scelti valgono solo dove la ricetta di oggi li permette (M2-1).
      draft = await catalogLineDraft(tx, { tenantId }, line.itemId, {
        choices: line.choices,
        locale,
      });
    } catch (error) {
      if (error instanceof ValidationError) throw unavailableLinesError([line.itemId]);
      throw error;
    }
    result.push({ draft, quantity: line.quantity });
    if (line.arrange && arrange) {
      const paperColor = resolveArrangeColor(line.arrange.color, arrange.paperColors);
      const description = arrangeLineDescription(
        { flowerName: draft.description, paperColor },
        locale,
      );
      result.push({
        quantity: 1,
        draft: {
          kind: 'CUSTOM',
          catalogItemId: null,
          bouquetConfigurationId: null,
          previewJobId: null,
          bouquetPhotoId: null,
          description,
          unitPriceMinor: arrange.feeMinor,
          unitCostMinor: null,
          // Legata ai fiori: «Pedir de nuevo» la rimette sulla loro riga.
          snapshot: {
            arrangement: {
              forItemId: line.itemId,
              paperItemId: arrange.paperItemId,
              paperColor,
            },
          },
          itemName: description,
        },
      });
    }
  }
  return result;
}

/** Il ramo disegnato nel modulo d'ordine (M9-1), se è nel pedido e «Disegna il tuo ramo» è acceso. */
async function checkoutDesignTx(
  tx: TransactionClient,
  tenantId: string,
  design: StoreDesign | undefined,
): Promise<CheckoutDesignDto | null> {
  if (!design || design.bouquets === 0 || design.lines.length === 0) return null;
  if (!(await readStoreDesignerStateTx(tx, tenantId)).enabled) return null;
  const resolved = await resolveDesignTx(tx, tenantId, design);
  return {
    bouquets: design.bouquets,
    lines: resolved.lines,
    components: designComponentsDto(resolved),
    dropped: resolved.dropped,
    problem: resolved.problem,
    unitTotalMinor: resolved.pricing?.totalMinor ?? null,
    laborMinor: resolved.pricing?.laborMinor ?? null,
    sketchPossible: (await designSketchSpecTx(tx, tenantId, resolved)) !== null,
  };
}

/**
 * La chiave d'invio salvata con l'ordine (M9-1, revisione): quella del modulo legata a quello che
 * l'invio chiede. Lo stesso invio arrivato due volte (doppio tocco, rete lenta) ha la stessa chiave
 * e fa un ordine solo; un modulo riaperto con la stessa chiave (tornando indietro dopo l'invio) ma
 * con un ordine diverso fa un ordine nuovo, invece di restituire quello di prima. In formato UUID
 * (versione 8), come vuole la colonna.
 */
function storedSubmitKey(clientKey: string, request: unknown): string {
  const hex = createHash('sha256')
    .update(clientKey)
    .update('\n')
    .update(JSON.stringify(request))
    .digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** L'ordine già fatto con questa chiave d'invio da questa persona, o null (M9-1). */
async function placedWithKeyTx(
  tx: TransactionClient,
  tenantId: string,
  buyerUserId: string,
  submitKey: string,
  secret: string,
): Promise<PlacedOrderDto | null> {
  const order = await tx.order.findFirst({
    where: { tenantId, submitKey, buyerUserId },
    select: {
      id: true,
      number: true,
      publicLinks: {
        where: { kind: 'ORDER' },
        orderBy: { createdAt: 'asc' },
        take: 1,
        select: { id: true },
      },
    },
  });
  const link = order?.publicLinks[0];
  if (!order || !link) return null;
  return {
    orderId: order.id,
    numberLabel: formatOrderNumber(order.number),
    trackingPath: publicLinkUrl(
      '',
      'ORDER',
      createPublicLinkToken(secret, { tenantId, linkId: link.id }),
    ),
  };
}

/** Il codice accettato da «Aplicar» (M8-1): come si legge e lo sconto, calcolato dal modulo. */
export interface CheckoutPromoCodeDto {
  /** "K7M-4QH", come nell'email. */
  readonly code: string;
  readonly discount: Discount;
}

/**
 * «Aplicar» nel modulo d'ordine (M8-1): il codice vale per chi compra in questa fioreria? Non scrive
 * niente e non blocca il codice: l'invio lo ricontrolla sotto lock. Un codice che non esiste e
 * quello di un'altra persona rispondono uguale («non valido», prima di guardare scadenza e uso):
 * provare codici a caso non dice niente e non serve a niente, quindi nessun limite di prove.
 */
export async function previewCheckoutPromoCode(
  buyer: BuyerContext,
  slug: unknown,
  rawCode: unknown,
): Promise<CheckoutPromoCodeDto> {
  assertBuyer(buyer);
  const parsed = checkoutPromoCodeField.safeParse(rawCode);
  if (!parsed.success || parsed.data === null) {
    throw new ValidationError({ promoCode: 'checkout_promo_invalid' });
  }
  const code = parsed.data;
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) throw new NotFoundError('OnlineStore');
  return withTenantContext(getDb(), { tenantId, userId: buyer.userId }, async (tx) => {
    const [store, tenant, user] = await Promise.all([
      tx.onlineStore.findUnique({ where: { tenantId }, select: { ordersEnabled: true } }),
      tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { timezone: true, currency: true },
      }),
      tx.user.findUniqueOrThrow({ where: { id: buyer.userId }, select: { email: true } }),
    ]);
    if (!store?.ordersEnabled) throw new ConflictError('checkout_closed');
    const check = await checkOnlinePromoCodeTx(tx, {
      tenantId,
      code,
      buyerEmail: user.email,
      currency: tenant.currency,
      today: todayInTimeZone(tenant.timezone),
      lock: false,
    });
    if (!check.ok) throw new ValidationError({ promoCode: check.problem });
    return { code: formatPromoCode(check.row.code), discount: check.row.discount };
  });
}

/**
 * "Enviar pedido". L'ordine entra nella fioreria "Por aceptar", con il cliente collegato al CRM
 * (stessa email) o creato; chi compra e la fioreria ricevono un'email.
 */
export async function placeMarketplaceOrder(
  buyer: BuyerContext,
  slug: unknown,
  rawInput: unknown,
  options: PlaceOrderOptions,
  deps: OrderMailDeps,
): Promise<PlacedOrderDto> {
  assertBuyer(buyer);
  const raw = placeFields(rawInput);
  const parsed = marketplaceOrderSchema(buyer.country).safeParse({
    ...raw,
    lines: marketplaceLinesFromForm(raw),
  });
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;
  const ids = input.lines.map((line) => line.itemId);
  if (new Set(ids).size !== ids.length) throw new ValidationError({ lines: 'invalid_option' });

  // Un indirizzo nuovo segue le regole della rubrica (lo si valida prima di toccare il database).
  let newAddress: DeliveryAddressInput | null = null;
  if (input.fulfillmentMode === 'DELIVERY' && !input.buyerAddressId) {
    const address = deliveryAddressSchema(buyer.country).safeParse(raw);
    if (!address.success) throw new ValidationError(toFieldErrors(address.error));
    newAddress = address.data;
  }

  const tenantId = await publishedTenantId(slug);
  if (!tenantId) throw new NotFoundError('OnlineStore');
  const scope = { tenantId, userId: buyer.userId };

  // Lo stesso invio arrivato due volte (doppio tocco, rete lenta): l'ordine già fatto (M9-1).
  const { submitKey: clientKey, ...request } = input;
  const submitKey = clientKey ? storedSubmitKey(clientKey, { request, newAddress }) : null;
  const already = (): Promise<PlacedOrderDto | null> =>
    submitKey
      ? withTenantContext(getDb(), scope, (tx) =>
          placedWithKeyTx(tx, tenantId, buyer.userId, submitKey, deps.secret),
        )
      : Promise.resolve(null);
  const done = await already();
  if (done) return done;

  // Il ramo disegnato (M9-1): rifatto e disegnato prima della transazione (il boceto è lavoro di
  // CPU), poi ricontrollato dentro. Il boceto si salva prima del commit, se l'archivio risponde:
  // senza, l'ordine parte con la ricetta (revisione M9-1).
  const prepared = input.design
    ? await prepareDesignForOrder(scope, input.design, input.designTotal)
    : null;
  const sketch = prepared?.sketch ?? null;
  const sketchKey =
    sketch &&
    (await storeOptionalFile(
      { key: sketch.key, bytes: sketch.bytes, contentType: 'image/png' },
      'boceto dell’ordine non salvato: l’ordine parte senza',
    ))
      ? sketch.key
      : null;

  const commit = () =>
    withTenantContext(getDb(), scope, async (tx) => {
      // Una richiesta alla volta per persona e fioreria: il limite degli ordini in attesa regge
      // anche a due invii contemporanei.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`checkout:${tenantId}:${buyer.userId}`}))`;
      if (submitKey) {
        const twin = await placedWithKeyTx(tx, tenantId, buyer.userId, submitKey, deps.secret);
        if (twin) return { result: twin, mails: [], duplicate: true, occasion: null };
      }
      const [store, tenant, user] = await Promise.all([
        tx.onlineStore.findUnique({ where: { tenantId } }),
        tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: {
            timezone: true,
            currency: true,
            defaultLocale: true,
          },
        }),
        tx.user.findUniqueOrThrow({
          where: { id: buyer.userId },
          select: { name: true, email: true },
        }),
      ]);
      if (!store?.ordersEnabled) throw new ConflictError('checkout_closed');
      const pending = await tx.order.count({
        where: { tenantId, buyerUserId: buyer.userId, status: 'PENDING_ACCEPTANCE' },
      });
      if (pending >= MARKETPLACE_ORDER_LIMITS.pendingPerStore) {
        throw new ConflictError('checkout_pending_limit');
      }

      // M4-2: un invio alla volta per fioreria e giorno, così i conti della capienza reggono anche
      // a due invii contemporanei sull'ultimo posto (sempre dopo il lock della persona).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`capacity:${tenantId}:${toIsoDate(input.scheduledDate)}`}))`;
      // M4-1: il modo che la fioreria offre, il giorno (anticipo, chiusure, ora limite) e la fascia
      // (in quel giorno della settimana, oggi non ancora iniziata), con le regole del calendario.
      const days = await loadOrderDaysTx(tx, tenantId);
      if (
        (input.fulfillmentMode === 'DELIVERY' && !days.offersDelivery) ||
        (input.fulfillmentMode === 'PICKUP' && !days.offersPickup)
      ) {
        throw new ValidationError({ fulfillmentMode: 'checkout_mode_unavailable' });
      }
      const problem = marketplaceDateProblem(input.scheduledDate, days.rules);
      if (problem) throw new ValidationError({ scheduledDate: MARKETPLACE_DATE_ERRORS[problem] });

      // Una fascia scelta deve essere una di quelle della fioreria; vuota = in giornata.
      if (input.window) {
        const chosen = input.window;
        const window = days.windows.find(
          (candidate) =>
            candidate.startMinutes === chosen.start && candidate.endMinutes === chosen.end,
        );
        if (!window) throw new ValidationError({ window: 'invalid_option' });
        const windowProblem = marketplaceWindowProblem(input.scheduledDate, window, days.rules);
        if (windowProblem) {
          throw new ValidationError({ window: MARKETPLACE_WINDOW_ERRORS[windowProblem] });
        }
      }
      // M4-2: il giorno o la fascia pieni, con i conti letti dopo il lock del giorno.
      const full = capacityProblem(
        days.capacity,
        input.scheduledDate,
        input.window ? { startMinutes: input.window.start, endMinutes: input.window.end } : null,
      );
      if (full === 'day_full') {
        throw new ValidationError({ scheduledDate: CAPACITY_ERRORS.day_full });
      }
      if (full === 'window_full')
        throw new ValidationError({ window: CAPACITY_ERRORS.window_full });

      // La descrizione delle righe (con i colori scelti) nella lingua del mercato.
      const locale = resolveLocale(tenant.defaultLocale);
      const catalogLines = await draftLines(tx, tenantId, input.lines, locale);
      // Il ramo disegnato è la prima riga: il disegno STOREFRONT e la riga del Diseñador.
      const designLine =
        input.design && prepared
          ? await storefrontDesignLineTx(tx, {
              tenantId,
              buyerUserId: buyer.userId,
              currency: tenant.currency,
              locale,
              design: input.design,
              prepared,
            })
          : null;
      const lines = [
        ...(designLine && input.design
          ? [{ draft: designLine, quantity: input.design.bouquets }]
          : []),
        ...catalogLines,
      ];
      const subtotalMinor = lines.reduce(
        (sum, line) => sum + line.quantity * line.draft.unitPriceMinor,
        0,
      );

      // Indirizzo di consegna COPIATO nell'ordine: da "Mi cuenta" o nuovo.
      let address: {
        addressLine1: string;
        addressLine2: string | null;
        neighborhood: string | null;
        city: string;
        region: string;
        postalCode: string;
      } | null = null;
      let place: StoredPlace = EMPTY_PLACE;
      let recipientName = input.recipientName;
      let recipientPhone = input.recipientPhone;
      let deliveryNotes = input.deliveryNotes;
      if (input.fulfillmentMode === 'DELIVERY') {
        if (input.buyerAddressId) {
          const saved = await tx.buyerAddress.findFirst({
            where: { id: input.buyerAddressId, userId: buyer.userId, status: 'ACTIVE' },
          });
          if (!saved) throw new ValidationError({ buyerAddressId: 'invalid_option' });
          address = saved;
          place = {
            placeId: saved.placeId,
            latitude: saved.latitude,
            longitude: saved.longitude,
            coordinatesAt: saved.coordinatesAt,
          };
          recipientName ??= saved.recipientName;
          recipientPhone ??= saved.recipientPhone;
          deliveryNotes ??= saved.deliveryNotes;
        } else if (newAddress) {
          address = newAddress;
          place = nextStoredPlace(raw, null, new Date());
          // «Pedir de nuevo» (M8-2) riporta il luogo dell'ordine di prima senza le coordinate: si
          // riusano quelle che chi compra ha già per lo stesso luogo in questa fioreria, ancora
          // valide, con la loro data (la cache di Google resta di 30 giorni). Così costo per
          // distanza e zona valgono come la prima volta (revisione di M8).
          if (place.placeId && !freshCoordinates(place, new Date())) {
            const known = await tx.order.findFirst({
              where: {
                tenantId,
                buyerUserId: buyer.userId,
                deliveryPlaceId: place.placeId,
                deliveryLatitude: { not: null },
                deliveryLongitude: { not: null },
                deliveryCoordinatesAt: { not: null },
              },
              orderBy: { deliveryCoordinatesAt: 'desc' },
              select: {
                deliveryLatitude: true,
                deliveryLongitude: true,
                deliveryCoordinatesAt: true,
              },
            });
            const reused = known
              ? {
                  placeId: place.placeId,
                  latitude: known.deliveryLatitude,
                  longitude: known.deliveryLongitude,
                  coordinatesAt: known.deliveryCoordinatesAt,
                }
              : null;
            if (reused && freshCoordinates(reused, new Date())) place = reused;
          }
        }
      }

      // Costo di consegna (ADR-069): la fascia di distanza fra la tienda e l'indirizzo; senza
      // fasce o senza le due posizioni, il costo abituale. Oltre l'ultima fascia non si consegna.
      let deliveryFeeMinor = 0;
      if (input.fulfillmentMode === 'DELIVERY') {
        const pricing = await loadDeliveryPricing(tx, tenantId);
        const quote = quoteDeliveryFee({
          tiers: pricing.tiers,
          defaultFeeMinor: pricing.defaultFeeMinor,
          from: pricing.origin,
          to: freshCoordinates(place, new Date()),
          // M4-2: una zona sola; senza fasce vale il raggio della sede.
          radiusKm: pricing.radiusKm,
        });
        if (quote.kind === 'out_of_zone') {
          // Senza il ritiro in negozio non si propone di ritirare (M4-1).
          throw new ValidationError({
            [input.buyerAddressId ? 'buyerAddressId' : 'addressLine1']: days.offersPickup
              ? 'checkout_out_of_zone'
              : 'checkout_out_of_zone_delivery_only',
          });
        }
        deliveryFeeMinor = quote.feeMinor;
      }
      // M8-1: il codice personale di una promo della fioreria, bloccato e legato all'ordine. Lo
      // sconto lo calcola il server sui prodotti (mai sulla consegna); dal browser arriva il codice.
      let promo: ReturnType<typeof promoOrderFields> | null = null;
      if (input.promoCode) {
        const check = await checkOnlinePromoCodeTx(tx, {
          tenantId,
          code: input.promoCode,
          buyerEmail: user.email,
          currency: tenant.currency,
          today: todayInTimeZone(tenant.timezone),
          lock: true,
        });
        if (!check.ok) throw new ValidationError({ promoCode: check.problem });
        promo = promoOrderFields(check.row, subtotalMinor);
      }
      const totals = priceOrder({
        subtotalMinor,
        discountMinor: promo?.discountMinor ?? 0,
        deliveryFeeMinor,
      });
      if (!totals.ok) throw new ValidationError({ lines: totals.error });

      // Cliente del CRM della fioreria: quello con la stessa email, o uno nuovo (il telefono
      // dell'ordine si scrive su chi non ne aveva uno, M0). Con «Quiero recibir promociones» il
      // consenso si accende (M8-1); spenta non toglie quello che c'era.
      const crm = await linkBuyerCustomerTx(tx, {
        tenantId,
        user: { id: buyer.userId, ...user },
        contactPhone: input.contactPhone,
        fromSearch: options.fromSearch,
        marketingConsent: input.marketingConsent ? { via: 'online_order' } : null,
        request: options.request,
      });
      const { acquisitionSource } = crm;
      const customer = { id: crm.customerId };
      const customerPhoneAdded = crm.phoneAdded;

      const number = await nextTenantCounter(tx, tenantId, 'order');
      const order = await tx.order.create({
        data: {
          tenantId,
          number,
          customerId: customer.id,
          status: 'PENDING_ACCEPTANCE',
          currency: tenant.currency,
          fulfillmentMode: input.fulfillmentMode,
          scheduledDate: partsToDate(input.scheduledDate),
          windowStartMinutes: input.window?.start ?? null,
          windowEndMinutes: input.window?.end ?? null,
          deliveryAddressLine1: address?.addressLine1 ?? null,
          deliveryAddressLine2: address?.addressLine2 ?? null,
          deliveryNeighborhood: address?.neighborhood ?? null,
          deliveryCity: address?.city ?? null,
          deliveryRegion: address?.region ?? null,
          deliveryPostalCode: address?.postalCode ?? null,
          deliveryCountryCode: address ? buyer.country : null,
          deliveryPlaceId: place.placeId,
          deliveryLatitude: place.latitude,
          deliveryLongitude: place.longitude,
          deliveryCoordinatesAt: place.coordinatesAt,
          deliveryNotes: input.fulfillmentMode === 'DELIVERY' ? deliveryNotes : null,
          recipientName,
          recipientPhone,
          cardMessage: input.cardMessage,
          cardSignature: input.cardAnonymous ? null : input.cardSignature,
          cardAnonymous: input.cardAnonymous,
          subtotalMinor: totals.subtotalMinor,
          discountMinor: totals.discountMinor,
          deliveryFeeMinor: totals.deliveryFeeMinor,
          taxMinor: totals.taxMinor,
          totalMinor: totals.totalMinor,
          paidMinor: 0,
          paymentStatus: orderPaymentStatus(0, totals.totalMinor),
          acquisitionSource,
          placedOnline: true,
          buyerUserId: buyer.userId,
          buyerNotes: input.buyerNotes,
          submitKey,
          // M4: i giorni per accettare che chi compra ha letto; valgono anche se la fioreria li
          // cambia dopo.
          acceptDays: days.acceptDays,
          ...(promo
            ? {
                promoEmailId: promo.promoEmailId,
                promoCode: promo.promoCode,
                promoDiscountKind: promo.promoDiscountKind,
                promoDiscountValue: promo.promoDiscountValue,
              }
            : {}),
        },
      });
      // M8-1: la data dell'ordine nelle ricorrenze della fioreria, solo con il consenso.
      const occasion = checkoutOccasion(input);
      const dateShared = occasion?.share
        ? await shareBuyerOccasionTx(tx, { tenantId, customerId: customer.id, occasion })
        : false;
      await tx.orderLine.createMany({
        data: lines.map((line, index) => ({
          tenantId,
          orderId: order.id,
          ...lineRowData(line.draft, line.quantity, index),
          // Il boceto che ha visto chi compra, con la riga del ramo disegnato.
          ...(line.draft === designLine && sketchKey ? { sketchKey } : {}),
        })),
      });
      await tx.orderStatusEvent.create({
        data: { tenantId, orderId: order.id, fromStatus: null, toStatus: 'PENDING_ACCEPTANCE' },
      });
      const now = new Date();
      const link = await tx.publicLink.create({
        data: {
          tenantId,
          kind: 'ORDER',
          orderId: order.id,
          createdAt: now,
          // Fino a 30 giorni dopo la consegna, anche per un ordine fissato lontano (M0).
          expiresAt: orderLinkExpiry(now, partsToDate(input.scheduledDate)),
        },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.orderPlacedOnline,
          entityType: 'Order',
          entityId: order.id,
          metadata: {
            number: formatOrderNumber(number),
            mode: input.fulfillmentMode,
            source: acquisitionSource,
            newCustomer: crm.created,
            customerPhoneAdded,
            ...(designLine ? { designed: true } : {}),
            // M8-1: senza il codice né la data (solo se ci sono).
            ...(promo ? { promoCode: true } : {}),
            ...(dateShared ? { dateShared: true } : {}),
            // Versione dei termini e dell'aviso accettati inviando l'ordine (ADR-068).
            termsVersion: LEGAL_VERSION,
          },
          requestId: options.request?.requestId ?? null,
          ipAddress: options.request?.ipAddress ?? null,
        },
      });
      // Il telefono di chi compra resta nel suo profilo per la prossima volta.
      await tx.$executeRaw`INSERT INTO "BuyerProfile" ("userId", "phone", "updatedAt")
      VALUES (${buyer.userId}::uuid, ${input.contactPhone}, CURRENT_TIMESTAMP)
      ON CONFLICT ("userId") DO UPDATE SET "phone" = EXCLUDED."phone", "updatedAt" = CURRENT_TIMESTAMP`;

      const mails = [
        await buyerOrderMail(tx, tenantId, order.id, 'received', deps),
        ...(await newOrderMailsForShop(tx, tenantId, order.id, { buyerName: user.name }, deps)),
      ].filter((mail) => mail !== null);
      return {
        result: {
          orderId: order.id,
          numberLabel: formatOrderNumber(number),
          trackingPath: publicLinkUrl(
            '',
            'ORDER',
            createPublicLinkToken(deps.secret, { tenantId, linkId: link.id }),
          ),
        },
        mails,
        duplicate: false,
        occasion,
      };
    });

  let placed: Awaited<ReturnType<typeof commit>>;
  try {
    placed = await commit();
  } catch (error) {
    // Nessun ordine: il boceto salvato non serve (nessun file senza record).
    if (sketchKey) await deleteUnusedFiles([sketchKey]);
    // Due invii con la stessa chiave nello stesso istante: vale quello già salvato.
    if (submitKey && isUniqueViolation(error)) {
      const twin = await already();
      if (twin) return twin;
    }
    throw error;
  }
  if (placed.duplicate) {
    // Il boceto di questo secondo invio non serve: l'ordine c'era già.
    if (sketchKey) await deleteUnusedFiles([sketchKey]);
    return placed.result;
  }

  logger.info({ tenantId, orderId: placed.result.orderId }, 'ordine online ricevuto');
  await sendOrderMails(deps.mailer, placed.mails);

  // «Recordármela cada año» (M8-1): la data in «Mis fechas especiales», dopo l'ordine e senza mai
  // farlo fallire (la stessa data già salvata o la lista piena: la data non si copia).
  if (placed.occasion?.remind) {
    try {
      await rememberCheckoutOccasion(buyer.userId, placed.occasion, tenantId);
    } catch (error) {
      logger.warn({ err: error }, "data speciale dell'ordine online non salvata");
    }
  }

  // "Guardar esta dirección": dopo l'ordine, senza mai farlo fallire (es. rubrica piena), con il
  // nome scelto da chi compra («Casa de mamá», M8-1).
  if (newAddress && input.saveAddress) {
    try {
      await addBuyerAddress(buyer, { ...raw, label: input.addressLabel ?? '' });
    } catch (error) {
      if (!(error instanceof ValidationError)) {
        logger.warn({ err: error }, "indirizzo dell'ordine online non salvato");
      }
    }
  }
  return placed.result;
}

// -----------------------------------------------------------------------------
// "Mis pedidos"
// -----------------------------------------------------------------------------

export interface BuyerOrderDto {
  readonly orderId: string;
  readonly shopSlug: string;
  readonly shopName: string;
  readonly numberLabel: string;
  readonly status: OrderStatus;
  readonly fulfillmentMode: FulfillmentMode;
  /** "AAAA-MM-GG". */
  readonly scheduledDate: string | null;
  readonly totalMinor: number;
  readonly currency: string;
  readonly createdAt: Date;
  /** Pagina di tracciamento (`/pedido/<token>`), se il link è ancora attivo. */
  readonly trackingPath: string | null;
  /** Messaggi della fioreria arrivati dopo l'ultima lettura (M3). */
  readonly newMessages: number;
  /** La fioreria chiede di confermare dei cambi (M3-2): «Confirma los cambios» sulla riga. */
  readonly changesToConfirm: boolean;
  /** «Pedir de nuevo» sulla riga (M8-2): chiuso, con la tienda che prende ancora ordini online. */
  readonly canReorder: boolean;
  /** M7-1: l'ordine di una consegna di «Flores cada semana» (il segno sulla riga). */
  readonly fromSubscription: boolean;
}

/**
 * Gli ordini online di chi ha fatto l'accesso, in tutte le fiorerie (al massimo 100, i più recenti
 * per primi). La funzione SQL legge l'utente SOLO dal contesto: nessuno vede gli ordini di altri.
 */
export async function listBuyerOrders(
  buyer: BuyerContext,
  secret: string,
): Promise<readonly BuyerOrderDto[]> {
  assertBuyer(buyer);
  const rows = await withUserContext(
    getDb(),
    buyer.userId,
    (tx) =>
      tx.$queryRaw<
        {
          order_id: string;
          tenant_id: string;
          shop_slug: string;
          shop_name: string;
          shop_active: boolean;
          number: number;
          status: OrderStatus;
          fulfillment_mode: FulfillmentMode;
          scheduled_date: Date | null;
          total_minor: number;
          currency: string;
          created_at: Date;
          link_id: string | null;
          new_messages: number;
          changes_to_confirm: boolean;
          can_reorder: boolean;
          from_subscription: boolean;
        }[]
      >`SELECT * FROM app_buyer_orders()`,
  );
  // Una fioreria in eliminazione (ADR-074) sparisce anche da qui: link e tienda non si aprono più.
  return rows
    .filter((row) => row.shop_active)
    .map((row) => ({
      orderId: row.order_id,
      shopSlug: row.shop_slug,
      shopName: row.shop_name,
      numberLabel: formatOrderNumber(row.number),
      status: row.status,
      fulfillmentMode: row.fulfillment_mode,
      scheduledDate: row.scheduled_date ? formatDateParts(dateToParts(row.scheduled_date)) : null,
      totalMinor: row.total_minor,
      currency: row.currency.trim(),
      createdAt: row.created_at,
      trackingPath: row.link_id
        ? publicLinkUrl(
            '',
            'ORDER',
            createPublicLinkToken(secret, { tenantId: row.tenant_id, linkId: row.link_id }),
          )
        : null,
      newMessages: row.new_messages,
      changesToConfirm: row.changes_to_confirm,
      canReorder: row.can_reorder,
      fromSubscription: row.from_subscription,
    }));
}

/**
 * "Cancelar pedido" da "Mis pedidos": chi l'ha fatto annulla un ordine online ancora "Por aceptar".
 * Passa dall'ingresso unico di chi compra (`withBuyerOrder`, M3): la fioreria solo per gli ordini
 * della persona, la guardia sull'ordine, proprietario e stato ricontrollati sotto lock. Email di
 * conferma a chi compra e avviso a proprietari e gerenti, dopo il commit.
 */
export async function cancelMarketplaceOrder(
  buyer: BuyerContext,
  orderId: string,
  deps: OrderMailDeps | null,
  options: { readonly request?: RequestMeta } = {},
): Promise<void> {
  assertBuyer(buyer);
  const { tenantId, mails } = await withBuyerOrder(
    buyer,
    orderId,
    async (tx, { shop, order }) => {
      // Accettato (o già chiuso): da qui in poi l'ordine lo cambia solo la fioreria.
      if (order.status !== 'PENDING_ACCEPTANCE') throw new ConflictError('order_not_pending');
      const tenantId = shop.tenantId;
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: 'CANCELLED',
          statusChangedAt: new Date(),
          cancelReason: MARKETPLACE_WITHDRAWN_REASON,
        },
      });
      await tx.orderStatusEvent.create({
        data: {
          tenantId,
          orderId: order.id,
          fromStatus: order.status,
          toStatus: 'CANCELLED',
          note: MARKETPLACE_WITHDRAWN_REASON,
        },
      });
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.orderCancelledByBuyer,
          entityType: 'Order',
          entityId: order.id,
          metadata: { number: formatOrderNumber(order.number) },
          requestId: options.request?.requestId ?? null,
          ipAddress: options.request?.ipAddress ?? null,
        },
      });
      if (!deps) return { tenantId, mails: [] };
      const user = await tx.user.findUnique({
        where: { id: buyer.userId },
        select: { name: true },
      });
      const mails = [
        await buyerOrderMail(tx, tenantId, order.id, 'withdrawn', deps),
        ...(await withdrawnOrderMailsForShop(tx, tenantId, order.id, user?.name ?? '', deps)),
      ].filter((mail) => mail !== null);
      return { tenantId, mails };
    },
    { lock: true },
  );
  logger.info({ tenantId, orderId }, 'ordine online annullato da chi compra');
  if (deps) await sendOrderMails(deps.mailer, mails);
}

// -----------------------------------------------------------------------------
// Ordini mai accettati (manutenzione giornaliera)
// -----------------------------------------------------------------------------

/** Quanti ordini scaduti si annullano in un giro (il resto al giro dopo). */
const EXPIRE_BATCH = 200;

/**
 * Annulla gli ordini online rimasti "Por aceptar" troppo a lungo o col giorno già passato, e lo
 * scrive a chi compra. La funzione SQL sceglie solo gli ID; ogni annullamento avviene nel contesto
 * della sua fioreria, ricontrollando stato e condizioni sotto lock. Idempotente.
 */
export async function expireUnacceptedOrders(deps: OrderMailDeps | null): Promise<number> {
  const candidates = await getDb().$queryRaw<{ tenant_id: string; order_id: string }[]>`
    SELECT tenant_id, order_id
    FROM app_pending_orders_to_expire(${EXPIRE_BATCH}::int)`;
  let expired = 0;
  for (const candidate of candidates) {
    try {
      const mail = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${candidate.order_id}::uuid
            AND "tenantId" = ${candidate.tenant_id}::uuid FOR UPDATE`;
          // La stessa regola di «Accetta l'ordine» e della conferma di chi compra (M4-1).
          const result = await expirePendingOrderIfDueTx(
            tx,
            { tenantId: candidate.tenant_id, orderId: candidate.order_id, trigger: 'job' },
            deps,
          );
          return { done: result.expired, mails: result.mails };
        },
      );
      if (mail.done) expired += 1;
      if (deps && mail.mails.length > 0) await sendOrderMails(deps.mailer, mail.mails);
    } catch (error) {
      logger.error({ err: error, orderId: candidate.order_id }, 'ordine online non annullato');
    }
  }
  return expired;
}

/** Quanti promemoria si mandano in un giro (il resto al giro dopo). */
const REMIND_BATCH = 200;

/**
 * Il promemoria alla fioreria (M3): gli ordini online ancora da accettare che si annullerebbero
 * prima del prossimo giro giornaliero ricevono un'email a proprietari e gerenti, una volta per
 * ordine (`OrderNotice` EXPIRY_REMINDER). La funzione SQL sceglie gli ID con la stessa regola del
 * dominio; ogni ordine si ricontrolla nel contesto della sua fioreria. Idempotente.
 */
export async function remindPendingOrders(deps: OrderMailDeps | null): Promise<number> {
  const candidates = await getDb().$queryRaw<{ tenant_id: string; order_id: string }[]>`
    SELECT tenant_id, order_id
    FROM app_pending_orders_to_remind(
      ${MARKETPLACE_ORDER_LIMITS.reminderHours}::int,
      ${REMIND_BATCH}::int
    )`;
  let reminded = 0;
  for (const candidate of candidates) {
    try {
      const result = await withTenantContext(
        getDb(),
        { tenantId: candidate.tenant_id, userId: null },
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${candidate.order_id}::uuid
            AND "tenantId" = ${candidate.tenant_id}::uuid FOR UPDATE`;
          const [order, tenant, change, acceptDays] = await Promise.all([
            tx.order.findFirst({
              where: { tenantId: candidate.tenant_id, id: candidate.order_id },
              select: {
                id: true,
                status: true,
                createdAt: true,
                scheduledDate: true,
                acceptDays: true,
              },
            }),
            tx.tenant.findUniqueOrThrow({
              where: { id: candidate.tenant_id },
              select: { timezone: true },
            }),
            tx.orderChangeRequest.findUnique({
              where: {
                tenantId_orderId: { tenantId: candidate.tenant_id, orderId: candidate.order_id },
              },
              select: { status: true, askedAt: true, answeredAt: true },
            }),
            shopAcceptDaysTx(tx, candidate.tenant_id),
          ]);
          if (!order || order.status !== 'PENDING_ACCEPTANCE') return { done: false, mails: [] };
          const clock = {
            createdAt: order.createdAt,
            changeAskedAt: change?.askedAt ?? null,
            changeAnsweredAt: change?.answeredAt ?? null,
          };
          const deadline = pendingOrderDeadline(
            {
              ...clock,
              scheduledDate: order.scheduledDate ? dateToParts(order.scheduledDate) : null,
            },
            tenant.timezone,
            order.acceptDays ?? acceptDays,
          );
          if (!pendingOrderNeedsReminder(deadline, new Date())) return { done: false, mails: [] };
          // Uno per scadenza (M3-2): una richiesta o una risposta fanno ripartire il conto.
          if (
            !(await claimReminderNoticeTx(tx, {
              tenantId: candidate.tenant_id,
              orderId: order.id,
              since: pendingOrderClockStart(clock),
            }))
          ) {
            return { done: false, mails: [] };
          }
          if (!deps) return { done: true, mails: [] };
          // A chi deve fare qualcosa: chi compra se aspetta la sua conferma, se no la fioreria.
          if (orderWaitsForBuyer((change?.status ?? null) as OrderChangeStatus | null)) {
            const mail = await changeReminderMailTx(tx, candidate.tenant_id, order.id, deps);
            return { done: true, mails: mail ? [mail] : [] };
          }
          return {
            done: true,
            mails: await pendingReminderMailsForShop(
              tx,
              candidate.tenant_id,
              order.id,
              deadline,
              deps,
            ),
          };
        },
      );
      if (result.done) reminded += 1;
      if (deps && result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
    } catch (error) {
      logger.error({ err: error, orderId: candidate.order_id }, 'promemoria non mandato');
    }
  }
  return reminded;
}
