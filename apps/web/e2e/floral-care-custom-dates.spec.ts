import { expect, test, type Page } from '@playwright/test';
import {
  addSlot,
  archiveSlot,
  dayInShop,
  expectFitsAt320,
  saveOffer,
  SHOP,
} from './support/floral-care';
import { waitForEmail } from './support/mailbox';
import { closeStore, ensurePublishedWithOrders, newBuyer } from './support/store';

/**
 * Marketplace M6-2b «Date scelte a mano» (ADR-090), dalle due parti:
 *  - il fiorista crea un contratto con 3 date scelte una per una (con la fascia e il posto di quel
 *    giorno), lo conferma (una visita per data) e poi «Agregar fechas» con l'avviso al cliente;
 *  - chi compra prenota dalla vetrina con «Fechas que tú eliges» (2 date) e vede il totale; la
 *    fioreria accetta e il contratto parte con una visita per data.
 * Alla fine le fasce nuove si archiviano, il servizio torna spento e la tienda chiusa, come per gli
 * altri test (la fioreria demo ha al massimo 40 fasce attive).
 */

/** «Fechas elegidas» fra le frequenze offerte (idempotente). */
async function offerDates(page: Page): Promise<void> {
  await page.goto(`${SHOP}/settings/floral-care`);
  await page.getByRole('checkbox', { name: /Fechas elegidas/ }).check();
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Tarifas guardadas', { exact: true })).toBeVisible();
}

/** Una data nel calendario delle date: il giorno, la fascia con posto, «Agregar fecha». */
async function pickDate(page: Page, prefix: string, day: string, time: string): Promise<void> {
  const before = await page.getByTestId(`${prefix}-date`).count();
  await page.getByTestId(`${prefix}-day`).fill(day);
  const slot = page.getByRole('radio', { name: new RegExp(time) });
  await expect(slot).toBeEnabled();
  await slot.check();
  await page.getByTestId(`${prefix}-add`).click();
  await expect(page.getByTestId(`${prefix}-date`)).toHaveCount(before + 1);
}

async function setCareService(page: Page, on: boolean): Promise<void> {
  await page.goto(`${SHOP}/settings/store/services`);
  await page.getByTestId('service-row-care').getByRole('link', { name: 'Editar' }).click();
  const toggle = page.getByTestId('service-publish');
  const isOn = (await toggle.textContent())?.includes('Quitar de la tienda') ?? false;
  if (isOn !== on) {
    await toggle.click();
    await expect(
      page.getByText(on ? 'El servicio ya está en tu tienda' : 'Quitaste el servicio de tu tienda'),
    ).toBeVisible();
  }
}

test.describe('date scelte a mano (M6-2b)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test('contratto con 3 date: una visita per data; poi «Agregar fechas»', async ({ page }) => {
    await saveOffer(page, '24');
    await offerDates(page);
    const first = dayInShop(3);
    const second = dayInShop(10);
    const other = dayInShop(5);
    const weekly = await addSlot(page, first);
    const later = await addSlot(page, other);

    const stamp = Date.now();
    await page.goto(`${SHOP}/customers/new`);
    await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill(`Hotel Fechas ${stamp}`);
    await page.getByRole('button', { name: 'Crear cliente' }).click();
    await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}\?created=1$/);
    await page.getByRole('button', { name: 'Agregar dirección' }).click();
    await page.getByRole('textbox', { name: 'Calle y número' }).fill('Av. Universidad 100');
    await page.getByRole('textbox', { name: 'Código postal' }).fill('20000');
    await page.getByRole('textbox', { name: 'Municipio o alcaldía' }).fill('Aguascalientes');
    await page.getByRole('button', { name: 'Agregar dirección' }).click();
    await expect(page.getByText('Dirección agregada')).toBeVisible();
    await page.getByRole('link', { name: 'Nuevo contrato' }).click();

    // «Fechas elegidas»: niente fasce né primo giorno, il calendario delle date.
    await page.getByRole('radio', { name: /Fechas elegidas/ }).check();
    await expect(page.getByRole('textbox', { name: 'Primer día' })).toHaveCount(0);
    await pickDate(page, 'contract-custom', first, weekly.time);
    await pickDate(page, 'contract-custom', second, weekly.time);
    await pickDate(page, 'contract-custom', other, later.time);
    await expect(page.getByTestId('contract-custom-count')).toHaveText('3 fechas elegidas');
    await expectFitsAt320(page, 'contract-dates');
    await page.getByRole('button', { name: 'Crear borrador' }).click();
    await expect(page).toHaveURL(/\/subscriptions\/[0-9a-f-]{36}\?created=1$/);
    const contractUrl = page.url().replace('?created=1', '');
    await expect(page.getByTestId('care-contract-dates').getByRole('listitem')).toHaveCount(3);

    await page.getByRole('button', { name: 'Agregar plantas' }).click();
    const plants = page.getByRole('dialog');
    await plants.getByLabel('Nombre').fill('Potos en jardinera');
    await plants.getByLabel('Cantidad').fill('4');
    await plants.getByRole('radio', { name: 'Mediana' }).check();
    await plants.getByRole('button', { name: 'Agregar plantas' }).click();
    await expect(page.getByText('Plantas agregadas')).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar contrato' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Contrato confirmado: 3 visitas agendadas.')).toBeVisible();
    await expect(page.getByTestId('care-dates-months')).toBeVisible();

    // «Agregar fechas»: le visite nascono subito, con «Sí, avisé al cliente».
    await page.goto(contractUrl);
    await page.getByTestId('care-add-dates').click();
    const dialog = page.getByRole('dialog');
    await pickDate(page, 'add-dates', dayInShop(17), weekly.time);
    await dialog.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
    await dialog.getByRole('button', { name: 'Agregar fechas' }).click();
    await expect(page.getByText('1 visita agregada.')).toBeVisible();
    await expectFitsAt320(page, 'contract-dates-added');
    await archiveSlot(page, weekly.label);
    await archiveSlot(page, later.label);
  });

  test('prenotazione dalla vetrina con 2 date: la fioreria accetta, una visita per data', async ({
    page,
    browser,
  }) => {
    await ensurePublishedWithOrders(page);
    await saveOffer(page, '24');
    await offerDates(page);
    const first = dayInShop(4);
    const second = dayInShop(11);
    const slot = await addSlot(page, first);
    await setCareService(page, true);

    const { visitor, shopper, email } = await newBuyer(browser, 'Rosa Fechas', 'fechas');
    try {
      await shopper.goto('/f/las-camelias');
      await shopper
        .getByRole('link', { name: /Floral Care/ })
        .first()
        .click();
      const form = shopper.getByTestId('care-booking-fields');
      await expect(form).toBeVisible();
      await shopper.getByLabel('Calle y número').fill('Av. Las Américas 120');
      await shopper.getByLabel('Colonia').fill('La Fuente');
      await shopper.getByLabel('Código postal').fill('20239');
      await shopper.getByLabel('Municipio o alcaldía').fill('Aguascalientes');
      await form.getByLabel('Chicas').fill('3');
      await form.getByLabel('¿Cada cuánto?').selectOption({ label: 'Fechas que tú eliges' });
      await expect(shopper.getByTestId('care-booking-dates-section')).toBeVisible();
      await pickDate(shopper, 'care-booking', first, slot.time);
      await pickDate(shopper, 'care-booking', second, slot.time);
      // Il prezzo dal server: a visita e il totale delle due date.
      await expect(shopper.getByTestId('care-booking-price')).toContainText('2 fechas');
      await expectFitsAt320(shopper, 'care-booking-dates');
      const terms = shopper.getByRole('checkbox', { name: 'Acepto los términos de la florería' });
      if ((await terms.count()) > 0) await terms.check();
      await shopper.getByLabel('Tu teléfono').fill('449 555 0177');
      await shopper.getByRole('button', { name: 'Enviar solicitud' }).click();
      await expect(shopper).toHaveURL(/\/cuenta\/solicitudes\/[0-9a-f-]{36}/);
      await expect(shopper.getByTestId('buyer-care-dates').getByRole('listitem')).toHaveCount(2);
      const received = await waitForEmail(email, { subject: 'Recibimos tu solicitud SOL-' });
      const code = /SOL-\d+/.exec(received.subject)?.[0];
      expect(code).toBeTruthy();

      await page.goto(`${SHOP}/requests`);
      await page
        .getByRole('link', { name: new RegExp(code!) })
        .first()
        .click();
      await expect(page.getByTestId('request-care-dates').getByRole('listitem')).toHaveCount(2);
      await page.getByTestId('request-care-accept').click();
      await expect(page).toHaveURL(/\/subscriptions\/[0-9a-f-]{36}$/);
      await expect(page.getByTestId('care-dates-months')).toBeVisible();
    } finally {
      await visitor.close();
      await archiveSlot(page, slot.label);
      await setCareService(page, false);
      await closeStore(page);
    }
  });
});
