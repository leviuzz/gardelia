/**
 * Il pannello della piattaforma (ADR-100): «Manda un errore di prova». Un errore finto, con
 * un'email e un telefono finti nel testo, per vedere su Sentry che gli errori arrivano e che i dati
 * personali vengono tolti prima dell'invio. Non tocca nessun dato e non va nel registro.
 */
import { logger } from '../logger';
import { hasErrorReporter } from '../observability';
import { assertPlatformContext, type PlatformContext } from './context';

/** Il testo dell'errore di prova: su Sentry deve arrivare con `[email]` e `[phone]` al posto dei dati. */
export const PLATFORM_TEST_ERROR_MESSAGE =
  'Errore di prova dal pannello della piattaforma: prova@example.com, +52 55 1234 5678';

/** Manda l'errore di prova; `reported` dice se Sentry è acceso (se no resta solo nel log). */
export function sendPlatformTestError(pctx: PlatformContext): { readonly reported: boolean } {
  assertPlatformContext(pctx);
  const error = new Error(PLATFORM_TEST_ERROR_MESSAGE);
  error.name = 'PlatformTestError';
  logger.error(
    { err: error, userId: pctx.userId, requestId: pctx.requestId ?? undefined },
    'errore di prova dal pannello della piattaforma',
  );
  return { reported: hasErrorReporter() };
}
