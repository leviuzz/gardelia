import { expect, test } from '@playwright/test';
import { E2E_CRON_SECRET } from '../playwright.config';
import { expectFitsAt320 } from './support/floral-care';
import { linkFrom, waitForEmail } from './support/mailbox';
import { runSystemSql } from './support/sql';
import { closeStore, ensurePublishedWithOrders, newBuyer, pickOpenDay } from './support/store';

/**
 * Marketplace M8-1 «Clienti che tornano» (ADR-094), dalle due parti:
 *  - chi compra ha un codice di una promo della fioreria (arrivato per email): lo scrive nel modulo
 *    d'ordine, «Aplicar» mostra lo sconto, accetta le promozioni, salva la data dell'ordine
 *    («Recordármela cada año») e la condivide, con un telefono di un altro paese;
 *  - la fioreria vede il codice «En un pedido» in Descuentos con il link all'ordine, lo toglie
 *    dall'ordine, e nella scheda del cliente vede chi ha dato il consenso e la data condivisa;
 *  - chi compra trova la data in «Mis fechas especiales», ne aggiunge una vicina, riceve il
 *    promemoria dal lavoro di ogni giorno e lo spegne dal link; poi «Ya no quiero promociones».
 * Alla fine la tienda torna come prima per gli altri test.
 */

const SHOP = 'Florería Las Camelias';
const TENANT = `(SELECT "id" FROM "Tenant" WHERE "slug" = 'las-camelias')`;
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomCode(): string {
  return Array.from(
    { length: 6 },
    () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)],
  ).join('');
}

/** Oggi più `days` nel fuso del Messico (il giorno dei promemoria), come { day, month }. */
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

/**
 * Il cliente della fioreria con l'email di chi compra (senza consenso) e una promo del 10 % già
 * partita per lui, valida per 10 giorni: come la lascia il lavoro di ogni giorno (ADR-047).
 */
function sentPromo(email: string, code: string): void {
  runSystemSql(`
    WITH customer AS (
      INSERT INTO "Customer" ("id", "tenantId", "displayName", "email", "tags", "updatedAt")
      VALUES (gen_random_uuid(), ${TENANT}, 'Rita Regreso', '${email}', ARRAY[]::text[], now())
      RETURNING "id", "tenantId"
    ), occasion AS (
      INSERT INTO "CustomerOccasion" ("id", "tenantId", "customerId", "type", "month", "day", "updatedAt")
      SELECT gen_random_uuid(), "tenantId", "id", 'BIRTHDAY', 1, 1, now() FROM customer
      RETURNING "id", "tenantId", "customerId"
    )
    INSERT INTO "OccasionPromoEmail" ("id", "tenantId", "occasionId", "customerId", "occurrenceDate",
      "status", "sentAt", "discountKind", "discountValue", "currency", "code", "updatedAt")
    SELECT gen_random_uuid(), "tenantId", "id", "customerId", (now() + interval '10 days')::date,
      'SENT', now(), 'PERCENT', 10, 'MXN', '${code}', now()
    FROM occasion;`);
}

test.describe('clientes que vuelven (M8-1)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json' });
  test.setTimeout(300_000);

  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: 'e2e/.auth/owner.json' });
    await closeStore(await context.newPage());
    await context.close();
  });

  test('código, consentimiento y fecha especial; la florería lo ve; recordatorio y baja', async ({
    page,
    browser,
    request,
  }) => {
    await ensurePublishedWithOrders(page);
    const { visitor, shopper, email } = await newBuyer(browser, 'Rita Regreso', 'regreso');
    const code = randomCode();
    const shown = `${code.slice(0, 3)}-${code.slice(3)}`;
    sentPromo(email, code);
    await shopper.setViewportSize({ width: 320, height: 800 });

    // 1. Prodotti (il ramo è nel carrello), 2. ritiro in negozio.
    await shopper.getByRole('button', { name: 'Continuar' }).click();
    await shopper.getByRole('radio', { name: 'Recoger en la tienda' }).check();
    await pickOpenDay(shopper, 'Día para recoger');
    await shopper.getByRole('button', { name: 'Continuar' }).click();

    // 3. La data speciale dell'ordine, da ricordare ogni anno.
    const occasion = shopper.getByTestId('checkout-occasion');
    await occasion.getByLabel('Fecha', { exact: true }).selectOption('BIRTHDAY');
    await occasion.getByLabel('¿De quién? (opcional)').fill('Mamá');
    // Per ruolo e nome: l'asterisco dei campi obbligatori è nascosto ai lettori di schermo.
    await occasion.getByRole('spinbutton', { name: 'Día', exact: true }).fill('14');
    await occasion.getByRole('combobox', { name: 'Mes', exact: true }).selectOption('5');
    await expect(occasion.getByRole('checkbox', { name: /Recordármela cada año/ })).toBeChecked();
    await shopper.getByRole('button', { name: 'Continuar' }).click();

    // 4. Il codice: uno sbagliato no, il suo sì (scritto come capita); lo sconto nel totale.
    const promo = shopper.getByTestId('checkout-promo');
    await promo.getByLabel('Código de descuento').fill('AAAAAA');
    await promo.getByRole('button', { name: 'Aplicar' }).click();
    await expect(promo.getByText(/Ese código no vale para tu cuenta/)).toBeVisible();
    await promo.getByLabel('Código de descuento').fill(shown.toLowerCase());
    await promo.getByRole('button', { name: 'Aplicar' }).click();
    await expect(shopper.getByTestId('checkout-promo-applied')).toContainText(shown);
    await expect(shopper.getByTestId('checkout-promo-applied')).toContainText(/10\s?%/);
    await expect(shopper.getByTestId('checkout-promo-discount')).toContainText('−$69.00');
    await expect(shopper.getByTestId('checkout-total')).toHaveText('$621.00');
    // Il consenso (spento finché non lo accende chi compra) e la data condivisa con la fioreria.
    const consent = shopper.getByTestId('checkout-consent');
    const box = consent.getByRole('checkbox', { name: `Quiero recibir promociones de ${SHOP}` });
    await expect(box).not.toBeChecked();
    await box.check();
    await consent
      .getByRole('checkbox', { name: `Y que ${SHOP} me mande una promoción para esa fecha` })
      .check();
    await expectFitsAt320(shopper, 'checkout-loyalty');
    // Un telefono degli Stati Uniti, con il «+».
    await shopper.getByLabel('Tu teléfono').fill('+1 415 555 0100');
    await shopper.getByRole('button', { name: 'Enviar pedido' }).click();
    await expect(shopper).toHaveURL(/\/pedido\/[\w-]+\?enviado=1$/);
    const number = /PED-\d+/.exec(
      (await shopper.getByRole('heading', { level: 1 }).textContent()) ?? '',
    )?.[0];
    expect(number).toBeTruthy();
    await expect(shopper.getByText(`Descuento (${shown})`)).toBeVisible();

    // La fioreria: in Descuentos il codice è «En un pedido», con il link all'ordine.
    await page.goto(`/app/las-camelias/promotions/discounts?q=${code}`);
    const card = page.getByRole('article').filter({ hasText: shown });
    await expect(card.getByText('En un pedido')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Marcar como usado' })).toHaveCount(0);
    await card.getByTestId('discount-order').getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(number!);
    await expect(page.getByText(`Descuento (${shown})`)).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$621.00');
    // «Quitar el código»: lo sconto va a 0 e il codice torna libero.
    await page.getByText('Cambiar productos o descuento').click();
    const promoBox = page.getByTestId('order-promo');
    await expect(promoBox).toContainText(`Código de la promoción ${shown}`);
    await promoBox.getByRole('button', { name: 'Quitar el código' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Quitar el código' }).click();
    await expect(page.getByText('Código quitado')).toBeVisible();
    await expect(page.getByTestId('order-total')).toHaveText('$690.00');
    await page.goto(`/app/las-camelias/promotions/discounts?q=${code}`);
    await expect(
      page.getByRole('article').filter({ hasText: shown }).getByText('Vigente'),
    ).toBeVisible();

    // La scheda del cliente: il consenso dato online e la data condivisa con il segno.
    // Per email (unica per giro): un altro giro dello stesso test lascia un'altra «Rita Regreso».
    await page.goto(`/app/las-camelias/customers?q=${encodeURIComponent(email)}`);
    await page.getByRole('link', { name: /Rita Regreso/ }).click();
    await expect(page.getByText(/Lo aceptó el cliente en su pedido en línea el/)).toBeVisible();
    await expect(page.getByTestId('occasion-from-buyer')).toHaveText('Del cliente en línea');

    // Chi compra: la data in «Mis fechas especiales», con «Pedir en …».
    await shopper.goto('/cuenta');
    await shopper
      .getByTestId('account-dates')
      .getByRole('link', { name: 'Ver mis fechas' })
      .click();
    const saved = shopper.getByTestId('buyer-date').filter({ hasText: 'Mamá' });
    await expect(saved).toContainText('Cumpleaños');
    await expect(saved).toContainText('14 de mayo');
    await expect(saved).toContainText('Te avisamos 7 días antes');
    await expect(saved.getByRole('link', { name: `Pedir en ${SHOP}` })).toBeVisible();
    await expectFitsAt320(shopper, 'buyer-dates');

    // Una data fra due giorni: il lavoro di ogni giorno manda il promemoria, che si spegne dal link.
    const soon = mexicoDay(2);
    await shopper.getByRole('button', { name: 'Agregar fecha' }).click();
    const form = shopper.getByTestId('date-new-form');
    await form.getByLabel('¿De quién? (opcional)').fill('Papá');
    await form.getByRole('spinbutton', { name: 'Día', exact: true }).fill(String(soon.day));
    await form.getByRole('combobox', { name: 'Mes', exact: true }).selectOption(String(soon.month));
    await form.getByRole('button', { name: 'Agregar fecha' }).click();
    await expect(shopper.getByText('Fecha guardada')).toBeVisible();
    const cron = { headers: { authorization: `Bearer ${E2E_CRON_SECRET}` } };
    expect((await request.post('/api/internal/maintenance', cron)).ok()).toBe(true);
    const reminder = await waitForEmail(email, { subject: 'Se acerca el cumpleaños de Papá' });
    expect(reminder.subject).toBe('Se acerca el cumpleaños de Papá: faltan 2 días');
    await shopper.goto(linkFrom(reminder, '/recordatorios/'));
    await expect(
      shopper.getByRole('heading', { name: '¿Ya no quieres este recordatorio?' }),
    ).toBeVisible();
    await shopper.getByRole('button', { name: 'Ya no quiero este recordatorio' }).click();
    await expect(
      shopper.getByRole('heading', { name: 'Listo, ya no te la recordamos' }),
    ).toBeVisible();
    await shopper.goto('/cuenta/fechas');
    await expect(shopper.getByTestId('buyer-date').filter({ hasText: 'Papá' })).toContainText(
      'Sin recordatorio',
    );

    // «Ya no quiero promociones» di Las Camelias dal conto.
    await shopper.goto('/cuenta');
    const promotions = shopper.getByTestId('account-promotions');
    await expect(promotions).toContainText(SHOP);
    await promotions.getByRole('button', { name: 'Ya no quiero promociones' }).click();
    await shopper
      .getByRole('dialog')
      .getByRole('button', { name: 'Ya no quiero promociones' })
      .click();
    await expect(
      shopper.getByText('Listo: ya no recibirás promociones de esa florería.'),
    ).toBeVisible();
    await expect(shopper.getByTestId('account-promotions')).toHaveCount(0);
    await visitor.close();
  });
});
