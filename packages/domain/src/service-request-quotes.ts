/**
 * Marketplace M5-2 «Dal preventivo all'ordine» (ADR-089): il preventivo legato a una richiesta dei
 * servizi della vetrina, la risposta di chi compra dal conto e i messaggi sulla richiesta. Regole
 * pure: i servizi le applicano sotto il lock della richiesta.
 *
 *  - Un solo preventivo aperto (bozza, inviato o accettato) per richiesta: lo ripete un indice
 *    unico parziale nel database.
 *  - Lo stato della richiesta segue quello del preventivo: inviato → con preventivo; accettato (dal
 *    conto, dal link o a mano dalla fioreria) → accettata; tornato a bozza, rifiutato, annullato o
 *    scaduto → nuova, cioè di nuovo da gestire per la fioreria.
 *  - Chi compra accetta o dice «No, gracias» solo sulla versione che ha visto: se la fioreria l'ha
 *    ritirata o cambiata nel frattempo, il preventivo ha un `statusChangedAt` diverso.
 *  - I messaggi seguono le regole di quelli degli ordini (M3-1): 2000 caratteri e una foto, 30 al
 *    giorno da chi compra, fino a 7 giorni dopo la chiusura, avviso per email al primo da leggere e
 *    poi al massimo ogni 6 ore.
 */
import { z } from 'zod';
import { ORDER_MESSAGE_LIMITS } from './order-messages';
import type { QuoteStatus } from './quote';
import type { ServiceRequestStatus } from './storefront-services';
import { isServiceRequestOpen } from './storefront-services';
import { optionalText, toTrimmedString } from './validation';

const DAY_MS = 24 * 60 * 60 * 1000;

export const SERVICE_QUOTE_LIMITS = {
  /** Il motivo facoltativo del «No, gracias» di chi compra. */
  declineReason: 300,
} as const;

/** Gli stati di un preventivo ancora aperto: al massimo uno per richiesta (indice unico parziale). */
export const OPEN_SERVICE_QUOTE_STATUSES = [
  'DRAFT',
  'SENT',
  'ACCEPTED',
] as const satisfies readonly QuoteStatus[];

/**
 * Lo stato di una richiesta aperta dopo un cambio del suo preventivo (stato effettivo: un inviato
 * oltre la validità è scaduto).
 */
export function serviceRequestStatusForQuote(
  quoteStatus: QuoteStatus,
): Extract<ServiceRequestStatus, 'NEW' | 'QUOTED' | 'ACCEPTED'> {
  if (quoteStatus === 'SENT') return 'QUOTED';
  if (quoteStatus === 'ACCEPTED') return 'ACCEPTED';
  return 'NEW';
}

/** «Prepara preventivo»: per una richiesta nuova o con un preventivo (che allora si riapre). */
export function canPrepareServiceQuote(status: ServiceRequestStatus): boolean {
  return status === 'NEW' || status === 'QUOTED';
}

/** Codici dei problemi della risposta di chi compra (testi in `errors.conflict.*`). */
export type ServiceQuoteAnswerProblem =
  /** Nessun preventivo inviato per questa richiesta (o la richiesta non è più aperta). */
  | 'service_quote_unavailable'
  /** La fioreria l'ha ritirato o cambiato dopo che chi compra l'ha aperto. */
  | 'service_quote_changed'
  /** Valido fino a un giorno già passato. */
  | 'service_quote_expired';

/**
 * Perché chi compra non può rispondere al preventivo; null = può. `quoteStatus` è lo stato
 * effettivo; `seenVersion` è il `statusChangedAt` della versione che chi compra ha visto.
 */
export function serviceQuoteAnswerProblem(input: {
  readonly requestStatus: ServiceRequestStatus;
  readonly quote: { readonly status: QuoteStatus; readonly version: Date } | null;
  readonly seenVersion: Date;
}): ServiceQuoteAnswerProblem | null {
  if (input.requestStatus !== 'QUOTED' || !input.quote) return 'service_quote_unavailable';
  if (input.quote.version.getTime() !== input.seenVersion.getTime()) return 'service_quote_changed';
  if (input.quote.status === 'EXPIRED') return 'service_quote_expired';
  if (input.quote.status !== 'SENT') return 'service_quote_changed';
  return null;
}

/** La versione vista (ISO) arriva dal modulo: non è affidabile, si confronta solo con il database. */
const versionField = z.preprocess(
  toTrimmedString,
  z.iso.datetime({ error: 'invalid' }).transform((value) => new Date(value)),
);

/** «Aceptar cotización»: quale preventivo e quale versione. */
export const serviceQuoteAcceptSchema = z.object({
  quoteId: z.preprocess(toTrimmedString, z.uuid({ error: 'required' })),
  version: versionField,
});
export type ServiceQuoteAcceptInput = z.infer<typeof serviceQuoteAcceptSchema>;

/** «No, gracias»: come l'accettazione, più un motivo facoltativo. */
export const serviceQuoteDeclineSchema = serviceQuoteAcceptSchema.extend({
  reason: optionalText(SERVICE_QUOTE_LIMITS.declineReason),
});
export type ServiceQuoteDeclineInput = z.infer<typeof serviceQuoteDeclineSchema>;

// -----------------------------------------------------------------------------
// Messaggi sulla richiesta
// -----------------------------------------------------------------------------

/** Codici dei problemi di un messaggio sulla richiesta. */
export type ServiceRequestMessageProblem =
  'service_request_message_empty' | 'service_request_message_closed';

interface ThreadRequest {
  readonly status: ServiceRequestStatus;
  /** L'ultimo cambio di stato: per una richiesta chiusa, quando si è chiusa. */
  readonly statusChangedAt: Date;
  /** NULL se chi l'ha fatta ha eliminato il conto: non c'è più nessuno a cui scrivere. */
  readonly buyerUserId: string | null;
}

/** Si scrive finché la richiesta è aperta e fino a 7 giorni dopo la chiusura, come negli ordini. */
export function serviceRequestMessagesOpen(
  request: ThreadRequest,
  now: Date = new Date(),
): boolean {
  if (request.buyerUserId === null) return false;
  if (isServiceRequestOpen(request.status)) return true;
  return (
    now.getTime() <=
    request.statusChangedAt.getTime() + ORDER_MESSAGE_LIMITS.writeDaysAfterClose * DAY_MS
  );
}

/** Perché un messaggio sulla richiesta non si può mandare; null = si può. */
export function serviceRequestMessageProblem(input: {
  readonly request: ThreadRequest;
  readonly body: string;
  readonly hasPhoto: boolean;
  readonly now?: Date;
}): ServiceRequestMessageProblem | null {
  if (!serviceRequestMessagesOpen(input.request, input.now)) {
    return 'service_request_message_closed';
  }
  if (input.body.trim() === '' && !input.hasPhoto) return 'service_request_message_empty';
  return null;
}

/** Gli avvisi per email già mandati per una richiesta (uno per tipo, con l'ora dell'ultimo). */
export const SERVICE_REQUEST_NOTICE_KINDS = ['MESSAGE_TO_BUYER', 'MESSAGE_TO_SHOP'] as const;
export type ServiceRequestNoticeKind = (typeof SERVICE_REQUEST_NOTICE_KINDS)[number];
