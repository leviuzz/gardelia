import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { pickOrderCustomer } from './support/customers';
import { closeStore, ensurePublishedWithOrders } from './support/store';

/**
 * Accessibilità delle pagine chiave (ADR-101), con axe-core: le regole WCAG 2.0 e 2.1 di livello A
 * e AA (contrasti compresi). Le violazioni «serious» e «critical» fanno fallire la prova; le altre
 * e le buone pratiche (ordine dei titoli, zone della pagina) finiscono fra le note del rapporto.
 * Al telefono più stretto (320 px) e da computer.
 */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const VIEWPORTS = [
  { name: 'telefono a 320 px', size: { width: 320, height: 720 } },
  { name: 'computer', size: { width: 1280, height: 800 } },
] as const;

const PUBLIC_PAGES = ['/', '/buscar', '/floristas', '/login', '/signup'];

const SHOP = '/app/las-camelias';
const SHOP_PAGES = [
  SHOP,
  `${SHOP}/orders`,
  `${SHOP}/orders/day`,
  `${SHOP}/quotes`,
  `${SHOP}/catalog`,
  `${SHOP}/customers`,
  `${SHOP}/agenda`,
  `${SHOP}/calendar`,
  `${SHOP}/subscriptions`,
  `${SHOP}/inventory`,
  `${SHOP}/reports`,
  // Report P1 (ADR-103): margini, preventivi e clienti (con la tabella che scorre nella scheda).
  `${SHOP}/reports/margins`,
  `${SHOP}/reports/quotes`,
  `${SHOP}/reports/customers`,
  `${SHOP}/settings`,
  // L'anteprima della vetrina dentro il menu della fioreria: una sola zona principale.
  `${SHOP}/settings/store/preview`,
  '/cuenta',
  '/seguridad',
];

/** Il primo link della pagina che va dove dice `pattern` (un prodotto, un ordine). */
async function firstLink(page: Page, pattern: RegExp): Promise<string> {
  const hrefs = await page
    .locator('a[href]')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
  const href = hrefs.find((candidate) => pattern.test(candidate.split('?')[0] ?? ''));
  expect(href, `nessun link ${pattern}`).toBeTruthy();
  return href!;
}

/**
 * Un ordine del banco confermato, per la pagina dell'ordine: in un database nuovo (la CI) l'elenco
 * degli ordini è ancora vuoto quando questa prova parte, e la prova non dipende dalle altre.
 */
async function counterOrderPath(page: Page): Promise<string> {
  await page.goto(`${SHOP}/orders/new`);
  await pickOrderCustomer(page, 'Hotel Casa Fuentes');
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  const addForm = page
    .locator('form')
    .filter({ has: page.getByRole('combobox', { name: 'Producto' }) });
  await addForm
    .getByRole('combobox', { name: 'Producto' })
    .selectOption({ label: 'Ramo Clásico 12 rosas — $690.00 por pieza' });
  await addForm.getByRole('button', { name: 'Agregar', exact: true }).click();
  await expect(page.getByTestId('order-total')).toHaveText('$690.00');
  await page.getByRole('link', { name: 'Continuar' }).click();
  await page.getByRole('radio', { name: 'Recoge en tienda' }).check();
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 30);
  await page.getByLabel('Fecha').fill(date.toISOString().slice(0, 10));
  await page.getByRole('button', { name: 'Confirmar pedido' }).click();
  await expect(page.getByText('Pedido confirmado.')).toBeVisible();
  return new URL(page.url()).pathname;
}

/**
 * I testi che mancano nel browser (R3, ADR-101): ogni zona manda al browser solo i suoi elenchi, e
 * un testo fuori elenco compare come errore della console (next-intl) e come chiave sulla pagina.
 */
const intlErrors = new WeakMap<Page, string[]>();

function watchIntlErrors(page: Page): string[] {
  const known = intlErrors.get(page);
  if (known) return known;
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /MISSING_MESSAGE|INSUFFICIENT_PATH/.test(message.text())) {
      errors.push(message.text());
    }
  });
  intlErrors.set(page, errors);
  return errors;
}

async function audit(page: Page, path: string): Promise<void> {
  const intl = watchIntlErrors(page);
  const intlBefore = intl.length;
  await page.goto(path);
  await expect(page.locator('h1').first()).toBeVisible();
  // Una sola zona principale, la meta di «Saltar al contenido» (ADR-101).
  expect.soft(await page.locator('main').count(), `${path}: zone principali`).toBe(1);
  const results = await new AxeBuilder({ page }).withTags([...WCAG, 'best-practice']).analyze();
  const describe = (violation: (typeof results.violations)[number]) =>
    `${violation.id} (${violation.impact}): ${violation.nodes
      .slice(0, 3)
      .map((node) => node.target.join(' '))
      .join(' | ')}`;
  const blocking = results.violations.filter(
    (violation) =>
      (violation.impact === 'serious' || violation.impact === 'critical') &&
      violation.tags.some((tag) => WCAG.includes(tag)),
  );
  for (const violation of results.violations) {
    if (blocking.includes(violation)) continue;
    test.info().annotations.push({ type: 'axe', description: `${path} · ${describe(violation)}` });
  }
  // Tutte le pagine si controllano anche se una fallisce: il rapporto le elenca tutte insieme.
  expect.soft(blocking.map(describe), path).toEqual([]);
  expect.soft(intl.slice(intlBefore), `${path}: testi che mancano nel browser`).toEqual([]);
}

for (const viewport of VIEWPORTS) {
  test.describe(`accessibilità (${viewport.name})`, () => {
    test.use({ viewport: viewport.size });

    test('pagine pubbliche: home, ricerca e accesso', async ({ page }) => {
      for (const path of PUBLIC_PAGES) await audit(page, path);
    });

    test.describe('con il conto della titolare', () => {
      test.use({ storageState: 'e2e/.auth/owner.json' });

      test('vetrina e prodotto, come li vede chi compra', async ({ page, browser }) => {
        await ensurePublishedWithOrders(page);
        const visitor = await browser.newContext({ viewport: viewport.size });
        try {
          const shopper = await visitor.newPage();
          await audit(shopper, '/f/las-camelias');
          await audit(shopper, await firstLink(shopper, /^\/f\/las-camelias\/p\/[^/]+$/));
        } finally {
          await visitor.close();
          // Com'era per gli altri test: tienda ritirata e ordini online spenti.
          await closeStore(page);
        }
      });

      test('pagine della fioreria e «Mi cuenta»', async ({ page }) => {
        for (const path of SHOP_PAGES) await audit(page, path);
        await audit(page, await counterOrderPath(page));
      });
    });
  });
}
