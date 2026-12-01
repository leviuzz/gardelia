import { expect, test } from '@playwright/test';

/**
 * Fase di prova (D-29): ogni fioreria ha tutte le funzioni; le anteprime con IA si generano con
 * quelle incluse nel piano assegnato (la demo ha il Profesional in «Pilota») o con i crediti, che si comprano su WhatsApp.
 */
test.describe('piano (fioreria demo in pilota)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('tutto incluso, le anteprime del mese e il WhatsApp per i crediti', async ({ page }) => {
    await page.goto('/app/las-camelias/settings');
    await page.getByRole('link', { name: /Plan y funciones/ }).click();
    await expect(page).toHaveURL(/\/settings\/plan$/);
    await expect(page.getByTestId('current-plan')).toHaveText('Todo incluido');
    // Le righe delle funzioni (il confronto dei livelli ha le sue liste con gli stessi nomi).
    const builder = page.getByTestId('plan-feature-bouquetBuilder');
    await expect(builder).toContainText('Diseñador de ramos');
    await expect(builder.getByText('Incluido', { exact: true })).toBeVisible();
    const ai = page.getByTestId('plan-feature-aiPreviews');
    await expect(ai).toContainText('Vistas previas con IA');
    await expect(ai.getByText('Con créditos')).toBeVisible();
    await expect(page.getByTestId('ai-usage')).toContainText('Vistas previas con IA este mes');
    await expect(page.getByRole('link', { name: 'Comprar créditos por WhatsApp' })).toHaveAttribute(
      'href',
      /^https:\/\/wa\.me\/524490000000\?text=/,
    );
  });
});

test.describe('piano (fioreria senza abbonamento)', () => {
  test.use({ storageState: 'e2e/.auth/other-owner.json' });

  test('tutto incluso anche senza abbonamento; le anteprime con IA solo con crediti', async ({
    page,
  }) => {
    await page.goto('/app/flores-del-valle/settings/plan');
    await expect(page.getByTestId('current-plan')).toHaveText('Todo incluido');
    for (const feature of ['bouquetBuilder', 'inventory', 'floralCare', 'storefrontDesigner']) {
      await expect(
        page.getByTestId(`plan-feature-${feature}`).getByText('Incluido', { exact: true }),
      ).toBeVisible();
    }
    // Il confronto dice cosa succede dopo la fase di prova, senza «Tu nivel».
    await expect(page.getByTestId('plan-compare').getByRole('heading', { level: 3 })).toHaveCount(
      3,
    );
    await expect(page.getByTestId('plan-compare')).not.toContainText('Tu nivel');
    await expect(page.getByTestId('ai-usage')).toContainText(
      'No tienes créditos para vistas previas con IA.',
    );
    await expect(page.getByRole('link', { name: 'Comprar créditos por WhatsApp' })).toBeVisible();
  });
});

test.describe('piano (staff)', () => {
  test.use({ storageState: 'e2e/.auth/staff.json' });

  test('lo staff non accede alla pagina del piano', async ({ page }) => {
    await page.goto('/app/las-camelias/settings/plan');
    await expect(page.getByText('Sin acceso a esta sección')).toBeVisible();
  });
});
