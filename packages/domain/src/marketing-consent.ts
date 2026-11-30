/**
 * Consenso alle promozioni di una fioreria (M8-1, ADR-094). Fino a M8 lo segnava solo la fioreria
 * («Il cliente ha accettato di ricevere promozioni»); ora anche chi compra online, con una casella
 * spenta nel modulo d'ordine, nella richiesta di un servizio e nella prenotazione di Floral Care.
 *
 *  - Il consenso è per quella fioreria (il cliente del suo CRM), mai per Gardelia né per le altre.
 *  - Dato online, accende il consenso del cliente; non lo spegne mai (lo spegne il link dell'email,
 *    «Ya no quiero promociones» in «Mi cuenta» o la fioreria).
 *  - La prova: data e fonte sul cliente, da dove e versione del testo nel registro (DA VALIDARE con
 *    l'avvocato: LFPDPPP).
 */

/** Chi ha registrato il consenso: la fioreria (casella della scheda) o il cliente online. */
export const MARKETING_CONSENT_SOURCES = ['SHOP', 'ONLINE'] as const;
export type MarketingConsentSource = (typeof MARKETING_CONSENT_SOURCES)[number];

/** Da dove arriva un consenso dato online (solo nel registro). */
export const ONLINE_CONSENT_VIA = ['online_order', 'service_request', 'care_booking'] as const;
export type OnlineConsentVia = (typeof ONLINE_CONSENT_VIA)[number];

/**
 * Versione del testo della casella (`checkout.marketingConsent` e simili in es-MX): si cambia
 * insieme al testo, così il registro dice quale testo ha accettato la persona.
 */
export const MARKETING_CONSENT_TEXT_VERSION = '2026-11-30';
