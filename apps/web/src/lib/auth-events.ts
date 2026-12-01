import { AUDIT_ACTIONS } from '@floral/domain';

/** Gli eventi del conto che registra `recordAccountSecurityEvent`. */
export type AccountSecurityEvent =
  | typeof AUDIT_ACTIONS.securityTwoFactorEnabled
  | typeof AUDIT_ACTIONS.securityTwoFactorDisabled
  | typeof AUDIT_ACTIONS.securityBackupCodesRegenerated;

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
    case '/two-factor/verify-totp':
      return fromBrowser ? AUDIT_ACTIONS.securityTwoFactorEnabled : null;
    case '/two-factor/disable':
      return AUDIT_ACTIONS.securityTwoFactorDisabled;
    case '/two-factor/generate-backup-codes':
      return AUDIT_ACTIONS.securityBackupCodesRegenerated;
    default:
      return null;
  }
}
