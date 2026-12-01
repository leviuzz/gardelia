import 'server-only';
import { isAPIError } from 'better-auth/api';
import { headers } from 'next/headers';
import { getAuth } from './auth';

/**
 * Il codice dell'app di autenticazione a ogni modifica del pannello della piattaforma (ADR-099),
 * controllato da Better Auth con la sessione dell'amministratore.
 *
 * Si chiama dal server (`auth.api.verifyTOTP`, senza richiesta HTTP): il `hooks.before` di
 * `auth.ts` rifiuta lo stesso controllo solo quando arriva dal browser, e l'evento «verifica
 * attivata» non si scrive (`accountSecurityEventFor`). Con la verifica già attiva, in Better Auth
 * 1.7.27 (`plugins/two-factor/totp` e `verify-two-factor.mjs`) il controllo con una sessione:
 *  - non crea né cancella sessioni e non tocca il cookie della sessione: la rotazione (sessione
 *    nuova, cookie nuovo, vecchia cancellata) avviene solo all'attivazione, quando `twoFactorEnabled`
 *    è ancora falso; con la verifica attiva la riga `twoFactor` è già `verified` e la risposta è
 *    `{ token, user }` della sessione di sempre;
 *  - non usa il contatore dei tentativi dell'accesso (`beginAttempt` e il blocco del conto valgono
 *    solo senza sessione): il limite qui è il blocco dei 15 minuti del pannello;
 *  - legge la sessione dal database, e come ogni lettura della sessione può solo rinfrescare il
 *    cookie della STESSA sessione (cache dei dati o scadenza), che `nextCookies` riscrive.
 * Un codice sbagliato è un `APIError` (`INVALID_CODE`, 401): qui diventa `false`. Ogni altro
 * `APIError` dell'auth (sessione scaduta, verifica mancante) vale come codice non accettato; gli
 * errori che non vengono dall'auth (database, rete) si rilanciano.
 */
export async function verifyPlatformCode(code: string): Promise<boolean> {
  try {
    await getAuth().api.verifyTOTP({ body: { code }, headers: await headers() });
    return true;
  } catch (error) {
    if (isAPIError(error)) return false;
    throw error;
  }
}
