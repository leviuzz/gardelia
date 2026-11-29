import { expect, test } from '@playwright/test';
import {
  SHOP,
  acceptInviteAsNewPerson,
  addSlot,
  archiveSlot,
  createConfirmedContract,
  dayInShop,
  endContract,
  expectFitsAt320,
  inviteFromContract,
  saveAssistantOffer,
  saveOffer,
  setCareService,
} from './support/floral-care';
import { uniqueEmail } from './support/mailbox';
import { closeStore, ensurePublishedWithOrders, newBuyer } from './support/store';

/**
 * Marketplace M6-3a «L'offerta, il contratto e il canone» (ADR-085, ADR-090), con l'assistente
 * simulato e i crediti della fioreria dal seed:
 *  - la proprietaria scrive la sua offerta in Ajustes → Floral Care (2 consultas al mese per $49,
 *    il pacchetto tutto o niente);
 *  - un contratto con la casella «Asistente de plantas»: alla conferma arrivano le 2 consultas del
 *    mese, e la persona invitata le vede in Mi Floral Care con il canone;
 *  - «Quitar el asistente» e «Activar el asistente» chiedono «Sí, avisé al cliente», e le consultas
 *    di un mese arrivano una volta sola;
 *  - una prenotazione dalla vetrina con l'assistente: il canone nel riepilogo, la fioreria la
 *    accetta e il contratto parte con le consultas del mese.
 * Il canone nell'addebito (nel primo addebito del mese o dopo) lo provano i test di integrazione.
 * Alla fine l'offerta si toglie, i contratti finiscono e gli orari si archiviano.
 */
test.describe('Floral Care: el Asistente de plantas con el precio de la florería', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(240_000);

  test('la oferta en Ajustes, el contrato con el asistente y las consultas del mes', async ({
    page,
    browser,
  }) => {
    const stamp = Date.now();
    const tomorrow = dayInShop(1);
    await saveOffer(page, '24');

    // L'offerta: il pacchetto vuole anche il prezzo (tutto o niente).
    await page.goto(`${SHOP}/settings/floral-care`);
    const form = page.getByTestId('assistant-offer-form');
    await form.getByTestId('assistant-offer-offered').check();
    await form.getByLabel('Consultas incluidas cada mes').fill('2');
    await form.getByLabel(/Precio al mes/).fill('49');
    await form.getByLabel('Paquete: cuántas consultas').fill('10');
    await form.getByLabel(/Precio del paquete/).fill('');
    await form.getByRole('button', { name: 'Guardar oferta' }).click();
    await expect(form.getByText('Este campo es obligatorio.')).toBeVisible();
    await saveAssistantOffer(page, { monthly: '2', fee: '49', packCredits: '10', packPrice: '99' });
    await expect(form.getByLabel('Consultas incluidas cada mes')).toHaveValue('2');
    await expectFitsAt320(page, 'assistant-offer-settings');

    const slot = await addSlot(page, tomorrow, 0);
    try {
      const { contractUrl } = await createConfirmedContract(page, {
        customer: `Oficinas Oferta ${stamp}`,
        slotLabel: slot.label,
        firstDay: tomorrow,
        assistant: true,
      });

      // Alla conferma: l'offerta copiata sul contratto e le 2 consultas del mese.
      const card = page.getByTestId('assistant-credits-card');
      await expect(card.getByTestId('assistant-contract-offer')).toContainText(
        /2 consultas al mes por \$49/,
      );
      await expect(card.getByTestId('assistant-contract-offer')).toContainText(
        /Paquete extra: 10 consultas por \$99/,
      );
      await expect(card.getByTestId('assistant-credits-given')).toHaveText('2');
      await expect(card.getByTestId('assistant-credits-kinds')).toContainText('2 de los meses');
      await expect(card.getByTestId('assistant-monthly-missing-contract')).toHaveCount(0);
      await expectFitsAt320(page, 'assistant-offer-contract');

      // La persona invitata (vede i prezzi) trova le consultas e il canone in Mi Floral Care.
      const email = uniqueEmail('oferta');
      const invitePath = await inviteFromContract(page, email);
      const { visitor, person } = await acceptInviteAsNewPerson(browser, {
        invitePath,
        email,
        name: 'Marta Plantas',
      });
      try {
        await expect(person.getByTestId('my-assistant-credits')).toHaveText(
          'Te quedan 2 consultas',
        );
        await expect(person.getByTestId('my-assistant-monthly')).toHaveText(
          /Cada mes recibes 2 consultas por \$49/,
        );
        await expectFitsAt320(person, 'assistant-offer-portal');
      } finally {
        await visitor.close();
      }

      // «Quitar el asistente» vuole l'avviso al cliente; poi si riattiva con l'offerta di oggi.
      await page.goto(contractUrl);
      await card.getByTestId('assistant-disable').click();
      const off = page.getByRole('dialog');
      await off.getByRole('button', { name: 'Quitar', exact: true }).click();
      await expect(off.getByText(/Marca «Sí, avisé al cliente»/)).toBeVisible();
      await off.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
      await off.getByRole('button', { name: 'Quitar', exact: true }).click();
      await expect(page.getByText('Asistente quitado del contrato.')).toBeVisible();
      await expect(card.getByTestId('assistant-contract-offer')).toHaveCount(0);
      // Le consultas rimaste restano.
      await expect(card.getByTestId('assistant-credits-remaining')).toHaveText('2');

      await card.getByTestId('assistant-enable').click();
      const on = page.getByRole('dialog');
      await expect(on.getByText(/2 consultas al mes por \$49/)).toBeVisible();
      await on.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
      await on.getByRole('button', { name: 'Activar', exact: true }).click();
      await expect(page.getByText('Asistente activado.')).toBeVisible();
      await expect(card.getByTestId('assistant-contract-offer')).toBeVisible();
      // Le consultas di questo mese sono già arrivate: non arrivano due volte.
      await expect(card.getByTestId('assistant-credits-given')).toHaveText('2');

      await endContract(page, contractUrl, tomorrow);
    } finally {
      await archiveSlot(page, slot.label);
      await saveAssistantOffer(page, null);
    }
  });

  test('la reserva desde la tienda con el asistente: la florería la acepta', async ({
    page,
    browser,
  }) => {
    await ensurePublishedWithOrders(page);
    await saveOffer(page, '24');
    const slot = await addSlot(page, dayInShop(3));
    await setCareService(page, true);
    await saveAssistantOffer(page, { monthly: '2', fee: '49' });

    const { visitor, shopper } = await newBuyer(browser, 'Lucía Asistente', 'asistente');
    let contractUrl: string | null = null;
    try {
      await shopper.goto('/f/las-camelias');
      await shopper
        .getByRole('link', { name: /Floral Care/ })
        .first()
        .click();
      const fields = shopper.getByTestId('care-booking-fields');
      await expect(fields).toBeVisible();
      await shopper.getByLabel('Calle y número').fill('Av. Las Américas 120');
      await shopper.getByLabel('Colonia').fill('La Fuente');
      await shopper.getByLabel('Código postal').fill('20239');
      await shopper.getByLabel('Municipio o alcaldía').fill('Aguascalientes');
      await fields.getByLabel('Medianas').fill('3');
      await shopper
        .getByTestId('care-booking-slots')
        .locator('label')
        .filter({ hasText: slot.label })
        .locator('input')
        .check();
      await expect(shopper.getByTestId('care-booking-per-visit')).toContainText('por visita');

      // La casella con l'offerta della fioreria; scelta, il canone entra nel riepilogo.
      const assistant = shopper.getByTestId('care-booking-assistant');
      await expect(assistant).toContainText(/2 consultas al mes por \$49/);
      await expect(shopper.getByTestId('care-booking-assistant-price')).toHaveCount(0);
      await assistant.getByRole('checkbox').check();
      await expect(shopper.getByTestId('care-booking-assistant-price')).toHaveText(
        /\+ \$49.* al mes por el Asistente de plantas \(2 consultas\)/,
      );
      await expectFitsAt320(shopper, 'assistant-offer-booking');
      const terms = shopper.getByRole('checkbox', { name: 'Acepto los términos de la florería' });
      if ((await terms.count()) > 0) await terms.check();
      await shopper.getByLabel('Tu teléfono').fill('449 555 0178');
      await shopper.getByRole('button', { name: 'Enviar solicitud' }).click();
      await expect(shopper).toHaveURL(/\/cuenta\/solicitudes\/[0-9a-f-]{36}/);
      await expect(shopper.getByTestId('buyer-care-assistant')).toHaveText(
        /2 consultas al mes por \$49/,
      );
      const requestPath = new URL(shopper.url()).pathname;
      const requestId = requestPath.split('/').pop();

      // La fioreria vede la scelta e accetta: il contratto parte con le consultas del mese.
      await page.goto(`${SHOP}/requests/${requestId}`);
      await expect(page.getByTestId('request-care-assistant')).toHaveText(
        /2 consultas al mes por \$49.*como lo vio el cliente/,
      );
      await page.getByTestId('request-care-accept').click();
      await expect(page).toHaveURL(/\/subscriptions\/[0-9a-f-]{36}$/);
      contractUrl = page.url();
      const card = page.getByTestId('assistant-credits-card');
      await expect(card.getByTestId('assistant-contract-offer')).toContainText(
        /2 consultas al mes por \$49/,
      );
      await expect(card.getByTestId('assistant-credits-given')).toHaveText('2');
    } finally {
      await visitor.close();
      if (contractUrl) await endContract(page, contractUrl, dayInShop(3));
      await setCareService(page, false);
      await closeStore(page);
      await archiveSlot(page, slot.label);
      await saveAssistantOffer(page, null);
    }
  });
});
