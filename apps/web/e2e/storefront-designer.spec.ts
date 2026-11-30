import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { createProduct } from './support/catalog';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, uniqueEmail, waitForEmail } from './support/mailbox';
import { ownClientHeaders } from './support/network';
import { runSystemSql } from './support/sql';
import { closeStore, ensurePublishedWithOrders, pickOpenDay } from './support/store';

/**
 * Marketplace M9-1 «Disegna il tuo ramo» (ADR-092), dalle due parti:
 *  - il fiorista crea una rosa con la foto (lo sfondo si toglie da solo) e una carta a due colori,
 *    offre la rosa dalla sua pagina e la carta dal Catalogo, poi accende «Diseña tu ramo» nelle
 *    Impostazioni del negozio;
 *  - chi compra (a 320 px) apre «Diseña tu ramo» dalla vetrina, sceglie 6 rose e la carta rosa,
 *    vede il prezzo con l'armado, apre «Ver mi ramo» (senza conto: niente boceto), lo aggiunge al
 *    pedido, si registra e nel modulo vede il boceto; chiede 2 rami; il prezzo della rosa cambia
 *    mentre è nel modulo: il primo invio si ferma, la pagina si rilegge con il prezzo nuovo e il
 *    secondo invio passa;
 *  - la fioreria legge la riga del ramo con il boceto che ha visto il cliente (senza il link al
 *    Designer) e accetta.
 * Alla fine i prodotti si archiviano e «Diseña tu ramo» e la tienda tornano com'erano.
 */

const SHOP = '/app/las-camelias';
const ROSA = fileURLToPath(new URL('./fixtures/rosa.jpg', import.meta.url));

/** Un prodotto nuovo con la procedura guidata, poi la sua scheda. Restituisce l'ID. */
async function newItem(
  page: Page,
  input: {
    readonly type: string;
    readonly name: string;
    readonly price: string;
    readonly colors?: readonly string[];
  },
): Promise<string> {
  await page.goto(`${SHOP}/catalog/new`);
  await createProduct(page, input);
  await page.getByRole('link', { name: 'Saltar por ahora' }).click();
  await page.getByRole('link', { name: 'Ver el producto' }).click();
  await expect(page.getByRole('heading', { level: 1, name: input.name })).toBeVisible();
  const id = /catalog\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  expect(id).toBeTruthy();
  return id!;
}

/**
 * Una foto dalla scheda del prodotto; con `cutout` si aspetta che lo sfondo sia tolto. Carta, vasi e
 * nastri a più colori vogliono il colore della foto.
 */
async function addPhoto(
  page: Page,
  options: { readonly cutout: boolean; readonly color?: string },
) {
  const { cutout } = options;
  if (options.color) {
    await page.getByLabel('Color de la foto').selectOption({ label: options.color });
  }
  await page.getByRole('button', { name: 'Fotos', exact: true }).setInputFiles(ROSA);
  await page.getByRole('button', { name: 'Subir fotos' }).click();
  await expect(page.getByText('Se subió 1 foto')).toBeVisible();
  if (cutout) {
    const tiles = page.getByTestId('item-photos').getByRole('listitem');
    await expect(tiles.first()).toHaveAttribute('data-cutout', 'READY', { timeout: 20_000 });
  }
}

/** «Diseña tu ramo» acceso o spento nelle Impostazioni del negozio (idempotente). */
async function setDesigner(page: Page, on: boolean) {
  await page.goto(`${SHOP}/settings/store`);
  const card = page.getByTestId('store-designer');
  const box = card.getByRole('checkbox', { name: /Activar «Diseña tu ramo» en la tienda/ });
  if ((await box.isChecked()) === on) return;
  await box.setChecked(on);
  await card.getByRole('button', { name: 'Guardar «Diseña tu ramo»' }).click();
  await expect(page.getByText('«Diseña tu ramo» guardado.')).toBeVisible();
}

async function archiveItem(page: Page, itemId: string) {
  await page.goto(`${SHOP}/catalog/${itemId}`);
  await page.getByRole('button', { name: 'Archivar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archivar' }).click();
  await expect(page.getByText('Este producto está archivado.')).toBeVisible();
}

test.describe('marketplace M9-1: «Diseña tu ramo»', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('il fiorista offre gli articoli; chi compra disegna il ramo, vede il boceto e ordina', async ({
    page,
    browser,
  }) => {
    test.setTimeout(300_000);
    const stamp = Date.now();
    const rose = `Rosa Diseña ${stamp}`;
    const paper = `Papel Diseña ${stamp}`;
    await ensurePublishedWithOrders(page);

    // Il fiorista: la rosa con la foto senza sfondo, offerta dalla sua pagina.
    const roseId = await newItem(page, { type: 'CUT_FLOWER', name: rose, price: '35' });
    const offer = page.getByTestId('catalog-designer');
    await expect(offer.getByTestId('catalog-designer-problem')).toHaveText(
      'Agrega al menos una foto: los clientes eligen viendo las fotos.',
    );
    await addPhoto(page, { cutout: true });
    await offer.getByRole('button', { name: 'Ofrecer en «Diseña tu ramo»' }).click();
    await expect(page.getByText('Ahora se ofrece en «Diseña tu ramo».')).toBeVisible();
    await expect(offer.getByText('Ofrecido', { exact: true })).toBeVisible();

    // La carta a due colori, offerta dal Catalogo con la casella e «Ofrecer».
    const paperId = await newItem(page, {
      type: 'PACKAGING',
      name: paper,
      price: '25',
      colors: ['Rosa', 'Blanco'],
    });
    await addPhoto(page, { cutout: false, color: 'Rosa' });
    await page.goto(`${SHOP}/catalog?q=${encodeURIComponent(paper)}`);
    await page
      .getByRole('checkbox', { name: `Seleccionar ${paper}` })
      .first()
      .check();
    await page
      .getByTestId('catalog-bulk-bar')
      .getByRole('button', { name: 'Ofrecer en «Diseña tu ramo»' })
      .click();
    await expect(page.getByText('1 artículo ahora se ofrece en «Diseña tu ramo».')).toBeVisible();
    await page.goto(`${SHOP}/catalog?designer=yes&q=${encodeURIComponent(stamp)}`);
    // Le due righe (rosa e carta) con il segno, nella tabella dello schermo largo.
    await expect(page.getByRole('table').getByTestId('catalog-designer-badge')).toHaveCount(2);

    // «Diseña tu ramo» acceso: la scheda conta gli articoli offerti.
    await setDesigner(page, true);
    const counts = page.getByTestId('store-designer-counts');
    await expect(counts).toContainText('Flores');
    await expect(counts).toContainText('Papel y floreros');

    // Chi compra: dalla vetrina a «Diseña tu ramo», a 320 px.
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: ownClientHeaders(),
    });
    const shopper = await visitor.newPage();
    await shopper.goto('/f/las-camelias');
    const card = shopper.getByTestId('storefront-designer');
    await expect(card.getByRole('heading', { name: 'Diseña tu ramo' })).toBeVisible();
    await card.getByRole('link', { name: 'Diseñar mi ramo' }).click();
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/disena$/);
    await expect(shopper.getByRole('heading', { level: 1, name: 'Diseña tu ramo' })).toBeVisible();
    // Senza fiori non si vede il ramo.
    await expect(shopper.getByRole('button', { name: 'Ver mi ramo' })).toBeDisabled();
    for (let index = 0; index < 6; index += 1) {
      await shopper.getByRole('button', { name: `Una más de ${rose}` }).click();
    }
    await shopper.getByRole('button', { name: /Papel o florero/ }).click();
    await shopper.getByRole('button', { name: `Elegir ${paper}` }).click();
    await shopper.getByLabel('Color').selectOption({ label: 'Rosa' });
    const bar = shopper.getByTestId('designer-bar');
    await expect(bar).toContainText('6 flores');
    // 6 × 35 + 25 della carta + 50 di armado.
    await expect(bar.getByTestId('designer-total')).toHaveText('$285.00');
    await expectFitsAt320(shopper, 'storefront-designer');

    // «Ver mi ramo»: ricetta e totale dal server; senza conto, niente boceto.
    await bar.getByRole('link', { name: 'Ver mi ramo' }).click();
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/disena\/ramo$/);
    const recipe = shopper.getByTestId('design-recipe');
    await expect(recipe).toContainText(`6 × ${rose}`);
    await expect(recipe).toContainText(`1 × ${paper} (rosa)`);
    await expect(shopper.getByTestId('design-total')).toHaveText('$285.00');
    await expect(
      shopper.getByText('Entra a tu cuenta para ver el boceto de tu ramo.'),
    ).toBeVisible();
    await expectFitsAt320(shopper, 'storefront-design-review');

    // «Agregar al pedido» → registrazione → il modulo con il ramo e il boceto.
    await shopper.getByRole('button', { name: 'Agregar al pedido' }).click();
    await shopper.getByRole('link', { name: 'Regístrate' }).click();
    const email = uniqueEmail('disena');
    const password = 'una-clave-segura-789';
    await shopper.getByLabel('Nombre completo').fill('Inés Diseña');
    await shopper.getByLabel('Correo electrónico').fill(email);
    await shopper.getByLabel('Contraseña', { exact: true }).fill(password);
    await shopper.getByLabel('Confirma la contraseña').fill(password);
    await shopper.getByRole('button', { name: 'Crear cuenta' }).click();
    const verification = await waitForEmail(email, { subject: 'Confirma tu correo' });
    await shopper.goto(linkFrom(verification, '/api/auth/verify-email'));
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/pedido$/);
    const block = shopper.getByTestId('checkout-design');
    await expect(block.getByRole('heading', { name: 'Ramo personalizado' })).toBeVisible();
    await expect(block.getByTestId('checkout-design-recipe')).toContainText(`6 × ${rose}`);
    await expect(block.getByText('$285.00 por ramo')).toBeVisible();
    const sketch = block.getByRole('img', { name: 'Boceto de tu ramo' });
    await expect(sketch).toBeVisible();
    const sketchResponse = await shopper.request.get((await sketch.getAttribute('src'))!);
    expect(sketchResponse.status()).toBe(200);
    expect(sketchResponse.headers()['content-type']).toBe('image/png');
    await block.getByRole('button', { name: 'Un ramo más' }).click();
    await expect(block.getByTestId('checkout-design-bouquets')).toHaveText('2');
    await expectFitsAt320(shopper, 'checkout-design');

    // La rosa passa a $40 mentre chi compra è nel modulo: l'invio si ferma con il messaggio e la
    // pagina si rilegge da sola con il prezzo nuovo (revisione M9-1), poi il secondo invio passa.
    runSystemSql(`UPDATE "CatalogItem" SET "priceMinor" = 4000 WHERE id = '${roseId}'`);
    await shopper.getByRole('button', { name: 'Continuar' }).click();
    await shopper.getByRole('radio', { name: 'Recoger en la tienda' }).check();
    await pickOpenDay(shopper, 'Día para recoger');
    await shopper.getByRole('button', { name: 'Continuar' }).click();
    await shopper.getByRole('button', { name: 'Continuar' }).click();
    await shopper.getByLabel('Tu teléfono').fill('449 555 0188');
    await shopper.getByRole('button', { name: 'Enviar pedido' }).click();
    await expect(block.getByText(/^Tu ramo cambió/)).toBeVisible();
    // 6 × 40 + 25 della carta + 50 di armado; i rami restano 2.
    await expect(block.getByText('$315.00 por ramo')).toBeVisible();
    await expect(block.getByTestId('checkout-design-bouquets')).toHaveText('2');
    for (let index = 0; index < 3; index += 1) {
      await shopper.getByRole('button', { name: 'Continuar' }).click();
    }
    await shopper.getByRole('button', { name: 'Enviar pedido' }).click();
    await expect(shopper).toHaveURL(/\/pedido\/[\w-]+\?enviado=1$/);
    const number = /PED-\d+/.exec(
      (await shopper.getByRole('heading', { level: 1 }).textContent()) ?? '',
    )?.[0];
    expect(number).toBeTruthy();

    // La fioreria: la riga del ramo con il boceto del cliente, senza il link al Designer.
    await page.goto(`${SHOP}/orders?when=pending&q=${number!}`);
    await page.getByRole('link', { name: number! }).first().click();
    const description = `Ramo personalizado: 6 ${rose}, 1 ${paper} (rosa)`;
    await expect(page.getByText(`2 × ${description}`)).toBeVisible();
    await expect(page.getByTestId('order-line-recipe').first()).toHaveText(
      `Incluye: 6 × ${rose} y 1 × ${paper} (rosa)`,
    );
    // «Qué lleva» mostra il boceto salvato con l'ordine (privato della fioreria).
    const lineImage = page.getByRole('img', { name: description }).first();
    await expect(lineImage).toBeVisible();
    const lineImageResponse = await page.request.get((await lineImage.getAttribute('src'))!);
    expect(lineImageResponse.status()).toBe(200);
    expect(lineImageResponse.headers()['content-type']).toBe('image/png');
    await expect(page.getByRole('link', { name: 'Ver diseño' })).toHaveCount(0);
    await expect(page.getByText('$630.00').first()).toBeVisible();
    await page
      .getByTestId('online-pending')
      .getByRole('button', { name: 'Aceptar pedido' })
      .click();
    await expect(
      page.getByText('Pedido aceptado: le avisamos al cliente por correo.'),
    ).toBeVisible();
    await visitor.close();

    // Com'era per gli altri test.
    await setDesigner(page, false);
    for (const id of [roseId, paperId]) await archiveItem(page, id);
    await closeStore(page);
  });
});
