import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { pickQuoteCustomer } from './support/customers';
import { expectFitsAt320 } from './support/floral-care';

/**
 * Diseñador (ADR-098) a 320 px: il contenitore «Caja» nel catalogo (la forma proposta dal nome),
 * un disegno «Grande» con il boceto e «Alto aprox. 45 cm», la foto con l'IA (simulata) e la foto
 * vera, «Usar como portada» e «Volver a automática», «Todas las versiones», la miniatura
 * nell'elenco e il preventivo che prende la copertina. Caja e rose restano fra un'esecuzione e
 * l'altra: stessa composizione e stessa chiave, quindi dalla seconda volta la foto con l'IA si
 * riusa senza consumare crediti della fioreria demo.
 */
const ROSA = fileURLToPath(new URL('./fixtures/rosa.jpg', import.meta.url));
const RAMO = fileURLToPath(new URL('./fixtures/ramo.jpg', import.meta.url));
const BOX_NAME = 'Caja redonda E2E';

/** La rosa bianca con la foto scontornata (il boceto esatto la vuole). */
async function roseWithCutout(page: Page) {
  await page.goto('/app/las-camelias/catalog?q=Rosa%20blanca');
  await page
    .getByRole('link', { name: /Rosa blanca/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { name: 'Fotos' })).toBeVisible();
  const tiles = page.getByTestId('item-photos').getByRole('listitem');
  if ((await tiles.count()) === 0) {
    await page.getByRole('button', { name: 'Fotos', exact: true }).setInputFiles(ROSA);
    await page.getByRole('button', { name: 'Subir fotos' }).click();
    await expect(page.getByText('Se subió 1 foto')).toBeVisible();
  }
  await expect(tiles.first()).toHaveAttribute('data-cutout', 'READY', { timeout: 20_000 });
}

/** La caja del catalogo: creata una volta sola, con la forma scelta (proposta dal nome). */
async function boxContainer(page: Page) {
  await page.goto(`/app/las-camelias/catalog?q=${encodeURIComponent(BOX_NAME)}`);
  const existing = page.getByRole('link', { name: new RegExp(BOX_NAME) }).first();
  if ((await existing.count()) > 0) return;
  await page.goto('/app/las-camelias/catalog/new');
  await page.getByLabel('Tipo de producto').selectOption('CONTAINER');
  await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill(BOX_NAME);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByLabel('Precio de venta (MXN)').fill('120');
  await page.getByText('Más detalles (opcional)').click();
  const shape = page.getByLabel('Forma', { exact: true });
  // Senza scelta decide il nome: «Caja redonda» è una caja.
  await expect(shape.locator('option').first()).toHaveText('Según el nombre: Caja');
  await shape.selectOption('BOX');
  await page.getByRole('button', { name: 'Crear producto' }).click();
  await expect(page.getByText('Producto creado')).toBeVisible();
}

test.describe('copertina e versioni del disegno (ADR-098)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('la forma proposta del contenitore legge anche la varietà', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/app/las-camelias/catalog/new');
    await page.getByLabel('Tipo de producto').selectOption('CONTAINER');
    await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill('Recipiente E2E');
    await page.getByRole('textbox', { name: 'Variedad' }).fill('Canasta de mimbre');
    await page.getByRole('button', { name: 'Continuar' }).click();
    await page.getByRole('button', { name: 'Continuar' }).click();
    await page.getByText('Más detalles (opcional)').click();
    await expect(page.getByLabel('Forma', { exact: true }).locator('option').first()).toHaveText(
      'Según el nombre: Canasta',
    );
  });

  test('caja e misura nel boceto, copertina scelta, versioni, miniatura e preventivo', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await roseWithCutout(page);
    await boxContainer(page);

    // Il disegno: 3 rose bianche nella caja, «Grande».
    const name = `Rosas en caja ${Date.now()}`;
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/app/las-camelias/builder/new');
    await page.getByRole('spinbutton', { name: 'Cantidad de Rosa blanca · Mondial' }).fill('3');
    await page.getByRole('button', { name: 'Continuar' }).click();
    await page.getByRole('radio', { name: new RegExp(BOX_NAME) }).check();
    await page.getByRole('button', { name: 'Continuar' }).click();
    await page.getByRole('textbox', { name: 'Nombre del diseño' }).fill(name);
    await page.getByLabel('Tamaño (indicativo)').selectOption('LARGE');
    await page.getByRole('button', { name: 'Guardar diseño' }).click();
    await expect(page).toHaveURL(/\/builder\/[0-9a-f-]{36}\?saved=1$/);
    const designUrl = page.url().replace(/\?saved=1$/, '');

    // Il boceto dice l'altezza della misura (anche accanto alla foto, se c'è già).
    await expect(page.getByText('Alto aprox. 45 cm').first()).toBeVisible();

    // La foto con l'IA: la prima volta si genera, poi si riusa (stessa composizione).
    const generate = page.getByRole('button', { name: 'Generar foto realista' });
    if (await generate.isVisible()) await generate.click();
    const aiImage = page.getByRole('img', { name: `Vista previa ilustrativa del ramo «${name}»` });
    await expect(aiImage).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Portada automática')).toBeVisible();

    // La foto vera diventa la copertina automatica.
    await page.getByRole('tab', { name: 'Tu foto' }).click();
    await page.getByRole('button', { name: 'Foto del ramo', exact: true }).setInputFiles(RAMO);
    await page.getByRole('button', { name: 'Subir foto' }).click();
    await expect(page.getByText('Se subió 1 foto')).toBeVisible();
    await expect(page.getByRole('img', { name: `Foto del ramo «${name}»` })).toBeVisible();
    await expect(page.getByText('Portada automática')).toBeVisible();
    await expect(
      page.getByText('Es la portada: aparece en las cotizaciones nuevas de este diseño.'),
    ).toBeVisible();

    // «Usar como portada» sulla foto con l'IA.
    await page.getByRole('tab', { name: 'Foto con IA' }).click();
    await page.getByRole('button', { name: 'Usar como portada' }).click();
    await expect(page.getByText('Portada elegida')).toBeVisible();
    await expect(page.getByText('Portada', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Tu foto' }).click();
    await expect(
      page.getByText(/^Las cotizaciones nuevas llevan la portada elegida\./),
    ).toBeVisible();
    await expect(page.getByText('Es la portada: aparece en las cotizaciones nuevas')).toHaveCount(
      0,
    );

    // «Todas las versiones» (nella testata e sotto le foto): la foto vera e l'immagine scelta.
    await expect(page.getByRole('link', { name: 'Todas las versiones' })).toHaveCount(2);
    await page.getByRole('link', { name: 'Todas las versiones' }).first().click();
    await expect(page.getByRole('heading', { name: 'Todas las versiones' })).toBeVisible();
    await expect(page.getByText('Exacta · conteo verificado').first()).toBeVisible();
    await expect(page.getByText('Portada', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Volver a automática' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Tu foto del ramo' }).getByRole('button', {
        name: 'Usar como portada',
      }),
    ).toBeVisible();
    await expectFitsAt320(page, 'designer-versions');

    // L'elenco dei disegni mostra la miniatura della copertina.
    await page.goto('/app/las-camelias/builder');
    const row = page.getByRole('link', { name: new RegExp(name) });
    const thumb = row.locator('img');
    await expect(thumb).toHaveAttribute('src', /\/builder\/previews\/[0-9a-f-]{36}\?size=thumb$/);
    expect((await page.request.get((await thumb.getAttribute('src'))!)).status()).toBe(200);
    await expectFitsAt320(page, 'designer-list');

    // Il preventivo prende la copertina: l'immagine con l'IA, non la foto vera.
    // Riaperto, il disegno si apre sul passo «Listo».
    await page.goto(designUrl);
    await expect(page.getByRole('heading', { name: 'Tu diseño está listo' })).toBeVisible();
    await page.getByRole('link', { name: 'Crear cotización' }).click();
    await pickQuoteCustomer(page, 'Hotel Casa Fuentes');
    await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/);
    await expect(
      page.getByRole('img', { name: `Imagen ilustrativa del ramo «${name}»` }),
    ).toBeVisible();
    await expect(page.getByText('Foto de un ramo hecho por la florería.')).toHaveCount(0);

    // «Volver a automática»: torna la foto vera.
    await page.goto(`${designUrl}/versions`);
    await page.getByRole('button', { name: 'Volver a automática' }).click();
    await expect(page.getByText('La portada vuelve a ser automática')).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Tu foto del ramo' }).getByText('Portada automática'),
    ).toBeVisible();
  });
});
