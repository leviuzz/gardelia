import { AUDIT_ACTIONS } from '@floral/domain';

/** Gli eventi del conto che registra `recordAccountSecurityEvent`. */
export type AccountSecurityEvent =
  | typeof AUDIT_ACTIONS.securityTwoFactorEnabled
  | typeof AUDIT_ACTIONS.securityTwoFactorDisabled
  | typeof AUDIT_ACTIONS.securityBackupCodesRegenerated;

/**
 * Il controllo del codice dell'app di Better Auth: all'accesso (secondo passaggio), all'attivazione
 * da «Seguridad» e, dal server, a ogni modifica del pannello della piattaforma (ADR-099).
 */
export const TOTP_VERIFY_PATH = '/two-factor/verify-totp';

/**
 * L'evento di sicurezza del conto per una chiamata riuscita di Better Auth (ADR-077), solo ID.
 *
 * `verify-totp` con la sessione aperta è un'attivazione solo quando arriva dal browser (la pagina
 * «Sicurezza»): il pannello della piattaforma controlla il codice a ogni modifica chiamando lo
 * stesso endpoint dal server (ADR-099), e quello non è un'attivazione. All'accesso la sessione
 * ancora non c'è, quindi nessun evento.
 */
export function accountSecurityEventFor(
  path: string,
  fromBrowser: boolean,
): AccountSecurityEvent | null {
  switch (path) {
    case TOTP_VERIFY_PATH:
      return fromBrowser ? AUDIT_ACTIONS.securityTwoFactorEnabled : null;
    case '/two-factor/disable':
      return AUDIT_ACTIONS.securityTwoFactorDisabled;
    case '/two-factor/generate-backup-codes':
      return AUDIT_ACTIONS.securityBackupCodesRegenerated;
    default:
      return null;
  }
}

/**
 * `verify-totp` arrivato via HTTP da chi ha già una sessione e la verifica in due passaggi già
 * attiva: si rifiuta (ADR-099). Nessuna pagina lo chiede così (all'accesso la sessione non c'è
 * ancora; l'attivazione da «Seguridad» avviene con la verifica ancora spenta) e, lasciato aperto,
 * permetterebbe a chi ha in mano una sessione di provare codici senza il contatore del pannello. Il
 * pannello della piattaforma controlla il codice dal server (`auth.api.verifyTOTP`, senza richiesta
 * HTTP): passa sempre, e i suoi codici sbagliati contano per il blocco dei 15 minuti.
 */
export function blocksBrowserTotpCheck(input: {
  readonly path: string;
  /** La chiamata arriva da una richiesta HTTP (`ctx.request`), non dal server. */
  readonly fromBrowser: boolean;
  readonly hasSession: boolean;
  readonly twoFactorEnabled: boolean;
}): boolean {
  return (
    input.path === TOTP_VERIFY_PATH &&
    input.fromBrowser &&
    input.hasSession &&
    input.twoFactorEnabled
  );
}
