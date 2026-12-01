import { describe, expect, it } from 'vitest';
import { serverEnvSchema } from '@/lib/env';

/** Variabili minime perché la configurazione del server sia valida. */
const BASE_ENV = {
  APP_URL: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  DATABASE_URL: 'postgresql://floral_app@localhost/floral',
};

/**
 * Il pannello della piattaforma controlla il codice dell'app mentre la sua transazione tiene il
 * lock dell'amministratore: servono almeno 2 connessioni per processo (ADR-099). Con 1 ogni modifica
 * del pannello aspetterebbe la connessione fino al timeout.
 */
describe('DATABASE_POOL_MAX', () => {
  it('è facoltativa: assente o vuota vale il default del client', () => {
    expect(serverEnvSchema.parse(BASE_ENV).DATABASE_POOL_MAX).toBeUndefined();
    expect(
      serverEnvSchema.parse({ ...BASE_ENV, DATABASE_POOL_MAX: ' ' }).DATABASE_POOL_MAX,
    ).toBeUndefined();
  });

  it('un numero intero da 2 in su', () => {
    expect(serverEnvSchema.parse({ ...BASE_ENV, DATABASE_POOL_MAX: '2' }).DATABASE_POOL_MAX).toBe(
      2,
    );
    expect(serverEnvSchema.parse({ ...BASE_ENV, DATABASE_POOL_MAX: '10' }).DATABASE_POOL_MAX).toBe(
      10,
    );
  });

  it.each(['1', '0', '2.5', 'dieci'])('%s è un errore di configurazione', (value) => {
    const result = serverEnvSchema.safeParse({ ...BASE_ENV, DATABASE_POOL_MAX: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(
      'DATABASE_POOL_MAX',
    );
  });
});
