import { expect, test } from '@playwright/test';
import { E2E_CRON_SECRET } from '../playwright.config';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, waitForEmail } from './support/mailbox';
import { runSystemSql } from './support/sql';
import { closeStore, ensurePublishedWithOrders, newBuyer, sendOrder } from './support/store';

/**
 * Marketplace M8-2 «Opinioni, ordina di nuovo e report online» (ADR-094), dalle due parti:
 *  - chi compra ritira l'ordine; il giorno dopo il lavoro di ogni giorno gli manda «¿Cómo te fue?»;
 *    dalla pagina dell'ordine (a 320 px) pubblica 4 stelle con un commento;
 *  - la fioreria riceve l'email, trova «1 opinión por responder» in «Por atender», risponde da
 *    Pedidos → Opiniones e la segnala a Gardelia («Otro motivo» vuole la nota);
 *  - con tre opinioni visibili la vetrina mostra la media, la sezione «Opiniones» e la pagina
 *    `/opiniones`; la ricerca la scheda con le stelle;
 *  - «Repetir pedido» fa una bozza che riparte dal ritiro in negozio; «Pedir de nuevo» dalla riga
 *    di «Mis pedidos» riapre il modulo d'ordine con il ritiro già scelto;
 *  - Reportes → «Tienda en línea» mostra gli ordini arrivati e le opinioni.
 * Alla fine le opinioni della prova vanno via e la tienda torna chiusa, come per gli altri test.
 */

const OWNER_EMAIL = 'duena@lascamelias.test';
const SHOP = 'Florería Las Camelias';
const TENANT = `(SELECT "id" FROM "Tenant" WHERE "slug" = 'las-camelias')`;
const COMMENT = 'Llegó perfecto y muy fresco, gracias.';
const REPLY = '¡Gracias, Lucía! Te esperamos pronto.';

/** L'ordine dalla mail «Nuevo pedido en línea»: il percorso della pagina della fioreria. */
async function shopOrderPath(number: string): Promise<string> {
  const mail = await waitForEmail(OWNER_EMAIL, { subject: `Nuevo pedido en línea ${number}` });
  return new URL(linkFrom(mail, '/app/las-camelias/orders/')).pathname;
}

/**
 * Due opinioni in più (di conti già eliminati: «Cliente»), con la risposta della fioreria, su altri
 * ordini: con quella di chi compra fanno tre, e la vetrina mostra media e numero.
 */
function twoMoreReviews(exceptOrderId: string): void {
  runSystemSql(`
    INSERT INTO "OrderReview" ("id", "tenantId", "orderId", "rating", "comment", "reply",
      "repliedAt", "updatedAt")
    SELECT gen_random_uuid(), o."tenantId", o."id", 5, 'Todo perfecto, muy puntuales.',
      'Gracias por tu pedido.', now(), now()
    FROM "Order" o
    WHERE o."tenantId" = ${TENANT} AND o."id" <> '${exceptOrderId}'
      AND NOT EXISTS (SELECT 1 FROM "OrderReview" r WHERE r."orderId" = o."id")
    ORDER BY o."number"
    LIMIT 2;`);
}

test.describe('opiniones, pedir de nuevo y reporte en línea (M8-2)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test.afterAll(async ({ browser }) => {
    // Le opinioni della prova vanno via: gli altri test vedono la vetrina senza stelle.
    runSystemSql(`DELETE FROM "OrderReview" WHERE "tenantId" = ${TENANT};`);
    const context = await browser.newContext({ storageState: 'e2e/.auth/owner.json' });
    await closeStore(await context.newPage());
    await context.close();
  });

  test('opinión, respuesta y reporte; vitrina y búsqueda; repetir y pedir de nuevo; reporte', async ({
    page,
    browser,
    request,
  }) => {
    runSystemSql(`DELETE FROM "OrderReview" WHERE "tenantId" = ${TENANT};`);
    await ensurePublishedWithOrders(page);
    const { visitor, shopper, email } = await newBuyer(browser, 'Lucía Opinión', 'opinion');
    await shopper.setViewportSize({ width: 320, height: 800 });
    const number = await sendOrder(shopper, 'PICKUP');

    // La fioreria accetta e lo dà ritirato.
    const shopPath = await shopOrderPath(number);
    const orderId = shopPath.split('/').pop() ?? '';
    await page.goto(shopPath);
    await page
      .getByTestId('online-pending')
      .getByRole('button', { name: 'Aceptar pedido' })
      .click();
    await expect(
      page.getByText('Pedido aceptado: le avisamos al cliente por correo.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Empezar a preparar' }).click();
    await expect(page.getByText('Pedido marcado como «En preparación»')).toBeVisible();
    await page.getByRole('button', { name: /^Marcar listo/ }).click();
    await page.getByRole('button', { name: 'Marcar recogido' }).click();
    await expect(page.getByText('Pedido marcado como «Recogido»')).toBeVisible();
    // Senza opinione la scheda non c'è.
    await expect(page.getByTestId('order-review')).toHaveCount(0);

    // Il giorno dopo il lavoro di ogni giorno manda «¿Cómo te fue?».
    runSystemSql(
      `UPDATE "Order" SET "statusChangedAt" = (now() AT TIME ZONE 'UTC') - interval '13 hours' WHERE "id" = '${orderId}';`,
    );
    const cron = { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } };
    expect((await request.post('/api/internal/maintenance', cron)).ok()).toBe(true);
    const ask = await waitForEmail(email, { subject: `¿Cómo te fue con tu pedido ${number}?` });
    const reviewUrl = linkFrom(ask, '/cuenta/pedidos/');
    expect(reviewUrl).toMatch(/#opinion$/);

    // Chi compra, a 320 px: 4 stelle e un commento.
    await shopper.goto(reviewUrl);
    const card = shopper.getByTestId('buyer-review');
    await expect(card.getByText('¿Cómo te fue?')).toBeVisible();
    await expect(card).toContainText(`Se verá en la tienda de ${SHOP} como «Lucía O.».`);
    await expectFitsAt320(shopper, 'buyer-review-form');
    // Senza stelle non si pubblica.
    await card.getByRole('button', { name: 'Publicar opinión' }).click();
    await expect(card.getByText('Este campo es obligatorio.')).toBeVisible();
    await card.getByRole('radio', { name: '4 estrellas' }).check({ force: true });
    await card.getByLabel('Cuéntanos más (opcional)').fill(COMMENT);
    await card.getByRole('button', { name: 'Publicar opinión' }).click();
    await expect(shopper.getByText('Gracias: tu opinión ya está en la tienda.')).toBeVisible();
    await expect(card.getByTestId('buyer-review-mine')).toContainText(COMMENT);
    await expect(card.getByRole('img', { name: '4 de 5 estrellas' })).toBeVisible();

    // La fioreria: l'email (senza il testo) e «Por atender».
    const notice = await waitForEmail(OWNER_EMAIL, {
      subject: `Nueva opinión sobre el pedido ${number}: 4 estrellas`,
    });
    expect(notice.text).not.toContain(COMMENT);
    await page.goto('/app/las-camelias');
    const todo = page.getByTestId('todo-reviews');
    await expect(todo).toContainText('1 opinión por responder');
    await todo.getByRole('link').click();
    await expect(page).toHaveURL(/\/orders\/reviews\?filtro=to_answer$/);
    await expect(page.getByTestId('reviews-filter-to_answer')).toHaveAttribute(
      'aria-current',
      'page',
    );
    const list = page.getByTestId('reviews-list');
    await expect(list).toContainText('Lucía O.');
    await expect(list).toContainText(COMMENT);
    await expectFitsAt320(page, 'orders-reviews');
    await list.getByRole('link').filter({ hasText: COMMENT }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}#opinion$`));

    // «Responder»: la risposta pubblica.
    const shopCard = page.getByTestId('order-review');
    await expect(shopCard.getByTestId('order-review-comment')).toHaveText(COMMENT);
    await shopCard.getByRole('button', { name: 'Responder' }).click();
    const replyDialog = page.getByRole('dialog');
    await replyDialog.getByLabel('Respuesta').fill(REPLY);
    await replyDialog.getByRole('button', { name: 'Publicar respuesta' }).click();
    await expect(page.getByText('Respuesta publicada')).toBeVisible();
    await expect(shopCard.getByTestId('order-review-reply')).toContainText(REPLY);
    await expect(shopCard.getByRole('button', { name: 'Cambiar respuesta' })).toBeVisible();

    // «Reportar a Gardelia»: con «Otro motivo» la nota è obbligatoria; resta visibile.
    await shopCard.getByRole('button', { name: 'Reportar a Gardelia' }).click();
    const reportDialog = page.getByRole('dialog');
    await reportDialog.getByRole('radio', { name: 'Otro motivo' }).check();
    await reportDialog.getByRole('button', { name: 'Enviar reporte' }).click();
    await expect(reportDialog.getByText('Este campo es obligatorio.')).toBeVisible();
    await reportDialog.getByLabel('Nota para Gardelia').fill('Prueba del reporte');
    await reportDialog.getByRole('button', { name: 'Enviar reporte' }).click();
    await expect(page.getByText('Reporte enviado a Gardelia')).toBeVisible();
    await expect(shopCard.getByTestId('order-review-reported')).toContainText('Otro motivo');
    await expect(shopCard.getByRole('button', { name: 'Reportar a Gardelia' })).toHaveCount(0);

    // Chi compra vede la risposta.
    await shopper.reload();
    await expect(shopper.getByTestId('buyer-review-reply')).toContainText(REPLY);

    // Con tre opinioni visibili: la vetrina, la sezione, la pagina e la ricerca.
    twoMoreReviews(orderId);
    await shopper.goto('/f/las-camelias');
    const rating = shopper.getByTestId('store-rating').first();
    await expect(rating).toContainText('3 opiniones');
    await expect(rating).toContainText('4.7');
    const section = shopper.getByTestId('storefront-reviews');
    await expect(section).toContainText(COMMENT);
    await expect(section).toContainText(`Respuesta de ${SHOP}`);
    await expect(section).toContainText('Lucía O.');
    await expectFitsAt320(shopper, 'storefront-reviews');
    await section.getByRole('link', { name: 'Ver todas las opiniones' }).click();
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/opiniones$/);
    await expect(
      shopper.getByRole('heading', { level: 1, name: `Opiniones de ${SHOP}` }),
    ).toBeVisible();
    await expect(shopper.getByTestId('store-reviews-page').getByRole('listitem')).toHaveCount(3);
    await expectFitsAt320(shopper, 'store-reviews-page');
    await shopper.goto('/buscar?ciudad=Aguascalientes');
    const searchCard = shopper.getByRole('link', { name: new RegExp(SHOP) });
    await expect(searchCard.getByTestId('search-rating')).toContainText('(3)');

    // «Repetir pedido»: una bozza che riparte dal ritiro in negozio.
    await page.goto(shopPath);
    await page.getByTestId('order-repeat').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Crear borrador' }).click();
    const repeated = page.getByTestId('order-repeated');
    await expect(repeated).toContainText(`Borrador de «Repetir pedido» de ${number}`);
    await page.getByRole('link', { name: 'Continuar' }).click();
    await expect(page.getByRole('radio', { name: 'Recoge en tienda' })).toBeChecked();

    // «Pedir de nuevo» dalla riga di «Mis pedidos»: il modulo con il ritiro già scelto.
    await shopper.goto('/cuenta');
    const row = shopper.getByRole('listitem').filter({ hasText: number });
    await row.getByTestId('order-row-reorder').click();
    await expect(shopper).toHaveURL(/\/f\/las-camelias\/pedido\?(.+&)?desde=[\w-]+$/);
    await shopper.getByRole('button', { name: 'Continuar' }).click();
    await expect(shopper.getByRole('radio', { name: 'Recoger en la tienda' })).toBeChecked();

    // Reportes → «Tienda en línea».
    await page.goto('/app/las-camelias/reports/online');
    await expect(page.getByTestId('reports-tab-online')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('online-outcomes')).toContainText('Aceptados');
    await expect(page.getByTestId('online-reviews')).toBeVisible();
    await expectFitsAt320(page, 'reports-online');

    await visitor.close();
  });
});
