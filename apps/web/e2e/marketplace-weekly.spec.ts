import { expect, test, type Page } from '@playwright/test';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, waitForEmail } from './support/mailbox';
import { closeStore, ensurePublishedWithOrders, newBuyer } from './support/store';

/**
 * Marketplace M7-1 «Flores cada semana» come abbonamento (ADR-095), dalle due parti:
 *  - la fioreria accende il servizio; chi compra lo chiede (le fasce del giorno scelto, la prima
 *    consegna detta subito) con l'indirizzo;
 *  - la fioreria prepara il preventivo dalla richiesta (il piano della settimana già compilato), mette
 *    la voce e il costo di ogni consegna, lo invia; chi compra lo accetta dal conto;
 *  - «Crea l'abbonamento» → «Conferma»: nasce attivo con le prossime consegne;
 *  - chi compra salta una consegna dal conto, la fioreria la vede saltata; la fioreria salta e
 *    rimette un'altra consegna; lo staff legge e non cambia;
 *  - M7-2: la fioreria propone un prezzo nuovo («Cambia l'abbonamento»), chi compra lo vede in «Mi
 *    cuenta» e lo accetta; chi compra mette in pausa dal conto, la fioreria la vede e la toglie;
 *    Report → «Suscripciones»;
 *  - chi compra annulla: la fioreria riceve l'email e lo vede finito.
 * Le pagine stanno in 320 px. Alla fine il servizio torna spento e la tienda chiusa.
 */

const OWNER_EMAIL = 'duena@lascamelias.test';
const SHOP = 'Florería Las Camelias';

/** «Flores cada semana» acceso nella vetrina (idempotente); restituisce la sua scheda. */
async function publishWeekly(page: Page): Promise<string> {
  await page.goto('/app/las-camelias/settings/store/services');
  await page.getByTestId('service-row-weekly').getByRole('link', { name: 'Editar' }).click();
  await expect(page).toHaveURL(/\/settings\/store\/services\/(weekly|[0-9a-f-]{36})$/);
  const href = page.url();
  await page.getByLabel('Descripción').fill('Un ramo fresco cada semana para tu casa u oficina.');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Servicio guardado')).toBeVisible();
  const publish = page.getByTestId('service-publish');
  if ((await publish.textContent())?.includes('Poner en la tienda')) {
    await publish.click();
    await expect(page.getByText('El servicio ya está en tu tienda')).toBeVisible();
  }
  return href;
}

/** Spegne il servizio dalla sua scheda (idempotente). */
async function unpublish(page: Page, href: string): Promise<void> {
  await page.goto(href);
  const toggle = page.getByTestId('service-publish');
  if ((await toggle.textContent())?.includes('Quitar de la tienda')) {
    await toggle.click();
    await expect(page.getByText('Quitaste el servicio de tu tienda')).toBeVisible();
  }
}

/** "AAAA-MM-GG" + giorni (date del calendario, senza fusi). */
function plusDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test.describe('flores cada semana como suscripción (M7-1)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(600_000);

  test('pedir, cotizar, crear la suscripción, saltar una entrega y cancelar', async ({
    page,
    browser,
  }) => {
    await ensurePublishedWithOrders(page);
    const weeklySettings = await publishWeekly(page);

    // 1. Chi compra: la pagina del servizio con «Así funciona» e il modulo.
    const { visitor, shopper, email } = await newBuyer(browser, 'Ana Semanal', 'semanal');
    await shopper.goto('/f/las-camelias');
    await shopper
      .getByTestId('storefront-services')
      .getByTestId('storefront-service-WEEKLY')
      .click();
    await expect(shopper.getByTestId('service-title')).toHaveText('Flores cada semana');
    await expect(shopper.getByText(/Así funciona: eliges el día y el horario/)).toBeVisible();
    const form = shopper.getByTestId('service-request-form');
    // Prima del giorno, «Horario» è spento; poi offre solo le fasce di quel giorno.
    await expect(form.getByLabel('Horario')).toBeDisabled();
    const weekday = form.getByLabel('Día de la semana');
    const firstOpenDay = await weekday
      .locator('option:not([disabled])')
      .first()
      .getAttribute('value');
    await weekday.selectOption(firstOpenDay ?? '');
    await expect(form.getByLabel('Horario')).toBeEnabled();
    await form.getByLabel('¿Por cuánto tiempo?').selectOption({ label: '3 meses' });
    const start = form.getByLabel('A partir de');
    // Una settimana dopo il primo giorno possibile: la prima consegna non cade troppo vicino.
    await start.fill(plusDays((await start.getAttribute('min')) ?? '', 7));
    await expect(form.getByText(/^Primera entrega: /)).toBeVisible();
    await shopper.getByLabel('Calle y número').fill('Av. Universidad 940');
    await shopper.getByLabel('Colonia').fill('Ciudad Universitaria');
    await shopper.getByLabel('Código postal').fill('20131');
    await shopper.getByLabel('Municipio o alcaldía').fill('Aguascalientes');
    await form.getByLabel('Tu teléfono').fill('449 555 0190');
    await expectFitsAt320(shopper, 'weekly-request-form');
    await form.getByRole('button', { name: 'Enviar solicitud' }).click();
    await expect(shopper).toHaveURL(/\/cuenta\/solicitudes\/[0-9a-f-]{36}\?enviada=1$/);
    const buyerRequestPath = new URL(shopper.url()).pathname;
    const received = await waitForEmail(email, { subject: 'Recibimos tu solicitud SOL-' });
    const number = /SOL-\d+/.exec(received.subject)?.[0] ?? '';
    expect(number).not.toBe('');

    // 2. La fioreria: il preventivo dalla richiesta con il piano già compilato; voce e costo.
    const shopMail = await waitForEmail(OWNER_EMAIL, {
      subject: `Nueva solicitud ${number}: Flores cada semana`,
    });
    const shopRequestPath = new URL(linkFrom(shopMail, '/app/las-camelias/requests/')).pathname;
    await page.goto(shopRequestPath);
    await page.getByTestId('request-prepare-quote').click();
    await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/);
    const weeklyCard = page.getByTestId('weekly-card');
    await expect(weeklyCard.getByTestId('weekly-form')).toBeVisible();
    await page.getByRole('button', { name: 'Agregar concepto libre' }).click();
    await page.getByRole('textbox', { name: 'Concepto' }).fill('Ramo de la semana');
    await page.getByRole('textbox', { name: 'Precio unitario (MXN)' }).fill('650');
    await page
      .locator('form')
      .filter({ has: page.getByRole('textbox', { name: 'Concepto' }) })
      .getByRole('button', { name: 'Agregar', exact: true })
      .click();
    await expect(page.getByTestId('quote-total')).toHaveText('$650.00');
    await weeklyCard.getByLabel('Costo de envío por entrega (MXN)').fill('80');
    await weeklyCard.getByTestId('weekly-save').click();
    await expect(page.getByText('Plan guardado')).toBeVisible();
    await expect(weeklyCard.getByTestId('weekly-summary')).toContainText('$730.00 por entrega');
    await expectFitsAt320(page, 'quote-weekly');
    await page.getByRole('button', { name: 'Marcar como enviada' }).click();
    await expect(page.getByText('Estado actualizado: Enviada')).toBeVisible();

    // 3. Chi compra: il piano e il prezzo a consegna, «Aceptar».
    await waitForEmail(email, { subject: `${SHOP} te envió la cotización COT-` });
    await shopper.goto(buyerRequestPath);
    await expect(shopper.getByTestId('request-quote-plan')).toContainText('Primera entrega:');
    await expect(shopper.getByTestId('request-quote-plan')).toContainText(/\(\d+ entregas\)/);
    await expect(shopper.getByTestId('request-quote-total')).toHaveText('$730.00');
    await shopper.getByTestId('request-quote-accept').click();
    await expect(
      shopper.getByRole('heading', { name: '¿Aceptar la suscripción de $730.00 por entrega?' }),
    ).toBeVisible();
    await shopper.getByRole('button', { name: 'Sí, aceptar' }).click();
    await expect(
      shopper.getByText('Aceptaste la cotización: avisamos a la florería'),
    ).toBeVisible();

    // 4. La fioreria: «Crear la suscripción» dalla richiesta, le prime consegne, «Confirmar».
    await page.goto(shopRequestPath);
    await page.getByTestId('request-create-subscription').getByRole('link').click();
    await expect(page).toHaveURL(/\/orders\/subscriptions\/new\?quote=[0-9a-f-]{36}$/);
    await expect(page.getByTestId('subscription-draft-deliveries').locator('li')).toHaveCount(8);
    await expectFitsAt320(page, 'subscription-new');
    await page.getByTestId('subscription-confirm').click();
    await expect(page).toHaveURL(/\/orders\/subscriptions\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('SUS-');
    const subscriptionPath = new URL(page.url()).pathname;
    const deliveries = page.getByTestId('subscription-deliveries').locator('li');
    await expect(deliveries).toHaveCount(8);
    await expect(page.getByTestId('subscription-total')).toHaveText('$730.00');
    await expectFitsAt320(page, 'subscription-page');

    // 5. Chi compra: l'email, «Tu suscripción» nel conto, salta la prima consegna.
    await waitForEmail(email, { subject: `Tu suscripción con ${SHOP} empieza el` });
    await shopper.goto(buyerRequestPath);
    const card = shopper.getByTestId('buyer-subscription');
    await expect(card.getByTestId('buyer-subscription-status')).toHaveText('Activa');
    await expect(card.getByTestId('buyer-subscription-price')).toContainText('$730.00');
    const skip = card.locator('[data-testid^="buyer-skip-"]').first();
    const skippedDate = ((await skip.getAttribute('data-testid')) ?? '').replace('buyer-skip-', '');
    await skip.click();
    await shopper.getByRole('button', { name: 'Saltar la entrega' }).click();
    await expect(shopper.getByText('Saltaste la entrega')).toBeVisible();
    await expect(card.getByTestId(`buyer-delivery-${skippedDate}`)).toContainText('La saltaste');
    await expectFitsAt320(shopper, 'buyer-subscription');
    await shopper.goto('/cuenta');
    await expect(shopper.getByTestId('request-subscription-status').first()).toHaveText(
      'Suscripción activa',
    );

    // 6. La fioreria la vede saltata; salta e rimette un'altra consegna.
    await page.goto(subscriptionPath);
    await expect(page.getByTestId(`subscription-delivery-${skippedDate}`)).toContainText(
      'Saltada por el cliente',
    );
    const shopSkip = page.locator('[data-testid^="subscription-skip-"]').first();
    const shopDate = ((await shopSkip.getAttribute('data-testid')) ?? '').replace(
      'subscription-skip-',
      '',
    );
    await shopSkip.click();
    await page.getByLabel('Nota para ti (opcional)').fill('Inventario');
    await page.getByRole('button', { name: 'Saltar la entrega' }).click();
    await expect(page.getByText('Entrega saltada')).toBeVisible();
    await expect(page.getByTestId(`subscription-delivery-${shopDate}`)).toContainText(
      'Saltada por ti',
    );
    await page.getByTestId(`subscription-undo-${shopDate}`).click();
    await page.getByRole('button', { name: 'Recuperar la entrega' }).click();
    await expect(page.getByText('La entrega vuelve a estar programada')).toBeVisible();
    await expect(page.getByTestId(`subscription-delivery-${shopDate}`)).toContainText('Programada');

    // Lo staff legge e non cambia.
    const staffContext = await browser.newContext({ storageState: 'e2e/.auth/staff.json' });
    const staff = await staffContext.newPage();
    await staff.goto(subscriptionPath);
    await expect(staff.getByRole('heading', { level: 1 })).toContainText('SUS-');
    await expect(staff.locator('[data-testid^="subscription-skip-"]')).toHaveCount(0);
    await expect(staff.getByTestId('subscription-end')).toHaveCount(0);
    await expect(staff.getByTestId('subscription-change-open')).toHaveCount(0);
    await expect(staff.getByTestId('subscription-pause-open')).toHaveCount(0);
    await staffContext.close();

    // 7. M7-2, il cambio: la fioreria propone un prezzo nuovo; chi compra lo vede in «Mi cuenta» e
    //    lo accetta dal conto; il prezzo di ogni consegna cambia per tutti e due.
    await page.goto(subscriptionPath);
    await page.getByTestId('subscription-change-open').click();
    await expect(page).toHaveURL(/\/orders\/subscriptions\/[0-9a-f-]{36}\/change$/);
    await page.getByTestId('change-line-0').getByLabel('Precio', { exact: true }).fill('700');
    await expect(page.getByTestId('change-preview-total')).toContainText('$780.00');
    await page.getByLabel('Mensaje para el cliente (opcional)').fill('Subieron las rosas.');
    await expectFitsAt320(page, 'subscription-change-form');
    await page.getByTestId('change-submit').click();
    await expect(page).toHaveURL(new RegExp(`${subscriptionPath}$`));
    await expect(page.getByTestId('subscription-change-state')).toContainText(
      'Enviado al cliente el',
    );
    await page.goto('/app/las-camelias/orders/subscriptions');
    await expect(
      page.getByTestId('subscriptions-list').getByTestId('subscription-change-badge').first(),
    ).toHaveText('Cambio pendiente');

    await waitForEmail(email, { subject: `${SHOP} te propone un cambio en tu suscripción SUS-` });
    await shopper.goto('/cuenta');
    const mine = shopper.getByTestId('account-subscriptions');
    await expect(mine.getByTestId('account-subscription-change')).toHaveText('Cambio por revisar');
    await expectFitsAt320(shopper, 'account-subscriptions');
    await mine.getByTestId('account-subscription-row').first().getByRole('link').click();
    await expect(shopper).toHaveURL(new RegExp(`${buyerRequestPath}$`));
    const proposal = card.getByTestId('buyer-subscription-change');
    await expect(proposal).toContainText(`${SHOP} te propone un cambio`);
    await expect(proposal).toContainText('Subieron las rosas.');
    await expect(proposal.getByTestId('subscription-change-total')).toHaveText(
      'Por entrega: $730.00 → $780.00',
    );
    await expectFitsAt320(shopper, 'buyer-subscription-change');
    await proposal.getByTestId('buyer-change-accept').click();
    await expect(
      shopper.getByRole('heading', { name: '¿Aceptar el cambio? Cada entrega queda en $780.00.' }),
    ).toBeVisible();
    await shopper.getByTestId('buyer-change-accept-submit').click();
    await expect(shopper.getByText('Cambio aceptado.')).toBeVisible();
    await expect(card.getByTestId('buyer-subscription-change-state')).toContainText(
      'Aceptaste el cambio el',
    );
    await expect(card.getByTestId('buyer-subscription-price')).toContainText('$780.00');
    await waitForEmail(OWNER_EMAIL, { subject: 'aceptó el cambio de la suscripción SUS-' });
    await page.goto(subscriptionPath);
    await expect(page.getByTestId('subscription-change-state')).toContainText(
      'El cliente aceptó el cambio el',
    );
    await expect(page.getByTestId('subscription-total')).toHaveText('$780.00');

    // 8. M7-2, la pausa: chi compra mette in pausa dal conto (finché non la riprende); la fioreria
    //    la vede e la toglie; chi compra riceve l'email.
    await shopper.goto(buyerRequestPath);
    await card.getByTestId('buyer-pause-open').click();
    await shopper.getByTestId('buyer-pause-open-submit').click();
    await expect(shopper.getByText('Tus entregas quedaron en pausa.')).toBeVisible();
    await expect(card.getByTestId('buyer-subscription-pause-state')).toContainText(
      'hasta que las reanudes',
    );
    await expect(card.getByTestId('buyer-subscription-deliveries')).toContainText('En pausa');
    await expectFitsAt320(shopper, 'buyer-subscription-pause');
    await waitForEmail(OWNER_EMAIL, { subject: 'pausó la suscripción SUS-' });
    await page.goto('/app/las-camelias/orders/subscriptions');
    await expect(
      page.getByTestId('subscriptions-list').getByTestId('subscription-paused-badge').first(),
    ).toHaveText('Pausa programada');
    await page.goto(subscriptionPath);
    const shopPause = page.getByTestId('subscription-pause');
    await expect(shopPause.getByTestId('subscription-pause-state')).toContainText(
      'Pausa programada desde la entrega del',
    );
    await expect(shopPause).toContainText('La puso el cliente desde su cuenta.');
    await shopPause.getByTestId('subscription-resume').click();
    await page.getByTestId('subscription-resume-submit').click();
    await expect(page.getByText('Pausa quitada: las entregas vuelven.')).toBeVisible();
    await expect(shopPause).toContainText('Sin pausa: las entregas siguen cada semana.');
    await waitForEmail(email, { subject: `Tu suscripción con ${SHOP} sigue el` });

    // 9. Report → «Suscripciones».
    await page.goto('/app/las-camelias/reports');
    await page.getByTestId('reports-tab-subscriptions').click();
    await expect(page).toHaveURL(/\/reports\/subscriptions$/);
    await expect(page.getByTestId('subscription-kpis')).toBeVisible();
    await expect(page.getByTestId('subscription-changes')).toContainText('Aceptados');
    await expect(page.getByTestId('subscription-period')).toContainText('Nuevas');
    await expectFitsAt320(page, 'reports-subscriptions');

    // 10. Chi compra annulla; la fioreria riceve l'email e lo vede finito.
    await shopper.goto(buyerRequestPath);
    await card.getByTestId('buyer-subscription-cancel').click();
    await shopper.getByRole('dialog').getByRole('button', { name: 'Cancelar suscripción' }).click();
    await expect(shopper.getByText('Cancelaste tu suscripción', { exact: true })).toBeVisible();
    await expect(card.getByTestId('buyer-subscription-status')).toHaveText('Terminada');
    await waitForEmail(OWNER_EMAIL, { subject: 'Se canceló la suscripción SUS-' });
    await page.goto(subscriptionPath);
    await expect(page.getByTestId('subscription-ended')).toContainText('El cliente la canceló');
    await page.goto('/app/las-camelias/orders/subscriptions?filter=ended');
    await expect(page.getByTestId('subscriptions-list')).toContainText('Ana Semanal');
    await visitor.close();

    await unpublish(page, weeklySettings);
    await closeStore(page);
  });
});
