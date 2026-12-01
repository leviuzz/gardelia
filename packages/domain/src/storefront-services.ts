/**
 * Marketplace M5 «Servizi in vetrina e richieste» (ADR-089): i servizi che la fioreria mette nella
 * sua vetrina (i predefiniti «Eventos y bodas», «Decoración de espacios», «Flores cada semana»,
 * «Floral Care» e quelli che scrive lei) e le richieste di chi compra, una per servizio, con un
 * modulo adatto al tipo. Regole pure: i servizi le applicano sotto il lock e le ripetono il database
 * (CHECK) dove serve.
 */
import { z } from 'zod';
import { addDays, addMonths, compareDates, type CalendarDate } from './calendar';
import { customerAddressSchema, optionalPhoneField } from './customer';
import type { MarketCountry } from './markets';
import type { CurrencyCode } from './money';
import { CARE_FREQUENCIES, refineCareSchedule } from './floral-care';
import {
  CARE_BOOKING_LIMITS,
  careBookingPlantCount,
  careBookingShape,
} from './floral-care-booking';
import { orderDateField, optionalUuidField, parseTimeInput, paymentDateField } from './order';
import {
  checkboxField,
  optionalMoneyField,
  optionalText,
  requiredInteger,
  requiredText,
  toTrimmedString,
} from './validation';

// -----------------------------------------------------------------------------
// I servizi della vetrina
// -----------------------------------------------------------------------------

/**
 * I tipi di servizio: quattro predefiniti (uno per fioreria, il nome lo traduciamo noi) e quelli
 * della fioreria (`CUSTOM`, con il nome che scrive lei).
 */
export const STOREFRONT_SERVICE_KINDS = ['EVENT', 'VENUE', 'WEEKLY', 'CARE', 'CUSTOM'] as const;
export type StorefrontServiceKind = (typeof STOREFRONT_SERVICE_KINDS)[number];

/** I predefiniti, nell'ordine in cui la vetrina li propone. */
export const STOREFRONT_SERVICE_PRESETS = [
  'EVENT',
  'VENUE',
  'WEEKLY',
  'CARE',
] as const satisfies readonly StorefrontServiceKind[];
export type StorefrontServicePreset = (typeof STOREFRONT_SERVICE_PRESETS)[number];

export function isPresetServiceKind(kind: StorefrontServiceKind): kind is StorefrontServicePreset {
  return (STOREFRONT_SERVICE_PRESETS as readonly string[]).includes(kind);
}

/**
 * I nomi dei predefiniti nella lingua del mercato (Messico): li usano le email e l'esportazione;
 * la vetrina e l'app li prendono dai testi nelle tre lingue.
 */
export const STOREFRONT_SERVICE_PRESET_NAMES_ES: Readonly<Record<StorefrontServicePreset, string>> =
  {
    EVENT: 'Eventos y bodas',
    VENUE: 'Decoración de espacios',
    WEEKLY: 'Flores cada semana',
    CARE: 'Floral Care',
  };

export const STOREFRONT_SERVICE_LIMITS = {
  name: 80,
  description: 600,
  includes: 600,
  /** Foto per servizio, come una galleria piccola. */
  photos: 6,
  /** Servizi scritti dalla fioreria (oltre ai quattro predefiniti). */
  customPerShop: 20,
} as const;

/** Il nome che vede chi compra: quello dei predefiniti (dato dalla lingua) o quello scritto. */
export function storefrontServiceDisplayName(service: {
  readonly kind: StorefrontServiceKind;
  readonly name: string | null;
}): string {
  if (isPresetServiceKind(service.kind)) return STOREFRONT_SERVICE_PRESET_NAMES_ES[service.kind];
  return service.name ?? '';
}

/**
 * I testi di un servizio (Impostazioni → Negozio online → «Servizi in vetrina»). Il nome solo per un
 * servizio della fioreria; data e indirizzo «chiesti» solo per quelli (i predefiniti hanno il loro
 * modulo). I testi li leggono i clienti: nella lingua del mercato, senza traduzioni.
 */
export function storefrontServiceSchema(currency: CurrencyCode, kind: StorefrontServiceKind) {
  return z.object({
    name:
      kind === 'CUSTOM'
        ? requiredText(STOREFRONT_SERVICE_LIMITS.name)
        : z
            .unknown()
            .optional()
            .transform(() => null),
    description: optionalText(STOREFRONT_SERVICE_LIMITS.description),
    includes: optionalText(STOREFRONT_SERVICE_LIMITS.includes),
    priceFrom: optionalMoneyField(currency),
    askDate:
      kind === 'CUSTOM'
        ? checkboxField()
        : z
            .unknown()
            .optional()
            .transform(() => false),
    askAddress:
      kind === 'CUSTOM'
        ? checkboxField()
        : z
            .unknown()
            .optional()
            .transform(() => false),
  });
}
export type StorefrontServiceInput = z.infer<ReturnType<typeof storefrontServiceSchema>>;

export interface StorefrontServiceReadiness {
  /** Per Floral Care: nel piano, tariffe salvate e almeno una fascia di visita. */
  readonly careReady: boolean;
  /**
   * Per «Fiori ogni settimana»: Floral Care nel livello (ADR-102), che comprende gli abbonamenti dei
   * clienti; senza, il preventivo settimanale e l'abbonamento non si possono fare.
   */
  readonly weeklyIncluded: boolean;
}

/** Perché un servizio non si può pubblicare; null = si può. */
export function storefrontServicePublishProblem(
  input: { readonly kind: StorefrontServiceKind } & StorefrontServiceReadiness,
): 'service_care_not_ready' | 'service_weekly_not_included' | null {
  if (input.kind === 'CARE' && !input.careReady) return 'service_care_not_ready';
  if (input.kind === 'WEEKLY' && !input.weeklyIncluded) return 'service_weekly_not_included';
  return null;
}

/** Un servizio pubblicato si mostra in vetrina solo se si può ancora chiedere (ADR-102). */
export function storefrontServiceAvailable(
  kind: StorefrontServiceKind,
  readiness: StorefrontServiceReadiness,
): boolean {
  return storefrontServicePublishProblem({ kind, ...readiness }) === null;
}

// -----------------------------------------------------------------------------
// Le richieste di chi compra
// -----------------------------------------------------------------------------

export const SERVICE_REQUEST_STATUSES = [
  /** Appena arrivata: la fioreria non ha ancora risposto. */
  'NEW',
  /** La fioreria ha mandato un preventivo (M5-2). */
  'QUOTED',
  /** Chi compra ha accettato il preventivo (M5-2). */
  'ACCEPTED',
  /** La fioreria non può (con un motivo). */
  'DECLINED',
  /** Chi compra l'ha annullata. */
  'CANCELLED',
  /** Chiusa dalla fioreria dopo il lavoro (M5-2). */
  'CLOSED',
] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];

export const SERVICE_REQUEST_LIMITS = {
  message: 1000,
  place: 200,
  photos: 3,
  /** Richieste aperte (`SERVICE_REQUEST_OPEN_STATUSES`) per persona e fioreria. */
  openPerBuyer: 5,
  guestsMax: 5000,
  /**
   * Le piante del riassunto di Floral Care: la somma delle tre misure della prenotazione, fino a 500
   * ciascuna (M6-1; revisione di M6: con 500 il JSON di una prenotazione grande non si leggeva).
   */
  plantsMax: 3 * CARE_BOOKING_LIMITS.plantsPerSize,
  /** Da domani fino a 12 mesi. */
  monthsAhead: 12,
  declineDetail: 300,
  /** Le foto di ispirazione si cancellano 30 giorni dopo la chiusura (rifiutata, annullata, chiusa). */
  photoRetentionDays: 30,
} as const;

/**
 * Aperte: la fioreria deve rispondere (nuove), chi compra deve decidere (con preventivo) o la
 * fioreria deve fare l'ordine dal preventivo accettato (M5-2). Contano nel limite di
 * `openPerBuyer`; le chiuse (rifiutate, annullate, chiuse) no.
 */
export const SERVICE_REQUEST_OPEN_STATUSES = [
  'NEW',
  'QUOTED',
  'ACCEPTED',
] as const satisfies readonly ServiceRequestStatus[];

/** Le richieste che aspettano la fioreria: nuove e accettate (il numero nel menu, M5-2). */
export const SERVICE_REQUEST_TODO_STATUSES = [
  'NEW',
  'ACCEPTED',
] as const satisfies readonly ServiceRequestStatus[];

export function isServiceRequestOpen(status: ServiceRequestStatus): boolean {
  return (SERVICE_REQUEST_OPEN_STATUSES as readonly string[]).includes(status);
}

/** «Cancelar solicitud» di chi compra: finché non ha accettato un preventivo. */
export function canBuyerCancelServiceRequest(status: ServiceRequestStatus): boolean {
  return status === 'NEW' || status === 'QUOTED';
}

/** «Rifiuta» della fioreria: finché chi compra non ha accettato un preventivo. */
export function canShopDeclineServiceRequest(status: ServiceRequestStatus): boolean {
  return status === 'NEW' || status === 'QUOTED';
}

/** «Chiudi la richiesta» (M5-2): una richiesta aperta gestita fuori (al telefono, col contratto). */
export function canShopCloseServiceRequest(status: ServiceRequestStatus): boolean {
  return isServiceRequestOpen(status);
}

/** «SOL-0003»: il numero della richiesta, progressivo per fioreria. */
export function formatServiceRequestNumber(number: number): string {
  return `SOL-${String(number).padStart(4, '0')}`;
}

export const EVENT_TYPES = ['WEDDING', 'XV', 'BAPTISM', 'CORPORATE', 'OTHER'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const VENUE_TYPES = ['RESTAURANT', 'HOTEL', 'OFFICE', 'SHOP', 'OTHER'] as const;
export type VenueType = (typeof VENUE_TYPES)[number];
export const VENUE_RECURRENCES = ['ONCE', 'RECURRING'] as const;
export type VenueRecurrence = (typeof VENUE_RECURRENCES)[number];
export const WEEKLY_DURATIONS = ['ONE_MONTH', 'THREE_MONTHS', 'SIX_MONTHS', 'OPEN'] as const;
export type WeeklyDuration = (typeof WEEKLY_DURATIONS)[number];

/** Il giorno della settimana per «Flores cada semana»: 0 = domenica … 6 = sabato. */
const weekdayField = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value),
  z
    .int({ error: 'required' })
    .min(0, { error: 'invalid_option' })
    .max(6, { error: 'invalid_option' }),
);

/**
 * "HH:MM-HH:MM" facoltativa (vuoto = qualsiasi ora): la fascia di «Flores cada semana», nella
 * richiesta e nel piano della settimana del preventivo (M7-1).
 */
export const optionalWindowRangeField = z.preprocess(
  toTrimmedString,
  z.string().transform((value, ctx) => {
    if (value === '') return null;
    const [start, end] = value.split('-').map((part) => parseTimeInput(part));
    if (start === null || end === null || start === undefined || end === undefined) {
      ctx.addIssue({ code: 'custom', message: 'invalid_option' });
      return z.NEVER;
    }
    if (start >= end) {
      ctx.addIssue({ code: 'custom', message: 'invalid_time_window' });
      return z.NEVER;
    }
    return { start, end };
  }),
);

function enumField<const T extends readonly [string, ...string[]]>(values: T) {
  return z.preprocess(toTrimmedString, z.enum(values, { error: 'required' }));
}

const requiredPhoneField = (country: MarketCountry) =>
  optionalPhoneField(country).refine((value) => value !== null, { error: 'required' });

/** Le parti comuni a ogni richiesta. */
function commonFields(country: MarketCountry, messageRequired: boolean) {
  return {
    message: messageRequired
      ? requiredText(SERVICE_REQUEST_LIMITS.message)
      : optionalText(SERVICE_REQUEST_LIMITS.message),
    contactPhone: requiredPhoneField(country),
    /** La chiave del modulo: lo stesso invio due volte non scrive due richieste. */
    submitKey: z.preprocess(toTrimmedString, z.uuid({ error: 'required' })),
    /**
     * «Quiero recibir promociones de {florería} por correo» (M8-1), spenta di default: anche nella
     * prenotazione di Floral Care, che è una richiesta.
     */
    marketingConsent: checkboxField(),
  };
}

/** Il servizio che si chiede (solo quello che serve al modulo). */
export interface RequestedService {
  readonly kind: StorefrontServiceKind;
  readonly askDate: boolean;
  readonly askAddress: boolean;
}

/** Il modulo chiede un indirizzo (salvato nel conto o nuovo, validato a parte dal servizio). */
export function serviceRequestNeedsAddress(service: RequestedService): boolean {
  switch (service.kind) {
    case 'VENUE':
    case 'WEEKLY':
    case 'CARE':
      return true;
    case 'EVENT':
      return false;
    case 'CUSTOM':
      return service.askAddress;
  }
}

/**
 * Un indirizzo nuovo scritto nel modulo della richiesta (le regole della rubrica, più le note per
 * arrivare); uno salvato nel conto arriva come `buyerAddressId`.
 */
export function serviceRequestAddressSchema(country: MarketCountry) {
  return customerAddressSchema(country).pick({
    addressLine1: true,
    addressLine2: true,
    neighborhood: true,
    city: true,
    region: true,
    postalCode: true,
    deliveryNotes: true,
  });
}
export type ServiceRequestAddressInput = z.infer<ReturnType<typeof serviceRequestAddressSchema>>;

/**
 * Il modulo della richiesta, per tipo. Le date si controllano a parte (`serviceRequestDateProblem`:
 * dipendono da oggi nel fuso della fioreria). L'indirizzo: `buyerAddressId` (uno salvato nel conto)
 * o i campi di un indirizzo nuovo, validati dal servizio con lo schema della rubrica.
 */
export function serviceRequestSchema(
  service: RequestedService,
  country: MarketCountry,
  currency: CurrencyCode,
) {
  const budget = optionalMoneyField(currency);
  switch (service.kind) {
    case 'EVENT':
      return z.object({
        ...commonFields(country, false),
        kind: z.literal('EVENT').default('EVENT'),
        date: orderDateField,
        eventType: enumField(EVENT_TYPES),
        guests: requiredInteger({ min: 1, max: SERVICE_REQUEST_LIMITS.guestsMax }),
        place: requiredText(SERVICE_REQUEST_LIMITS.place),
        budget,
      });
    case 'VENUE':
      return z.object({
        ...commonFields(country, false),
        kind: z.literal('VENUE').default('VENUE'),
        buyerAddressId: optionalUuidField,
        date: orderDateField,
        venueType: enumField(VENUE_TYPES),
        recurrence: enumField(VENUE_RECURRENCES),
        budget,
      });
    case 'WEEKLY':
      return z.object({
        ...commonFields(country, false),
        kind: z.literal('WEEKLY').default('WEEKLY'),
        buyerAddressId: optionalUuidField,
        date: orderDateField,
        weekday: weekdayField,
        window: optionalWindowRangeField,
        duration: enumField(WEEKLY_DURATIONS),
        budget,
      });
    case 'CARE':
      return z
        .object({
          ...commonFields(country, false),
          kind: z.literal('CARE').default('CARE'),
          buyerAddressId: optionalUuidField,
          // M6-1: la prenotazione (piante per misura, frequenza, fasce, primo giorno, termini);
          // M6-2b: con «Fechas que tú eliges» le date al posto di fasce e primo giorno.
          ...careBookingShape,
        })
        .superRefine(refineCareSchedule);
    case 'CUSTOM':
      return z.object({
        ...commonFields(country, true),
        kind: z.literal('CUSTOM').default('CUSTOM'),
        buyerAddressId: optionalUuidField,
        // Data facoltativa, e solo se il servizio la chiede.
        date: service.askDate
          ? paymentDateField()
          : z
              .unknown()
              .optional()
              .transform(() => null),
        budget,
      });
  }
}
export type ServiceRequestInput = z.infer<ReturnType<typeof serviceRequestSchema>>;

/** Da domani a 12 mesi: la fioreria deve avere il tempo di rispondere. */
export function serviceRequestDateProblem(
  date: CalendarDate | null,
  today: CalendarDate,
): 'service_date_too_soon' | 'service_date_too_far' | null {
  if (!date) return null;
  if (compareDates(date, addDays(today, 1)) < 0) return 'service_date_too_soon';
  if (compareDates(date, addMonths(today, SERVICE_REQUEST_LIMITS.monthsAhead)) > 0) {
    return 'service_date_too_far';
  }
  return null;
}

/**
 * Le risposte che vanno nel JSON della richiesta (quello che non ha una colonna sua): tipo di evento,
 * invitati e luogo, tipo di locale e ricorrenza, giorno, fascia e durata, piante e frequenza.
 */
export const serviceRequestAnswersSchema = z
  .object({
    eventType: z.enum(EVENT_TYPES).optional(),
    guests: z.int().min(1).max(SERVICE_REQUEST_LIMITS.guestsMax).optional(),
    place: z.string().max(SERVICE_REQUEST_LIMITS.place).optional(),
    venueType: z.enum(VENUE_TYPES).optional(),
    recurrence: z.enum(VENUE_RECURRENCES).optional(),
    weekday: z.int().min(0).max(6).optional(),
    windowStartMinutes: z.int().min(0).max(1440).optional(),
    windowEndMinutes: z.int().min(0).max(1440).optional(),
    duration: z.enum(WEEKLY_DURATIONS).optional(),
    plants: z.int().min(1).max(SERVICE_REQUEST_LIMITS.plantsMax).optional(),
    frequency: z.enum(CARE_FREQUENCIES).optional(),
  })
  .strict();
export type ServiceRequestAnswers = z.infer<typeof serviceRequestAnswersSchema>;

/** Le risposte del modulo da salvare nel JSON (senza le parti che hanno una colonna). */
export function serviceRequestAnswers(input: ServiceRequestInput): ServiceRequestAnswers {
  switch (input.kind) {
    case 'EVENT':
      return { eventType: input.eventType, guests: input.guests, place: input.place };
    case 'VENUE':
      return { venueType: input.venueType, recurrence: input.recurrence };
    case 'WEEKLY':
      return {
        weekday: input.weekday,
        ...(input.window
          ? { windowStartMinutes: input.window.start, windowEndMinutes: input.window.end }
          : {}),
        duration: input.duration,
      };
    case 'CARE':
      // Il riassunto (elenco, email, esportazione); il dettaglio è nella prenotazione (M6-1).
      return { plants: careBookingPlantCount(input), frequency: input.frequency };
    case 'CUSTOM':
      return {};
  }
}

/** Le risposte lette dal database (null se il JSON non è valido: non si mostra niente di strano). */
export function parseServiceRequestAnswers(value: unknown): ServiceRequestAnswers | null {
  const parsed = serviceRequestAnswersSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type ServiceRequestProblem =
  'service_unavailable' | 'service_care_not_ready' | 'service_requests_open_limit';

/** Perché non si può mandare una richiesta adesso; null = si può. */
export function serviceRequestProblem(
  input: {
    /** Negozio pubblicato e servizio pubblicato e attivo. */
    readonly available: boolean;
    readonly kind: StorefrontServiceKind;
    /** Richieste aperte della persona in questa fioreria. */
    readonly openRequests: number;
  } & StorefrontServiceReadiness,
): ServiceRequestProblem | null {
  if (!input.available) return 'service_unavailable';
  if (input.kind === 'CARE' && !input.careReady) return 'service_care_not_ready';
  // «Fiori ogni settimana» fuori dal livello: per chi compra il servizio non c'è (ADR-102).
  if (input.kind === 'WEEKLY' && !input.weeklyIncluded) return 'service_unavailable';
  if (input.openRequests >= SERVICE_REQUEST_LIMITS.openPerBuyer) {
    return 'service_requests_open_limit';
  }
  return null;
}

// -----------------------------------------------------------------------------
// L'elenco «Richieste» della fioreria
// -----------------------------------------------------------------------------

/** Aperte, solo le nuove, solo con preventivo, solo accettate (M5-2), chiuse, tutte. */
export const SERVICE_REQUEST_FILTERS = [
  'open',
  'new',
  'quoted',
  'accepted',
  'closed',
  'all',
] as const;
export type ServiceRequestFilter = (typeof SERVICE_REQUEST_FILTERS)[number];
export const SERVICE_REQUEST_PAGE_SIZE = 20;

/** Gli stati di ogni filtro (nuove e accettate sono quelle del numero nel menu e di «Da gestire»). */
export const SERVICE_REQUEST_FILTER_STATUSES: Readonly<
  Record<ServiceRequestFilter, readonly ServiceRequestStatus[]>
> = {
  open: SERVICE_REQUEST_OPEN_STATUSES,
  new: ['NEW'],
  quoted: ['QUOTED'],
  accepted: ['ACCEPTED'],
  closed: ['DECLINED', 'CANCELLED', 'CLOSED'],
  all: SERVICE_REQUEST_STATUSES,
};

export const serviceRequestListFiltersSchema = z.object({
  filter: z.preprocess(toTrimmedString, z.enum(SERVICE_REQUEST_FILTERS).catch('open')),
  page: z.preprocess(
    (value) => (typeof value === 'string' ? Number(value) : value),
    z.int().min(1).max(10_000).catch(1),
  ),
});
export type ServiceRequestListFilters = z.infer<typeof serviceRequestListFiltersSchema>;

// -----------------------------------------------------------------------------
// «Rifiuta» della fioreria
// -----------------------------------------------------------------------------

export const SERVICE_DECLINE_REASONS = [
  'NO_AVAILABILITY',
  'OUT_OF_AREA',
  'NOT_OFFERED',
  'OTHER',
] as const;
export type ServiceDeclineReason = (typeof SERVICE_DECLINE_REASONS)[number];

/** Il motivo come lo legge chi compra, nella lingua del mercato. */
export const SERVICE_DECLINE_REASON_TEXTS: Readonly<
  Record<Exclude<ServiceDeclineReason, 'OTHER'>, string>
> = {
  NO_AVAILABILITY: 'No tenemos disponibilidad para esa fecha.',
  OUT_OF_AREA: 'No llegamos a ese lugar.',
  NOT_OFFERED: 'Por ahora no hacemos este tipo de trabajo.',
};

/** Il motivo pronto e un dettaglio; con «Altro motivo» il dettaglio è obbligatorio. */
export const serviceDeclineSchema = z
  .object({
    reasonCode: z.preprocess(
      toTrimmedString,
      z.enum(SERVICE_DECLINE_REASONS, { error: 'required' }),
    ),
    detail: optionalText(SERVICE_REQUEST_LIMITS.declineDetail),
  })
  .superRefine((value, ctx) => {
    if (value.reasonCode === 'OTHER' && value.detail === null) {
      ctx.addIssue({ code: 'custom', path: ['detail'], message: 'required' });
    }
  });
export type ServiceDeclineInput = z.infer<typeof serviceDeclineSchema>;

/** Il testo che legge chi compra: il motivo pronto con il dettaglio, o solo il dettaglio. */
export function serviceDeclineReasonText(
  code: ServiceDeclineReason,
  detail: string | null,
): string {
  if (code === 'OTHER') return detail ?? '';
  const base = SERVICE_DECLINE_REASON_TEXTS[code];
  return detail ? `${base} ${detail}` : base;
}
