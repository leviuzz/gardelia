import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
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
  `${SHOP}/settings`,
  '/cuenta',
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

async function audit(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator('h1').first()).toBeVisible();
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
        await page.goto(`${SHOP}/orders`);
        await audit(page, await firstLink(page, /^\/app\/las-camelias\/orders\/[0-9a-f-]{36}$/));
      });
    });
  });
}
