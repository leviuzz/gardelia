import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '@floral/domain';
import {
  TOTP_VERIFY_PATH,
  accountSecurityEventFor,
  blocksBrowserTotpCheck,
} from '../src/lib/auth-events';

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

/** Il codice dell'app via HTTP con la verifica già attiva (ADR-099). */
describe('blocksBrowserTotpCheck', () => {
  const browserWithSession = {
    path: TOTP_VERIFY_PATH,
    fromBrowser: true,
    hasSession: true,
    twoFactorEnabled: true,
  };

  it('dal browser, con la sessione e la verifica già attiva: rifiutato', () => {
    expect(TOTP_VERIFY_PATH).toBe('/two-factor/verify-totp');
    expect(blocksBrowserTotpCheck(browserWithSession)).toBe(true);
  });

  it('il pannello della piattaforma lo chiama dal server: passa', () => {
    expect(blocksBrowserTotpCheck({ ...browserWithSession, fromBrowser: false })).toBe(false);
  });

  it("l'accesso (senza sessione, col cookie della verifica) e l'attivazione da «Seguridad» passano", () => {
    expect(blocksBrowserTotpCheck({ ...browserWithSession, hasSession: false })).toBe(false);
    expect(blocksBrowserTotpCheck({ ...browserWithSession, twoFactorEnabled: false })).toBe(false);
  });

  it('le altre chiamate non si toccano', () => {
    for (const path of ['/two-factor/verify-backup-code', '/two-factor/disable', '/get-session']) {
      expect(blocksBrowserTotpCheck({ ...browserWithSession, path })).toBe(false);
    }
  });
});
