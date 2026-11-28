import { expect, test, type Page } from '@playwright/test';
import { addSlot, dayInShop, expectFitsAt320, saveOffer, SHOP } from './support/floral-care';
import { waitForEmail } from './support/mailbox';
import { closeStore, ensurePublishedWithOrders, newBuyer } from './support/store';

/**
 * Marketplace M6-1 «Prenota Floral Care» (ADR-090), dalle due parti:
 *  - la fioreria ha l'offerta di Floral Care (tarifas e un horario) e il servizio in vetrina;
 *  - chi compra apre «Floral Care» dalla vetrina, dichiara le piante, sceglie l'orario «Disponible»
 *    e vede il prezzo subito; manda la prenotazione e la trova nel conto;
 *  - la fioreria la apre in «Solicitudes» e la accetta: il contratto parte da solo;
 *  - chi compra riceve l'email e apre «Mi Floral Care» dalla sua prenotazione.
 * Alla fine il servizio torna spento e la tienda chiusa, come per gli altri test.
 */

/** Il servizio Floral Care dalle Impostazioni, acceso o spento (idempotente). */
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

test.describe('reservar Floral Care desde la tienda (M6-1)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test('el cliente reserva con el precio al momento y la florería la acepta: empieza el contrato', async ({
    page,
    browser,
  }) => {
    await ensurePublishedWithOrders(page);
    // L'offerta di Floral Care: tariffe e un orario fra tre giorni.
    await saveOffer(page, '24');
    const slot = await addSlot(page, dayInShop(3));
    await setCareService(page, true);

    // Chi compra: si registra e apre Floral Care dalla vetrina.
    const { visitor, shopper, email } = await newBuyer(browser, 'Lucía Plantas', 'reserva');
    try {
      await shopper.goto('/f/las-camelias');
      await shopper
        .getByRole('link', { name: /Floral Care/ })
        .first()
        .click();
      const form = shopper.getByTestId('care-booking-fields');
      await expect(form).toBeVisible();
      await expect(shopper.getByTestId('care-booking-from')).toContainText('Desde');

      await shopper.getByLabel('Calle y número').fill('Av. Las Américas 120');
      await shopper.getByLabel('Colonia').fill('La Fuente');
      await shopper.getByLabel('Código postal').fill('20239');
      await shopper.getByLabel('Municipio o alcaldía').fill('Aguascalientes');
      await form.getByLabel('Chicas').fill('5');
      await form.getByLabel('Medianas').fill('2');
      const option = shopper
        .getByTestId('care-booking-slots')
        .locator('label')
        .filter({ hasText: slot.label });
      await expect(option.getByTestId('care-slot-availability')).toHaveText('Disponible');
      await option.locator('input').check();
      // Il prezzo arriva dal server: visita + cura per misura.
      await expect(shopper.getByTestId('care-booking-per-visit')).toContainText('por visita');
      await expect(shopper.getByTestId('care-booking-first-visit')).toBeVisible();
      await expectFitsAt320(shopper, 'care-booking-fields');
      const terms = shopper.getByRole('checkbox', { name: 'Acepto los términos de la florería' });
      if ((await terms.count()) > 0) await terms.check();
      await shopper.getByLabel('Tu teléfono').fill('449 555 0177');
      await shopper.getByRole('button', { name: 'Enviar solicitud' }).click();
      await expect(shopper).toHaveURL(/\/cuenta\/solicitudes\/[0-9a-f-]{36}/);
      const booking = shopper.getByTestId('buyer-care-booking');
      await expect(booking).toBeVisible();
      await expect(shopper.getByTestId('buyer-care-price')).toContainText('por visita');
      await expect(shopper.getByTestId('request-status')).toHaveText('Enviada');
      const requestUrl = shopper.url();
      const received = await waitForEmail(email, { subject: 'Recibimos tu solicitud SOL-' });
      const number = /SOL-\d+/.exec(received.subject)?.[0];
      expect(number).toBeTruthy();

      // La fioreria: la prenotazione in «Solicitudes», «Aceptar la reserva».
      await page.goto(`${SHOP}/requests`);
      await page
        .getByRole('link', { name: new RegExp(number!) })
        .first()
        .click();
      const card = page.getByTestId('request-care-booking');
      await expect(card).toBeVisible();
      await expect(page.getByTestId('request-care-slots')).toContainText(slot.time);
      await expect(page.getByTestId('request-prepare-quote')).toHaveCount(0);
      await expectFitsAt320(page, 'request-care-booking');
      await page.getByTestId('request-care-accept').click();
      await expect(page).toHaveURL(/\/subscriptions\/[0-9a-f-]{36}$/);
      await expect(page.getByText('Plantas chicas')).toBeVisible();

      // Chi compra: l'email e «Ver mi Floral Care».
      const mail = await waitForEmail(email, { subject: 'aceptó tu reserva de Floral Care' });
      expect(mail.text).toContain('por visita');
      await shopper.goto(requestUrl);
      await expect(shopper.getByTestId('request-status')).toHaveText('Floral Care en curso');
      await shopper.getByTestId('buyer-care-contract').click();
      await expect(shopper).toHaveURL(/\/cuenta\/floral-care\/[0-9a-f-]{36}$/);
    } finally {
      await visitor.close();
      await setCareService(page, false);
      await closeStore(page);
    }
  });
});
