import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@floral/domain';
import { accountSecurityEventFor } from '../src/lib/auth-events';

/** Eventi di sicurezza del conto (ADR-077) e il codice a ogni modifica del pannello (ADR-099). */
describe('accountSecurityEventFor', () => {
  it("«verify-totp» dal browser è l'attivazione della verifica in due passaggi", () => {
    expect(accountSecurityEventFor('/two-factor/verify-totp', true)).toBe(
      AUDIT_ACTIONS.securityTwoFactorEnabled,
    );
  });

  it("il controllo del codice dal server (pannello della piattaforma) non è un'attivazione", () => {
    expect(accountSecurityEventFor('/two-factor/verify-totp', false)).toBeNull();
  });

  it('disattivazione e codici di riserva da qualunque parte; le altre chiamate niente', () => {
    expect(accountSecurityEventFor('/two-factor/disable', true)).toBe(
      AUDIT_ACTIONS.securityTwoFactorDisabled,
    );
    expect(accountSecurityEventFor('/two-factor/generate-backup-codes', false)).toBe(
      AUDIT_ACTIONS.securityBackupCodesRegenerated,
    );
    expect(accountSecurityEventFor('/get-session', true)).toBeNull();
    expect(accountSecurityEventFor('/sign-in/email', true)).toBeNull();
  });
});
