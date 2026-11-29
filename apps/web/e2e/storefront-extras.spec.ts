import { expect, test, type Page } from '@playwright/test';
import { createProduct } from './support/catalog';
import {
  addSlot,
  archiveSlot,
  dayInShop,
  expectFitsAt320,
  saveOffer,
  setCareService,
} from './support/floral-care';
import { linkFrom, uniqueEmail, waitForEmail } from './support/mailbox';
import { ownClientHeaders } from './support/network';
import { closeStore, ensurePublishedWithOrders, sendOrder } from './support/store';

/**
 * Marketplace M2-2 «Complementi, confezione e Floral Care» (ADR-091), dalle due parti:
 *  - il fiorista mette un florero nel negozio e lo propone come complemento di un ramo, accende
 *    «Ármalo en ramo» a $80 con la carta coreana (il cliente sceglie il colore) e offre Floral
 *    Care in vetrina;
 *  - chi compra (a 320 px) vede il florero fra i «Complementos» del ramo, chiede 6 rose a stelo
 *    confezionate con la carta rosa (con meno di 3 steli non si può), aggiunge il florero da «Agrega
 *    a tu pedido» e ordina: il totale conta la confezione; «¡Listo!» invita a Floral Care;
 *  - la fioreria legge la riga della confezione nell'ordine, lo accetta, e l'email di chi compra
 *    invita a Floral Care.
 * Alla fine i prodotti si archiviano e confezione, Floral Care e tienda tornano com'erano.
 */

const SHOP = '/app/las-camelias';

/** Un prodotto nuovo con la procedura guidata, poi la sua scheda; nel negozio. Restituisce l'ID. */
async function newOnlineProduct(
  page: Page,
  input: { readonly type: string; readonly name: string; readonly price: string },
): Promise<string> {
  await page.goto(`${SHOP}/catalog/new`);
  await createProduct(page, input);
  await page.getByRole('link', { name: 'Saltar por ahora' }).click();
  await page
    .getByRole('link', { name: input.type === 'BOUQUET' ? 'Armar la receta' : 'Ver el producto' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: input.name })).toBeVisible();
  await page.getByRole('checkbox', { name: /Mostrar en mi tienda en línea/ }).check();
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByText('Cambios guardados')).toBeVisible();
  const id = /catalog\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  expect(id).toBeTruthy();
  return id!;
}

async function archiveProduct(page: Page, itemId: string) {
  await page.goto(`${SHOP}/catalog/${itemId}`);
  await page.getByRole('button', { name: 'Archivar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archivar' }).click();
  await expect(page.getByText('Este producto está archivado.')).toBeVisible();
}

/** «Ármalo en ramo» acceso con prezzo e carta, o spento (idempotente). */
async function setArrange(page: Page, on: boolean) {
  await page.goto(`${SHOP}/settings/store`);
  const card = page.getByTestId('store-arrange');
  await card.getByRole('checkbox', { name: /Ofrecer «Ármalo en ramo»/ }).setChecked(on);
  if (on) {
    await card.getByLabel('Precio por ramo').fill('80');
    await card.getByLabel('Papel', { exact: true }).selectOption({ label: 'Papel coreano' });
    await expect(card.getByTestId('store-arrange-colors')).toHaveText(
      'Tu cliente elige el color: Rosa, Lila, Blanco, Negro.',
    );
  }
  await card.getByRole('button', { name: 'Guardar «Ármalo en ramo»' }).click();
  await expect(page.getByText('«Ármalo en ramo» guardado.')).toBeVisible();
}

test.describe('marketplace M2-2: complementi, confezione e Floral Care', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('il fiorista propone un florero e la confezione; chi compra li aggiunge e ordina', async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const stamp = Date.now();
    const bouquet = `Ramo Extras ${stamp}`;
    const vase = `Florero Extras ${stamp}`;
    const rose = `Rosa Extras ${stamp}`;
    await ensurePublishedWithOrders(page);

    // Il fiorista: il florero e le rose nel negozio; il ramo propone il florero.
    const vaseId = await newOnlineProduct(page, { type: 'CONTAINER', name: vase, price: '250' });
    // Un florero non ha complementi suoi.
    await expect(page.getByTestId('catalog-extras')).toHaveCount(0);
    const roseId = await newOnlineProduct(page, { type: 'CUT_FLOWER', name: rose, price: '35' });
    const bouquetId = await newOnlineProduct(page, {
      type: 'BOUQUET',
      name: bouquet,
      price: '590',
    });
    const extras = page.getByTestId('catalog-extras');
    await expect(extras).toContainText('Aún no hay complementos.');
    await extras.getByRole('button', { name: 'Agregar complemento' }).click();
    const addExtra = page.getByRole('dialog');
    await addExtra
      .getByRole('combobox', { name: /Complemento/ })
      .selectOption({ label: `${vase} · Florero o maceta` });
    await addExtra.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(page.getByText('Complemento agregado.')).toBeVisible();
    await expect(extras.getByRole('link', { name: vase })).toBeVisible();

    // «Ármalo en ramo» a $80 con la carta coreana; Floral Care in vetrina.
    await setArrange(page, true);
    await saveOffer(page, '24');
    const slot = await addSlot(page, dayInShop(3));
    await setCareService(page, true);

    // Chi compra: il ramo con il florero fra i complementi (anche a 320 px).
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: ownClientHeaders(),
    });
    const shopper = await visitor.newPage();
    await shopper.goto(`/f/las-camelias/p/${bouquetId}`);
    const complements = shopper.getByTestId('item-extras');
    await expect(complements.getByRole('heading', { name: 'Complementos' })).toBeVisible();
    await expect(complements.getByText(vase)).toBeVisible();
    await expect(complements.getByText('$250.00')).toBeVisible();
    await expectFitsAt320(shopper, 'product-extras');
    await shopper.getByRole('button', { name: 'Agregar al pedido' }).click();
    await expect(shopper.getByText('Agregado a tu pedido.')).toBeVisible();

    // Le rose a stelo confezionate: con un tallo solo non si può, con 6 sì, in carta rosa.
    await shopper.goto(`/f/las-camelias/p/${roseId}`);
    const arrange = shopper.getByTestId('product-arrange');
    await expect(arrange).toContainText('Ármalo en ramo (+ $80.00)');
    await expect(arrange).toContainText('Desde 3 tallos.');
    await arrange.getByRole('checkbox').check();
    await expect(arrange.getByRole('alert')).toHaveText(
      'Para armarlo en ramo elige al menos 3 tallos.',
    );
    await expect(shopper.getByRole('button', { name: 'Pedir ahora' })).toBeDisabled();
    await shopper.getByLabel('Cantidad').fill('6');
    await expect(arrange.getByRole('alert')).toHaveCount(0);
    const paper = arrange.getByRole('group', { name: 'Color del papel' });
    await expect(paper.getByRole('radio', { name: 'Que elija la florería' })).toBeChecked();
    // Le scelte sono etichette con il campione del colore: si tocca il nome.
    await paper.getByText('Rosa', { exact: true }).click();
    await expect(paper.getByRole('radio', { name: 'Rosa' })).toBeChecked();
    await expectFitsAt320(shopper, 'product-arrange');
    await shopper.getByRole('button', { name: 'Pedir ahora' }).click();
    await shopper.getByRole('link', { name: 'Regístrate' }).click();
    const email = uniqueEmail('complementos');
    const password = 'una-clave-segura-789';
    await shopper.getByLabel('Nombre completo').fill('Rocío Complementos');
    await shopper.getByLabel('Correo electrónico').fill(email);
    await shopper.getByLabel('Contraseña', { exact: true }).fill(password);
    await shopper.getByLabel('Confirma la contraseña').fill(password);
    await shopper.getByRole('button', { name: 'Crear cuenta' }).click();
    const verification = await waitForEmail(email, { subject: 'Confirma tu correo' });
    await shopper.goto(linkFrom(verification, '/api/auth/verify-email'));
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/pedido$/);

    // Il modulo: il ramo e le rose confezionate; il florero in «Agrega a tu pedido».
    await expect(shopper.getByRole('spinbutton', { name: bouquet })).toHaveValue('1');
    await expect(shopper.getByRole('spinbutton', { name: rose })).toHaveValue('6');
    const roseArrange = shopper.getByTestId('checkout-arrange');
    await expect(roseArrange.getByRole('checkbox', { name: /Ármalo en ramo/ })).toBeChecked();
    await expect(roseArrange.getByLabel('Color del papel')).toHaveValue('pink');
    const suggested = shopper.getByTestId('checkout-suggested');
    await expect(suggested.getByRole('heading', { name: 'Agrega a tu pedido' })).toBeVisible();
    await suggested.getByRole('button', { name: `Uno más de ${vase}` }).click();
    await expect(shopper.getByRole('spinbutton', { name: vase })).toHaveValue('1');
    // 590 + 250 + 6 × 35 + 80 della confezione.
    await expect(shopper.getByText('$1,130.00').first()).toBeVisible();
    await expectFitsAt320(shopper, 'checkout-extras');
    const number = await sendOrder(shopper, 'PICKUP');

    // «¡Listo!»: l'invito a Floral Care della fioreria.
    const upsell = shopper.getByTestId('order-care-upsell');
    await expect(upsell).toContainText('¿Tienes plantas? Te las cuidamos');
    await expect(upsell.getByRole('link', { name: 'Conocer Floral Care' })).toHaveAttribute(
      'href',
      /\/f\/las-camelias\/servicios\/[0-9a-f-]{36}$/,
    );

    // La fioreria: la riga della confezione sotto le rose, poi accetta; l'email invita a Floral Care.
    await page.goto(`${SHOP}/orders?when=pending&q=${number}`);
    await page.getByRole('link', { name: number }).first().click();
    await expect(page.getByText(`Armado en ramo · ${rose} · papel rosa`).first()).toBeVisible();
    await page
      .getByTestId('online-pending')
      .getByRole('button', { name: 'Aceptar pedido' })
      .click();
    await expect(
      page.getByText('Pedido aceptado: le avisamos al cliente por correo.'),
    ).toBeVisible();
    const accepted = await waitForEmail(email, { subject: `aceptó tu pedido ${number}` });
    expect(accepted.text).toContain('¿Tienes plantas?');
    expect(accepted.text).toContain('/f/las-camelias/servicios/');
    await visitor.close();

    // Com'era per gli altri test.
    await setCareService(page, false);
    await archiveSlot(page, slot.label);
    await setArrange(page, false);
    for (const id of [bouquetId, roseId, vaseId]) await archiveProduct(page, id);
    await closeStore(page);
  });
});
