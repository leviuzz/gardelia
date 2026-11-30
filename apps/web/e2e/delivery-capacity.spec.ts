import { expect, test, type Page } from '@playwright/test';
import { expectFitsAt320 } from './support/floral-care';
import { closeStore, ensurePublishedWithOrders, newBuyer, showCalendarDay } from './support/store';

/**
 * Capienza degli ordini (marketplace M4-2, ADR-093). La proprietaria mette una fascia con un ordine
 * al massimo e prepara un giorno; chi compra ordina in quella fascia; un secondo cliente, a 320 px,
 * la vede «Sin lugar»; il giorno preparato con un ordine al massimo diventa pieno nel calendario.
 * Ordini → Giorno dice «1 de 1» e «Llena»; al banco «Proponer otra fecha» avvisa sul giorno pieno,
 * ma non conta l'ordine che si sta cambiando. Alla fine tutto torna com'era.
 */

const TIMEZONE = 'America/Mexico_City';
const WINDOW = '10:00 a 11:00';

function shopToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function plusDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Giorni senza ordini né chiusure, da `from` in poi: il database degli E2E non si svuota fra
 * un'esecuzione e l'altra, e un ordine di un giro di prima nella fascia da un posto la riempirebbe.
 */
async function freeDays(page: Page, from: string, count: number): Promise<string[]> {
  const days: string[] = [];
  for (let offset = 0; offset < 40 && days.length < count; offset += 1) {
    const date = plusDays(from, offset);
    await page.goto(`/app/las-camelias/orders/day?date=${date}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const empty = await page.getByText('No hay pedidos para este día').count();
    const closed = await page.getByTestId('day-closure').count();
    if (empty > 0 && closed === 0) days.push(date);
  }
  expect(days).toHaveLength(count);
  return days;
}

/** Toglie la fascia del test e i giorni preparati (anche di un'esecuzione fallita a metà). */
async function cleanUp(page: Page): Promise<void> {
  await page.goto('/app/las-camelias/settings');
  const window = page.getByRole('button', { name: `Quitar la franja ${WINDOW}` });
  if ((await window.count()) > 0) {
    await window.click();
    await expect(page.getByText('Franja quitada.')).toBeVisible();
  }
  const plans = page.getByRole('button', { name: /^Quitar el día/ });
  while ((await plans.count()) > 0) {
    await plans.first().click();
    await expect(page.getByText('Día quitado: vuelven los límites de siempre.')).toBeVisible();
    await page.reload();
  }
}

/** Dal modulo con il ramo nel carrello: ritiro in tienda nel giorno e nella fascia. */
async function orderPickup(shopper: Page, date: string, window: string | null): Promise<string> {
  await shopper.getByRole('button', { name: 'Continuar' }).click();
  await shopper.getByRole('radio', { name: 'Recoger en la tienda' }).check();
  const day = await showCalendarDay(shopper.getByRole('group', { name: 'Día para recoger' }), date);
  await day.click();
  if (window) await shopper.getByRole('radio', { name: window }).check();
  await shopper.getByRole('button', { name: 'Continuar' }).click();
  await shopper.getByRole('button', { name: 'Continuar' }).click();
  await shopper.getByLabel('Tu teléfono').fill('449 555 0188');
  await shopper.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(shopper).toHaveURL(/\/pedido\/[\w-]+\?enviado=1$/);
  const title = (await shopper.getByRole('heading', { level: 1 }).textContent()) ?? '';
  const number = /PED-\d+/.exec(title)?.[0];
  expect(number).toBeTruthy();
  return number!;
}

test.describe('capienza de los pedidos en línea', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('franja con un pedido, día especial lleno, aviso en mostrador', async ({
    page,
    browser,
  }) => {
    test.slow();
    await ensurePublishedWithOrders(page);
    await cleanUp(page);
    const [special, otherDay] = (await freeDays(page, plusDays(shopToday(), 3), 2)) as [
      string,
      string,
    ];
    try {
      // La fioreria: la fascia con un ordine al massimo.
      await page.goto('/app/las-camelias/settings');
      await page.getByRole('textbox', { name: 'Desde', exact: true }).fill('10:00');
      await page.getByRole('textbox', { name: 'Hasta', exact: true }).fill('11:00');
      await page.getByRole('spinbutton', { name: 'Pedidos como máximo', exact: true }).fill('1');
      await page.getByRole('button', { name: 'Agregar franja' }).click();
      await expect(page.getByText('Franja agregada.')).toBeVisible();
      await expect(
        page.getByRole('listitem').filter({ hasText: WINDOW }).getByText('hasta 1 pedido'),
      ).toBeVisible();

      // «Preparar otro día»: cinque ordini quel giorno, la fascia già proposta a 1.
      await page.getByRole('button', { name: 'Preparar otro día' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('input[name="date"]').fill(special);
      await dialog.getByRole('spinbutton', { name: 'Pedidos ese día como máximo' }).fill('5');
      await expect(dialog.getByRole('spinbutton', { name: WINDOW })).toHaveValue('1');
      await dialog.getByRole('button', { name: 'Guardar el día' }).click();
      await expect(page.getByText('Día preparado.')).toBeVisible();
      await expect(page.getByText('5 pedidos como máximo')).toBeVisible();

      // Il primo cliente prende l'unico posto della fascia.
      const first = await newBuyer(browser, 'Pilar Capienza', 'capienza');
      const number = await orderPickup(first.shopper, special, WINDOW);
      await first.visitor.close();

      // Il secondo, dal telefono: la fascia c'è ma è spenta, «Sin lugar».
      const second = await newBuyer(browser, 'Raúl Capienza', 'capienza');
      await second.shopper.setViewportSize({ width: 320, height: 800 });
      await second.shopper.getByRole('button', { name: 'Continuar' }).click();
      await second.shopper.getByRole('radio', { name: 'Recoger en la tienda' }).check();
      const calendar = second.shopper.getByRole('group', { name: 'Día para recoger' });
      await (await showCalendarDay(calendar, special)).click();
      const full = second.shopper.getByRole('radio', { name: `${WINDOW} · Sin lugar` });
      await expect(full).toBeDisabled();
      await expect(second.shopper.getByRole('radio', { name: 'A cualquier hora' })).toBeEnabled();
      await expectFitsAt320(second.shopper, 'checkout-full-window');
      // Ordina un altro giorno, per avere un secondo ordine da spostare al banco.
      await second.shopper.reload();
      const otherNumber = await orderPickup(second.shopper, otherDay, null);

      // Il giorno preparato con un ordine al massimo: pieno, spento nel calendario.
      await page.goto('/app/las-camelias/settings');
      await page
        .getByRole('button', { name: /^Cambiar el día/ })
        .first()
        .click();
      await dialog.getByRole('spinbutton', { name: 'Pedidos ese día como máximo' }).fill('1');
      await dialog.getByRole('button', { name: 'Guardar el día' }).click();
      await expect(page.getByText('Día actualizado.')).toBeVisible();
      await second.shopper.goto('/f/las-camelias');
      await second.shopper
        .getByRole('link', { name: /Ramo Clásico 12 rosas/ })
        .first()
        .click();
      await second.shopper.getByRole('button', { name: 'Pedir ahora' }).click();
      await expect(second.shopper).toHaveURL(/\/f\/las-camelias\/pedido$/);
      await second.shopper.getByRole('button', { name: 'Continuar' }).click();
      const fullDay = await showCalendarDay(
        second.shopper.getByRole('group', { name: 'Día de entrega' }),
        special,
      );
      await expect(fullDay).toHaveAttribute('data-status', 'full');
      await expect(fullDay).toBeDisabled();
      await expect(fullDay).toHaveAttribute('aria-label', /ya no hay lugar ese día/);
      await second.visitor.close();

      // Ordini → Giorno: «1 de 1» nella fascia e nel giorno, «Llena», «Día especial».
      await page.goto(`/app/las-camelias/orders/day?date=${special}`);
      const group = page.locator('section').filter({
        has: page.getByRole('heading', { level: 2, name: WINDOW }),
      });
      await expect(group.getByText('1 de 1')).toBeVisible();
      await expect(group.getByText('Llena')).toBeVisible();
      const capacity = page.getByTestId('day-capacity');
      await expect(capacity).toContainText('Día especial');
      await expect(capacity).toContainText('1 de 1 pedido del día');

      // Al banco: spostare l'ordine del secondo cliente al giorno pieno avvisa...
      await page.goto(`/app/las-camelias/orders/day?date=${otherDay}`);
      await page.getByRole('link', { name: new RegExp(otherNumber) }).click();
      await page.getByTestId('propose-order-date').click();
      await dialog.getByLabel('Fecha').fill(special);
      await expect(dialog.getByTestId('propose-capacity-warning')).toContainText(
        'Ese día ya tienes 1 pedido de 1 como máximo',
      );
      await page.keyboard.press('Escape');
      // ...l'ordine che occupa il posto, invece, non conta per sé stesso.
      await page.goto(`/app/las-camelias/orders/day?date=${special}`);
      await page.getByRole('link', { name: new RegExp(number) }).click();
      await page.getByTestId('propose-order-date').click();
      await expect(dialog.getByLabel('Fecha')).toHaveValue(special);
      await expect(dialog.getByRole('radio', { name: WINDOW })).toBeChecked();
      await expect(dialog.getByTestId('propose-capacity-warning')).toHaveCount(0);
      await page.keyboard.press('Escape');
    } finally {
      await cleanUp(page);
      await closeStore(page);
    }
  });
});
