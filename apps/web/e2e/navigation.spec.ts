import { expect, test } from '@playwright/test';

/**
 * La barra in alto mentre la pagina nuova arriva dal server (ADR-101): compare dopo il clic su un
 * link e sparisce quando la pagina c'è. Le pagine che non ci sono restano 404 (errors.spec.ts e i
 * test di isolamento): la barra non tocca le risposte.
 */
test.describe('barra di avanzamento della navigazione', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('compare durante un cambio di pagina lento e sparisce quando la pagina arriva', async ({
    page,
  }) => {
    await page.goto('/app/las-camelias');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // Le pagine richieste dal browser (dati RSC) arrivano con un ritardo: la barra ha il tempo di
    // comparire, come su una rete lenta.
    await page.route(
      (url) => url.searchParams.has('_rsc'),
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      },
    );
    const loading = page.getByRole('status').filter({ hasText: 'Cargando…' });
    await expect(loading).toHaveCount(0);

    await page.getByRole('navigation').first().getByRole('link', { name: 'Catálogo' }).click();
    await expect(loading).toHaveCount(1);
    await expect(page).toHaveURL(/\/app\/las-camelias\/catalog$/);
    await expect(page.getByRole('heading', { name: 'Catálogo', level: 1 })).toBeVisible();
    await expect(loading).toHaveCount(0);

    // Un'ancora nella stessa pagina non accende la barra.
    await page.evaluate(() => {
      const anchor = document.createElement('a');
      anchor.href = '#fin';
      anchor.textContent = 'Ancla';
      document.body.append(anchor);
    });
    await page.getByRole('link', { name: 'Ancla' }).click();
    await page.waitForTimeout(400);
    await expect(loading).toHaveCount(0);
  });
});
