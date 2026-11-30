'use client';

import { ArrowLeft, ArrowRight, Flower2, Minus, Plus, Send } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';
import {
  CUSTOMER_LIMITS,
  DESIGNER_LIMITS,
  MARKETPLACE_ORDER_LIMITS,
  OCCASION_TYPES,
  ORDER_LIMITS,
  formatColorChoices,
  formatDiscount,
  promoCodeDiscountMinor,
  quoteDeliveryFee,
  readCoordinates,
  serializeDesign,
  type Availability,
  type CartArrange,
  type CartLine,
  type CatalogColor,
  type ColorChoice,
  type Coordinates,
  type CurrencyCode,
  type DeliveryFeeQuote,
  type DesignLine,
  type Discount,
  type OccasionType,
  type SaleUnit,
  type StorePaymentMethod,
} from '@floral/domain';
import { StepIndicator } from '@/components/common/step-indicator';
import { AddressFields } from '@/components/form/address-fields';
import { CheckboxField } from '@/components/form/checkbox-field';
import { Field, controlProps } from '@/components/form/field';
import { FormAlert } from '@/components/form/form-alert';
import { RadioCard } from '@/components/form/radio-card';
import {
  DeliveryCalendar,
  useChosenDayLabel,
  type CalendarDayView,
} from '@/components/public/delivery-calendar';
import { SubmitButton } from '@/components/form/submit-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox, Input, NativeSelect, Textarea } from '@/components/ui/input';
import { fieldError, idleState, type ActionState } from '@/lib/action-state';
import { money } from '@/lib/format';
import { firstInvalidControl, firstStepWithError, focusFirstControl } from '@/lib/form-steps';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { calendarDate } from '@/lib/quote-ui';
import { legalRoutes } from '@/lib/routes';
import { writeCartInBrowser } from '@/lib/storefront-cart';
import { writeDesignInBrowser } from '@/lib/storefront-design';
import type { PromoPreviewResult } from './actions';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

export interface CheckoutItem {
  readonly id: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly saleUnit: SaleUnit;
  readonly availability: Availability;
  readonly photoSrc: string | null;
  /** La pagina del prodotto con il tamaño (M2-1): «Cambiar» riapre le scelte. */
  readonly href: string;
  /** Si può cambiare dalla pagina del prodotto: ha tamaños o colori a scelta. */
  readonly changeable: boolean;
  /** Le righe con il colore a scelta, con i nomi dei colori nella lingua della pagina. */
  readonly colorChoices: readonly {
    readonly tag: string;
    readonly name: string;
    readonly colors: readonly { readonly color: CatalogColor; readonly label: string }[];
  }[];
  /** Fiori sciolti: si possono confezionare (M2-2), se la fioreria lo offre. */
  readonly arrangeable: boolean;
}

/** «Ármalo en ramo» (M2-2) nel modulo: prezzo per mazzo, colori della carta, steli minimi. */
export interface CheckoutArrange {
  readonly feeMinor: number;
  readonly paperColors: readonly { readonly color: CatalogColor; readonly label: string }[];
  readonly minStems: number;
}

/** Il ramo disegnato da chi compra (M9-1), rifatto dal server con i prezzi di adesso. */
export interface CheckoutDesign {
  /** Quanti rami così erano nel pedido (1–10). */
  readonly bouquets: number;
  /** Le righe che valgono (il cookie e il campo `design` si riscrivono con queste). */
  readonly lines: readonly DesignLine[];
  /** «9 × Rosa roja», «1 × Papel coreano (rosa)», con il totale di riga. */
  readonly components: readonly {
    readonly itemId: string;
    readonly label: string;
    readonly lineTotalMinor: number;
  }[];
  /** Totale per ramo con l'armado, e l'armado; null se così non si può ordinare. */
  readonly unitTotalMinor: number | null;
  readonly laborMinor: number | null;
  /** Perché così non si può ordinare, già tradotto; null se si può. */
  readonly problem: string | null;
  /** Righe scartate dal server (articoli non più offerti o esauriti). */
  readonly dropped: number;
  /** L'indirizzo del boceto, o null se non si può disegnare. */
  readonly sketchSrc: string | null;
  readonly editHref: string;
}

const STEPS = ['products', 'delivery', 'card', 'confirm'] as const;
const NEW_ADDRESS = 'new';
const CARD_FIELDS = new Set([
  'cardMessage',
  'cardSignature',
  'cardAnonymous',
  'buyerNotes',
  // M8-1: la data speciale dell'ordine.
  'occasionType',
  'occasionLabel',
  'occasionPerson',
  'occasionMonth',
  'occasionDay',
  'occasionRemind',
]);
/** Nel riepilogo: telefono, codice della promo e consenso (M8-1). */
const CONFIRM_FIELDS = new Set([
  'contactPhone',
  '_form',
  'promoCode',
  'marketingConsent',
  'occasionShare',
]);

/** Passo di un campo con un errore del server. */
function stepOfField(name: string): number {
  if (name === 'lines' || name === 'design' || name.startsWith('qty')) return 0;
  if (CARD_FIELDS.has(name)) return 2;
  if (CONFIRM_FIELDS.has(name)) return 3;
  return 1;
}

/**
 * Modulo "Hacer pedido" in quattro passi dentro un solo `<form>` (ADR-044): 1) prodotti e quantità,
 * 2) consegna o ritiro, giorno, fascia e indirizzo, 3) tarjeta e commenti, 4) riepilogo, telefono
 * e invio. Il totale mostrato è indicativo: lo ricalcola il server con il catalogo.
 */
/** «Pedir de nuevo» (M8-2): i dati di consegna dell'ordine di prima, per il modulo. */
export interface CheckoutPrefill {
  readonly mode: 'DELIVERY' | 'PICKUP';
  /** Una dirección guardada della persona uguale a quella dell'ordine. */
  readonly buyerAddressId: string | null;
  /** L'indirizzo dell'ordine da confermare, se nessuna dirección guardada è uguale. */
  readonly address: {
    readonly line1: string;
    readonly line2: string | null;
    readonly neighborhood: string | null;
    readonly city: string;
    readonly region: string;
    readonly postalCode: string;
    /** Il luogo di Google: l'invio riusa le coordinate di quel luogo (revisione di M8). */
    readonly placeId: string | null;
  } | null;
  readonly recipientName: string | null;
  /** Già nel formato del campo («449 555 0199»). */
  readonly recipientPhone: string | null;
}

export function CheckoutForm({
  action,
  slug,
  locale,
  store,
  items,
  delivery,
  buyer,
  regions,
  initialQuantities,
  arrange = null,
  suggestedIds = [],
  design = null,
  submitKey,
  previewPromo,
  prefill = null,
}: {
  readonly action: Action;
  /** Per tenere allineato il carrello (cookie della fioreria) mentre si cambiano le quantità. */
  readonly slug: string;
  readonly locale: string;
  readonly store: {
    readonly name: string;
    readonly currency: string;
    readonly pickupAddress: string | null;
    readonly paymentMethods: readonly StorePaymentMethod[];
    /** Politiche scritte dalla fioreria, nel riepilogo (M1). */
    readonly policies: readonly { readonly title: string; readonly text: string }[];
  };
  readonly items: readonly CheckoutItem[];
  readonly delivery: {
    readonly windows: readonly { readonly start: string; readonly end: string }[];
    readonly closedWeekdays: readonly number[];
    /** M4-1: i 60 giorni con lo stato e le fasce di ciascuno (il server ricontrolla all'invio). */
    readonly calendar: readonly (CalendarDayView & {
      /** `full` (M4-2): la fascia quel giorno non ha più posto; si vede spenta. */
      readonly windows: readonly {
        readonly start: string;
        readonly end: string;
        readonly full: boolean;
      }[];
    })[];
    readonly offersDelivery: boolean;
    readonly offersPickup: boolean;
    /** Fino a che ora si prendono gli ordini per oggi ("HH:MM"), o null. */
    readonly sameDayCutoff: string | null;
    /** In quanti giorni risponde la fioreria (1–3). */
    readonly acceptDays: number;
    readonly feeMinor: number;
    /** Costo per distanza (ADR-069) e posizione della tienda: lo stesso calcolo del server. */
    readonly feeTiers: readonly { readonly maxKm: number; readonly feeMinor: number }[];
    readonly origin: Coordinates | null;
    /** M4-2: senza fasce di costo, il raggio della sede (km): oltre, solo ritiro. */
    readonly radiusKm: number | null;
    readonly minDate: string;
    readonly maxDate: string;
  };
  readonly buyer: {
    readonly phone: string;
    readonly email: string;
    readonly addresses: readonly {
      readonly id: string;
      readonly label: string;
      readonly coordinates: Coordinates | null;
    }[];
  };
  readonly regions: readonly { readonly code: string; readonly name: string }[];
  /**
   * Il carrello già riconciliato dal server (prodotti ordinabili, nell'ordine del carrello): questi
   * prodotti vanno in cima, gli altri sotto «Agregar otros productos».
   */
  readonly initialQuantities: readonly CartLine[];
  /** La confezione della fioreria, o null se non la offre. */
  readonly arrange?: CheckoutArrange | null;
  /** «Agrega a tu pedido» (M2-2): i complementi dei prodotti del carrello (ID di `items`). */
  readonly suggestedIds?: readonly string[];
  /** Il ramo disegnato in «Diseña tu ramo» (M9-1), o null. */
  readonly design?: CheckoutDesign | null;
  /** La chiave di questo invio (M9-1): lo stesso invio due volte fa un ordine solo. */
  readonly submitKey: string;
  /** «Aplicar» (M8-1): il codice della promo vale? Il server ricontrolla all'invio. */
  readonly previewPromo: (code: string) => Promise<PromoPreviewResult>;
  /**
   * «Pedir de nuevo» (M8-2): i dati di consegna dell'ordine di prima, già scritti (il modo solo se
   * la fioreria lo offre ancora). Il giorno e il biglietto si scelgono di nuovo.
   */
  readonly prefill?: CheckoutPrefill | null;
}) {
  const t = useTranslations('checkout');
  const ts = useTranslations('steps');
  const tStore = useTranslations('publicStore');
  const format = useFormatter();
  const [state, formAction] = useActionState(action, idleState);
  const err = (field: string) => fieldError(state, field);
  const fmt = (minor: number) => money(minor, store.currency, locale);

  const [step, setStep] = useState(0);
  const [quantities, setQuantities] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      initialQuantities
        .filter((line) => items.some((item) => item.id === line.itemId))
        .map((line) => [line.itemId, line.quantity]),
    ),
  );
  // I colori scelti nella pagina del prodotto (M2-1): restano quelli del carrello.
  const [choices] = useState<Readonly<Record<string, readonly ColorChoice[]>>>(() =>
    Object.fromEntries(initialQuantities.map((line) => [line.itemId, line.choices ?? []])),
  );
  /** «Papel coreano (rosa), Listón (blanco)»: le scelte che valgono per i colori di oggi. */
  const choicesText = (item: CheckoutItem): string | null => {
    const parts = item.colorChoices.flatMap((line) => {
      const chosen = (choices[item.id] ?? []).find((choice) => choice.tag === line.tag);
      const option = chosen ? line.colors.find((entry) => entry.color === chosen.color) : null;
      return option ? [`${line.name} (${option.label.toLocaleLowerCase(locale)})`] : [];
    });
    return parts.length > 0 ? parts.join(', ') : null;
  };
  // La confezione chiesta per riga (M2-2): resta quella del carrello finché non si cambia qui.
  const [arranges, setArranges] = useState<Readonly<Record<string, CartArrange | null>>>(() =>
    Object.fromEntries(initialQuantities.map((line) => [line.itemId, line.arrange ?? null])),
  );
  /** La confezione che vale per la riga: solo per i fiori sciolti, con la confezione accesa. */
  const arrangeOf = (item: CheckoutItem): CartArrange | null =>
    arrange && item.arrangeable && (quantities[item.id] ?? 0) > 0
      ? (arranges[item.id] ?? null)
      : null;
  const paperLabel = (value: CartArrange): string | null => {
    const option = arrange?.paperColors.find((entry) => entry.color === value.color);
    return option ? option.label.toLocaleLowerCase(locale) : null;
  };
  /** Fiori a stelo confezionati sotto il minimo di steli (il server lo rifiuta comunque). */
  const tooFewStems = (item: CheckoutItem): boolean =>
    arrange !== null &&
    arrangeOf(item) !== null &&
    item.saleUnit === 'STEM' &&
    (quantities[item.id] ?? 0) < arrange.minStems;
  // I prodotti del carrello in cima (ordine stabile per tutta la visita), poi «Agrega a tu
  // pedido» (M2-2) con i complementi, gli altri sotto.
  const [cartIds] = useState(() => initialQuantities.map((line) => line.itemId));
  const [suggestionIds] = useState(() => suggestedIds.filter((id) => !cartIds.includes(id)));
  const cartItems = cartIds.flatMap((id) => items.filter((item) => item.id === id));
  const suggestedItems = suggestionIds.flatMap((id) => items.filter((item) => item.id === id));
  const otherItems = items.filter(
    (item) => !cartIds.includes(item.id) && !suggestionIds.includes(item.id),
  );
  const [othersFilter, setOthersFilter] = useState('');
  const fold = (text: string) =>
    text
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase();
  const visibleOthers = othersFilter.trim()
    ? otherItems.filter((item) => fold(item.name).includes(fold(othersFilter.trim())))
    : otherItems;
  const [summary, setSummary] = useState({
    recipientName: '',
    recipientPhone: '',
    cardMessage: '',
    cardSignature: '',
    buyerNotes: '',
  });

  // Il carrello (cookie della fioreria) segue le quantità: tornando alla tienda resta com'è.
  useEffect(() => {
    const order = [
      ...cartIds,
      ...items.map((item) => item.id).filter((id) => !cartIds.includes(id)),
    ];
    writeCartInBrowser(
      slug,
      order
        .filter((id) => (quantities[id] ?? 0) > 0)
        .slice(0, MARKETPLACE_ORDER_LIMITS.lines)
        // Con i colori scelti (M2-1) e la confezione (M2-2): riscrivendo il carrello non si perdono.
        .map((id) => {
          const item = items.find((entry) => entry.id === id);
          const confection = arrange && item?.arrangeable ? (arranges[id] ?? null) : null;
          return {
            itemId: id,
            quantity: quantities[id]!,
            choices: choices[id] ?? [],
            ...(confection ? { arrange: confection } : {}),
          };
        }),
    );
  }, [quantities, cartIds, items, slug, choices, arranges, arrange]);
  // Il ramo disegnato (M9-1): quanti rami così; 0 = tolto dal pedido (il disegno resta nel cookie).
  const [designBouquets, setDesignBouquets] = useState(design?.bouquets ?? 0);
  const designOrderable =
    design !== null && design.problem === null && design.unitTotalMinor !== null;
  const designInOrder = designOrderable && designBouquets > 0;
  const designSubtotal = designInOrder ? designBouquets * design.unitTotalMinor! : 0;
  /**
   * Quanti rami così: il cookie del disegno segue la scelta, con le righe rifatte dal server. Si
   * scrive solo al clic, mai aprendo la pagina: tornando indietro le props possono essere quelle di
   * prima e il disegno nuovo non si deve perdere (revisione M9-1).
   */
  const changeDesignBouquets = (next: number) => {
    setDesignBouquets(next);
    if (design) writeDesignInBrowser(slug, { bouquets: next, lines: design.lines });
  };
  // Il ramo è cambiato dall'apertura del modulo (prezzo, un articolo esaurito o tolto) o «Diseña tu
  // ramo» si è spento: la pagina si rilegge dal server, con i dati di adesso nei campi nascosti.
  const router = useRouter();
  const designError = state.status === 'error' ? state.fieldErrors?.design : undefined;
  useEffect(() => {
    if (designError) router.refresh();
  }, [state, designError, router]);
  const [productsError, setProductsError] = useState(false);
  // M4-1: solo i modi che la fioreria offre (almeno uno).
  const modes = (['DELIVERY', 'PICKUP'] as const).filter((option) =>
    option === 'DELIVERY' ? delivery.offersDelivery : delivery.offersPickup,
  );
  const [mode, setMode] = useState<'DELIVERY' | 'PICKUP'>(() =>
    prefill && modes.includes(prefill.mode) ? prefill.mode : (modes[0] ?? 'DELIVERY'),
  );
  // Nessun giorno già scelto (M4-1, PROPOSTO): chi compra lo sceglie nel calendario.
  const [date, setDate] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const [windowChoice, setWindowChoice] = useState('');
  const chosenDayLabel = useChosenDayLabel(date);
  // Le fasce che valgono il giorno scelto (giorni della settimana, oggi quelle non iniziate).
  const dayWindows = delivery.calendar.find((day) => day.date === date)?.windows ?? [];
  // «Pedir de nuevo» (M8-2): la dirección guardada uguale, o l'indirizzo dell'ordine da confermare.
  const [addressChoice, setAddressChoice] = useState(() => {
    const saved = prefill?.buyerAddressId;
    if (saved && buyer.addresses.some((address) => address.id === saved)) return saved;
    if (prefill?.address) return NEW_ADDRESS;
    return buyer.addresses[0]?.id ?? NEW_ADDRESS;
  });
  const [anonymous, setAnonymous] = useState(false);
  const [newAddressText, setNewAddressText] = useState('');
  // M8-1: la data speciale dell'ordine, il consenso alle promozioni della fioreria e il codice.
  const [occasionType, setOccasionType] = useState<OccasionType | ''>('');
  // La data parte dal giorno della consegna e «¿De quién?» da chi riceve (si cambiano).
  const [occasionDefaults, setOccasionDefaults] = useState({ person: '', day: '', month: '' });
  const [consent, setConsent] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState<{
    readonly typed: string;
    readonly code: string;
    readonly discount: Discount;
  } | null>(null);
  const [promoProblem, setPromoProblem] = useState<string | null>(null);
  const [promoPending, startPromo] = useTransition();
  const monthNames = Array.from({ length: 12 }, (_, index) =>
    new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, index, 1)),
    ),
  );

  const productsSection = useRef<HTMLDivElement>(null);
  const deliverySection = useRef<HTMLDivElement>(null);
  const cardSection = useRef<HTMLDivElement>(null);
  const confirmSection = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Errori del server: si apre il primo passo che ne ha uno (aggiornando lo stato durante il
  // render quando arriva un nuovo esito, come consiglia React, senza effetti).
  const [seenState, setSeenState] = useState(state);
  if (state !== seenState) {
    setSeenState(state);
    const errorStep =
      state.status === 'error' ? firstStepWithError(state.fieldErrors, stepOfField) : null;
    if (errorStep !== null) setStep(errorStep);
  }

  const chosen = items.filter((item) => (quantities[item.id] ?? 0) > 0);
  // La confezione (M2-2) si conta una volta per riga, al prezzo della fioreria (lo rifà il server).
  const arrangedCount = chosen.filter((item) => arrangeOf(item) !== null).length;
  const subtotal =
    chosen.reduce((sum, item) => sum + item.priceMinor * quantities[item.id]!, 0) +
    arrangedCount * (arrange?.feeMinor ?? 0) +
    designSubtotal;
  // Costo di consegna: si calcola lasciando il passo "Entrega" (`checkStep(1)`), con l'indirizzo
  // scelto; il server lo rifà uguale. Senza fasce o senza posizioni vale il costo abituale.
  const [feeQuote, setFeeQuote] = useState<DeliveryFeeQuote | null>(null);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const fee =
    mode === 'DELIVERY'
      ? feeQuote && feeQuote.kind !== 'out_of_zone'
        ? feeQuote.feeMinor
        : delivery.feeMinor
      : 0;
  // Un costo zero è "gratis" solo se viene da una fascia; altrimenti lo conferma la fioreria.
  const feeKnown = fee > 0 || feeQuote?.kind === 'distance';
  // M8-1: il codice vale finché il campo dice quello applicato; lo sconto sui prodotti, come il
  // server (che lo ricalcola all'invio).
  const promoActive = promo !== null && promo.typed === promoInput.trim();
  const promoDiscount = promoActive ? promoCodeDiscountMinor(promo.discount, subtotal) : 0;
  const newAddress = addressChoice === NEW_ADDRESS;
  const savedAddress = buyer.addresses.find((address) => address.id === addressChoice);
  const windowLabel = windowChoice
    ? t('windowRange', {
        start: windowChoice.split('-')[0] ?? '',
        end: windowChoice.split('-')[1] ?? '',
      })
    : t('anyTime');

  function sectionOf(index: number): HTMLDivElement | null {
    if (index === 0) return productsSection.current;
    if (index === 1) return deliverySection.current;
    if (index === 2) return cardSection.current;
    return confirmSection.current;
  }

  function setQuantity(itemId: string, value: number) {
    const next = Math.min(
      Math.max(Math.trunc(value) || 0, 0),
      MARKETPLACE_ORDER_LIMITS.quantityMax,
    );
    setQuantities((current) => ({ ...current, [itemId]: next }));
    if (next > 0) setProductsError(false);
  }

  function onDateChange(value: string) {
    setDate(value);
    setDateError(null);
    // Una fascia che quel giorno non c'è, o che è piena (M4-2), si toglie (il server lo rifiuta).
    const windows = delivery.calendar.find((day) => day.date === value)?.windows ?? [];
    if (
      windowChoice &&
      !windows.some((window) => `${window.start}-${window.end}` === windowChoice && !window.full)
    ) {
      setWindowChoice('');
    }
  }

  function goTo(next: number) {
    if (next === 3) {
      // Riepilogo: l'indirizzo nuovo come l'ha scritto chi compra.
      const value = (name: string) =>
        (formRef.current?.elements.namedItem(name) as HTMLInputElement | null)?.value.trim() ?? '';
      setNewAddressText(
        [value('addressLine1'), value('neighborhood'), value('city')].filter(Boolean).join(', '),
      );
      // Chi riceve, la tarjeta e i commenti come li ha scritti chi compra (M1).
      setSummary({
        recipientName: value('recipientName'),
        recipientPhone: value('recipientPhone'),
        cardMessage: value('cardMessage'),
        cardSignature: value('cardSignature'),
        buyerNotes: value('buyerNotes'),
      });
    }
    flushSync(() => setStep(next));
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    focusFirstControl(sectionOf(next));
  }

  /** «Aplicar»: il server dice se il codice vale per chi compra in questa fioreria. */
  function applyPromo() {
    const typed = promoInput.trim();
    if (!typed) return;
    startPromo(async () => {
      const result = await previewPromo(typed);
      if (result.ok) {
        setPromo({ typed, code: result.code, discount: result.discount });
        setPromoProblem(null);
      } else {
        setPromo(null);
        setPromoProblem(result.problem);
      }
    });
  }

  /** Invio nel campo del codice: «Aplicar», mai l'invio dell'ordine. */
  function onPromoKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    applyPromo();
  }

  /** Controlli del browser e regole del passo; false se il passo non è a posto. */
  function chooseAddress(id: string) {
    setAddressChoice(id);
    setZoneError(null);
  }

  /** Posizione dell'indirizzo scelto: quello salvato, o quello nuovo trovato con Google. */
  function destination(): Coordinates | null {
    if (!newAddress) return savedAddress?.coordinates ?? null;
    const field = (name: string) =>
      (formRef.current?.elements.namedItem(name) as HTMLInputElement | null)?.value;
    return readCoordinates(field('latitude'), field('longitude'));
  }

  function checkStep(index: number): boolean {
    // Il giorno si sceglie nel calendario (pulsanti): il controllo del browser non lo vede.
    if (index === 1 && date === '') {
      flushSync(() => {
        setStep(1);
        setDateError(t('calendar.pickDay'));
      });
      document.getElementById('checkout-date')?.scrollIntoView({ block: 'center' });
      return false;
    }
    if (index === 1 && mode === 'DELIVERY') {
      const quote = quoteDeliveryFee({
        tiers: delivery.feeTiers.map((tier) => ({
          maxMeters: Math.round(tier.maxKm * 1000),
          feeMinor: tier.feeMinor,
        })),
        defaultFeeMinor: delivery.feeMinor,
        from: delivery.origin,
        to: destination(),
        // M4-2: la stessa zona dell'invio (senza fasce, il raggio della sede).
        radiusKm: delivery.radiusKm,
      });
      setFeeQuote(quote);
      if (quote.kind === 'out_of_zone') {
        flushSync(() => {
          setStep(1);
          setZoneError(
            t(delivery.offersPickup ? 'outOfZone' : 'outOfZoneDeliveryOnly', {
              km: quote.distanceKm,
              max: quote.maxKm,
            }),
          );
        });
        return false;
      }
      setZoneError(null);
    }
    if (index === 0 && chosen.length === 0 && !designInOrder) {
      flushSync(() => {
        setStep(0);
        setProductsError(true);
      });
      return false;
    }
    if (index === 0 && chosen.some(tooFewStems)) {
      flushSync(() => setStep(0));
      return false;
    }
    const invalid = firstInvalidControl(sectionOf(index));
    if (invalid) {
      flushSync(() => setStep(index));
      invalid.reportValidity();
      return false;
    }
    return true;
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    // Invio (anche con il tasto Enter) prima dell'ultimo passo = "Continuar".
    if (step < 3) {
      event.preventDefault();
      if (checkStep(step)) goTo(step + 1);
      return;
    }
    for (const index of [0, 1, 2, 3]) {
      if (!checkStep(index)) {
        event.preventDefault();
        return;
      }
    }
    preserveOnSubmit(formAction)(event);
  }

  /**
   * «Ármalo en ramo» su una riga di fiori sciolti (M2-2): la casella, il colore della carta se
   * se ne sceglie uno, e il campo nascosto `arrange.<id>` (`1` = senza colore). Il prezzo e le
   * regole li rifà il server.
   */
  function arrangeControls(item: CheckoutItem) {
    if (!arrange) return null;
    const current = arranges[item.id] ?? null;
    const selectId = `arrange-color-${item.id}`;
    const setArrange = (value: CartArrange | null) =>
      setArranges((all) => ({ ...all, [item.id]: value }));
    return (
      <span className="mt-2 block space-y-2" data-testid="checkout-arrange">
        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <Checkbox
            checked={current !== null}
            onChange={(event) => setArrange(event.target.checked ? { color: null } : null)}
            className="mt-0.5"
          />
          <span>
            {arrange.feeMinor === 0
              ? tStore('arrange.labelFree')
              : tStore('arrange.label', { fee: fmt(arrange.feeMinor) })}
          </span>
        </label>
        {current !== null && arrange.paperColors.length > 0 ? (
          <span className="flex flex-wrap items-center gap-2">
            <label htmlFor={selectId} className="text-xs font-medium">
              {tStore('arrange.paperColor')}
            </label>
            <NativeSelect
              id={selectId}
              value={current.color ?? ''}
              onChange={(event) => {
                const option = arrange.paperColors.find(
                  (entry) => entry.color === event.target.value,
                );
                setArrange({ color: option?.color ?? null });
              }}
              className="h-9 w-auto text-sm"
            >
              <option value="">{tStore('colorShopChooses')}</option>
              {arrange.paperColors.map((option) => (
                <option key={option.color} value={option.color}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
          </span>
        ) : null}
        {current !== null ? (
          <input type="hidden" name={`arrange.${item.id}`} value={current.color ?? '1'} />
        ) : null}
        {tooFewStems(item) ? (
          <span className="block text-sm text-destructive" role="alert">
            {tStore('arrange.needStems', { count: arrange.minStems })}
          </span>
        ) : null}
      </span>
    );
  }

  /** Una riga del passo «Productos»: foto, nome, prezzo, errore e quantità. */
  function productRowContent(item: CheckoutItem) {
    const quantity = quantities[item.id] ?? 0;
    const inputId = `qty-${item.id}`;
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted">
          {item.photoSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- foto servite dall'app, già ridotte.
            <img src={item.photoSrc} alt="" loading="lazy" className="size-full object-cover" />
          ) : (
            <Flower2 className="size-6 text-muted-foreground" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1 basis-36">
          <label htmlFor={inputId} className="block text-sm font-medium">
            {item.name}
          </label>
          {choicesText(item) ? (
            <span className="block text-xs text-muted-foreground" data-testid="checkout-choices">
              {choicesText(item)}
            </span>
          ) : null}
          {item.changeable && quantity > 0 ? (
            <a href={item.href} className="text-xs font-medium text-primary underline">
              {t('changeChoices')}
            </a>
          ) : null}
          {/* I colori scelti vanno con la riga; il server li ricontrolla tutti. */}
          {quantity > 0 && (choices[item.id] ?? []).length > 0 ? (
            <input
              type="hidden"
              name={`choices.${item.id}`}
              value={formatColorChoices(choices[item.id] ?? [])}
            />
          ) : null}
          <span className="block text-sm text-muted-foreground tabular-nums">
            {item.saleUnit === 'PIECE'
              ? fmt(item.priceMinor)
              : tStore('pricePerUnit', {
                  price: fmt(item.priceMinor),
                  unit: tStore(`units.${item.saleUnit}`),
                })}
          </span>
          {item.availability !== 'AVAILABLE' ? (
            <Badge variant="warning" className="mt-1">
              {tStore(`availability.${item.availability}`)}
            </Badge>
          ) : null}
          {arrange && item.arrangeable && quantity > 0 ? arrangeControls(item) : null}
          {/* Tolto o esaurito mentre si ordinava: l'errore accanto al prodotto (M0). */}
          {err(`qty.${item.id}`) ? (
            <span id={`${inputId}-error`} className="mt-1 block text-sm text-destructive">
              {err(`qty.${item.id}`)}
            </span>
          ) : null}
        </span>
        {/* Su un telefono stretto va sotto il nome, a destra. */}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t('less', { name: item.name })}
            disabled={quantity === 0}
            onClick={() => setQuantity(item.id, quantity - 1)}
          >
            <Minus />
          </Button>
          <Input
            id={inputId}
            name={`qty.${item.id}`}
            type="number"
            inputMode="numeric"
            min={0}
            max={MARKETPLACE_ORDER_LIMITS.quantityMax}
            step={1}
            value={quantity}
            onChange={(event) => setQuantity(item.id, Number(event.target.value))}
            aria-invalid={err(`qty.${item.id}`) ? true : undefined}
            aria-describedby={err(`qty.${item.id}`) ? `${inputId}-error` : undefined}
            className="w-14 text-center tabular-nums"
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t('more', { name: item.name })}
            disabled={quantity >= MARKETPLACE_ORDER_LIMITS.quantityMax}
            onClick={() => setQuantity(item.id, quantity + 1)}
          >
            <Plus />
          </Button>
        </span>
      </div>
    );
  }

  /** «Ramo personalizado» (M9-1): boceto, ricetta, prezzo per ramo, quanti rami, «Editar». */
  function designBlock() {
    if (!design) return null;
    return (
      <section className="space-y-3 rounded-xl border p-4" data-testid="checkout-design">
        <div className="flex flex-wrap items-start gap-3">
          {design.sketchSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- boceto disegnato dall'app.
            <img
              src={design.sketchSrc}
              alt={t('design.sketchAlt')}
              className="size-24 shrink-0 rounded-xl border bg-white object-contain"
            />
          ) : null}
          <div className="min-w-0 flex-1 basis-44 space-y-1">
            <h3 className="text-sm font-semibold">{t('design.title')}</h3>
            <ul className="text-sm text-muted-foreground" data-testid="checkout-design-recipe">
              {design.components.map((component) => (
                <li key={component.itemId}>{component.label}</li>
              ))}
            </ul>
            {design.laborMinor && design.laborMinor > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('design.labor', { fee: fmt(design.laborMinor) })}
              </p>
            ) : null}
            {design.unitTotalMinor !== null ? (
              <p className="text-sm font-medium tabular-nums">
                {t('design.perBouquet', { price: fmt(design.unitTotalMinor) })}
              </p>
            ) : null}
            <a href={design.editHref} className="text-xs font-medium text-primary underline">
              {t('design.edit')}
            </a>
          </div>
        </div>
        {design.dropped > 0 ? (
          <p className="text-sm text-muted-foreground" role="status">
            {t('design.dropped', { count: design.dropped })}
          </p>
        ) : null}
        {design.problem ? (
          <p
            className="text-sm text-destructive"
            role="alert"
            data-testid="checkout-design-problem"
          >
            {design.problem}
          </p>
        ) : designBouquets > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('design.less')}
                disabled={designBouquets <= 1}
                onClick={() => changeDesignBouquets(Math.max(1, designBouquets - 1))}
              >
                <Minus />
              </Button>
              <span
                className="w-10 text-center text-sm font-semibold tabular-nums"
                aria-live="polite"
                data-testid="checkout-design-bouquets"
              >
                {designBouquets}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('design.more')}
                disabled={designBouquets >= DESIGNER_LIMITS.bouquetsMax}
                onClick={() =>
                  changeDesignBouquets(Math.min(DESIGNER_LIMITS.bouquetsMax, designBouquets + 1))
                }
              >
                <Plus />
              </Button>
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={() => changeDesignBouquets(0)}>
              {t('design.remove')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span className="text-muted-foreground">{t('design.removed')}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => changeDesignBouquets(1)}
            >
              {t('design.addBack')}
            </Button>
          </div>
        )}
        {err('design') ? (
          <p className="text-sm text-destructive" role="alert">
            {err('design')}
          </p>
        ) : null}
        {/* Il ramo va con l'invio solo se si può ordinare; il server rifà tutto. */}
        {designInOrder ? (
          <>
            <input
              type="hidden"
              name="design"
              value={serializeDesign({ bouquets: designBouquets, lines: design.lines })}
            />
            <input type="hidden" name="designTotal" value={String(design.unitTotalMinor)} />
          </>
        ) : null}
      </section>
    );
  }

  function productRow(item: CheckoutItem) {
    return (
      <li key={item.id} className="py-3 first:pt-0">
        {productRowContent(item)}
      </li>
    );
  }

  const nav = (index: number) => (
    <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
      {index > 0 ? (
        <Button type="button" variant="ghost" onClick={() => goTo(index - 1)}>
          <ArrowLeft />
          {ts('back')}
        </Button>
      ) : (
        <span />
      )}
      {index < 3 ? (
        <Button type="submit" size="lg" className="w-full sm:w-auto">
          {ts('continue')}
          <ArrowRight />
        </Button>
      ) : (
        <SubmitButton
          size="lg"
          className="w-full sm:w-auto"
          icon={<Send />}
          pendingLabel={t('sending')}
        >
          {t('send')}
        </SubmitButton>
      )}
    </div>
  );

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={onSubmit}
      noValidate
      className="mt-6 max-w-3xl space-y-6"
    >
      {/* M9-1: lo stesso invio arrivato due volte fa un ordine solo. */}
      <input type="hidden" name="submitKey" value={submitKey} />
      <div ref={top} className="scroll-mt-6">
        <StepIndicator
          steps={STEPS.map((key) => ({ key, label: t(`steps.${key}`) }))}
          current={step}
          reachable={step}
          onSelect={goTo}
        />
      </div>
      <FormAlert state={state} />

      {/* 1. Prodotti */}
      <div ref={productsSection} hidden={step !== 0}>
        <Card>
          <CardHeader>
            <CardTitle>{t('steps.products')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {designBlock()}
            {cartItems.length > 0 ? (
              <ul className="divide-y" data-testid="checkout-cart-items">
                {cartItems.map((item) => productRow(item))}
              </ul>
            ) : null}
            {/* «Agrega a tu pedido» (M2-2): i complementi dei prodotti scelti. */}
            {suggestedItems.length > 0 ? (
              <section className="space-y-2 rounded-xl border p-4" data-testid="checkout-suggested">
                <h3 className="text-sm font-semibold">{t('suggested.title')}</h3>
                <p className="text-xs text-muted-foreground">{t('suggested.hint')}</p>
                <ul className="divide-y">{suggestedItems.map((item) => productRow(item))}</ul>
              </section>
            ) : null}
            {otherItems.length > 0 ? (
              <details
                className="group rounded-xl border"
                open={cartItems.length === 0 && !designInOrder}
                data-testid="checkout-other-items"
              >
                <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
                  {cartItems.length > 0 || designInOrder ? t('moreProducts') : t('chooseProducts')}
                </summary>
                <div className="space-y-3 px-4 pb-3">
                  {otherItems.length > 8 ? (
                    <Input
                      type="search"
                      value={othersFilter}
                      onChange={(event) => setOthersFilter(event.target.value)}
                      placeholder={t('filterProducts')}
                      aria-label={t('filterProducts')}
                    />
                  ) : null}
                  {/* Le righe filtrate restano nel modulo (nascoste): nessuna quantità si perde. */}
                  <ul className="divide-y">
                    {otherItems.map((item) => (
                      <li
                        key={item.id}
                        hidden={!visibleOthers.includes(item)}
                        className="py-3 first:pt-0"
                      >
                        {productRowContent(item)}
                      </li>
                    ))}
                  </ul>
                  {visibleOthers.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('noProductMatch')}</p>
                  ) : null}
                </div>
              </details>
            ) : null}
            {productsError || err('lines') ? (
              <p className="text-sm text-destructive" role="alert">
                {err('lines') ?? t('chooseProduct')}
              </p>
            ) : null}
            <p className="flex justify-between border-t pt-3 text-sm font-medium">
              <span>{t('subtotal')}</span>
              <span className="tabular-nums">{fmt(subtotal)}</span>
            </p>
          </CardContent>
        </Card>
        {nav(0)}
      </div>

      {/* 2. Consegna */}
      <div ref={deliverySection} hidden={step !== 1}>
        <Card>
          <CardHeader>
            <CardTitle>{t('steps.delivery')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-6">
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium">{t('mode')}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {modes.map((option) => (
                  <RadioCard
                    key={option}
                    name="fulfillmentMode"
                    value={option}
                    checked={mode === option}
                    onChange={() => setMode(option)}
                  >
                    {t(`modes.${option}`)}
                  </RadioCard>
                ))}
              </div>
              {modes.length === 1 ? (
                <p className="text-sm text-muted-foreground">
                  {modes[0] === 'DELIVERY' ? t('onlyDelivery') : t('onlyPickup')}
                </p>
              ) : null}
              {/* Il modo scelto che la fioreria non offre più (M4-1): il motivo accanto alla scelta. */}
              {err('fulfillmentMode') ? (
                <p className="text-sm text-destructive" role="alert">
                  {err('fulfillmentMode')}
                </p>
              ) : null}
              {mode === 'PICKUP' && store.pickupAddress ? (
                <p className="text-sm text-muted-foreground">
                  {t('pickupAt', { address: store.pickupAddress })}
                </p>
              ) : null}
            </fieldset>

            <div className="grid gap-2">
              <p id="checkout-date-label" className="text-sm font-medium">
                {mode === 'DELIVERY' ? t('dateDelivery') : t('datePickup')}
                <span className="text-destructive" aria-hidden="true">
                  {' '}
                  *
                </span>
              </p>
              <p id="checkout-date-hint" className="text-sm text-muted-foreground">
                {t('calendar.hint')}
                {delivery.sameDayCutoff
                  ? ` ${t('calendar.sameDayCutoff', { time: delivery.sameDayCutoff })}`
                  : ''}
              </p>
              <DeliveryCalendar
                id="checkout-date"
                name="scheduledDate"
                days={delivery.calendar}
                value={date}
                onChange={onDateChange}
                locale={locale}
                labelledBy="checkout-date-label"
                describedBy="checkout-date-hint"
              />
              {chosenDayLabel ? (
                <p className="text-sm font-medium" data-testid="checkout-chosen-day">
                  {t('calendar.chosen', { date: chosenDayLabel })}
                </p>
              ) : null}
              {(dateError ?? err('scheduledDate')) ? (
                <p className="text-sm text-destructive" role="alert">
                  {dateError ?? err('scheduledDate')}
                </p>
              ) : null}
            </div>

            {delivery.windows.length > 0 && date !== '' ? (
              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm font-medium">{t('window')}</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {[
                    { key: '', label: t('anyTime'), full: false },
                    ...dayWindows.map((window) => {
                      const range = t('windowRange', { start: window.start, end: window.end });
                      return {
                        key: `${window.start}-${window.end}`,
                        label: window.full ? t('windowFull', { window: range }) : range,
                        full: window.full,
                      };
                    }),
                  ].map((option) => (
                    <RadioCard
                      key={option.key || 'any'}
                      name="window"
                      value={option.key}
                      checked={windowChoice === option.key}
                      onChange={() => setWindowChoice(option.key)}
                      disabled={option.full}
                    >
                      <span className="tabular-nums">{option.label}</span>
                    </RadioCard>
                  ))}
                </div>
                {err('window') ? <p className="text-sm text-destructive">{err('window')}</p> : null}
              </fieldset>
            ) : (
              <input type="hidden" name="window" value={windowChoice} />
            )}

            {mode === 'DELIVERY' ? (
              <div className="grid gap-4">
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-sm font-medium">{t('address')}</legend>
                  {buyer.addresses.length > 0 ? (
                    <div className="grid gap-2">
                      {buyer.addresses.map((address) => (
                        <RadioCard
                          key={address.id}
                          name="addressChoice"
                          value={address.id}
                          checked={addressChoice === address.id}
                          onChange={() => chooseAddress(address.id)}
                        >
                          {address.label}
                        </RadioCard>
                      ))}
                      <RadioCard
                        name="addressChoice"
                        value={NEW_ADDRESS}
                        checked={newAddress}
                        onChange={() => chooseAddress(NEW_ADDRESS)}
                      >
                        {t('newAddress')}
                      </RadioCard>
                    </div>
                  ) : null}
                  {err('buyerAddressId') ? (
                    <p className="text-sm text-destructive">{err('buyerAddressId')}</p>
                  ) : null}
                  {zoneError ? (
                    <p className="text-sm text-destructive" role="alert">
                      {zoneError}
                    </p>
                  ) : null}
                  {delivery.feeTiers.length > 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t('feeByDistance', {
                        tiers: delivery.feeTiers
                          .map((tier) => t('feeTier', { km: tier.maxKm, fee: fmt(tier.feeMinor) }))
                          .join(' · '),
                      })}
                    </p>
                  ) : null}
                </fieldset>
                <input
                  type="hidden"
                  name="buyerAddressId"
                  value={newAddress ? '' : addressChoice}
                />
                {newAddress ? (
                  <>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <AddressFields
                        regions={regions}
                        defaults={
                          prefill?.address
                            ? {
                                addressLine1: prefill.address.line1,
                                addressLine2: prefill.address.line2,
                                neighborhood: prefill.address.neighborhood,
                                city: prefill.address.city,
                                region: prefill.address.region,
                                postalCode: prefill.address.postalCode,
                                placeId: prefill.address.placeId,
                              }
                            : { region: 'AGU' }
                        }
                        error={err}
                        layout="compact"
                        idPrefix="checkout-"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox name="saveAddress" defaultChecked />
                      {t('saveAddress')}
                    </label>
                    {/* M8-1: il nome con cui ritrovarla in «Mi cuenta» («Casa de mamá»). */}
                    <Field
                      id="checkout-address-label"
                      label={t('addressLabel')}
                      hint={t('addressLabelHint')}
                      error={err('addressLabel')}
                      className="sm:max-w-sm"
                    >
                      <Input
                        {...controlProps('checkout-address-label', err('addressLabel'), true)}
                        name="addressLabel"
                        placeholder={t('addressLabelPlaceholder')}
                        maxLength={CUSTOMER_LIMITS.addressLabel}
                        autoComplete="off"
                      />
                    </Field>
                  </>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    id="checkout-recipient"
                    label={t('recipientName')}
                    error={err('recipientName')}
                    hint={newAddress ? undefined : t('recipientHint')}
                  >
                    <Input
                      {...controlProps('checkout-recipient', err('recipientName'), !newAddress)}
                      name="recipientName"
                      autoComplete="off"
                      maxLength={120}
                      defaultValue={prefill?.recipientName ?? undefined}
                    />
                  </Field>
                  <Field
                    id="checkout-recipient-phone"
                    label={t('recipientPhone')}
                    error={err('recipientPhone')}
                  >
                    <Input
                      {...controlProps('checkout-recipient-phone', err('recipientPhone'))}
                      name="recipientPhone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="off"
                      defaultValue={prefill?.recipientPhone ?? undefined}
                    />
                  </Field>
                </div>
                <Field
                  id="checkout-delivery-notes"
                  label={t('deliveryNotes')}
                  error={err('deliveryNotes')}
                >
                  <Input
                    {...controlProps('checkout-delivery-notes', err('deliveryNotes'))}
                    name="deliveryNotes"
                    placeholder={t('deliveryNotesPlaceholder')}
                    maxLength={500}
                  />
                </Field>
              </div>
            ) : null}
          </CardContent>
        </Card>
        {nav(1)}
      </div>

      {/* 3. Tarjeta e commenti */}
      <div ref={cardSection} hidden={step !== 2}>
        <Card>
          <CardHeader>
            <CardTitle>{t('steps.card')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-5">
            <Field
              id="checkout-card-message"
              label={t('cardMessage')}
              hint={t('cardMessageHint')}
              error={err('cardMessage')}
            >
              <Textarea
                {...controlProps('checkout-card-message', err('cardMessage'), true)}
                name="cardMessage"
                maxLength={ORDER_LIMITS.cardMessage}
                rows={3}
              />
            </Field>
            <div className="grid items-end gap-4 sm:grid-cols-2">
              <Field
                id="checkout-card-signature"
                label={t('cardSignature')}
                error={err('cardSignature')}
              >
                <Input
                  {...controlProps('checkout-card-signature', err('cardSignature'))}
                  name="cardSignature"
                  maxLength={ORDER_LIMITS.cardSignature}
                  disabled={anonymous}
                />
              </Field>
              <label className="flex items-center gap-2 pb-2 text-sm">
                <Checkbox
                  name="cardAnonymous"
                  checked={anonymous}
                  onChange={(event) => setAnonymous(event.target.checked)}
                />
                {t('cardAnonymous')}
              </label>
            </div>
            <Field
              id="checkout-buyer-notes"
              label={t('buyerNotes')}
              hint={t('buyerNotesHint')}
              error={err('buyerNotes')}
            >
              <Textarea
                {...controlProps('checkout-buyer-notes', err('buyerNotes'), true)}
                name="buyerNotes"
                maxLength={MARKETPLACE_ORDER_LIMITS.buyerNotes}
                rows={2}
              />
            </Field>
            {/* M8-1: la data dell'ordine, da ricordare ogni anno (e da condividere nel riepilogo). */}
            <fieldset className="grid gap-4 rounded-xl border p-4" data-testid="checkout-occasion">
              <legend className="px-1 text-sm font-medium">{t('occasion.title')}</legend>
              <p className="-mt-2 text-sm text-muted-foreground">{t('occasion.hint')}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  id="checkout-occasion-type"
                  label={t('occasion.type')}
                  error={err('occasionType')}
                >
                  <NativeSelect
                    {...controlProps('checkout-occasion-type', err('occasionType'))}
                    name="occasionType"
                    value={occasionType}
                    onChange={(event) => {
                      const next = event.target.value as OccasionType | '';
                      if (next && !occasionType) {
                        const recipient =
                          (
                            formRef.current?.elements.namedItem(
                              'recipientName',
                            ) as HTMLInputElement | null
                          )?.value.trim() ?? '';
                        const [, month, day] = date ? date.split('-') : [];
                        setOccasionDefaults({
                          person: mode === 'DELIVERY' ? recipient : '',
                          day: day ? String(Number(day)) : '',
                          month: month ? String(Number(month)) : '',
                        });
                      }
                      setOccasionType(next);
                    }}
                  >
                    <option value="">{t('occasion.none')}</option>
                    {OCCASION_TYPES.map((value) => (
                      <option key={value} value={value}>
                        {t(`occasion.types.${value}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
                {occasionType === 'CUSTOM' ? (
                  <Field
                    id="checkout-occasion-label"
                    label={t('occasion.label')}
                    error={err('occasionLabel')}
                    required
                  >
                    <Input
                      {...controlProps('checkout-occasion-label', err('occasionLabel'))}
                      name="occasionLabel"
                      placeholder={t('occasion.labelPlaceholder')}
                      maxLength={CUSTOMER_LIMITS.occasionLabel}
                      required
                    />
                  </Field>
                ) : null}
              </div>
              {occasionType ? (
                <>
                  <Field
                    id="checkout-occasion-person"
                    label={t('occasion.person')}
                    error={err('occasionPerson')}
                  >
                    <Input
                      {...controlProps('checkout-occasion-person', err('occasionPerson'), true)}
                      name="occasionPerson"
                      defaultValue={occasionDefaults.person}
                      placeholder={t('occasion.personPlaceholder')}
                      maxLength={CUSTOMER_LIMITS.recipientName}
                      autoComplete="off"
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-4 sm:max-w-sm">
                    <Field
                      id="checkout-occasion-day"
                      label={t('occasion.day')}
                      error={err('occasionDay')}
                      required
                    >
                      <Input
                        {...controlProps('checkout-occasion-day', err('occasionDay'))}
                        name="occasionDay"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={31}
                        defaultValue={occasionDefaults.day}
                        required
                      />
                    </Field>
                    <Field
                      id="checkout-occasion-month"
                      label={t('occasion.month')}
                      error={err('occasionMonth')}
                      required
                    >
                      <NativeSelect
                        {...controlProps('checkout-occasion-month', err('occasionMonth'))}
                        name="occasionMonth"
                        defaultValue={occasionDefaults.month}
                        required
                      >
                        <option value="" disabled>
                          {t('occasion.chooseMonth')}
                        </option>
                        {monthNames.map((name, index) => (
                          <option key={name} value={index + 1}>
                            {name}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                  </div>
                  <CheckboxField
                    id="checkout-occasion-remind"
                    name="occasionRemind"
                    defaultChecked
                    label={t('occasion.remind')}
                    hint={t('occasion.remindHint')}
                  />
                </>
              ) : null}
            </fieldset>
          </CardContent>
        </Card>
        {nav(2)}
      </div>

      {/* 4. Riepilogo e invio */}
      <div ref={confirmSection} hidden={step !== 3}>
        <Card>
          <CardHeader>
            <CardTitle>{t('steps.confirm')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-6">
            <ul className="divide-y text-sm">
              {designInOrder ? (
                <li
                  className="flex justify-between gap-4 py-2 first:pt-0"
                  data-testid="checkout-design-summary"
                >
                  <span>
                    <span className="tabular-nums">{designBouquets} ×</span> {t('design.title')}
                  </span>
                  <span className="text-right tabular-nums">{fmt(designSubtotal)}</span>
                </li>
              ) : null}
              {chosen.map((item) => (
                <li key={item.id} className="flex justify-between gap-4 py-2 first:pt-0">
                  <span>
                    <span className="tabular-nums">{quantities[item.id]} ×</span> {item.name}
                    {choicesText(item) ? (
                      <span className="block text-xs text-muted-foreground">
                        {choicesText(item)}
                      </span>
                    ) : null}
                    {arrangeOf(item) ? (
                      <span
                        className="block text-xs text-muted-foreground"
                        data-testid="checkout-arrange-summary"
                      >
                        {paperLabel(arrangeOf(item)!)
                          ? t('arrangeSummaryPaper', { paper: paperLabel(arrangeOf(item)!)! })
                          : t('arrangeSummary')}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-right tabular-nums">
                    {fmt(item.priceMinor * quantities[item.id]!)}
                    {arrangeOf(item) && arrange && arrange.feeMinor > 0 ? (
                      <span className="block text-xs text-muted-foreground">
                        {t('arrangeFee', { fee: fmt(arrange.feeMinor) })}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            {/* M8-1: il codice personale di una promo della fioreria. */}
            <div className="grid gap-2" data-testid="checkout-promo">
              <Field
                id="checkout-promo"
                label={t('promo.label')}
                hint={t('promo.hint', { shop: store.name })}
                error={
                  err('promoCode') ?? (promoProblem ? t(`validation.${promoProblem}`) : undefined)
                }
                className="sm:max-w-sm"
              >
                <div className="flex gap-2">
                  <Input
                    {...controlProps(
                      'checkout-promo',
                      err('promoCode') ?? (promoProblem ? 'invalid' : undefined),
                      true,
                    )}
                    name="promoCode"
                    value={promoInput}
                    onChange={(event) => {
                      setPromoInput(event.target.value);
                      setPromoProblem(null);
                    }}
                    onKeyDown={onPromoKey}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={12}
                    placeholder="K7M-4QH"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={applyPromo}
                    disabled={promoPending || promoInput.trim() === ''}
                  >
                    {promoPending ? t('promo.applying') : t('promo.apply')}
                  </Button>
                </div>
              </Field>
              {promoActive ? (
                <p
                  className="text-sm text-success"
                  data-testid="checkout-promo-applied"
                  role="status"
                >
                  {t('promo.applied', {
                    code: promo.code,
                    discount: formatDiscount(
                      promo.discount,
                      store.currency as CurrencyCode,
                      locale,
                    ),
                  })}
                </p>
              ) : null}
            </div>
            <dl className="grid gap-2 border-t pt-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{t('subtotal')}</dt>
                <dd className="tabular-nums">{fmt(subtotal)}</dd>
              </div>
              {promoActive && promoDiscount > 0 ? (
                <div className="flex justify-between gap-4" data-testid="checkout-promo-discount">
                  <dt className="text-muted-foreground">
                    {t('promo.summary', { code: promo.code })}
                  </dt>
                  <dd className="tabular-nums">−{fmt(promoDiscount)}</dd>
                </div>
              ) : null}
              {mode === 'DELIVERY' ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{t('deliveryFee')}</dt>
                  <dd className="text-right tabular-nums">
                    {feeKnown ? (fee > 0 ? fmt(fee) : t('feeFree')) : t('feeToConfirm')}
                    {feeQuote?.kind === 'distance' ? (
                      <span className="block text-xs text-muted-foreground">
                        {t('feeDistance', { km: feeQuote.distanceKm })}
                      </span>
                    ) : null}
                  </dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4 text-base font-semibold">
                <dt>{mode === 'DELIVERY' && !feeKnown ? t('totalWithoutDelivery') : t('total')}</dt>
                <dd className="tabular-nums" data-testid="checkout-total">
                  {fmt(subtotal - promoDiscount + fee)}
                </dd>
              </div>
            </dl>

            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">{t(`modes.${mode}`)}</dt>
                <dd>
                  <span className="inline-block first-letter:uppercase">
                    {date
                      ? format.dateTime(calendarDate(date), {
                          weekday: 'long',
                          day: 'numeric',
                          month: 'long',
                          timeZone: 'UTC',
                        })
                      : '—'}
                  </span>{' '}
                  · {windowLabel}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">
                  {mode === 'DELIVERY' ? t('address') : t('pickupWhere')}
                </dt>
                <dd>
                  {mode === 'PICKUP'
                    ? (store.pickupAddress ?? store.name)
                    : newAddress
                      ? newAddressText || '—'
                      : (savedAddress?.label ?? '—')}
                </dd>
              </div>
              {mode === 'DELIVERY' && summary.recipientName ? (
                <div>
                  <dt className="text-muted-foreground">{t('recipientName')}</dt>
                  <dd className="break-words">
                    {summary.recipientName}
                    {summary.recipientPhone ? ` · ${summary.recipientPhone}` : ''}
                  </dd>
                </div>
              ) : null}
              {summary.cardMessage ? (
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">{t('cardMessage')}</dt>
                  <dd className="break-words whitespace-pre-line italic">
                    {summary.cardMessage}
                    <span className="block text-muted-foreground not-italic">
                      {anonymous
                        ? t('cardAnonymous')
                        : summary.cardSignature
                          ? `— ${summary.cardSignature}`
                          : ''}
                    </span>
                  </dd>
                </div>
              ) : null}
              {summary.buyerNotes ? (
                <div className="sm:col-span-2">
                  <dt className="text-muted-foreground">{t('buyerNotes')}</dt>
                  <dd className="break-words whitespace-pre-line">{summary.buyerNotes}</dd>
                </div>
              ) : null}
            </dl>

            {store.policies.length > 0 ? (
              <div
                className="space-y-2 rounded-xl border p-4 text-sm"
                data-testid="checkout-policies"
              >
                <p className="font-medium">{tStore('policiesTitle')}</p>
                {store.policies.map((policy) => (
                  <p key={policy.title} className="break-words whitespace-pre-line">
                    <span className="font-medium">{policy.title}:</span> {policy.text}
                  </p>
                ))}
                <p className="text-xs text-muted-foreground">
                  {tStore('policiesByShop', { shop: store.name })}
                </p>
              </div>
            ) : null}

            <Field
              id="checkout-phone"
              label={t('contactPhone')}
              hint={t('contactPhoneHint')}
              error={err('contactPhone')}
              required
              className="sm:max-w-sm"
            >
              <Input
                {...controlProps('checkout-phone', err('contactPhone'), true)}
                name="contactPhone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                defaultValue={buyer.phone}
                required
              />
            </Field>

            {/* M8-1: il consenso alle promozioni di questa fioreria (mai spuntato per chi compra). */}
            <div
              className="grid gap-3 rounded-xl border p-4 text-sm"
              data-testid="checkout-consent"
            >
              <CheckboxField
                id="checkout-consent-promos"
                name="marketingConsent"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
                label={t('consent.label', { shop: store.name })}
                hint={t('consent.hint', { shop: store.name })}
              />
              {consent && occasionType ? (
                <CheckboxField
                  id="checkout-consent-share"
                  name="occasionShare"
                  label={t('consent.shareDate', { shop: store.name })}
                  hint={t('consent.shareHint')}
                />
              ) : null}
            </div>

            <div className="space-y-2 rounded-xl bg-muted/50 p-4 text-sm">
              <p className="font-medium">{t('howItWorks')}</p>
              <p>{t('acceptFirst', { shop: store.name, days: delivery.acceptDays })}</p>
              <p>
                {store.paymentMethods.length > 0
                  ? t('payDirect', {
                      methods: store.paymentMethods
                        .map((method) => tStore(`payment.${method}`))
                        .join(', '),
                    })
                  : t('payDirectNoMethods')}
              </p>
              <p className="text-muted-foreground">
                {t('dataShared', { shop: store.name, email: buyer.email })}
              </p>
              <p className="text-muted-foreground">
                {t.rich('acceptTerms', {
                  terms: (chunks) => (
                    <Link
                      href={legalRoutes.buyerTerms}
                      target="_blank"
                      className="font-medium text-primary hover:underline"
                    >
                      {chunks}
                    </Link>
                  ),
                  privacy: (chunks) => (
                    <Link
                      href={legalRoutes.privacy}
                      target="_blank"
                      className="font-medium text-primary hover:underline"
                    >
                      {chunks}
                    </Link>
                  ),
                })}
              </p>
            </div>
          </CardContent>
        </Card>
        {nav(3)}
      </div>
    </form>
  );
}
