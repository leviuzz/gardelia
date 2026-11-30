import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectFitsAt320 } from './support/floral-care';
import {
  closeStore,
  ensurePublishedWithOrders,
  newBuyer,
  pickOpenDay,
  showCalendarDay,
} from './support/store';

/**
 * Giorni e orari degli ordini online (marketplace M4-1, ADR-093). La proprietaria mette una fascia
 * solo il sabato, una chiusura per data e «Para el mismo día» fino alle 14:00; chi compra, a 320 px,
 * vede il giorno chiuso spento nel calendario, la fascia solo il sabato, sceglie il sabato con la sua
 * fascia e ordina. La fioreria vede la chiusura in Ordini → Giorno e nel Calendario; poi passa a
 * «Solo recolección en tienda» e il modulo offre solo il ritiro; se poi passa a «Solo a domicilio»
 * mentre chi compra ritira, l'invio lo dice accanto alla scelta. Togliere tutti i giorni a una fascia
 * è un errore. Alla fine tutto torna com'era.
 */

const TIMEZONE = 'America/Mexico_City';
const WINDOW = '16:00 a 18:00';
const NOTE = 'Vacaciones E2E';

/** Oggi e i minuti di adesso nel fuso della fioreria di prova. */
function shopClock(): { readonly today: string; readonly minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
  return {
    today: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}

function plusDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekday(iso: string): number {
  return new Date(`${iso}T12:00:00Z`).getUTCDay();
}

/** Toglie tutte le chiusure della fioreria (le aggiunge solo questo test). */
async function removeClosures(page: Page): Promise<void> {
  await page.goto('/app/las-camelias/settings');
  const remove = page.getByRole('button', { name: /^Quitar el cierre/ });
  while ((await remove.count()) > 0) {
    await remove.first().click();
    await expect(
      page.getByText('Cierre quitado: esos días se pueden elegir otra vez.'),
    ).toBeVisible();
    await page.reload();
  }
}

/** Toglie la fascia del sabato, se c'è (esecuzioni precedenti o test fallito a metà). */
async function removeSaturdayWindow(page: Page): Promise<void> {
  await page.goto('/app/las-camelias/settings');
  const remove = page.getByRole('button', { name: `Quitar la franja ${WINDOW}` });
  if ((await remove.count()) > 0) {
    await remove.click();
    await expect(page.getByText('Franja quitada.')).toBeVisible();
  }
}

/** «Pedidos en línea»: anticipo, ora limite (con l'anticipo 0) e come consegna la fioreria. */
async function saveOrderSettings(
  page: Page,
  options: {
    readonly leadDays: '0' | '1';
    readonly cutoff?: string;
    readonly fulfillment:
      'A domicilio y recolección en tienda' | 'Solo recolección en tienda' | 'Solo a domicilio';
  },
): Promise<void> {
  await page.goto('/app/las-camelias/settings/store');
  await page.getByRole('radio', { name: options.fulfillment }).check();
  await page.getByLabel('Anticipación mínima').selectOption(options.leadDays);
  if (options.cutoff) await page.getByLabel('Pedidos para hoy hasta las').fill(options.cutoff);
  await page.getByRole('button', { name: 'Guardar pedidos en línea' }).click();
  await expect(page.getByText('Pedidos en línea guardados.')).toBeVisible();
}

/** Il giorno nel calendario: stato e se si può toccare. */
async function expectDay(calendar: Locator, date: string, status: string): Promise<Locator> {
  const day = await showCalendarDay(calendar, date);
  await expect(day).toHaveAttribute('data-status', status);
  if (status === 'open') await expect(day).toBeEnabled();
  else await expect(day).toBeDisabled();
  return day;
}

test.describe('días y horarios de los pedidos en línea', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('franja solo el sábado, cierre, hora límite y solo recolección', async ({
    page,
    browser,
  }) => {
    test.slow();
    const clock = shopClock();
    const closed = plusDays(clock.today, 2);
    const offset = (wanted: (iso: string) => boolean) =>
      Array.from({ length: 14 }, (_, index) => plusDays(clock.today, index + 1)).find(wanted)!;
    const saturday = offset((iso) => weekday(iso) === 6 && iso !== closed);
    const weekdayOpen = offset((iso) => weekday(iso) !== 6 && iso !== closed);

    await ensurePublishedWithOrders(page);
    await removeClosures(page);
    await removeSaturdayWindow(page);
    try {
      // La fioreria: una fascia solo il sabato.
      await page.goto('/app/las-camelias/settings');
      await page.getByRole('textbox', { name: 'Desde', exact: true }).fill('16:00');
      await page.getByRole('textbox', { name: 'Hasta', exact: true }).fill('18:00');
      const days = page.getByRole('group', { name: 'Días', exact: true });
      for (const name of ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Domingo']) {
        await days.getByRole('checkbox', { name, exact: true }).uncheck();
      }
      await expect(days.getByRole('checkbox', { name: 'Sábado', exact: true })).toBeChecked();
      await page.getByRole('button', { name: 'Agregar franja' }).click();
      await expect(page.getByText('Franja agregada.')).toBeVisible();
      await expect(
        page.getByRole('listitem').filter({ hasText: WINDOW }).getByText('sáb', { exact: true }),
      ).toBeVisible();
      // Togliere tutti i giorni non la accende ogni giorno: errore, e la fascia resta il sabato.
      await page.getByRole('button', { name: `Cambiar la franja ${WINDOW}` }).click();
      const edit = page.getByRole('form', { name: `Cambiar la franja ${WINDOW}` });
      await edit.getByRole('checkbox', { name: 'Sábado', exact: true }).uncheck();
      await edit.getByRole('button', { name: 'Guardar franja' }).click();
      await expect(edit.getByText('Elige al menos un día.', { exact: false })).toBeVisible();
      await page.reload();
      await expect(
        page.getByRole('listitem').filter({ hasText: WINDOW }).getByText('sáb', { exact: true }),
      ).toBeVisible();

      // Una chiusura di un giorno, con la nota che vede solo la squadra.
      await page.getByLabel('Desde el').fill(closed);
      await page.getByLabel('Hasta el').fill(closed);
      await page.getByRole('textbox', { name: 'Nota', exact: true }).fill(NOTE);
      await page.getByRole('button', { name: 'Agregar cierre' }).click();
      // Altri test possono avere ordini quel giorno: il messaggio allora li conta.
      await expect(page.getByText(/^Cierre agregado\./)).toBeVisible();
      await expect(page.getByText(NOTE)).toBeVisible();

      // «Para el mismo día» fino alle 14:00.
      await saveOrderSettings(page, {
        leadDays: '0',
        cutoff: '14:00',
        fulfillment: 'A domicilio y recolección en tienda',
      });

      // Chi compra, dal telefono.
      const { visitor, shopper } = await newBuyer(browser, 'Sofía Calendario', 'calendario');
      await shopper.setViewportSize({ width: 320, height: 800 });
      await expect(
        shopper.getByRole('heading', { level: 1, name: 'Hacer un pedido' }),
      ).toBeVisible();
      await shopper.getByRole('button', { name: 'Continuar' }).click();
      await expect(shopper.getByText('Pedidos para hoy hasta las 14:00.')).toBeVisible();
      const calendar = shopper.getByRole('group', { name: 'Día de entrega' });
      await expect(calendar).toBeVisible();
      await expectFitsAt320(shopper, 'checkout-calendar');

      // Il giorno chiuso è spento, con il motivo per chi usa il lettore di schermo.
      const closedDay = await expectDay(calendar, closed, 'closed');
      await expect(closedDay).toHaveAttribute('aria-label', /la florería está cerrada/);
      // Oggi: aperto prima delle 14:00, spento dopo (lontano dall'ora limite, per non sbagliare).
      if (clock.minutes < 13 * 60 + 45) await expectDay(calendar, clock.today, 'open');
      if (clock.minutes >= 14 * 60 + 10) await expectDay(calendar, clock.today, 'past_cutoff');

      // Un giorno che non è sabato: niente fascia, solo «A cualquier hora».
      await (await expectDay(calendar, weekdayOpen, 'open')).click();
      await expect(shopper.getByRole('radio', { name: 'A cualquier hora' })).toBeVisible();
      await expect(shopper.getByRole('radio', { name: WINDOW })).toHaveCount(0);

      // Il sabato: c'è la sua fascia.
      const saturdayButton = await expectDay(calendar, saturday, 'open');
      await saturdayButton.click();
      await expect(saturdayButton).toHaveAttribute('aria-pressed', 'true');
      await shopper.getByRole('radio', { name: WINDOW }).check();
      await shopper.getByLabel('Calle y número').fill('Av. Madero 120');
      await shopper.getByLabel('Colonia').fill('Centro');
      await shopper.getByLabel('Código postal').fill('20000');
      await shopper.getByLabel('Municipio o alcaldía').fill('Aguascalientes');
      await shopper.getByLabel('Quién recibe').fill('Lucía');
      await shopper.getByRole('button', { name: 'Continuar' }).click();
      await shopper.getByRole('button', { name: 'Continuar' }).click();
      await shopper.getByLabel('Tu teléfono').fill('449 555 0188');
      await shopper.getByRole('button', { name: 'Enviar pedido' }).click();
      await expect(shopper).toHaveURL(/\/pedido\/[\w-]+\?enviado=1$/);
      const title = (await shopper.getByRole('heading', { level: 1 }).textContent()) ?? '';
      const number = /PED-\d+/.exec(title)?.[0];
      expect(number).toBeTruthy();

      // La fioreria: l'ordine del sabato nella sua fascia.
      await page.goto(`/app/las-camelias/orders/day?date=${saturday}`);
      const group = page.locator('section').filter({
        has: page.getByRole('heading', { level: 2, name: WINDOW }),
      });
      await expect(group.getByText(number!)).toBeVisible();

      // Al banco solo un avviso: «Proponer otra fecha» su un giorno chiuso e la fascia fuori giorno.
      await group.getByRole('link', { name: new RegExp(number!) }).click();
      await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
      await page.getByTestId('propose-order-date').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Fecha').fill(closed);
      await expect(dialog.getByTestId('propose-closed-warning')).toContainText(
        'Ese día tienes un cierre',
      );
      await dialog.getByLabel('Fecha').fill(weekdayOpen);
      await expect(dialog.getByTestId('propose-closed-warning')).toHaveCount(0);
      await expect(dialog.getByRole('radio', { name: WINDOW })).toBeChecked();
      await expect(dialog.getByTestId('propose-window-warning')).toBeVisible();
      await dialog.getByLabel('Fecha').fill(saturday);
      await expect(dialog.getByTestId('propose-window-warning')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);

      // Ordini → Giorno e Calendario: la chiusura, con la nota.
      await page.goto(`/app/las-camelias/orders/day?date=${closed}`);
      const banner = page.getByTestId('day-closure');
      await expect(banner).toContainText('Entregas cerradas');
      await expect(banner).toContainText(`Nota: ${NOTE}`);
      await page.goto(`/app/las-camelias/orders/calendar?month=${closed.slice(0, 7)}`);
      await expect(page.locator(`a[href$="date=${closed}"][data-closed="true"]`)).toBeVisible();
      await expect(page.locator(`a[href$="date=${weekdayOpen}"][data-closed="true"]`)).toHaveCount(
        0,
      );

      // Solo ritiro: il modulo offre solo «Recoger en la tienda».
      await saveOrderSettings(page, { leadDays: '1', fulfillment: 'Solo recolección en tienda' });
      await shopper.goto('/f/las-camelias');
      await expect(shopper.getByText('Solo recoger en tienda').first()).toBeVisible();
      await shopper
        .getByRole('link', { name: /Ramo Clásico 12 rosas/ })
        .first()
        .click();
      await shopper.getByRole('button', { name: 'Pedir ahora' }).click();
      await expect(shopper).toHaveURL(/\/f\/las-camelias\/pedido$/);
      await shopper.getByRole('button', { name: 'Continuar' }).click();
      await expect(shopper.getByRole('radio', { name: 'Recoger en la tienda' })).toBeChecked();
      await expect(shopper.getByRole('radio', { name: 'Entrega a domicilio' })).toHaveCount(0);
      await expect(
        shopper.getByText('Esta florería solo entrega en la tienda: lo recoges tú.'),
      ).toBeVisible();
      await expect(shopper.getByRole('group', { name: 'Día para recoger' })).toBeVisible();
      // Se nel frattempo la fioreria smette di offrire il ritiro, l'invio lo dice accanto alla scelta.
      await pickOpenDay(shopper, 'Día para recoger');
      await saveOrderSettings(page, { leadDays: '1', fulfillment: 'Solo a domicilio' });
      await shopper.getByRole('button', { name: 'Continuar' }).click();
      await shopper.getByRole('button', { name: 'Continuar' }).click();
      await shopper.getByLabel('Tu teléfono').fill('449 555 0188');
      await shopper.getByRole('button', { name: 'Enviar pedido' }).click();
      await expect(
        shopper.getByRole('alert').filter({ hasText: 'La florería ya no ofrece esta opción' }),
      ).toBeVisible();
      await expect(shopper.getByRole('radio', { name: 'Recoger en la tienda' })).toBeVisible();
      await visitor.close();
    } finally {
      // Com'era per gli altri test: tutti e due i modi, un giorno d'anticipo, niente fascia né chiusure.
      await saveOrderSettings(page, {
        leadDays: '1',
        fulfillment: 'A domicilio y recolección en tienda',
      });
      await removeSaturdayWindow(page);
      await removeClosures(page);
      await closeStore(page);
    }
  });
});
