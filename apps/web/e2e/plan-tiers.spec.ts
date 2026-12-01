import { expect, test, type Page } from '@playwright/test';
import { createProduct } from './support/catalog';
import { uniqueEmail } from './support/mailbox';
import { signUpWithNewShop } from './support/shop';
import { runSystemSql } from './support/sql';

/**
 * I livelli del piano (D-23, ADR-102): un livello «Attivo» vale anche nella fase di prova. Una
 * fioreria nuova con l'Esencial vede il confronto, l'invito all'inventario «En Profesional» e il
 * Team pieno al secondo utente; passata al Profesional con un utente extra l'inventario si apre e
 * gli inviti tornano. «Fiori ogni settimana» non si pubblica senza Floral Care nel livello, e nel
 * Profesional un articolo già in «Disegna il tuo ramo» si può solo togliere. Tutto a 320 px. Il
 * livello si assegna con il SQL di prova: dal pannello lo prova `platform-panel.spec.ts`.
 */
const PHONE = { width: 320, height: 720 };

test.use({ viewport: PHONE });

async function expectNoSideScroll(page: Page): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(PHONE.width);
}

/** Assegna un livello «Attivo» alla fioreria, come farebbe la piattaforma. */
function assignPlan(slug: string, plan: string, extraUsers: number): void {
  runSystemSql(`
    INSERT INTO "TenantSubscription" (id, "tenantId", "planId", status, source, "extraUsers", "updatedAt")
    SELECT gen_random_uuid(), t.id, p.id, 'ACTIVE', 'MANUAL', ${extraUsers}, now()
    FROM "Tenant" t, "SaasPlan" p
    WHERE t.slug = '${slug}' AND p.code = '${plan}'
    ON CONFLICT ("tenantId") DO UPDATE
      SET "planId" = EXCLUDED."planId", status = 'ACTIVE', "currentPeriodEnd" = NULL,
          "extraUsers" = EXCLUDED."extraUsers", "updatedAt" = now();`);
}

test('i livelli del piano: Esencial, poi Profesional con un utente extra', async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  const { slug } = await signUpWithNewShop(page, {
    name: 'Dueña Esencial',
    shopName: `Florería Esencial ${stamp}`,
  });
  expect(slug).toMatch(/^[a-z0-9-]+$/);
  assignPlan(slug, 'ESSENTIAL', 0);

  // «Plan y funciones»: il livello in uso, le funzioni fuori livello e il confronto.
  await page.goto(`/app/${slug}/settings/plan`);
  await expect(page.getByTestId('current-plan')).toHaveText('Gardelia Esencial');
  await expect(page.getByTestId('plan-feature-inventory')).toContainText('En Profesional');
  await expect(page.getByTestId('plan-feature-floralCare')).toContainText('En Profesional');
  await expect(page.getByTestId('plan-feature-storefrontDesigner')).toContainText('En Premium');
  await expect(page.getByTestId('plan-feature-team')).toContainText('usas 1');
  const compare = page.getByTestId('plan-compare');
  await expect(compare.getByRole('heading', { level: 3 })).toHaveText([
    /Gardelia Esencial/,
    /Gardelia Profesional/,
    /Gardelia Premium/,
  ]);
  await expect(page.getByTestId('plan-tier-ESSENTIAL')).toContainText('Tu nivel');
  await expect(page.getByTestId('plan-tier-ESSENTIAL')).toContainText('2 usuarios');
  await expect(page.getByTestId('plan-tier-PREMIUM')).toContainText('5 usuarios');
  await expectNoSideScroll(page);

  // L'inventario non è nel livello: l'invito dice il livello giusto.
  await page.goto(`/app/${slug}/inventory`);
  await expect(
    page.getByRole('heading', { name: 'El inventario está incluido en Gardelia Profesional' }),
  ).toBeVisible();
  await expectNoSideScroll(page);

  // Team: 2 utenti nell'Esencial; il secondo (un invito in attesa) riempie i posti.
  await page.goto(`/app/${slug}/settings/team`);
  await expect(page.getByTestId('team-seats')).toHaveText(
    'Usuarios: 1 de 2 (las invitaciones pendientes cuentan).',
  );
  const invited = uniqueEmail('equipo');
  await page.getByLabel('Correo electrónico').fill(invited);
  await page.getByRole('button', { name: 'Enviar invitación' }).click();
  await expect(page.getByText(`Invitación enviada a ${invited}`)).toBeVisible();
  await expect(page.getByTestId('team-seats')).toHaveText(
    'Usuarios: 2 de 2 (las invitaciones pendientes cuentan).',
  );
  const full = page.getByTestId('team-full');
  await expect(full).toContainText('Ya tienes todos los usuarios de tu nivel');
  await expect(page.getByRole('button', { name: 'Enviar invitación' })).toHaveCount(0);
  await expect(full.getByRole('link', { name: 'Ver mi plan' })).toHaveAttribute(
    'href',
    `/app/${slug}/settings/plan`,
  );
  await expectNoSideScroll(page);

  // «Flores cada semana» vuole Floral Care nel livello: si spiega e non si pubblica.
  await page.goto(`/app/${slug}/settings/store/services`);
  const weekly = page.getByTestId('service-row-weekly');
  await expect(weekly.getByTestId('service-weekly-plan')).toContainText(
    '«Flores cada semana» viene con Gardelia Profesional',
  );
  await expect(page.getByTestId('service-toggle-weekly')).toBeDisabled();
  await expectNoSideScroll(page);

  // Profesional con un utente extra: l'inventario si apre e si può invitare di nuovo.
  assignPlan(slug, 'PROFESSIONAL', 1);
  await page.goto(`/app/${slug}/inventory`);
  await expect(page.getByRole('heading', { name: 'Inventario', level: 1 })).toBeVisible();
  await expect(page.getByText(/^El inventario está incluido en Gardelia/)).toHaveCount(0);
  await page.goto(`/app/${slug}/settings/team`);
  await expect(page.getByTestId('team-seats')).toHaveText(
    'Usuarios: 2 de 4 (las invitaciones pendientes cuentan).',
  );
  await expect(page.getByRole('button', { name: 'Enviar invitación' })).toBeVisible();
  // «Diseña tu ramo» è del Premium: nel Profesional niente «Ofrecer»; uno già offerto si toglie.
  await page.goto(`/app/${slug}/catalog/new`);
  const flower = `Rosa del nivel ${stamp}`;
  await createProduct(page, { name: flower, price: '35', colors: ['Rojo'] });
  const itemId = runSystemSql(`SELECT id FROM "CatalogItem" WHERE "name" = '${flower}';`)
    .trim()
    .split('\n')
    .pop();
  expect(itemId).toMatch(/^[0-9a-f-]{36}$/);
  await page.goto(`/app/${slug}/catalog/${itemId}`);
  await expect(page.getByRole('heading', { level: 1, name: flower })).toBeVisible();
  await expect(page.getByTestId('catalog-designer')).toHaveCount(0);
  runSystemSql(`UPDATE "CatalogItem" SET "isDesignerOnline" = true WHERE id = '${itemId}';`);
  await page.reload();
  const designer = page.getByTestId('catalog-designer');
  await expect(designer.getByTestId('catalog-designer-plan')).toContainText(
    'Tu nivel no incluye «Diseña tu ramo» (viene en Gardelia Premium)',
  );
  await expect(designer.getByRole('button', { name: /^Ofrecer/ })).toHaveCount(0);
  await designer.getByRole('button', { name: 'Quitar de «Diseña tu ramo»' }).click();
  await expect(page.getByTestId('catalog-designer')).toHaveCount(0);
  await expectNoSideScroll(page);

  await page.goto(`/app/${slug}/settings/plan`);
  await expect(page.getByTestId('current-plan')).toHaveText('Gardelia Profesional');
  await expect(page.getByTestId('plan-tier-PROFESSIONAL')).toContainText('Tu nivel');
  await expect(page.getByTestId('plan-tier-PROFESSIONAL')).toContainText(
    '3 usuarios + 1 usuario extra',
  );
  await expect(page.getByTestId('plan-feature-inventory')).toContainText('Incluido');
  await expectNoSideScroll(page);
});
