/**
 * «Cambia l'abbonamento» (marketplace M7-2, ADR-095): regole pure del cambio che la fioreria propone
 * a un abbonamento «Fiori ogni settimana».
 *
 *  - **Le condizioni di ogni consegna** (`SubscriptionTerms`): le voci con quantità e prezzo, lo
 *    sconto, il costo di consegna e i totali, la fascia, consegna o ritiro con l'indirizzo. Prima e
 *    dopo si salvano nel cambio (JSON) e chi compra li legge così come sono stati mandati.
 *  - **Il modulo** cambia quantità e prezzo delle voci, le toglie, ne aggiunge di libere; sconto,
 *    costo di consegna, fascia (dello stesso giorno), consegna o ritiro e indirizzo. Il giorno della
 *    settimana non si cambia: si termina l'abbonamento e se ne crea uno nuovo (PROPOSTO).
 *  - **Chi decide:** con chi ha il conto il cambio vale solo con il suo sì (prezzi cambiati solo se
 *    accettati: DA VALIDARE con PROFECO); con il cliente del banco vale subito, con «Sì, ho avvisato
 *    il cliente». Vale dalla prima consegna che non ha ancora il suo ordine.
 */
import { z } from 'zod';
import { compareDates, type CalendarDate } from './calendar';
import { windowsOnWeekday, type DeliveryWindowRule } from './delivery';
import { multiplyMinor, sumMinor, type CurrencyCode } from './money';
import { FULFILLMENT_MODES, optionalUuidField, priceOrder, type FulfillmentMode } from './order';
import { QUOTE_LIMITS } from './quote';
import { optionalWindowRangeField } from './storefront-services';
import {
  checkboxField,
  moneyField,
  optionalMoneyField,
  optionalText,
  requiredInteger,
  requiredText,
  toTrimmedString,
  type FieldErrors,
} from './validation';

/**
 * Lo stato di un cambio: in attesa della risposta di chi compra; applicato (accettato, o del banco);
 * rifiutato da chi compra; ritirato dalla fioreria (o da solo: l'abbonamento è finito, è cambiato).
 */
export const SUBSCRIPTION_CHANGE_STATUSES = [
  'PENDING',
  'APPLIED',
  'DECLINED',
  'WITHDRAWN',
] as const;
export type SubscriptionChangeStatus = (typeof SUBSCRIPTION_CHANGE_STATUSES)[number];

/** Le voci di una consegna: dal catalogo, libere o un disegno del Diseñador (come nei preventivi). */
export const SUBSCRIPTION_LINE_KINDS = ['CATALOG_ITEM', 'CUSTOM', 'BUILDER'] as const;
export type SubscriptionLineKind = (typeof SUBSCRIPTION_LINE_KINDS)[number];

export const SUBSCRIPTION_CHANGE_LIMITS = {
  /** Voci nuove in un cambio (libere: descrizione, quantità, prezzo). */
  newLines: 10,
  /** Voci di una consegna dopo il cambio, come in un preventivo. */
  lines: QUOTE_LIMITS.lines,
  /** Il messaggio della fioreria a chi compra. */
  message: 500,
  /** Il motivo facoltativo del «No, gracias». */
  declineReason: 300,
  /** L'indirizzo in una riga, salvato nel cambio (prima e dopo). */
  addressLabel: 400,
} as const;

// -----------------------------------------------------------------------------
// Le condizioni di ogni consegna
// -----------------------------------------------------------------------------

export interface SubscriptionTermsLine {
  /** La voce dell'abbonamento (`CustomerSubscriptionLine.id`); null = nuova. */
  readonly ref: string | null;
  readonly kind: SubscriptionLineKind;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly lineTotalMinor: number;
}

export interface SubscriptionTerms {
  readonly lines: readonly SubscriptionTermsLine[];
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly deliveryFeeMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
  /** I minuti della fascia; null = a qualsiasi ora. */
  readonly window: { readonly start: number; readonly end: number } | null;
  readonly mode: FulfillmentMode;
  /** L'indirizzo della rubrica del cliente (solo a domicilio), con l'etichetta già scritta. */
  readonly address: { readonly id: string; readonly label: string } | null;
}

const nonNegative = z.number().int().min(0);

/** Lo schema del JSON salvato nel cambio (prima e dopo): si rilegge sempre con questo. */
export const subscriptionTermsSchema = z.object({
  lines: z
    .array(
      z.object({
        ref: z.uuid().nullable(),
        kind: z.enum(SUBSCRIPTION_LINE_KINDS),
        description: z.string().min(1).max(QUOTE_LIMITS.description),
        quantity: z.number().int().min(1).max(QUOTE_LIMITS.quantityMax),
        unitPriceMinor: nonNegative,
        lineTotalMinor: nonNegative,
      }),
    )
    .min(1)
    .max(SUBSCRIPTION_CHANGE_LIMITS.lines),
  subtotalMinor: nonNegative,
  discountMinor: nonNegative,
  deliveryFeeMinor: nonNegative,
  taxMinor: nonNegative,
  totalMinor: nonNegative,
  window: z
    .object({ start: z.number().int().min(0).max(1439), end: z.number().int().min(1).max(1440) })
    .nullable(),
  mode: z.enum(FULFILLMENT_MODES),
  address: z
    .object({ id: z.uuid(), label: z.string().min(1).max(SUBSCRIPTION_CHANGE_LIMITS.addressLabel) })
    .nullable(),
});

/** Il JSON del database come condizioni, o null se è rovinato (allora il cambio non vale). */
export function parseSubscriptionTerms(value: unknown): SubscriptionTerms | null {
  const parsed = subscriptionTermsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function sameWindow(a: SubscriptionTerms['window'], b: SubscriptionTerms['window']): boolean {
  return a === null || b === null ? a === b : a.start === b.start && a.end === b.end;
}

/** Due condizioni uguali: niente da cambiare. */
export function subscriptionTermsEqual(a: SubscriptionTerms, b: SubscriptionTerms): boolean {
  return (
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => {
      const other = b.lines[index];
      return (
        other !== undefined &&
        line.ref === other.ref &&
        line.kind === other.kind &&
        line.description === other.description &&
        line.quantity === other.quantity &&
        line.unitPriceMinor === other.unitPriceMinor
      );
    }) &&
    a.discountMinor === b.discountMinor &&
    a.deliveryFeeMinor === b.deliveryFeeMinor &&
    a.totalMinor === b.totalMinor &&
    sameWindow(a.window, b.window) &&
    a.mode === b.mode &&
    (a.address?.id ?? null) === (b.address?.id ?? null)
  );
}

export interface SubscriptionTermsDiffLine {
  readonly description: string;
  /** null = voce nuova. */
  readonly before: {
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly lineTotalMinor: number;
  } | null;
  /** null = voce tolta. */
  readonly after: {
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly lineTotalMinor: number;
  } | null;
  readonly changed: boolean;
}

export interface SubscriptionTermsDiff {
  readonly lines: readonly SubscriptionTermsDiffLine[];
  readonly discountChanged: boolean;
  readonly feeChanged: boolean;
  readonly totalChanged: boolean;
  readonly windowChanged: boolean;
  readonly modeChanged: boolean;
  readonly addressChanged: boolean;
}

/**
 * Prima e dopo, voce per voce (le voci di prima nel loro ordine, poi le nuove), con quello che
 * cambia: lo legge chi compra («Antes» / «Ahora») e la fioreria.
 */
export function subscriptionTermsDiff(
  before: SubscriptionTerms,
  after: SubscriptionTerms,
): SubscriptionTermsDiff {
  const money = (line: SubscriptionTermsLine) => ({
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor,
    lineTotalMinor: line.lineTotalMinor,
  });
  const lines: SubscriptionTermsDiffLine[] = before.lines.map((line) => {
    const kept = line.ref === null ? undefined : after.lines.find((next) => next.ref === line.ref);
    return {
      description: line.description,
      before: money(line),
      after: kept ? money(kept) : null,
      changed:
        !kept || kept.quantity !== line.quantity || kept.unitPriceMinor !== line.unitPriceMinor,
    };
  });
  for (const line of after.lines) {
    if (line.ref !== null && before.lines.some((previous) => previous.ref === line.ref)) continue;
    lines.push({ description: line.description, before: null, after: money(line), changed: true });
  }
  return {
    lines,
    discountChanged: before.discountMinor !== after.discountMinor,
    feeChanged: before.deliveryFeeMinor !== after.deliveryFeeMinor,
    totalChanged: before.totalMinor !== after.totalMinor,
    windowChanged: !sameWindow(before.window, after.window),
    modeChanged: before.mode !== after.mode,
    addressChanged: (before.address?.id ?? null) !== (after.address?.id ?? null),
  };
}

// -----------------------------------------------------------------------------
// Il modulo «Cambia l'abbonamento»
// -----------------------------------------------------------------------------

export interface SubscriptionChangeInput {
  /** Le voci di adesso: la quantità e il prezzo nuovi, o tolta. */
  readonly lines: readonly {
    readonly ref: string;
    readonly quantity: number;
    readonly unitPriceMinor: number;
    readonly remove: boolean;
  }[];
  /** Le voci nuove (libere). */
  readonly newLines: readonly {
    readonly description: string;
    readonly quantity: number;
    readonly unitPriceMinor: number;
  }[];
  readonly discountMinor: number;
  readonly deliveryFeeMinor: number;
  readonly window: { readonly start: number; readonly end: number } | null;
  readonly mode: FulfillmentMode;
  readonly customerAddressId: string | null;
  readonly message: string | null;
  /** Il cliente del banco: «Sì, ho avvisato il cliente». */
  readonly customerNotified: boolean;
}

function nested(values: Readonly<Record<string, unknown>>, prefix: string): Map<string, unknown> {
  const entries = new Map<string, unknown>();
  for (const [key, raw] of Object.entries(values)) {
    if (key.startsWith(`${prefix}.`)) entries.set(key.slice(prefix.length + 1), raw);
  }
  const object = values[prefix];
  if (object && typeof object === 'object' && !Array.isArray(object)) {
    for (const [key, raw] of Object.entries(object as Record<string, unknown>)) {
      entries.set(key, raw);
    }
  }
  return entries;
}

function blank(value: unknown): boolean {
  const text = toTrimmedString(value);
  return text === '' || text === undefined || text === null;
}

/**
 * Il modulo: per ogni voce di adesso `qty.<id>`, `price.<id>` e `remove.<id>`; le voci nuove
 * `newDescription.<n>`, `newQuantity.<n>`, `newPrice.<n>` (da 0; le righe tutte vuote si saltano);
 * `discount`, `deliveryFee`, `window` ("HH:MM-HH:MM" o vuoto), `mode`, `customerAddressId`,
 * `message`, `customerNotified`. Accetta i campi piatti e gli oggetti annidati di `formDataToObject`.
 * Gli errori hanno le chiavi dei campi (`qty.<id>`, `newPrice.2`…).
 */
export function parseSubscriptionChangeForm(
  values: Readonly<Record<string, unknown>>,
  context: { readonly lineRefs: readonly string[]; readonly currency: CurrencyCode },
):
  | { readonly ok: true; readonly value: SubscriptionChangeInput }
  | { readonly ok: false; readonly fieldErrors: FieldErrors } {
  const errors: FieldErrors = {};
  const quantity = requiredInteger({ min: 1, max: QUOTE_LIMITS.quantityMax });
  const price = moneyField(context.currency);
  const check = <T>(schema: z.ZodType<T>, value: unknown, key: string): T | undefined => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    errors[key] ??= parsed.error.issues[0]?.message ?? 'invalid';
    return undefined;
  };

  const quantities = nested(values, 'qty');
  const prices = nested(values, 'price');
  const removals = nested(values, 'remove');
  const lines: SubscriptionChangeInput['lines'][number][] = [];
  for (const ref of context.lineRefs) {
    const remove = checkboxField().parse(removals.get(ref));
    if (remove) {
      lines.push({ ref, quantity: 1, unitPriceMinor: 0, remove: true });
      continue;
    }
    const lineQuantity = check(quantity, quantities.get(ref), `qty.${ref}`);
    const linePrice = check(price, prices.get(ref), `price.${ref}`);
    if (lineQuantity !== undefined && linePrice !== undefined) {
      lines.push({ ref, quantity: lineQuantity, unitPriceMinor: linePrice, remove: false });
    }
  }

  const descriptions = nested(values, 'newDescription');
  const newQuantities = nested(values, 'newQuantity');
  const newPrices = nested(values, 'newPrice');
  const newLines: SubscriptionChangeInput['newLines'][number][] = [];
  for (let index = 0; index < SUBSCRIPTION_CHANGE_LIMITS.newLines; index += 1) {
    const key = String(index);
    const raw = [descriptions.get(key), newQuantities.get(key), newPrices.get(key)];
    if (raw.every(blank)) continue;
    const description = check(
      requiredText(QUOTE_LIMITS.description),
      raw[0],
      `newDescription.${key}`,
    );
    const lineQuantity = check(quantity, raw[1], `newQuantity.${key}`);
    const linePrice = check(price, raw[2], `newPrice.${key}`);
    if (description !== undefined && lineQuantity !== undefined && linePrice !== undefined) {
      newLines.push({ description, quantity: lineQuantity, unitPriceMinor: linePrice });
    }
  }

  const discount = check(optionalMoneyField(context.currency), values.discount, 'discount');
  const fee = check(optionalMoneyField(context.currency), values.deliveryFee, 'deliveryFee');
  const window = check(optionalWindowRangeField, values.window, 'window');
  const mode = check(
    z.preprocess(toTrimmedString, z.enum(FULFILLMENT_MODES, { error: 'required' })),
    values.mode,
    'mode',
  );
  const customerAddressId = check(optionalUuidField, values.customerAddressId, 'customerAddressId');
  const message = check(
    optionalText(SUBSCRIPTION_CHANGE_LIMITS.message),
    values.message,
    'message',
  );
  const customerNotified = checkboxField().parse(values.customerNotified);
  if (Object.keys(errors).length > 0 || mode === undefined) {
    return { ok: false, fieldErrors: errors };
  }
  return {
    ok: true,
    value: {
      lines,
      newLines,
      discountMinor: discount ?? 0,
      deliveryFeeMinor: mode === 'PICKUP' ? 0 : (fee ?? 0),
      window: window ?? null,
      mode,
      customerAddressId: mode === 'DELIVERY' ? (customerAddressId ?? null) : null,
      message: message ?? null,
      customerNotified,
    },
  };
}

/** Perché il cambio non si può mandare: un campo (con il codice) o tutto il modulo (`field` null). */
export type SubscriptionChangeProblem =
  | { readonly field: 'discount'; readonly code: 'discount_exceeds_subtotal' }
  | { readonly field: 'window'; readonly code: 'weekly_window_not_that_day' }
  | { readonly field: 'customerAddressId'; readonly code: 'required' }
  | {
      readonly field: null;
      readonly code:
        | 'subscription_change_nothing'
        | 'subscription_change_no_lines'
        | 'subscription_change_too_many_lines'
        | 'subscription_change_amount_too_large';
    };

/**
 * Le condizioni dopo il cambio, dal modulo e da quelle di adesso: le voci di prima nel loro ordine
 * (con quantità e prezzo nuovi, senza le tolte), poi le nuove; i totali come un ordine
 * (`priceOrder`); la fascia nuova solo se la fioreria la offre quel giorno (quella di adesso resta
 * anche se non c'è più); a domicilio l'indirizzo scelto (già controllato dal servizio). Niente
 * cambiato: un problema.
 */
export function subscriptionChangeAfter(
  before: SubscriptionTerms,
  input: SubscriptionChangeInput,
  context: {
    readonly weekday: number;
    readonly windows: readonly DeliveryWindowRule[];
    /** L'indirizzo scelto, dalla rubrica del cliente (null al ritiro o se manca). */
    readonly address: SubscriptionTerms['address'];
  },
):
  | { readonly ok: true; readonly terms: SubscriptionTerms }
  | { readonly ok: false; readonly problem: SubscriptionChangeProblem } {
  const lines: SubscriptionTermsLine[] = [];
  for (const line of before.lines) {
    const next = input.lines.find((candidate) => candidate.ref === line.ref);
    if (next?.remove) continue;
    const quantity = next?.quantity ?? line.quantity;
    const unitPriceMinor = next?.unitPriceMinor ?? line.unitPriceMinor;
    lines.push({
      ...line,
      quantity,
      unitPriceMinor,
      lineTotalMinor: multiplyMinor(unitPriceMinor, quantity),
    });
  }
  for (const line of input.newLines) {
    lines.push({
      ref: null,
      kind: 'CUSTOM',
      description: line.description,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: multiplyMinor(line.unitPriceMinor, line.quantity),
    });
  }
  if (lines.length === 0) {
    return { ok: false, problem: { field: null, code: 'subscription_change_no_lines' } };
  }
  if (lines.length > SUBSCRIPTION_CHANGE_LIMITS.lines) {
    return { ok: false, problem: { field: null, code: 'subscription_change_too_many_lines' } };
  }
  const totals = priceOrder({
    subtotalMinor: sumMinor(lines.map((line) => line.lineTotalMinor)),
    discountMinor: input.discountMinor,
    deliveryFeeMinor: input.mode === 'PICKUP' ? 0 : input.deliveryFeeMinor,
  });
  if (!totals.ok) {
    return {
      ok: false,
      problem:
        totals.error === 'discount_exceeds_subtotal'
          ? { field: 'discount', code: 'discount_exceeds_subtotal' }
          : { field: null, code: 'subscription_change_amount_too_large' },
    };
  }
  const window = input.window;
  if (
    window &&
    !sameWindow(window, before.window) &&
    !windowsOnWeekday(context.windows, context.weekday).some(
      (candidate) => candidate.startMinutes === window.start && candidate.endMinutes === window.end,
    )
  ) {
    return { ok: false, problem: { field: 'window', code: 'weekly_window_not_that_day' } };
  }
  if (input.mode === 'DELIVERY' && !context.address) {
    return { ok: false, problem: { field: 'customerAddressId', code: 'required' } };
  }
  const terms: SubscriptionTerms = {
    lines,
    subtotalMinor: totals.subtotalMinor,
    discountMinor: totals.discountMinor,
    deliveryFeeMinor: totals.deliveryFeeMinor,
    taxMinor: totals.taxMinor,
    totalMinor: totals.totalMinor,
    window,
    mode: input.mode,
    address: input.mode === 'DELIVERY' ? context.address : null,
  };
  if (subscriptionTermsEqual(before, terms)) {
    return { ok: false, problem: { field: null, code: 'subscription_change_nothing' } };
  }
  return { ok: true, terms };
}

// -----------------------------------------------------------------------------
// La risposta di chi compra
// -----------------------------------------------------------------------------

/** «Aceptar cambio»: il cambio visto (se ne è arrivato un altro, quello vecchio non vale più). */
export const subscriptionChangeAcceptSchema = z.object({
  changeId: z.preprocess(toTrimmedString, z.uuid({ error: 'required' })),
});

/** «No, gracias», con un motivo facoltativo (lo legge solo la fioreria). */
export const subscriptionChangeDeclineSchema = z.object({
  changeId: z.preprocess(toTrimmedString, z.uuid({ error: 'required' })),
  reason: optionalText(SUBSCRIPTION_CHANGE_LIMITS.declineReason),
});

/**
 * Da quale consegna vale un cambio applicato oggi: la prima delle prossime che non ha ancora il suo
 * ordine (gli ordini già nati restano come erano), o null se non ce n'è (piano finito).
 */
export function subscriptionChangeEffectiveDate(
  upcoming: readonly { readonly date: CalendarDate; readonly ordered: boolean }[],
): CalendarDate | null {
  const first = upcoming
    .filter((delivery) => !delivery.ordered)
    .sort((a, b) => compareDates(a.date, b.date))[0];
  return first?.date ?? null;
}
