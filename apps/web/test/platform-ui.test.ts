import { describe, expect, it } from 'vitest';
import {
  formatUsdFromMicros,
  platformDateInputValue,
  platformLogActionKey,
  platformLogNote,
  spendPercent,
  usdCentsFromMicros,
} from '@/lib/platform-ui';

/** Gli aiuti puri delle pagine del pannello della piattaforma (ADR-099). */
describe('la spesa dell’IA in dollari', () => {
  it('micro-dollari → centesimi interi, arrotondati solo per mostrarli', () => {
    expect(usdCentsFromMicros(0)).toBe(0);
    expect(usdCentsFromMicros(1_234_567)).toBe(123);
    expect(usdCentsFromMicros(1_235_000)).toBe(124);
    expect(usdCentsFromMicros(50_000_000)).toBe(5000);
  });

  it('scritta in dollari nella lingua di chi guarda, mai con decimali sbagliati', () => {
    expect(formatUsdFromMicros(12_340_000, 'en-US')).toBe('$12.34');
    expect(formatUsdFromMicros(100_000, 'en-US')).toBe('$0.10');
    expect(formatUsdFromMicros(-5, 'en-US')).toBe('$0.00');
    expect(formatUsdFromMicros(12_340_000, 'it-IT')).toMatch(/^12,34\s?USD$/);
  });

  it('la parte del tetto già spesa, da 0 a 100; senza tetto niente barra', () => {
    expect(spendPercent(0, 50_000_000)).toBe(0);
    expect(spendPercent(12_500_000, 50_000_000)).toBe(25);
    expect(spendPercent(80_000_000, 50_000_000)).toBe(100);
    expect(spendPercent(10, 0)).toBeNull();
  });
});

describe('il «fino al» di un piano nel campo data', () => {
  it('il giorno nel fuso del Messico, anche quando a UTC è già domani', () => {
    expect(platformDateInputValue(new Date('2027-01-31T23:59:59.999-06:00'))).toBe('2027-01-31');
    expect(platformDateInputValue(new Date('2027-02-01T03:00:00.000Z'))).toBe('2027-01-31');
    expect(platformDateInputValue(new Date('2027-02-01T07:00:00.000Z'))).toBe('2027-02-01');
  });
});

describe('le righe del registro', () => {
  const known = new Set([
    'platform.log.actions.tenant.suspended',
    'platform.log.actions.security.platform_step_up_failed',
  ]);
  const has = (key: string) => known.has(key);

  it('la frase dell’azione, annidata come l’azione', () => {
    expect(platformLogActionKey('tenant.suspended', has)).toBe(
      'platform.log.actions.tenant.suspended',
    );
    expect(platformLogActionKey('security.platform_step_up_failed', has)).toBe(
      'platform.log.actions.security.platform_step_up_failed',
    );
  });

  it('azioni senza frase o dalla forma strana: il testo generico', () => {
    expect(platformLogActionKey('catalog.item_created', has)).toBeNull();
    expect(platformLogActionKey('tenant', has)).toBeNull();
    expect(platformLogActionKey('tenant..suspended', has)).toBeNull();
    expect(platformLogActionKey('Tenant.Suspended', has)).toBeNull();
  });

  it('la nota interna, se c’è', () => {
    expect(platformLogNote({ note: '  Abuso grave  ' })).toBe('Abuso grave');
    expect(platformLogNote({ note: '' })).toBeNull();
    expect(platformLogNote({ note: null })).toBeNull();
    expect(platformLogNote({})).toBeNull();
  });
});
