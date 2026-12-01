import { expect, type Page } from '@playwright/test';
import { totpCode } from './totp';

/**
 * Attiva la verifica in due passaggi dalla pagina «Seguridad de la cuenta» già aperta, in spagnolo e
 * con la verifica spenta (ADR-077): password, chiave dell'app e primo codice, poi i codici di
 * respaldo salvati con «Listo». Restituisce la chiave (i codici dopo si calcolano con `totpCode`) e
 * i 10 codici di respaldo.
 */
export async function enableTwoFactor(
  page: Page,
  password: string,
): Promise<{ readonly secret: string; readonly backupCodes: readonly string[] }> {
  await page.getByRole('button', { name: 'Activar verificación en dos pasos' }).click();
  await page.getByLabel('Tu contraseña').fill(password);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(
    page.getByRole('img', { name: 'Código QR para tu app de autenticación' }),
  ).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').textContent()) ?? '';
  await page.getByLabel('Código de la app').fill(totpCode(secret));
  await page.getByRole('button', { name: 'Activar', exact: true }).click();
  const codes = page.getByTestId('backup-codes');
  await expect(codes).toContainText('Listo: la verificación en dos pasos está activa.');
  const backupCodes = await codes.locator('li').allTextContents();
  expect(backupCodes).toHaveLength(10);
  const listo = page.getByRole('button', { name: 'Listo' });
  await expect(listo).toBeDisabled();
  await page.getByLabel('Guardé mis códigos en un lugar seguro').check();
  await listo.click();
  await expect(page.getByText('Activa', { exact: true })).toBeVisible();
  return { secret, backupCodes };
}

/**
 * Un codice a 6 cifre che l'app NON mostra adesso (né nei 30 secondi prima o dopo, che Better Auth
 * accetta ancora): per provare un codice sbagliato senza rischiare di indovinarlo.
 */
export function wrongTotpCode(secret: string, now: number = Date.now()): string {
  const valid = new Set([-30_000, 0, 30_000].map((shift) => totpCode(secret, now + shift)));
  for (let candidate = 0; ; candidate += 1) {
    const code = String((123_456 + candidate * 7_919) % 1_000_000).padStart(6, '0');
    if (!valid.has(code)) return code;
  }
}
