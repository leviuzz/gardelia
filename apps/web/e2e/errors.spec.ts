import { expect, test } from '@playwright/test';
import { E2E_CRON_SECRET } from '../playwright.config';

/**
 * Gestione degli errori (fase 0): una risorsa che non esiste (o di un'altra fioreria) risponde
 * 404 DENTRO il menu della fioreria, che resta utilizzabile; ogni risposta porta l'ID della
 * richiesta con cui si ritrova la riga di log.
 */
test.describe('errori nelle pagine della fioreria', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('una risorsa inesistente risponde 404 senza perdere il menu', async ({ page }) => {
    const response = await page.goto(
      '/app/las-camelias/quotes/01936f3e-0000-7000-8000-000000000000',
    );
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toBeVisible();
    await expect(page.getByText('No encontramos lo que buscas o ya no existe.')).toBeVisible();

    // Il menu della fioreria resta: si va altrove senza ricaricare l'app.
    const nav = page.getByRole('navigation').first();
    await expect(nav.getByRole('link', { name: 'Catálogo' })).toBeVisible();
    await page.getByRole('main').getByRole('link', { name: 'Ir al inicio' }).click();
    await expect(page).toHaveURL(/\/app\/las-camelias$/);
  });

  test('una fioreria che non c’è riporta alle proprie fiorerie, non alla home di chi compra', async ({
    page,
  }) => {
    const response = await page.goto('/app/fioreria-che-non-esiste');
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ir al inicio' })).toHaveAttribute('href', '/app');
  });
});

test('una pagina che non esiste fuori dalla fioreria porta all’inizio di tutti (ADR-101)', async ({
  page,
}) => {
  const response = await page.goto('/pagina-che-non-esiste');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toBeVisible();
  // Prima portava a /app, l'area dei fioristi, anche chi compra.
  await expect(page.getByRole('link', { name: 'Ir al inicio' })).toHaveAttribute('href', '/');
});

test('ogni risposta, API comprese, porta l’ID della richiesta', async ({ request }) => {
  const api = await request.get('/api/health');
  expect(api.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  const page = await request.get('/login');
  expect(page.headers()['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  expect(page.headers()['x-request-id']).not.toBe(api.headers()['x-request-id']);
});

test.describe('errori di validazione senza un campo visibile', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });

  test('se il server rifiuta un valore che il form non mostra, l’errore compare', async ({
    page,
  }) => {
    await page.goto('/app/las-camelias/quotes/new');
    // Il cliente arriva dal pulsante premuto (nessun campo da segnare): simuliamo un valore
    // rifiutato dal server, come accadrebbe con una pagina vecchia o manomessa.
    const pick = page.getByRole('button', { name: /^Cotización para / }).first();
    await pick.evaluate((button) => button.setAttribute('value', 'no-es-un-id'));
    await pick.click();
    await expect(page.getByText('Este campo es obligatorio.')).toBeVisible();
    await expect(page).toHaveURL(/\/quotes\/new$/);
  });

  test('un errore scritto accanto al campo non arriva anche come toast, con la CPU lenta', async ({
    page,
  }) => {
    await page.goto('/app/las-camelias/settings');
    await expect(page.getByRole('heading', { name: 'Entregas' })).toBeVisible();
    // Telefono lento: React disegna il nuovo stato dopo più di due frame. Prima il controllo
    // "è già visibile?" partiva comunque e lo stesso messaggio compariva anche nel toast.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    await page.getByRole('textbox', { name: 'Desde', exact: true }).fill('12:00');
    await page.getByRole('textbox', { name: 'Hasta', exact: true }).fill('11:00');
    await page.getByRole('button', { name: 'Agregar franja' }).click();
    const message = 'Indica la hora de inicio y la de fin, en orden.';
    await expect(page.locator('#window-end-error')).toHaveText(message);
    // Un toast in ritardo avrebbe tutto il tempo di comparire. Conteggio secco: `toHaveCount(0)`
    // aspetterebbe che il toast sparisca da solo e passerebbe comunque.
    await page.waitForTimeout(1_500);
    expect(await page.locator('[data-sonner-toast]').filter({ hasText: message }).count()).toBe(0);
  });
});

test('la funzione dei job AI risponde solo con il segreto (404 altrimenti)', async ({
  request,
}) => {
  const path = '/api/internal/ai/drain';
  expect((await request.post(path)).status()).toBe(404);
  expect(
    (await request.post(path, { headers: { authorization: 'Bearer sbagliato' } })).status(),
  ).toBe(404);
  expect(
    (
      await request.post(path, { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } })
    ).status(),
  ).toBe(202);
});

test('i lavori giornalieri rispondono solo con il segreto e dicono cosa hanno fatto', async ({
  request,
}) => {
  const path = '/api/internal/maintenance';
  expect((await request.get(path)).status()).toBe(404);
  const response = await request.get(path, {
    headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
  });
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({
    quotesExpired: expect.any(Number),
    invitationsExpired: expect.any(Number),
    coordinatesPurged: expect.any(Number),
    storePlacesRefreshed: expect.any(Number),
    customerImportsClosed: expect.any(Number),
    onlineOrdersExpired: expect.any(Number),
    // M3: promemoria degli ordini da accettare e foto dei messaggi cancellate.
    onlineOrdersReminded: expect.any(Number),
    orderMessagePhotosDeleted: expect.any(Number),
    // M3-3: foto delle prove di pagamento cancellate.
    paymentProofPhotosDeleted: expect.any(Number),
    // M5: foto delle richieste di servizi cancellate.
    serviceRequestPhotosDeleted: expect.any(Number),
    // M5-2: foto dei messaggi delle richieste cancellate.
    serviceRequestMessagePhotosDeleted: expect.any(Number),
    // M8-2: email «¿Cómo te fue?» del giorno dopo la consegna.
    orderReviewsAsked: expect.any(Number),
    // M7-1: ordini degli abbonamenti, consegne saltate per un giorno chiuso, abbonamenti finiti.
    subscriptionOrdersCreated: expect.any(Number),
    subscriptionDeliveriesClosed: expect.any(Number),
    subscriptionsFinished: expect.any(Number),
    // ADR-096: riassunti del giorno mandati alla squadra.
    dailySummariesSent: expect.any(Number),
    // ADR-100: avvisi della piattaforma (spesa IA oltre le soglie, coda delle immagini ferma).
    platformAlerts: expect.any(Number),
    // M6-2a: prezzi nuovi di Floral Care accettati dal cliente e applicati.
    carePriceChangesApplied: expect.any(Number),
    // M6-3: domande del mese dell'assistente date, e i contratti rimasti senza per il saldo.
    careAssistantMonthlyGiven: expect.any(Number),
    careAssistantMonthlyShort: expect.any(Number),
    careChargesIssued: expect.any(Number),
    careChargesPending: expect.any(Number),
    careVisitsCreated: expect.any(Number),
    careContractsEnded: expect.any(Number),
    carePortalAccessClosed: expect.any(Number),
    carePhotosDeleted: expect.any(Number),
    careEmailsSent: expect.any(Number),
    careMessageDigestsSent: expect.any(Number),
    tenantsPurged: expect.any(Number),
    promos: { tenants: expect.any(Number), sent: expect.any(Number), failed: expect.any(Number) },
    // M8-1: i promemoria delle date speciali di chi compra.
    buyerReminders: { sent: expect.any(Number), failed: expect.any(Number) },
  });
});
