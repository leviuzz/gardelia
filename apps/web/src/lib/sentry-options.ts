import { scrubEvent } from '@floral/domain';

/**
 * Le integrazioni delle sessioni di Sentry (la «salute delle versioni»): partirebbero a ogni pagina
 * e a ogni processo, con il browser della persona, senza passare da `beforeSend`. A noi servono
 * solo gli errori.
 */
const SESSION_INTEGRATIONS: ReadonlySet<string> = new Set(['BrowserSession', 'ProcessSession']);

/** I valori degli attributi in un selettore del DOM: `[aria-label="…"]`, `[title="…"]`, `[alt="…"]`. */
const QUOTED_ATTRIBUTE = /\[[^\]"=]*="[^"]*"\]/g;
const OTHER_ATTRIBUTE = /\[[^\]]*\]/g;

/**
 * Un selettore del DOM senza gli attributi: Sentry descrive il pulsante toccato con le sue etichette
 * (`button[aria-label="Llamar a Lucía López"]`), che possono avere nomi e testi delle persone.
 * Restano tag e classi.
 */
export function stripSelectorAttributes(selector: string): string {
  return selector.replace(QUOTED_ATTRIBUTE, '').replace(OTHER_ATTRIBUTE, '');
}

/** Le tracce dei clic e dei campi (`ui.click`, `ui.input`) senza gli attributi del selettore. */
function withoutSelectorAttributes<B>(breadcrumb: B): B {
  if (typeof breadcrumb !== 'object' || breadcrumb === null) return breadcrumb;
  const { category, message } = breadcrumb as { category?: unknown; message?: unknown };
  if (typeof category !== 'string' || !category.startsWith('ui.') || typeof message !== 'string') {
    return breadcrumb;
  }
  return { ...breadcrumb, message: stripSelectorAttributes(message) };
}

/**
 * Opzioni comuni di Sentry per il server e per il browser (ADR-100): nessun dato personale di
 * default (IP, cookie, intestazioni), nessuna traccia delle prestazioni, registrazione o sessione,
 * e ogni evento e traccia di navigazione ripuliti da `scrubEvent` prima dell'invio.
 */
export function sentryOptions(input: {
  readonly dsn: string;
  readonly environment: string;
  readonly release?: string | undefined;
}) {
  return {
    dsn: input.dsn,
    environment: input.environment,
    ...(input.release ? { release: input.release } : {}),
    sendDefaultPii: false,
    maxBreadcrumbs: 30,
    integrations<I extends { readonly name: string }>(defaults: I[]): I[] {
      return defaults.filter((integration) => !SESSION_INTEGRATIONS.has(integration.name));
    },
    beforeSend<E>(event: E): E {
      return scrubEvent(event);
    },
    beforeBreadcrumb<B>(breadcrumb: B): B {
      return scrubEvent(withoutSelectorAttributes(breadcrumb));
    },
  };
}
