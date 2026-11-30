import { expect, test, type Page } from '@playwright/test';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, uniqueEmail, waitForEmail } from './support/mailbox';
import { ownClientHeaders } from './support/network';
import { runSystemSql } from './support/sql';
import { closeStore, ensurePublishedWithOrders, newBuyer } from './support/store';

/**
 * Marketplace M5-1 «Servicios en tu tienda» (ADR-089), dalle due parti:
 *  - la fioreria scrive e accende «Eventos y bodas» con una foto e crea un servizio suo;
 *  - chi compra lo vede nella sezione «Servicios» della vetrina, entra (si registra) e manda una
 *    richiesta con una foto di ispirazione; riceve «Recibimos tu solicitud» e la trova nel conto;
 *  - la fioreria la trova in «Por atender», nel menu e in «Solicitudes», la apre (foto privata) e la
 *    rifiuta con un motivo pronto; chi compra legge il motivo nel conto e per email;
 *  - lo staff vede la richiesta ma non la rifiuta; le pagine stanno in 320 px.
 * M5-2 «Dal preventivo all'ordine»: la fioreria prepara il preventivo dalla richiesta e lo invia;
 * chi compra lo vede nel conto, scrive con una foto e lo accetta; la fioreria lo trova in «Por
 * atender», risponde e crea l'ordine, che chi compra segue nel suo conto.
 * Alla fine i servizi tornano spenti e la tienda chiusa, come per gli altri test.
 */

const OWNER_EMAIL = 'duena@lascamelias.test';
const SHOP = 'Florería Las Camelias';
const TENANT = `(SELECT "id" FROM "Tenant" WHERE "slug" = 'las-camelias')`;

/** Un servizio dalle Impostazioni: la sua scheda, la descrizione e (se serve) acceso. */
async function describeAndPublish(page: Page, description: string): Promise<void> {
  await page.getByLabel('Descripción').fill(description);
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Servicio guardado')).toBeVisible();
  const publish = page.getByTestId('service-publish');
  if ((await publish.textContent())?.includes('Poner en la tienda')) {
    await publish.click();
    await expect(page.getByText('El servicio ya está en tu tienda')).toBeVisible();
  }
}

/** Spegne un servizio dalla sua scheda (idempotente). */
async function unpublish(page: Page, href: string): Promise<void> {
  await page.goto(href);
  const toggle = page.getByTestId('service-publish');
  if ((await toggle.textContent())?.includes('Quitar de la tienda')) {
    await toggle.click();
    await expect(page.getByText('Quitaste el servicio de tu tienda')).toBeVisible();
  }
}

test.describe('servicios en la tienda y solicitudes (M5-1)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test.beforeAll(() => {
    // Il database dell'E2E non si azzera fra le esecuzioni: i «Coronas fúnebres» e le foto di
    // «Eventos y bodas» delle prove di prima vanno in archivio (come farebbe la fioreria), così non
    // si arriva al massimo di 20 servizi e di 6 foto.
    runSystemSql(
      `UPDATE "StorefrontService" SET "status" = 'ARCHIVED', "isPublished" = false, "archivedAt" = now()
       WHERE "tenantId" = ${TENANT} AND "kind" = 'CUSTOM' AND "status" = 'ACTIVE'
         AND "name" = 'Coronas fúnebres';
       UPDATE "StorefrontServicePhoto" p SET "status" = 'ARCHIVED', "archivedAt" = now()
       FROM "StorefrontService" s
       WHERE p."tenantId" = ${TENANT} AND s."tenantId" = p."tenantId" AND s."id" = p."serviceId"
         AND s."kind" = 'EVENT' AND p."status" = 'ACTIVE';`,
    );
  });

  test('la florería publica servicios, el cliente pide uno con una foto y la florería lo rechaza', async ({
    page,
    browser,
  }) => {
    await ensurePublishedWithOrders(page);

    // 1. Impostazioni → Negozio online → «Servicios en tu tienda»: «Eventos y bodas» con una foto.
    await page.goto('/app/las-camelias/settings/store');
    await page.getByRole('link', { name: 'Administrar servicios' }).click();
    await expect(page).toHaveURL(/\/settings\/store\/services$/);
    await page.getByTestId('service-row-event').getByRole('link', { name: 'Editar' }).click();
    await expect(page).toHaveURL(/\/settings\/store\/services\/(event|[0-9a-f-]{36})$/);
    // Le foto già presenti (un'esecuzione precedente in locale) non contano: una in più.
    const photos = page.getByTestId('service-photos').locator('img');
    const before = await photos.count();
    await page.locator('input[name="files"]').setInputFiles('e2e/fixtures/ramo.jpg');
    await page.getByRole('button', { name: 'Subir fotos' }).click();
    await expect(photos).toHaveCount(before + 1);
    await describeAndPublish(page, 'Bodas, XV años y bautizos: ramo, centros de mesa y montaje.');
    const eventSettings = page.url();
    await expectFitsAt320(page, 'service-settings');

    // Un servizio della fioreria: nome, descrizione, acceso.
    await page.goto('/app/las-camelias/settings/store/services');
    await page.getByLabel('Nuevo servicio').fill('Coronas fúnebres');
    await page.getByRole('button', { name: 'Crear servicio' }).click();
    // Si apre la scheda del servizio nuovo, spento.
    await expect(page).toHaveURL(/\/settings\/store\/services\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Coronas fúnebres' })).toBeVisible();
    await describeAndPublish(page, 'Coronas y cruces con entrega el mismo día.');
    const customSettings = page.url();

    // 2. Chi compra: la sezione «Servicios» della vetrina e la pagina del servizio.
    const visitor = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: ownClientHeaders(),
    });
    const shopper = await visitor.newPage();
    await shopper.goto('/f/las-camelias');
    const services = shopper.getByTestId('storefront-services');
    await expect(services.getByText('Eventos y bodas')).toBeVisible();
    await expect(services.getByText('Coronas fúnebres').first()).toBeVisible();
    await services.getByTestId('storefront-service-EVENT').click();
    await expect(shopper.getByTestId('service-title')).toHaveText('Eventos y bodas');
    const servicePath = new URL(shopper.url()).pathname;

    // Senza conto: «Entrar o crear cuenta» e si torna qui dopo la conferma dell'email.
    await shopper.getByTestId('service-sign-in').getByRole('link').click();
    await shopper.getByRole('link', { name: 'Regístrate' }).click();
    const email = uniqueEmail('servicios');
    const password = 'una-clave-segura-789';
    await shopper.getByLabel('Nombre completo').fill('Renata Eventos');
    await shopper.getByLabel('Correo electrónico').fill(email);
    await shopper.getByLabel('Contraseña', { exact: true }).fill(password);
    await shopper.getByLabel('Confirma la contraseña').fill(password);
    await shopper.getByRole('button', { name: 'Crear cuenta' }).click();
    const verification = await waitForEmail(email, { subject: 'Confirma tu correo' });
    await shopper.goto(linkFrom(verification, '/api/auth/verify-email'));
    await expect(shopper).toHaveURL(new RegExp(`${servicePath}$`));

    // 3. Il modulo dell'evento, con una foto di ispirazione.
    const form = shopper.getByTestId('service-request-form');
    await form.getByLabel('Tipo de evento').selectOption({ label: 'Boda' });
    await form.getByLabel('Invitados').fill('120');
    await form.getByLabel('Lugar').fill('Jardín Las Palmas, Aguascalientes');
    const date = form.getByLabel('Fecha');
    await date.fill((await date.getAttribute('min')) ?? '');
    await form.getByLabel('Presupuesto (MXN)').fill('25000');
    await form.getByLabel('Cuéntale más (opcional)').fill('Flores blancas y eucalipto.');
    await form.getByTestId('service-request-photos').setInputFiles('e2e/fixtures/rosa.jpg');
    await expect(form.getByText('rosa.jpg')).toBeVisible();
    await form.getByLabel('Tu teléfono').fill('449 555 0177');
    await expectFitsAt320(shopper, 'service-request-form');
    await form.getByRole('button', { name: 'Enviar solicitud' }).click();

    await expect(shopper).toHaveURL(/\/cuenta\/solicitudes\/[0-9a-f-]{36}\?enviada=1$/);
    await expect(shopper.getByTestId('request-sent')).toContainText(SHOP);
    await expect(shopper.getByTestId('request-status')).toHaveText('Enviada');
    await expect(shopper.getByTestId('service-request-photos-list').locator('img')).toHaveCount(1);
    const buyerRequestPath = new URL(shopper.url()).pathname;
    const received = await waitForEmail(email, { subject: 'Recibimos tu solicitud SOL-' });
    const number = /SOL-\d+/.exec(received.subject)?.[0] ?? '';
    expect(number).not.toBe('');
    await expectFitsAt320(shopper, 'buyer-request');
    // «Mis solicitudes» nel conto.
    await shopper.goto('/cuenta');
    await expect(shopper.getByTestId('account-requests')).toContainText(number);

    // 4. La fioreria: l'email senza il messaggio, «Por atender», il numero nel menu, l'elenco.
    const shopMail = await waitForEmail(OWNER_EMAIL, {
      subject: `Nueva solicitud ${number}: Eventos y bodas`,
    });
    expect(shopMail.text).not.toContain('Flores blancas y eucalipto');
    await page.goto('/app/las-camelias');
    await expect(page.getByTestId('todo-service-requests')).toBeVisible();
    await expect(
      page
        .getByRole('link', { name: /Solicitudes/ })
        .first()
        .getByTestId('nav-badge'),
    ).toBeVisible();
    await page.getByTestId('todo-service-requests').getByRole('link').click();
    await expect(page).toHaveURL(/\/requests\?filter=new$/);
    await page
      .getByTestId('requests-list')
      .getByRole('link', { name: new RegExp(number) })
      .click();
    await expect(page.getByTestId('request-status')).toHaveText('Nueva');
    await expect(page.getByRole('link', { name: 'Renata Eventos' })).toBeVisible();
    await expect(page.getByText('Flores blancas y eucalipto.')).toBeVisible();
    await expect(page.getByTestId('service-request-photos-list').locator('img')).toHaveCount(1);
    const shopRequestPath = new URL(page.url()).pathname;
    await expectFitsAt320(page, 'shop-request');

    // Lo staff la vede ma non la rifiuta.
    const staffContext = await browser.newContext({ storageState: 'e2e/.auth/staff.json' });
    const staff = await staffContext.newPage();
    await staff.goto(shopRequestPath);
    await expect(staff.getByTestId('request-status')).toHaveText('Nueva');
    await expect(staff.getByTestId('decline-request-form')).toHaveCount(0);
    await staffContext.close();

    // 5. «Rechazar» con un motivo pronto.
    const decline = page.getByTestId('decline-request-form');
    await decline.getByText('No llegamos a ese lugar').click();
    await decline.getByRole('button', { name: 'Rechazar la solicitud' }).click();
    await expect(page.getByText('Solicitud rechazada: le avisamos al cliente')).toBeVisible();
    await expect(page.getByTestId('request-status')).toHaveText('Rechazada');

    // 6. Chi compra legge il motivo nel conto e per email.
    const declined = await waitForEmail(email, {
      subject: `${SHOP} no puede atender tu solicitud ${number}`,
    });
    expect(declined.text).toContain('No llegamos a ese lugar.');
    await shopper.goto(buyerRequestPath);
    await expect(shopper.getByTestId('request-status')).toHaveText('La florería no puede');
    await expect(shopper.getByTestId('request-declined')).toContainText('No llegamos a ese lugar.');
    await expect(shopper.getByTestId('request-cancel')).toHaveCount(0);
    await visitor.close();

    // Come prima per gli altri test: la foto aggiunta tolta, servizi spenti, tienda chiusa.
    await page.goto(eventSettings);
    await page.getByRole('button', { name: 'Quitar la foto' }).last().click();
    await expect(page.getByText('Foto quitada')).toBeVisible();
    await unpublish(page, eventSettings);
    await unpublish(page, customSettings);
    await closeStore(page);
  });

  test("M5-2: preventivo dalla richiesta, accettato dal conto, poi l'ordine nel conto", async ({
    page,
    browser,
  }) => {
    test.setTimeout(420_000);
    await ensurePublishedWithOrders(page);
    await page.goto('/app/las-camelias/settings/store/services');
    await page.getByTestId('service-row-event').getByRole('link', { name: 'Editar' }).click();
    await expect(page).toHaveURL(/\/settings\/store\/services\/(event|[0-9a-f-]{36})$/);
    const eventSettings = page.url();
    const publish = page.getByTestId('service-publish');
    if ((await publish.textContent())?.includes('Poner en la tienda')) {
      await publish.click();
      await expect(page.getByText('El servicio ya está en tu tienda')).toBeVisible();
    }

    // Chi compra (già registrata) manda la richiesta di un evento.
    const { visitor, shopper, email } = await newBuyer(browser, 'Marisol Cotiza', 'cotiza');
    await shopper.goto('/f/las-camelias');
    await shopper
      .getByTestId('storefront-services')
      .getByTestId('storefront-service-EVENT')
      .click();
    const form = shopper.getByTestId('service-request-form');
    await form.getByLabel('Tipo de evento').selectOption({ label: 'XV años' });
    await form.getByLabel('Invitados').fill('150');
    await form.getByLabel('Lugar').fill('Salón Los Arcos');
    const date = form.getByLabel('Fecha');
    await date.fill((await date.getAttribute('min')) ?? '');
    await form.getByLabel('Tu teléfono').fill('449 555 0188');
    await form.getByRole('button', { name: 'Enviar solicitud' }).click();
    await expect(shopper).toHaveURL(/\/cuenta\/solicitudes\/[0-9a-f-]{36}\?enviada=1$/);
    const buyerRequestPath = new URL(shopper.url()).pathname;
    const received = await waitForEmail(email, { subject: 'Recibimos tu solicitud SOL-' });
    const number = /SOL-\d+/.exec(received.subject)?.[0] ?? '';
    expect(number).not.toBe('');

    // La fioreria: dalla richiesta, «Preparar cotización» con un concepto, poi «Enviada».
    const shopMail = await waitForEmail(OWNER_EMAIL, {
      subject: `Nueva solicitud ${number}: Eventos y bodas`,
    });
    const shopRequestPath = new URL(linkFrom(shopMail, '/app/las-camelias/requests/')).pathname;
    await page.goto(shopRequestPath);
    await page.getByTestId('request-prepare-quote').click();
    await expect(page).toHaveURL(/\/quotes\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('quote-from-request')).toContainText(number);
    await page.getByRole('button', { name: 'Agregar concepto libre' }).click();
    await page.getByRole('textbox', { name: 'Concepto' }).fill('Centros de mesa');
    await page.getByRole('textbox', { name: 'Precio unitario (MXN)' }).fill('950');
    await page
      .locator('form')
      .filter({ has: page.getByRole('textbox', { name: 'Concepto' }) })
      .getByRole('button', { name: 'Agregar', exact: true })
      .click();
    await expect(page.getByTestId('quote-total')).toHaveText('$950.00');
    await page.getByRole('button', { name: 'Marcar como enviada' }).click();
    await expect(page.getByText('Estado actualizado: Enviada')).toBeVisible();

    // Chi compra: l'email e il preventivo nel conto; un messaggio con una foto; «Aceptar».
    await waitForEmail(email, { subject: `${SHOP} te envió la cotización COT-` });
    await shopper.goto(buyerRequestPath);
    await expect(shopper.getByTestId('request-status')).toHaveText('Con cotización');
    await expect(shopper.getByTestId('request-quote-total')).toHaveText('$950.00');
    const buyerThread = shopper.getByTestId('buyer-request-messages');
    await buyerThread.getByLabel('Mensaje').fill('¿Pueden usar flores lilas?');
    await buyerThread.getByTestId('message-photo-input').setInputFiles('e2e/fixtures/rosa.jpg');
    await buyerThread.getByRole('button', { name: 'Enviar' }).click();
    await expect(shopper.getByText('Mensaje enviado')).toBeVisible();
    await expect(buyerThread.getByRole('img', { name: 'Foto del mensaje' })).toBeVisible();
    await expectFitsAt320(shopper, 'buyer-request-quote');
    await shopper.getByTestId('request-quote-accept').click();
    await shopper.getByRole('button', { name: 'Sí, aceptar' }).click();
    await expect(
      shopper.getByText('Aceptaste la cotización: avisamos a la florería'),
    ).toBeVisible();
    await expect(shopper.getByTestId('request-status')).toHaveText('Aceptada');

    // La fioreria: l'email, «Por atender», il messaggio con la foto, la risposta, l'ordine.
    const acceptedMail = await waitForEmail(OWNER_EMAIL, { subject: `(${number})` });
    expect(acceptedMail.subject).toContain('El cliente aceptó la cotización');
    await page.goto('/app/las-camelias');
    await page.getByTestId('todo-accepted-requests').getByRole('link').click();
    await expect(page).toHaveURL(/\/requests\?filter=accepted$/);
    await page
      .getByTestId('requests-list')
      .getByRole('link', { name: new RegExp(number) })
      .click();
    await expect(page.getByTestId('request-status')).toHaveText('Aceptada');
    const shopThread = page.getByTestId('request-messages-card');
    await expect(shopThread.getByText('¿Pueden usar flores lilas?')).toBeVisible();
    await expect(shopThread.getByRole('img', { name: 'Foto del mensaje' })).toBeVisible();
    await shopThread.getByLabel('Mensaje').fill('¡Claro! Lilas y blancas.');
    await shopThread.getByRole('button', { name: 'Enviar' }).click();
    await expect(page.getByText('Mensaje enviado')).toBeVisible();
    await expectFitsAt320(page, 'shop-request-accepted');
    await page.getByTestId('request-create-order').getByRole('link').click();
    await expect(page.getByTestId('order-from-request')).toContainText(number);
    await page.getByText('Recoge en tienda').click();
    await page.getByRole('button', { name: 'Crear pedido' }).click();
    await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('PED-');

    // Chi compra: «aceptó tu pedido» per email, «Ver mi pedido» dalla richiesta chiusa.
    await waitForEmail(email, { subject: `${SHOP} aceptó tu pedido PED-` });
    await shopper.goto(buyerRequestPath);
    await expect(shopper.getByTestId('request-status')).toHaveText('Cerrada');
    await expect(shopper.getByTestId('buyer-request-messages')).toContainText('Lilas y blancas');
    await shopper.getByTestId('request-order').getByRole('link').click();
    await expect(shopper).toHaveURL(/\/cuenta\/pedidos\/[0-9a-f-]{36}$/);
    await visitor.close();

    await unpublish(page, eventSettings);
    await closeStore(page);
  });
});
