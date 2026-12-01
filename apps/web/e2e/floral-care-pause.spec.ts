import { expect, test } from '@playwright/test';
import {
  SHOP,
  acceptInviteAsNewPerson,
  addSlot,
  createConfirmedContract,
  dayInShop,
  expectFitsAt320,
  inviteFromContract,
  saveOffer,
} from './support/floral-care';

/**
 * La pausa dei contratti di Floral Care (ADR-097), dalle due parti:
 *  - il fiorista mette in pausa un contratto per qualche giorno: il dialogo dice quante visite
 *    saltano, senza «Sí, avisé al cliente» non si salva, il contratto dice «Pausa programada» e
 *    l'elenco ha il segno;
 *  - la persona invitata vede la pausa in Mi Floral Care;
 *  - «Cancelar la pausa» rimette la visita; una pausa da oggi senza fine si toglie con «Reanudar»;
 *  - durante una pausa «Cambiar calendario» non c'è.
 * La fioreria demo non manda email: l'invito si apre dal link.
 */
test.describe('pausa dei contratti di Floral Care (ADR-097)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test('il fiorista mette in pausa e riprende; il cliente vede la pausa', async ({
    page,
    browser,
  }) => {
    await saveOffer(page, '24');
    const firstDay = dayInShop(1);
    const slot = await addSlot(page, firstDay);
    const stamp = Date.now();
    const contract = await createConfirmedContract(page, {
      customer: `Hotel Pausa ${stamp}`,
      slotLabel: slot.label,
      firstDay,
    });
    const email = `pausa-${stamp}@example.test`;
    const invitePath = await inviteFromContract(page, email);
    const { visitor, person, portalUrl } = await acceptInviteAsNewPerson(browser, {
      invitePath,
      email,
      name: 'Ana Pausa',
    });
    try {
      // «Pausar contrato» dal quinto al decimo giorno: salta la visita dell'ottavo.
      await page.goto(contract.contractUrl);
      await page.getByRole('button', { name: 'Pausar contrato' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Desde el').fill(dayInShop(5));
      await dialog.getByLabel('Hasta el (incluido)').fill(dayInShop(10));
      await expect(dialog.getByText('Se cancela 1 visita programada: no se cobran.')).toBeVisible();
      // Senza l'avviso al cliente non si salva.
      await dialog.getByRole('button', { name: 'Pausar', exact: true }).click();
      await expect(
        dialog.getByText('Marca «Sí, avisé al cliente» para guardar este cambio.'),
      ).toBeVisible();
      await dialog.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
      await dialog.getByRole('button', { name: 'Pausar', exact: true }).click();
      await expect(page.getByText('Contrato en pausa: se canceló 1 visita.')).toBeVisible();
      const banner = page.getByTestId('care-contract-pause');
      await expect(banner).toContainText('Pausa programada del');
      // Durante una pausa il calendario non si cambia: il pulsante non c'è.
      await expect(page.getByRole('button', { name: 'Cambiar calendario' })).toHaveCount(0);
      await expectFitsAt320(page, 'care-pause-shop');

      // Nell'elenco dei contratti il segno «Pausa programada».
      await page.goto(`${SHOP}/subscriptions?q=${contract.number}`);
      await expect(page.getByTestId('care-contract-paused')).toHaveText('Pausa programada');

      // La persona in Mi Floral Care vede la pausa.
      await person.goto(portalUrl);
      await expect(person.getByTestId('my-care-pause')).toContainText(
        'Tus visitas estarán en pausa del',
      );
      await expectFitsAt320(person, 'care-pause-portal');

      // «Cancelar la pausa»: la visita torna.
      await page.goto(contract.contractUrl);
      await banner.getByRole('button', { name: 'Cancelar la pausa' }).click();
      const cancel = page.getByRole('dialog');
      await cancel.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
      await cancel.getByRole('button', { name: 'Cancelar la pausa' }).click();
      await expect(
        page.getByText('Pausa cancelada: 1 visita vuelve a estar programada.'),
      ).toBeVisible();
      await expect(banner).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Cambiar calendario' })).toBeVisible();

      // Una pausa da oggi senza fine: «En pausa desde el …», poi «Reanudar».
      await page.getByRole('button', { name: 'Pausar contrato' }).click();
      const again = page.getByRole('dialog');
      await again.getByLabel('Desde el').fill(dayInShop(0));
      await again.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
      await again.getByRole('button', { name: 'Pausar', exact: true }).click();
      await expect(page.getByText(/Contrato en pausa: se cancelaron \d+ visitas\./)).toBeVisible();
      await expect(banner).toContainText('hasta que lo reanudes');
      await person.goto(portalUrl);
      await expect(person.getByTestId('my-care-pause')).toContainText(
        'Tus visitas están en pausa desde el',
      );
      await banner.getByRole('button', { name: 'Reanudar' }).click();
      const resume = page.getByRole('dialog');
      await resume.getByRole('checkbox', { name: 'Sí, avisé al cliente' }).check();
      await resume.getByRole('button', { name: 'Reanudar' }).click();
      await expect(
        page.getByText(/Contrato reanudado: \d+ visitas vuelven a estar programadas\./),
      ).toBeVisible();
      await expect(banner).toHaveCount(0);
    } finally {
      await visitor.close();
    }
  });
});
