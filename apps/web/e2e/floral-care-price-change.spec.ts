import { expect, test, type Page } from '@playwright/test';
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
 * Marketplace M6-2a «Prezzo nuovo dopo aver corretto le piante» (ADR-090), dalle due parti:
 *  - il fiorista aggiunge piante a un contratto: il prezzo di adesso è diverso, «Enviar el precio
 *    nuevo al cliente» lo manda a chi vede i prezzi in Mi Floral Care;
 *  - la persona invitata lo vede (prima e dopo, le piante contate) e lo accetta; il contratto dice
 *    «aceptado» con il mese da cui vale;
 *  - su un secondo contratto dice «No, gracias» con un motivo: la fioreria lo trova in «Da
 *    gestire», apre l'elenco filtrato e tiene il prezzo di prima.
 * La fioreria demo non manda email: l'invito si apre dal link.
 */

/** Due piante medie in più dalla scheda «Plantas» del contratto: +40 MXN a visita. */
async function addMediumPlants(page: Page, contractUrl: string) {
  await page.goto(contractUrl);
  await page.getByRole('button', { name: 'Agregar plantas' }).click();
  const plants = page.getByRole('dialog');
  await plants.getByLabel('Nombre').fill('Helechos');
  await plants.getByLabel('Cantidad').fill('2');
  await plants.getByRole('radio', { name: 'Mediana' }).check();
  await plants.getByRole('button', { name: 'Agregar plantas' }).click();
  await expect(page.getByText('Plantas agregadas')).toBeVisible();
}

async function sendNewPrice(page: Page) {
  await expect(page.getByTestId('care-price-outdated')).toBeVisible();
  await page.getByTestId('care-price-send').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByText('Precio nuevo enviado a 1 persona')).toBeVisible();
  await expect(page.getByTestId('care-price-change')).toHaveAttribute('data-status', 'PENDING');
}

test.describe('prezzo nuovo dopo aver corretto le piante (M6-2a)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test('il fiorista manda il prezzo nuovo, il cliente lo accetta; un «no» va in «Da gestire»', async ({
    page,
    browser,
  }) => {
    await saveOffer(page, '24');
    const firstDay = dayInShop(3);
    const slot = await addSlot(page, firstDay);
    const stamp = Date.now();
    const first = await createConfirmedContract(page, {
      customer: `Hotel Precio ${stamp}`,
      slotLabel: slot.label,
      firstDay,
    });
    const email = `precio-${stamp}@example.test`;
    const invitePath = await inviteFromContract(page, email);
    const { visitor, person, portalUrl } = await acceptInviteAsNewPerson(browser, {
      invitePath,
      email,
      name: 'Ana Precio',
    });
    try {
      // Il fiorista corregge le piante e manda il prezzo nuovo.
      await addMediumPlants(page, first.contractUrl);
      await sendNewPrice(page);
      await expectFitsAt320(page, 'price-change-shop');

      // La persona in Mi Floral Care: prima e dopo, poi «Aceptar precio nuevo».
      await person.goto(portalUrl);
      const card = person.getByTestId('my-care-price-change');
      await expect(card).toHaveAttribute('data-status', 'PENDING');
      await expect(card).toContainText('La florería contó: 6 medianas');
      await expectFitsAt320(person, 'price-change-portal');
      await card.getByTestId('my-care-price-accept').click();
      await person
        .getByRole('dialog')
        .getByRole('button', { name: 'Aceptar', exact: true })
        .click();
      await expect(
        person.getByText('¡Listo! El precio nuevo vale desde el mes siguiente'),
      ).toBeVisible();
      await expect(card).toHaveAttribute('data-status', 'ACCEPTED');

      // La fioreria lo vede accettato; il lavoro di ogni giorno lo applica dal mese dopo.
      await page.reload();
      await expect(page.getByTestId('care-price-change')).toHaveAttribute(
        'data-status',
        'ACCEPTED',
      );

      // Un secondo contratto della stessa persona: «No, gracias» con il motivo.
      const second = await createConfirmedContract(page, {
        customer: `Oficina Precio ${stamp}`,
        slotLabel: slot.label,
        firstDay,
      });
      const secondInvite = await inviteFromContract(page, email);
      await person.goto(secondInvite);
      await person.getByRole('button', { name: 'Aceptar invitación' }).click();
      await expect(person).toHaveURL(/\/cuenta\/floral-care\/[0-9a-f-]{36}$/);
      const secondPortal = person.url();
      await addMediumPlants(page, second.contractUrl);
      await sendNewPrice(page);
      await person.goto('/cuenta/floral-care');
      await expect(person.getByTestId('my-care-price-pending')).toBeVisible();
      await person.goto(secondPortal);
      const secondCard = person.getByTestId('my-care-price-change');
      await secondCard.getByTestId('my-care-price-decline').click();
      const decline = person.getByRole('dialog');
      await decline
        .getByLabel('Cuéntale por qué (opcional)')
        .fill('Son las mismas plantas de antes');
      await decline.getByRole('button', { name: 'Enviar respuesta' }).click();
      await expect(person.getByText('Enviamos tu respuesta a la florería')).toBeVisible();
      await expect(secondCard).toHaveAttribute('data-status', 'DECLINED');

      // La fioreria: «Da gestire» → l'elenco filtrato → il contratto → «Mantener el precio de antes».
      await page.goto(SHOP);
      const todo = page.getByTestId('todo-care-price-declined');
      await expect(todo).toBeVisible();
      await todo.getByRole('link').click();
      await expect(page.getByTestId('care-contracts-price-filter')).toBeVisible();
      await expect(page.getByTestId('care-contract-price-declined').first()).toBeVisible();
      await page.goto(second.contractUrl);
      await expect(page.getByTestId('care-price-change')).toHaveAttribute(
        'data-status',
        'DECLINED',
      );
      await expect(page.getByTestId('care-price-reason')).toContainText(
        'Son las mismas plantas de antes',
      );
      await page.getByTestId('care-price-keep').click();
      await expect(page.getByText('Se mantiene el precio de antes')).toBeVisible();
      await expect(page.getByTestId('care-price-change')).toHaveCount(0);
      await expect(page.getByTestId('care-price-outdated')).toBeVisible();
    } finally {
      await visitor.close();
    }
  });
});
