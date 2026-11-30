/**
 * Ordine del cliente dalla pagina pubblica della fioreria (marketplace, blocco C4, ADR-067). Regole
 * pure: cosa si può chiedere, per quando, e i limiti contro gli abusi. Prezzi e costo di consegna
 * NON arrivano dal modulo: li decide il servizio dal catalogo e dalle impostazioni della fioreria.
 */
import { z } from 'zod';
import { zonedDateTime } from './ai';
import { arrangeField } from './arrange';
import { addDays, compareDates, dayOfWeek, sameDate, type CalendarDate } from './calendar';
import { colorChoicesField } from './color-choices';
import {
  CUSTOMER_LIMITS,
  OCCASION_TYPES,
  occasionProblems,
  optionalPhoneField,
  type OccasionType,
} from './customer';
import { closureOn, type DeliveryClosureRule } from './delivery';
import type { MarketCountry } from './markets';
import {
  FULFILLMENT_MODES,
  ORDER_LIMITS,
  optionalUuidField,
  orderDateField,
  parseTimeInput,
  type FulfillmentMode,
} from './order';
import { checkoutPromoCodeField } from './promotions';
import { designOrderField, designSeenTotalField } from './storefront-designer';
import { checkboxField, optionalInteger, optionalText, toTrimmedString } from './validation';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * «Aceptar» un ordine online a domicilio con la consegna a 0 chiede una conferma (M0,
 * docs/MARKETPLACE_FLOWS.md): spesso il costo era «lo confirma la florería» e va messo prima di
 * mandare al cliente il totale e come pagare. A volte è davvero gratis.
 */
export function onlineOrderNeedsFreeDeliveryConfirmation(order: {
  readonly fulfillmentMode: FulfillmentMode;
  readonly deliveryFeeMinor: number;
}): boolean {
  return order.fulfillmentMode === 'DELIVERY' && order.deliveryFeeMinor === 0;
}

/** Il modulo di «Aceptar pedido»: la casella che conferma la consegna senza costo. */
export const onlineOrderAcceptSchema = z.object({ freeDeliveryConfirmed: checkboxField() });

export const MARKETPLACE_ORDER_LIMITS = {
  /** Prodotti diversi in un ordine. */
  lines: 20,
  quantityMax: 50,
  /** Ordini in attesa di accettazione per persona e fioreria (contro lo spam). */
  pendingPerStore: 3,
  /** Fin quando si può fissare una consegna. */
  scheduleDaysMax: 60,
  /** Anticipo minimo che la fioreria può chiedere (giorni). */
  leadDaysMax: 14,
  /**
   * Giorni per accettare di default: dopo (o se intanto arriva il giorno della consegna) l'ordine si
   * annulla da solo e chi compra lo sa per email. PROPOSTO (ADR-067). Dal marketplace M4-1 ogni
   * fioreria sceglie da 1 a 3 giorni (`OnlineStore.acceptDays`).
   */
  acceptDays: 3,
  /** I giorni per accettare che una fioreria può scegliere (M4-1). */
  acceptDaysMin: 1,
  acceptDaysMax: 3,
  /**
   * Il promemoria alla fioreria parte dal lavoro giornaliero per gli ordini che si annullerebbero
   * prima del giro dopo (una volta al giorno su Vercel Hobby): entro queste ore.
   */
  reminderHours: 24,
  /** Commenti per la fioreria. */
  buyerNotes: 500,
} as const;

/** I campi `<prefisso>.<itemId>` del modulo, piatti o annidati (`{ qty: { <itemId>: "2" } }`). */
function fieldsByItem(
  values: Readonly<Record<string, unknown>>,
  prefix: string,
): [string, unknown][] {
  const entries: [string, unknown][] = Object.entries(values)
    .filter(([key]) => key.startsWith(`${prefix}.`))
    .map(([key, raw]) => [key.slice(prefix.length + 1), raw]);
  const nested = values[prefix];
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    entries.push(...Object.entries(nested as Record<string, unknown>));
  }
  return entries;
}

/**
 * Righe del modulo: campi `qty.<itemId>` con la quantità → solo quelle maggiori di zero, con i
 * colori scelti da chi compra in `choices.<itemId>` (M2-1, il formato del carrello) e la confezione
 * in `arrange.<itemId>` (M2-2). Accetta sia i campi piatti sia gli oggetti annidati di
 * `formDataToObject`.
 */
export function marketplaceLinesFromForm(
  values: Readonly<Record<string, unknown>>,
): { itemId: string; quantity: unknown; choices: unknown; arrange: unknown }[] {
  const choices = new Map(fieldsByItem(values, 'choices'));
  const arrange = new Map(fieldsByItem(values, 'arrange'));
  const lines: { itemId: string; quantity: unknown; choices: unknown; arrange: unknown }[] = [];
  for (const [itemId, raw] of fieldsByItem(values, 'qty')) {
    const text = typeof raw === 'string' ? raw.trim() : raw;
    if (text === '' || text === undefined || text === null) continue;
    const quantity = Number(text);
    // Zero = non scelto; tutto il resto (anche 1.5 o "abc") passa allo schema, che lo rifiuta.
    if (quantity === 0) continue;
    lines.push({
      itemId,
      quantity: Number.isFinite(quantity) ? quantity : text,
      choices: choices.get(itemId),
      arrange: arrange.get(itemId),
    });
  }
  return lines;
}

const requiredPhone = (country: MarketCountry) =>
  optionalPhoneField(country).refine((value) => value !== null, { error: 'required' });

/** "HH:MM-HH:MM" di una fascia della fioreria, o vuoto = in giornata. */
const windowField = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    if (value === '') return null;
    const [start, end] = value.split('-').map((part) => parseTimeInput(part));
    if (
      start === null ||
      end === null ||
      start === undefined ||
      end === undefined ||
      start >= end
    ) {
      ctx.addIssue({ code: 'custom', message: 'invalid_option' });
      return z.NEVER;
    }
    return { start, end };
  }),
);

export function marketplaceOrderSchema(country: MarketCountry) {
  return z
    .object({
      lines: z
        .array(
          z.object({
            itemId: z.uuid({ error: 'invalid_option' }),
            quantity: z
              .int({ error: 'out_of_range' })
              .min(1, { error: 'out_of_range' })
              .max(MARKETPLACE_ORDER_LIMITS.quantityMax, { error: 'out_of_range' }),
            /**
             * I colori scelti (M2-1): mai un errore, una scelta strana vale «sceglie la fioreria». Il
             * servizio le accetta solo per le righe della ricetta di oggi che le permettono.
             */
            choices: colorChoicesField,
            /**
             * «Ármalo en ramo» (M2-2): la confezione con il colore della carta, o null. Il servizio
             * la accetta solo per i fiori a stelo con le regole e il prezzo delle Impostazioni.
             */
            arrange: arrangeField,
          }),
        )
        .max(MARKETPLACE_ORDER_LIMITS.lines, { error: 'too_many_items' }),
      /**
       * «Disegna il tuo ramo» (M9-1): il ramo disegnato da chi compra, nel formato del cookie, e il
       * totale per ramo che ha visto. Il servizio ricalcola tutto: un disegno strano non è un errore,
       * le righe che non valgono si scartano.
       */
      design: designOrderField,
      designTotal: designSeenTotalField,
      /**
       * La chiave del modulo aperto: lo stesso invio arrivato due volte (doppio tocco, rete lenta)
       * fa un ordine solo (M9-1).
       */
      submitKey: optionalUuidField,
      fulfillmentMode: z.preprocess(
        toTrimmedString,
        z.enum(FULFILLMENT_MODES, { error: 'required' }),
      ),
      scheduledDate: orderDateField,
      window: windowField,
      /** Indirizzo salvato in "Mi cuenta"; vuoto = uno nuovo (validato a parte dal servizio). */
      buyerAddressId: optionalUuidField,
      recipientName: optionalText(CUSTOMER_LIMITS.recipientName),
      recipientPhone: optionalPhoneField(country),
      deliveryNotes: optionalText(CUSTOMER_LIMITS.deliveryNotes),
      cardMessage: optionalText(ORDER_LIMITS.cardMessage),
      cardSignature: optionalText(ORDER_LIMITS.cardSignature),
      cardAnonymous: checkboxField(),
      /** Commenti per la fioreria ("colores pastel", "sin lirios"). */
      buyerNotes: optionalText(MARKETPLACE_ORDER_LIMITS.buyerNotes),
      /** "Guardar esta dirección en mi cuenta" (solo per un indirizzo nuovo). */
      saveAddress: checkboxField(),
      /** Telefono di chi ordina: la fioreria deve poterlo chiamare (si salva anche nel profilo). */
      contactPhone: requiredPhone(country),
      /** «¿Cómo la llamamos?» per l'indirizzo nuovo da salvare (M8-1, es. «Casa de mamá»). */
      addressLabel: optionalText(CUSTOMER_LIMITS.addressLabel),
      /** Il codice personale di una promo della fioreria (M8-1): lo sconto lo calcola il server. */
      promoCode: checkoutPromoCodeField,
      /** «Quiero recibir promociones de {florería} por correo» (M8-1): spenta di default. */
      marketingConsent: checkboxField(),
      /**
       * «¿Es una fecha especial?» (M8-1): la data (giorno e mese, quelli della consegna se non
       * cambiati), di che tipo e di chi; «Recordármela cada año» (il promemoria di Gardelia) e, con
       * le promozioni, «Y que {florería} me mande una promoción» (la copia nelle sue ricorrenze).
       */
      occasionType: z.preprocess(toTrimmedString, z.enum(OCCASION_TYPES).nullable().catch(null)),
      occasionLabel: optionalText(CUSTOMER_LIMITS.occasionLabel),
      occasionPerson: optionalText(CUSTOMER_LIMITS.recipientName),
      occasionMonth: optionalInteger({ min: 1, max: 12 }),
      occasionDay: optionalInteger({ min: 1, max: 31 }),
      occasionRemind: checkboxField(),
      occasionShare: checkboxField(),
    })
    .refine((value) => value.lines.length > 0 || value.design !== null, {
      // Almeno un prodotto o il ramo disegnato (M9-1), detto insieme agli altri errori del modulo.
      path: ['lines'],
      error: 'checkout_no_items',
      when: (payload) => Array.isArray((payload.value as { lines?: unknown } | undefined)?.lines),
    })
    .superRefine(checkoutOccasionRules);
}

/** La data speciale scelta nel modulo d'ordine (M8-1). */
export interface CheckoutOccasion {
  readonly type: OccasionType;
  readonly label: string | null;
  readonly personName: string | null;
  readonly month: number;
  readonly day: number;
  /** «Recordármela cada año»: la data va in «Mis fechas especiales» con il promemoria. */
  readonly remind: boolean;
  /** «Y que {florería} me mande una promoción»: vale solo con il consenso alle promozioni. */
  readonly share: boolean;
}

interface CheckoutOccasionFields {
  readonly occasionType: OccasionType | null;
  readonly occasionLabel: string | null;
  readonly occasionPerson: string | null;
  readonly occasionMonth: number | null;
  readonly occasionDay: number | null;
  readonly occasionRemind: boolean;
  readonly occasionShare: boolean;
  readonly marketingConsent: boolean;
}

/** Con una delle due caselle della data accesa, la data deve esserci ed esistere (le regole del CRM). */
function checkoutOccasionRules(value: CheckoutOccasionFields, ctx: z.RefinementCtx): void {
  if (!value.occasionRemind && !(value.occasionShare && value.marketingConsent)) return;
  if (value.occasionType === null) {
    ctx.addIssue({ code: 'custom', path: ['occasionType'], message: 'required' });
  }
  if (value.occasionMonth === null) {
    ctx.addIssue({ code: 'custom', path: ['occasionMonth'], message: 'required' });
  }
  if (value.occasionDay === null) {
    ctx.addIssue({ code: 'custom', path: ['occasionDay'], message: 'required' });
  }
  if (value.occasionType === null || value.occasionMonth === null || value.occasionDay === null) {
    return;
  }
  const problems = occasionProblems({
    type: value.occasionType,
    label: value.occasionLabel,
    month: value.occasionMonth,
    day: value.occasionDay,
  });
  for (const problem of problems) {
    const field = problem.field === 'label' ? 'occasionLabel' : 'occasionDay';
    ctx.addIssue({ code: 'custom', path: [field], message: problem.code });
  }
}

/**
 * La data speciale del modulo d'ordine, o null se chi compra non l'ha chiesta. «Y que {florería} me
 * mande una promoción» vale solo con il consenso: senza, la data resta solo di chi compra.
 */
export function checkoutOccasion(input: CheckoutOccasionFields): CheckoutOccasion | null {
  const share = input.occasionShare && input.marketingConsent;
  if (!input.occasionRemind && !share) return null;
  if (input.occasionType === null || input.occasionMonth === null || input.occasionDay === null) {
    return null;
  }
  return {
    type: input.occasionType,
    label: input.occasionType === 'CUSTOM' ? input.occasionLabel : null,
    personName: input.occasionPerson,
    month: input.occasionMonth,
    day: input.occasionDay,
    remind: input.occasionRemind,
    share,
  };
}
export type MarketplaceOrderInput = z.infer<ReturnType<typeof marketplaceOrderSchema>>;

export type MarketplaceDateProblem =
  | 'too_soon'
  | 'too_far'
  | 'closed_day'
  /** Una chiusura per data della fioreria (ferie, festivi; M4-1). */
  | 'closed_date'
  /** Oggi, dopo l'ora limite degli ordini per lo stesso giorno (M4-1). */
  | 'past_cutoff';

/** Codice di validazione (testi in `checkout.validation.*`) di un giorno non valido. */
export const MARKETPLACE_DATE_ERRORS: Record<MarketplaceDateProblem, string> = {
  too_soon: 'checkout_date_too_soon',
  too_far: 'checkout_date_too_far',
  closed_day: 'checkout_closed_day',
  closed_date: 'checkout_closed_date',
  past_cutoff: 'checkout_past_cutoff',
};

/**
 * Le regole dei giorni di una fioreria per gli ordini online (M4-1, ADR-093): anticipo, giorni
 * chiusi della settimana, chiusure per data e ora limite per gli ordini di oggi. `today` e
 * `nowMinutes` sono l'ora della fioreria (`zonedClock`).
 */
export interface MarketplaceDayRules {
  readonly today: CalendarDate;
  readonly minLeadDays: number;
  readonly closedWeekdays: readonly number[];
  /** Ferie e festivi: in quei giorni niente consegne né ritiri. */
  readonly closures?: readonly DeliveryClosureRule[];
  /** Minuti dalla mezzanotte di adesso, nel fuso della fioreria. */
  readonly nowMinutes?: number;
  /** Fino a che ora (minuti) si prendono gli ordini per oggi; null = senza limite. */
  readonly sameDayCutoffMinutes?: number | null;
}

/** Primo giorno che si può scegliere (oggi + anticipo della fioreria). */
export function earliestMarketplaceDate(today: CalendarDate, minLeadDays: number): CalendarDate {
  return addDays(today, Math.min(Math.max(minLeadDays, 0), MARKETPLACE_ORDER_LIMITS.leadDaysMax));
}

/**
 * Un giorno di consegna o ritiro per un ordine online: anticipo, i 60 giorni, giorni chiusi della
 * settimana, chiusure per data e, per oggi, l'ora limite. È la sola regola: la usano il calendario
 * del modulo, l'invio, la vetrina e la ricerca.
 */
export function marketplaceDateProblem(
  date: CalendarDate,
  rules: MarketplaceDayRules,
): MarketplaceDateProblem | null {
  if (compareDates(date, earliestMarketplaceDate(rules.today, rules.minLeadDays)) < 0) {
    return 'too_soon';
  }
  if (compareDates(date, addDays(rules.today, MARKETPLACE_ORDER_LIMITS.scheduleDaysMax)) > 0) {
    return 'too_far';
  }
  // A differenza del banco (solo un avviso), online la chiusura blocca: nessuno è lì a decidere.
  if (rules.closedWeekdays.includes(dayOfWeek(date))) return 'closed_day';
  if (rules.closures && closureOn(rules.closures, date)) return 'closed_date';
  if (
    sameDate(date, rules.today) &&
    rules.sameDayCutoffMinutes !== undefined &&
    rules.sameDayCutoffMinutes !== null &&
    rules.nowMinutes !== undefined &&
    rules.nowMinutes >= rules.sameDayCutoffMinutes
  ) {
    return 'past_cutoff';
  }
  return null;
}

/**
 * Motivo scritto sugli ordini annullati perché nessuno li ha accettati (lo leggono la fioreria e chi
 * compra). Nella lingua del mercato, come i dati scritti dalle fiorerie (V1: Messico).
 */
export const MARKETPLACE_EXPIRED_REASON =
  'La florería no respondió a tiempo: el pedido se canceló automáticamente.';

/**
 * Motivo scritto sugli ordini annullati perché chi compra non ha confermato in tempo i cambi chiesti
 * dalla fioreria (M3-2). Lo leggono tutte e due le parti, come gli altri motivi.
 */
export const MARKETPLACE_UNCONFIRMED_REASON =
  'El cliente no confirmó a tiempo los cambios que propuso la florería: el pedido se canceló automáticamente.';

/** Motivo scritto sugli ordini online che chi compra annulla prima dell'accettazione. */
export const MARKETPLACE_WITHDRAWN_REASON =
  'El cliente canceló el pedido antes de que la florería lo aceptara.';

/**
 * Un ordine online da accettare, per la scadenza: quando è arrivato e, se il fiorista ha chiesto di
 * confermare dei cambi (M3-2), l'ultima richiesta e l'ultima risposta di chi compra.
 */
export interface PendingOrderClock {
  readonly createdAt: Date;
  readonly scheduledDate: CalendarDate | null;
  /** L'ultima volta che il fiorista ha chiesto la conferma (resta anche se poi la ritira). */
  readonly changeAskedAt?: Date | null;
  /** L'ultima risposta di chi compra («Confirmar» o «No, gracias»). */
  readonly changeAnsweredAt?: Date | null;
}

/**
 * Da quando contano i giorni per accettare: dall'invio, oppure dall'ultima richiesta di conferma o
 * dall'ultima risposta di chi compra, la più recente (M3-2). Così chi compra ha i suoi giorni per
 * rispondere, e il fiorista i suoi dopo un «No, gracias».
 */
export function pendingOrderClockStart(order: Omit<PendingOrderClock, 'scheduledDate'>): Date {
  let start = order.createdAt.getTime();
  for (const at of [order.changeAskedAt, order.changeAnsweredAt]) {
    if (at && at.getTime() > start) start = at.getTime();
  }
  return new Date(start);
}

/**
 * Fino a quando un ordine online si può accettare: i giorni per accettare della fioreria (da 1 a 3,
 * M4-1) dopo l'inizio del conto (`pendingOrderClockStart`), ma non oltre la fine del suo giorno di
 * consegna nel fuso della fioreria. È la sola regola della scadenza: la usano l'annullamento
 * automatico, il promemoria e la scadenza mostrata, e le funzioni SQL
 * `app_pending_orders_to_expire` e `app_pending_orders_to_remind` la ripetono (provato da tutti e
 * due i lati).
 */
export function pendingOrderDeadline(
  order: PendingOrderClock,
  timeZone: string,
  acceptDays: number = MARKETPLACE_ORDER_LIMITS.acceptDays,
): Date {
  const clock = pendingOrderClockStart(order).getTime() + acceptDays * DAY_MS;
  if (!order.scheduledDate) return new Date(clock);
  const dayEnd = zonedDateTime(addDays(order.scheduledDate, 1), 0, timeZone).getTime();
  return new Date(Math.min(clock, dayEnd));
}

/**
 * Un ordine online ancora da accettare si annulla da solo alla sua scadenza (ricontrollo del
 * servizio sulla scelta della manutenzione).
 */
export function isPendingOrderExpired(
  order: PendingOrderClock,
  now: Date,
  timeZone: string,
  acceptDays: number = MARKETPLACE_ORDER_LIMITS.acceptDays,
): boolean {
  return now.getTime() >= pendingOrderDeadline(order, timeZone, acceptDays).getTime();
}

/**
 * Il promemoria della scadenza: arriva prima del prossimo giro giornaliero. Va alla fioreria, o a
 * chi compra se l'ordine aspetta la sua conferma (M3-2).
 */
export function pendingOrderNeedsReminder(deadline: Date, now: Date): boolean {
  const left = deadline.getTime() - now.getTime();
  return left > 0 && left <= MARKETPLACE_ORDER_LIMITS.reminderHours * 60 * 60 * 1000;
}

/**
 * Un promemoria per scadenza, non per ordine (M3-2): una richiesta di conferma o una risposta fanno
 * ripartire il conto, e allora può partire un promemoria nuovo. `lastSentAt` è l'ultimo mandato.
 */
export function pendingReminderAlreadySent(lastSentAt: Date | null, clockStart: Date): boolean {
  return lastSentAt !== null && lastSentAt.getTime() >= clockStart.getTime();
}

/**
 * La scadenza come si mostra (pagine ed email): l'ultimo minuto utile. Una scadenza a mezzanotte
 * si legge «viernes, 11:59 p.m.», non «sábado, 12:00 a.m.» (sembrerebbe un giorno in più).
 */
export function pendingOrderDeadlineShown(deadline: Date): Date {
  return new Date(deadline.getTime() - 60 * 1000);
}

// -----------------------------------------------------------------------------
// Rifiuto con un motivo pronto (M3-1)
// -----------------------------------------------------------------------------

/** I motivi pronti di «Rifiuta»; «Altro motivo» chiede il testo. */
export const ONLINE_REJECT_REASONS = [
  'NO_AVAILABILITY',
  'OUT_OF_AREA',
  'OUT_OF_STOCK',
  'OTHER',
] as const;
export type OnlineRejectReason = (typeof ONLINE_REJECT_REASONS)[number];

/**
 * Il testo che legge chi compra, nella lingua del mercato come i motivi scritti dalle fiorerie
 * (V1: Messico). Per «Altro motivo» c'è solo il testo della fioreria.
 */
export const ONLINE_REJECT_REASON_TEXTS: Readonly<
  Record<Exclude<OnlineRejectReason, 'OTHER'>, string>
> = {
  NO_AVAILABILITY: 'No tenemos disponibilidad para ese día.',
  OUT_OF_AREA: 'No llegamos a esa dirección.',
  OUT_OF_STOCK: 'Se nos terminó un producto de tu pedido.',
};

/**
 * Il modulo di «Rifiuta»: il motivo pronto e un dettaglio (obbligatorio con «Altro motivo»). Il
 * testo che si salva non supera i 300 caratteri di sempre.
 */
export const onlineOrderRejectSchema = z
  .object({
    reasonCode: z.preprocess(toTrimmedString, z.enum(ONLINE_REJECT_REASONS, { error: 'required' })),
    detail: optionalText(ORDER_LIMITS.cancelReason),
  })
  .superRefine((value, ctx) => {
    if (value.reasonCode === 'OTHER' && !value.detail) {
      ctx.addIssue({ code: 'custom', path: ['detail'], message: 'required' });
      return;
    }
    if (onlineRejectReasonText(value.reasonCode, value.detail).length > ORDER_LIMITS.cancelReason) {
      ctx.addIssue({ code: 'custom', path: ['detail'], message: 'too_long' });
    }
  });
export type OnlineOrderRejectInput = z.infer<typeof onlineOrderRejectSchema>;

/** Il motivo scritto sull'ordine: la frase pronta e, se c'è, il dettaglio della fioreria. */
export function onlineRejectReasonText(code: OnlineRejectReason, detail: string | null): string {
  const base = code === 'OTHER' ? '' : ONLINE_REJECT_REASON_TEXTS[code];
  return [base, detail?.trim() ?? ''].filter((part) => part !== '').join(' ');
}
