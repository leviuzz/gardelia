import { expect, test } from '@playwright/test';
import { createProduct } from './support/catalog';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, uniqueEmail, waitForEmail } from './support/mailbox';
import { ownClientHeaders } from './support/network';
import { closeStore, ensurePublishedWithOrders, sendOrder } from './support/store';

/**
 * Marketplace M2-1 «Tamaños e colori» (ADR-091), dalle due parti:
 *  - il fiorista mette nella ricetta la carta coreana con «El cliente elige el color», porta il ramo
 *    nel negozio e aggiunge il tamaño «Mediano» (una copia, con il suo prezzo); il principale si
 *    chiama «Chico»;
 *  - chi compra vede il ramo una volta («Desde», «Elegir»), apre l'indirizzo del tamaño (che porta
 *    alla pagina del principale con Mediano scelto), sceglie la carta rosa e ordina; da «Cambiar»
 *    cambia il colore senza raddoppiare il ramo e manda l'ordine;
 *  - la fioreria legge tamaño e colore nella riga, nella ricetta e nell'email del nuovo ordine;
 *  - chi compra annulla e «Pedir de nuevo» rimette tamaño e colore nel carrello.
 * Alla fine il ramo si archivia (con il suo tamaño) e la tienda torna chiusa per gli altri test.
 */

const OWNER_EMAIL = 'duena@lascamelias.test';

test.describe('marketplace M2-1: tamaños e colori', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('il fiorista aggiunge un tamaño e la carta a colore; chi compra sceglie, cambia e ordina', async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    const main = `Ramo Opciones ${Date.now()}`;
    const medium = `${main} · Mediano`;
    await ensurePublishedWithOrders(page);

    // Il fiorista: il ramo con la carta di cui il cliente sceglie il colore.
    await page.goto('/app/las-camelias/catalog/new');
    await createProduct(page, { type: 'BOUQUET', name: main, price: '590' });
    await page.getByRole('link', { name: 'Saltar por ahora' }).click();
    await page.getByRole('link', { name: 'Armar la receta' }).click();
    await page.getByLabel('Ingrediente', { exact: true }).selectOption({ label: 'Papel coreano' });
    await page.getByRole('button', { name: 'Agregar ingrediente' }).click();
    await expect(page.getByText('Ingrediente agregado')).toBeVisible();
    const lineOptions = page.getByTestId('recipe-line-options');
    await lineOptions.getByRole('checkbox', { name: 'El cliente elige el color' }).click();
    await expect(page.getByText('Guardado.')).toBeVisible();
    await expect(lineOptions).toContainText('El cliente elige entre: Rosa, Lila, Blanco, Negro.');
    await expect(
      lineOptions.getByRole('checkbox', { name: 'El cliente elige el color' }),
    ).toBeChecked();

    // Nel negozio, poi il tamaño Mediano: una copia con il suo prezzo, il principale è «Chico».
    await page.getByRole('checkbox', { name: /Mostrar en mi tienda en línea/ }).check();
    await page.getByRole('button', { name: 'Guardar cambios' }).click();
    await expect(page.getByText('Cambios guardados')).toBeVisible();
    const sizes = page.getByTestId('catalog-sizes');
    await expect(sizes).toContainText('Este producto tiene un solo tamaño.');
    await sizes.getByRole('button', { name: 'Agregar un tamaño' }).click();
    const addSize = page.getByRole('dialog');
    await addSize.getByLabel('Nombre del tamaño de este producto').fill('Chico');
    // L'asterisco dell'obbligatorio è nell'etichetta: il nome esatto si legge dal ruolo.
    await addSize.getByRole('textbox', { name: 'Nombre del tamaño', exact: true }).fill('Mediano');
    await expect(addSize.getByRole('radio', { name: /Una copia de este producto/ })).toBeChecked();
    await addSize.getByLabel('Precio del tamaño').fill('890');
    await addSize.getByRole('button', { name: 'Agregar tamaño' }).click();
    await expect(page.getByText('Tamaño agregado.')).toBeVisible();
    await expect(sizes.getByRole('listitem').filter({ hasText: 'Chico' })).toContainText(
      'Principal',
    );
    await expect(sizes.getByRole('listitem').filter({ hasText: 'Mediano' })).toContainText(
      '$890.00',
    );
    const mainUrl = page.url();
    const mainId = /catalog\/([0-9a-f-]{36})/.exec(mainUrl)?.[1];
    const mediumHref = await sizes.getByRole('link', { name: 'Mediano' }).getAttribute('href');
    const mediumId = /catalog\/([0-9a-f-]{36})/.exec(mediumHref ?? '')?.[1];
    expect(mainId).toBeTruthy();
    expect(mediumId).toBeTruthy();

    // Il tamaño: nome e negozio li decide il principale; la ricetta copiata tiene la casella.
    await page.goto(mediumHref!);
    await expect(page.getByRole('heading', { level: 1, name: medium })).toBeVisible();
    await expect(page.getByTestId('catalog-size-of')).toContainText(
      `Es el tamaño «Mediano» de «${main}»`,
    );
    await expect(page.getByRole('checkbox', { name: /Mostrar en mi tienda en línea/ })).toHaveCount(
      0,
    );
    await expect(
      page.getByTestId('recipe-line-options').getByRole('checkbox', {
        name: 'El cliente elige el color',
      }),
    ).toBeChecked();
    await page.goto(`/app/las-camelias/catalog?q=${encodeURIComponent(main)}`);
    const table = page.getByRole('table');
    await expect(table.getByText('2 tamaños')).toBeVisible();
    await expect(table.getByText(`Tamaño de ${main}`)).toBeVisible();

    // Chi compra: il ramo una volta, «Desde» il prezzo più basso, e «Elegir».
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: ownClientHeaders(),
    });
    const shopper = await visitor.newPage();
    await shopper.goto('/f/las-camelias');
    await shopper.getByRole('searchbox', { name: 'Buscar en la tienda' }).fill(main);
    await shopper.getByRole('button', { name: 'Buscar' }).click();
    const storefront = shopper.getByTestId('storefront');
    await expect(storefront.getByText(main, { exact: true })).toHaveCount(1);
    await expect(storefront.getByText('Desde $590.00')).toBeVisible();
    await expect(
      storefront.getByRole('link', { name: `Elegir el tamaño de ${main}` }),
    ).toBeVisible();

    // L'indirizzo del tamaño porta alla pagina del principale con Mediano scelto.
    await shopper.goto(`/f/las-camelias/p/${mediumId}`);
    await expect(shopper).toHaveURL(
      new RegExp(`/f/las-camelias/p/${mainId}\\?tamano=${mediumId}$`),
    );
    await expect(shopper.getByRole('heading', { level: 1, name: main })).toBeVisible();
    await expect(shopper.getByTestId('item-price')).toHaveText('$890.00');
    const sizeChips = shopper.getByTestId('item-sizes');
    await expect(sizeChips.getByRole('link', { name: /Mediano/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await sizeChips.getByRole('link', { name: /Chico/ }).click();
    await expect(shopper).toHaveURL(new RegExp(`\\?tamano=${mainId}$`));
    await expect(shopper.getByTestId('item-price')).toHaveText('$590.00');
    await sizeChips.getByRole('link', { name: /Mediano/ }).click();
    await expect(shopper.getByTestId('item-price')).toHaveText('$890.00');
    // Il link su WhatsApp apre lo stesso tamaño del testo (revisione M2).
    await expect(shopper.getByRole('link', { name: 'Pedir por WhatsApp' })).toHaveAttribute(
      'href',
      new RegExp(`tamano%3D${mediumId}`),
    );
    await expectFitsAt320(shopper, 'product-sizes');

    // La carta rosa, poi «Pedir ahora»: si registra e arriva al modulo con le scelte.
    const paper = shopper.getByRole('group', { name: 'Color: Papel coreano' });
    await expect(paper.getByRole('radio', { name: 'Que elija la florería' })).toBeChecked();
    // Le scelte sono etichette con il campione del colore: si tocca il nome.
    await paper.getByText('Rosa', { exact: true }).click();
    await expect(paper.getByRole('radio', { name: 'Rosa' })).toBeChecked();
    await shopper.getByRole('button', { name: 'Pedir ahora' }).click();
    await shopper.getByRole('link', { name: 'Regístrate' }).click();
    const email = uniqueEmail('opciones');
    const password = 'una-clave-segura-789';
    await shopper.getByLabel('Nombre completo').fill('Inés Opciones');
    await shopper.getByLabel('Correo electrónico').fill(email);
    await shopper.getByLabel('Contraseña', { exact: true }).fill(password);
    await shopper.getByLabel('Confirma la contraseña').fill(password);
    await shopper.getByRole('button', { name: 'Crear cuenta' }).click();
    const verification = await waitForEmail(email, { subject: 'Confirma tu correo' });
    await shopper.goto(linkFrom(verification, '/api/auth/verify-email'));
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/pedido$/);
    await expect(shopper.getByRole('spinbutton', { name: medium })).toHaveValue('1');
    await expect(shopper.getByTestId('checkout-choices')).toHaveText('Papel coreano (rosa)');

    // «Cambiar»: la stessa scatola aggiorna colore e quantità, senza sommare un secondo ramo.
    await shopper.getByRole('link', { name: 'Cambiar' }).click();
    await expect(shopper).toHaveURL(new RegExp(`\\?tamano=${mediumId}$`));
    await expect(paper.getByRole('radio', { name: 'Rosa' })).toBeChecked();
    await paper.getByText('Blanco', { exact: true }).click();
    await expect(paper.getByRole('radio', { name: 'Blanco' })).toBeChecked();
    await shopper.getByRole('button', { name: 'Actualizar mi pedido' }).click();
    await expect(shopper.getByText('Actualizamos tu pedido.')).toBeVisible();
    await shopper.goto('/f/las-camelias/pedido');
    await expect(shopper.getByRole('spinbutton', { name: medium })).toHaveValue('1');
    await expect(shopper.getByTestId('checkout-choices')).toHaveText('Papel coreano (blanco)');
    const number = await sendOrder(shopper, 'PICKUP');

    // La fioreria: tamaño e colore nell'email, nella riga e nella ricetta di chi arma il ramo.
    const description = `${medium} — Papel coreano (blanco)`;
    const newOrder = await waitForEmail(OWNER_EMAIL, {
      subject: `Nuevo pedido en línea ${number}`,
    });
    expect(newOrder.text).toContain(description);
    await page.goto(`/app/las-camelias/orders?when=pending&q=${number}`);
    await page.getByRole('link', { name: number }).first().click();
    await expect(page.getByText(description).first()).toBeVisible();
    await expect(page.getByTestId('order-line-recipe')).toContainText('1 × Papel coreano (blanco)');

    // Chi compra annulla e «Pedir de nuevo» rimette il tamaño con il colore scelto.
    await shopper.goto('/cuenta');
    const waiting = shopper.getByRole('listitem').filter({ hasText: number }).first();
    await waiting.getByRole('button', { name: 'Cancelar pedido' }).click();
    await shopper
      .getByRole('dialog')
      .getByRole('button', { name: 'Sí, cancelar el pedido' })
      .click();
    await expect(shopper.getByText('Pedido cancelado.')).toBeVisible();
    await shopper
      .getByRole('link', { name: new RegExp(number) })
      .first()
      .click();
    await expect(shopper).toHaveURL(/\/cuenta\/pedidos\/[0-9a-f-]{36}$/);
    await expect(shopper.getByText(description).first()).toBeVisible();
    await shopper
      .getByTestId('buyer-reorder')
      .getByRole('button', { name: 'Pedir de nuevo' })
      .click();
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/pedido\?repetido=1/);
    await expect(shopper.getByRole('spinbutton', { name: medium })).toHaveValue('1');
    await expect(shopper.getByTestId('checkout-choices')).toHaveText('Papel coreano (blanco)');
    await visitor.close();

    // Archiviando il principale si archivia anche il tamaño; la tienda torna chiusa.
    await page.goto(mainUrl);
    await page.getByRole('button', { name: 'Archivar' }).click();
    const archive = page.getByRole('dialog');
    await expect(archive).toContainText('También se archiva su tamaño.');
    await archive.getByRole('button', { name: 'Archivar' }).click();
    await expect(page.getByText('Este producto está archivado.')).toBeVisible();
    await page.goto(mediumHref!);
    await expect(page.getByText('Este producto está archivado.')).toBeVisible();
    await closeStore(page);
  });
});
