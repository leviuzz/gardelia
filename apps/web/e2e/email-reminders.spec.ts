import { expect, test, type Page } from '@playwright/test';
import { E2E_CRON_SECRET } from '../playwright.config';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, uniqueEmail, waitForEmail } from './support/mailbox';
import { signUpWithNewShop } from './support/shop';

/**
 * V1 passo 7 «Email e promemoria» (ADR-096), su una fioreria reale appena creata (le demo non
 * mandano email):
 *  - «Marcar como enviada» apre la finestra con «Enviarla también por correo a …» già spuntata; il
 *    cliente riceve l'email con il link, la pagina del preventivo dice quando è partita e quando si
 *    può rimandare; il cliente accetta dal link e il proprietario riceve «Aceptaron la cotización»;
 *  - «Mis avisos» dal menu della persona: il riassunto del giorno acceso di default, si spegne e si
 *    riaccende;
 *  - il riassunto del giorno arriva dal lavoro di ogni giorno (con la data speciale del cliente) e
 *    il suo link lo spegne con un clic; «Mis avisos» lo mostra spento.
 * Le pagine stanno in 320 px.
 */

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** Oggi più `days` nel fuso del Messico (il giorno della fioreria), come { day, month }. */
function mexicoDay(days: number): { day: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${parts}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return { day: date.getUTCDate(), month: date.getUTCMonth() + 1 };
}

async function openNotifications(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Tu cuenta' }).filter({ visible: true }).click();
  await page.getByRole('menuitem', { name: 'Mis avisos' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Mis avisos' })).toBeVisible();
}

test.describe('preventivo per email e riassunto del giorno (ADR-096)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('il preventivo parte per email, il cliente accetta dal link, il riassunto arriva e si spegne', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const { email: ownerEmail, slug } = await signUpWithNewShop(page, {
      name: 'Valeria Correo',
      shopName: 'Florería Correo E2E',
    });

    // Il cliente del banco con l'email e un compleanno fra tre giorni.
    const customerEmail = uniqueEmail('cliente-cotiza');
    const name = `Lucía Correo ${Date.now()}`;
    await page.goto(`/app/${slug}/customers/new`);
    await page.getByRole('textbox', { name: 'Nombre', exact: true }).fill(name);
    await page.getByRole('textbox', { name: 'Correo electrónico' }).fill(customerEmail);
    await page.getByRole('button', { name: 'Agregar fecha' }).click();
    const date = page.getByRole('group', { name: 'Fecha 1' });
    const birthday = mexicoDay(3);
    await date.getByRole('spinbutton', { name: 'Día', exact: true }).fill(String(birthday.day));
    await date
      .getByRole('combobox', { name: 'Mes', exact: true })
      .selectOption({ label: MONTHS[birthday.month - 1] ?? 'enero' });
    await page.getByRole('button', { name: 'Crear cliente' }).click();
    await expect(page).toHaveURL(/\/customers\/[0-9a-f-]{36}\?created=1$/);

    // Il preventivo con una riga libera.
    await page.getByRole('link', { name: 'Nueva cotización' }).click();
    await page.getByRole('button', { name: 'Crear cotización' }).click();
    await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/);
    const quoteUrl = page.url();
    const number = /COT-\d+/.exec(
      (await page.getByRole('heading', { level: 1 }).textContent()) ?? '',
    )?.[0];
    expect(number).toBeTruthy();
    await page.getByRole('button', { name: 'Agregar concepto libre' }).click();
    const custom = page
      .locator('form')
      .filter({ has: page.getByRole('textbox', { name: 'Concepto' }) });
    await custom.getByRole('textbox', { name: 'Concepto' }).fill('Arreglo de mesa');
    await custom.getByRole('textbox', { name: 'Precio unitario (MXN)' }).fill('850');
    await custom.getByRole('button', { name: 'Agregar', exact: true }).click();
    await expect(page.getByTestId('quote-total')).toHaveText('$850.00');

    // «Marcar como enviada»: la finestra con la casella già spuntata.
    await page.getByRole('button', { name: 'Marcar como enviada' }).click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('checkbox', { name: /Enviarla también por correo/ }),
    ).toBeChecked();
    await expect(dialog).toContainText(customerEmail);
    await dialog.getByRole('button', { name: 'Marcar como enviada' }).click();
    await expect(
      page.getByText('Cotización marcada como enviada y enviada por correo a tu cliente.'),
    ).toBeVisible();

    const quoteMail = await waitForEmail(customerEmail, {
      subject: `te envía la cotización ${number}`,
    });
    expect(quoteMail.text).toContain('1 × Arreglo de mesa: $850.00');
    expect(quoteMail.text).toContain('Ver y aceptar la cotización');
    const link = linkFrom(quoteMail, '/cotizacion/');

    // La pagina del preventivo dice quando è partita e da quando si può rimandare.
    await page.goto(quoteUrl);
    const emailBlock = page.getByTestId('quote-email');
    await expect(emailBlock).toContainText('Enviada por correo el');
    await expect(emailBlock).toContainText('(1 vez)');
    await expect(emailBlock).toContainText('Puedes volver a enviarla a partir de las');
    await expectFitsAt320(page, 'quote-email');

    // Il cliente accetta dal link; il proprietario riceve l'email, una sola.
    const customer = await browser.newPage({ viewport: { width: 320, height: 720 } });
    await customer.goto(link);
    await expect(customer.getByText('Arreglo de mesa')).toBeVisible();
    await expectFitsAt320(customer, 'public-quote');
    await customer.getByRole('button', { name: 'Aceptar cotización' }).click();
    await expect(customer.getByText(/Aceptaste esta cotización/)).toBeVisible();
    await customer.close();
    const accepted = await waitForEmail(ownerEmail, {
      subject: `Aceptaron la cotización ${number}`,
    });
    expect(accepted.text).toContain(name);
    expect(linkFrom(accepted, '/quotes/')).toContain(`/app/${slug}/quotes/`);

    // «Mis avisos»: acceso di default per il proprietario; si spegne e si riaccende.
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(`/app/${slug}`);
    await openNotifications(page);
    const toggle = page.getByTestId('notifications-daily-summary');
    await expect(toggle).toBeChecked();
    await expectFitsAt320(page, 'notifications');
    await toggle.uncheck();
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('Tus avisos se guardaron.')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('notifications-daily-summary')).not.toBeChecked();
    await page.getByTestId('notifications-daily-summary').check();
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByText('Tus avisos se guardaron.')).toBeVisible();

    // Il riassunto del giorno dal lavoro di ogni giorno (le fiorerie si servono a giri: si
    // richiama finché arriva).
    let summary = null;
    for (let attempt = 0; attempt < 8 && !summary; attempt += 1) {
      const response = await request.get('/api/internal/maintenance', {
        headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
      });
      expect(response.status()).toBe(200);
      summary = await waitForEmail(ownerEmail, {
        subject: 'Resumen del',
        timeoutMs: 1_500,
      }).catch(() => null);
    }
    if (!summary) throw new Error('Il riassunto del giorno non è arrivato');
    expect(summary.subject).toContain('Florería Correo E2E');
    expect(summary.text).toContain(`Cumpleaños · ${name}`);
    expect(summary.text).toContain('Mañana: nada por ahora.');
    expect(summary.text).toContain(`/app/${slug}/notifications`);

    // Il link «Ya no quiero este resumen» lo spegne con un clic (senza accedere).
    const off = await browser.newPage({ viewport: { width: 320, height: 720 } });
    await off.goto(linkFrom(summary, '/avisos/'));
    await expect(
      off.getByRole('heading', {
        name: '¿Ya no quieres el resumen del día de Florería Correo E2E?',
      }),
    ).toBeVisible();
    await expectFitsAt320(off, 'daily-summary-off');
    await off.getByRole('button', { name: 'Ya no quiero el resumen' }).click();
    await expect(off.getByRole('heading', { name: 'Listo' })).toBeVisible();
    await off.close();

    await page.goto(`/app/${slug}/notifications`);
    await expect(page.getByTestId('notifications-daily-summary')).not.toBeChecked();
  });
});
