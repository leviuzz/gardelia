import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Report P1 (ADR-103) a 320 px: le schede «Márgenes», «Cotizaciones» e «Clientes» della fioreria di
 * prova, con i loro riquadri, il periodo che resta passando da una scheda all'altra e «Descargar
 * CSV» (il file arriva con le intestazioni); lo staff non scarica (404). I numeri sono provati
 * nell'integrazione (`packages/core/test/report-insights.test.ts`).
 */
const PHONE = { width: 320, height: 720 };
const SHOP = '/app/las-camelias';

async function expectNoSideScroll(page: Page): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(PHONE.width);
}

test.describe('report P1 (propietaria, 320 px)', () => {
  test.use({ storageState: 'e2e/.auth/owner.json', viewport: PHONE });

  test('márgenes, cotizaciones y clientes con su CSV', async ({ page }) => {
    await page.goto(`${SHOP}/reports`);
    const tabs = page.getByRole('navigation', { name: 'Vistas de los reportes' });
    await expect(tabs.getByRole('link')).toHaveText([
      'Ventas',
      'Márgenes',
      'Cotizaciones',
      'Clientes',
      'Tienda en línea',
      'Suscripciones',
    ]);
    await expect(page.getByTestId('report-sales-csv')).toHaveAttribute(
      'href',
      `${SHOP}/reports/export/sales`,
    );

    // Il mese prima resta passando a «Márgenes».
    await page.getByRole('link', { name: /^Periodo anterior/ }).click();
    await expect(page).toHaveURL(/\/reports\?mes=\d{4}-\d{2}$/);
    const month = new URL(page.url()).searchParams.get('mes');
    await tabs.getByRole('link', { name: 'Márgenes' }).click();
    await expect(page).toHaveURL(`${SHOP}/reports/margins?mes=${month}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Márgenes' })).toBeVisible();
    await expect(page.getByTestId('margins-kpis')).toContainText('Margen bruto');
    await expect(page.getByRole('heading', { level: 2, name: 'Por producto' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Por pedido' })).toBeVisible();
    await expect(page.getByTestId('margins-products-csv')).toHaveAttribute(
      'href',
      `${SHOP}/reports/export/products?mes=${month}`,
    );
    await expectNoSideScroll(page);

    // Il CSV dei prodotti si scarica con le intestazioni in spagnolo.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('margins-products-csv').click(),
    ]);
    expect(download.suggestedFilename()).toBe(`margenes-productos-${month}.csv`);
    const csv = readFileSync((await download.path())!, 'utf8');
    expect(csv.replace(/^\uFEFF/, '').split('\r\n')[0]).toBe(
      'Producto,Tipo,Cantidad,Ventas (con descuento),Cantidad con costo,Costo,Margen,Margen %',
    );

    await page
      .getByRole('navigation', { name: 'Vistas de los reportes' })
      .getByRole('link', { name: 'Cotizaciones' })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Cotizaciones' })).toBeVisible();
    await expect(page.getByTestId('quotes-kpis')).toContainText('Cotizaciones hechas');
    await expect(page.getByTestId('quotes-outcomes')).toContainText('Esperando respuesta');
    await expect(page.getByTestId('quotes-requests')).toContainText('Llegadas');
    await expectNoSideScroll(page);

    await page
      .getByRole('navigation', { name: 'Vistas de los reportes' })
      .getByRole('link', { name: 'Clientes' })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Clientes' })).toBeVisible();
    await expect(page.getByTestId('customers-kpis')).toContainText('Clientes que compraron');
    const cohorts = page.getByTestId('customers-cohorts');
    await expect(cohorts.getByRole('row')).toHaveCount(13);
    await expect(cohorts.getByRole('region', { name: /primera compra/ })).toBeVisible();
    await expect(page.getByTestId('customers-csv')).toHaveAttribute(
      'href',
      `${SHOP}/reports/export/customers?mes=${month}`,
    );
    // La tabella scorre dentro la scheda: la pagina no.
    await expectNoSideScroll(page);
  });
});

test.describe('report P1 (staff)', () => {
  test.use({ storageState: 'e2e/.auth/staff.json' });

  test('lo staff non vede le schede né scarica i CSV', async ({ page }) => {
    await page.goto(`${SHOP}/reports/margins`);
    await expect(page.getByRole('heading', { name: 'Sin acceso a esta sección' })).toBeVisible();
    await expect(page.getByTestId('margins-kpis')).toHaveCount(0);
    const response = await page.request.get(`${SHOP}/reports/export/customers`);
    expect(response.status()).toBe(404);
  });
});
