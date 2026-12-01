import { scrubEvent } from '@floral/domain';

/**
 * Opzioni comuni di Sentry per il server e per il browser (ADR-100): nessun dato personale di
 * default (IP, cookie, intestazioni), nessuna traccia delle prestazioni né registrazione delle
 * sessioni, e ogni evento e traccia di navigazione ripuliti da `scrubEvent` prima dell'invio.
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
    beforeSend<E>(event: E): E {
      return scrubEvent(event);
    },
    beforeBreadcrumb<B>(breadcrumb: B): B {
      return scrubEvent(breadcrumb);
    },
  };
}
