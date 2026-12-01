import { expect, type Page } from '@playwright/test';

/**
 * Sul foglio (stampa o PDF) i contenuti, mai i comandi (R4, ADR-101): con il mezzo «print» nella
 * zona principale non resta visibile nessun pulsante, campo o menu. Poi la pagina torna come
 * sullo schermo, per i passi dopo.
 */
export async function expectPrintSheet(page: Page): Promise<void> {
  await page.emulateMedia({ media: 'print' });
  try {
    await expect(
      page
        .locator('main')
        .locator(
          'button:visible, [data-slot="button"]:visible, input:visible, select:visible, textarea:visible',
        ),
    ).toHaveCount(0);
  } finally {
    await page.emulateMedia({ media: 'screen' });
  }
}
