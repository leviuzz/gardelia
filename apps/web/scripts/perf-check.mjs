/**
 * Misura della velocità e dell'accessibilità (rifinitura generale, ADR-101). Strumento a mano,
 * fuori dalla CI: apre le pagine chiave sulla build di produzione con la rete e la CPU di un
 * telefono e scrive una tabella in Markdown per `docs/PERFORMANCE.md`.
 *
 * - Rete «4G» (di default): 9 Mbit/s in giù, 1,5 Mbit/s in su, 150 ms di andata e ritorno; con
 *   PERF_PROFILE=slow4g la «4G lenta» di Lighthouse (1,6 Mbit/s, 750 kbit/s, 150 ms). CPU 4 volte
 *   più lenta (un telefono di fascia media). Ogni pagina si apre a freddo (niente cache), 3 volte:
 *   per i tempi la mediana, per i byte la prima.
 * - Per ogni pagina: byte trasferiti (documento, JavaScript, dati delle pagine, immagini, resto),
 *   TTFB (primo byte), FCP (primo disegno), LCP (il contenuto più grande) e «pronta» (fine del
 *   caricamento: script e dati arrivati, la pagina risponde ai tocchi).
 * - Con `--axe`: le violazioni di accessibilità (WCAG 2.1 A e AA e le buone pratiche, come l'ordine
 *   dei titoli) per gravità, con i primi elementi di ognuna, senza rallentare.
 *
 * Uso (con la build fatta e `next start` acceso sulla porta di PERF_BASE_URL):
 *   PERF_BASE_URL=http://localhost:3200 PERF_SHOP=las-camelias \
 *   PERF_STORAGE_STATE=apps/web/e2e/.auth/owner.json node apps/web/scripts/perf-check.mjs --axe
 * PERF_STORE è la vetrina da misurare (deve essere pubblicata; di default PERF_SHOP).
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const BASE_URL = process.env.PERF_BASE_URL ?? 'http://localhost:3200';
const SHOP = process.env.PERF_SHOP ?? 'las-camelias';
const STORE = process.env.PERF_STORE ?? SHOP;
const STORAGE_STATE = process.env.PERF_STORAGE_STATE ?? 'apps/web/e2e/.auth/owner.json';
const RUNS = Number(process.env.PERF_RUNS ?? '3');
const WITH_AXE = process.argv.includes('--axe');

/** La rete e la CPU di un telefono di fascia media su 4G (o sulla 4G lenta di Lighthouse). */
const NETWORK_4G =
  process.env.PERF_PROFILE === 'slow4g'
    ? {
        offline: false,
        latency: 150,
        downloadThroughput: (1.6 * 1024 * 1024) / 8,
        uploadThroughput: (750 * 1024) / 8,
      }
    : {
        offline: false,
        latency: 150,
        downloadThroughput: (9 * 1024 * 1024) / 8,
        uploadThroughput: (1.5 * 1024 * 1024) / 8,
      };
const CPU_SLOWDOWN = 4;

/** Le pagine misurate: pubbliche, poi quelle della fioreria (con la sessione del proprietario). */
function pages() {
  return [
    { name: 'Home (chi compra)', path: '/', auth: false },
    { name: 'Ricerca', path: '/buscar', auth: false },
    { name: 'Accesso', path: '/login', auth: false },
    { name: 'Vetrina', path: `/f/${STORE}`, auth: false },
    { name: 'Prodotto', path: `/f/${STORE}`, auth: false, follow: /\/f\/[^/]+\/p\/[^/?#]+$/ },
    { name: 'Fioreria: Home', path: `/app/${SHOP}`, auth: true },
    { name: 'Ordini', path: `/app/${SHOP}/orders`, auth: true },
    {
      name: 'Un ordine',
      path: `/app/${SHOP}/orders`,
      auth: true,
      follow: /\/app\/[^/]+\/orders\/[0-9a-f-]{36}$/,
    },
    { name: 'Catalogo', path: `/app/${SHOP}/catalog`, auth: true },
    { name: 'Clienti', path: `/app/${SHOP}/customers`, auth: true },
    { name: 'Agenda', path: `/app/${SHOP}/agenda`, auth: true },
  ];
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Il primo link della pagina che va dove dice `pattern` (un prodotto, un ordine). */
async function resolveFollow(browser, entry) {
  const context = await browser.newContext(entry.auth ? { storageState: STORAGE_STATE } : {});
  const page = await context.newPage();
  await page.goto(new URL(entry.path, BASE_URL).href, { waitUntil: 'domcontentloaded' });
  const hrefs = await page.$$eval('a[href]', (links) => links.map((a) => a.getAttribute('href')));
  await context.close();
  const target = hrefs.find((href) => href && entry.follow.test(href.split('?')[0] ?? ''));
  return target ?? null;
}

const TYPE_GROUPS = {
  Document: 'html',
  Script: 'js',
  Fetch: 'data',
  XHR: 'data',
  Image: 'img',
};

/** Una pagina aperta a freddo con la rete e la CPU del telefono. */
async function measureOnce(browser, path, auth) {
  const context = await browser.newContext({
    ...(auth ? { storageState: STORAGE_STATE } : {}),
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', NETWORK_4G);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN });
  const types = new Map();
  const bytes = { html: 0, js: 0, data: 0, img: 0, other: 0 };
  cdp.on('Network.responseReceived', (event) => types.set(event.requestId, event.type));
  cdp.on('Network.loadingFinished', (event) => {
    const group = TYPE_GROUPS[types.get(event.requestId)] ?? 'other';
    bytes[group] += event.encodedDataLength;
  });
  await page.addInitScript(() => {
    window.__lcp = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__lcp = entry.startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
  const response = await page.goto(new URL(path, BASE_URL).href, {
    waitUntil: 'load',
    timeout: 90_000,
  });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => undefined);
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return {
      ttfb: nav ? nav.responseStart : 0,
      fcp: fcp ? fcp.startTime : 0,
      lcp: window.__lcp,
      ready: nav ? nav.loadEventEnd : 0,
    };
  });
  const status = response?.status() ?? 0;
  const finalPath = new URL(page.url()).pathname;
  await context.close();
  return { status, finalPath, bytes, ...timing };
}

/** Le violazioni di accessibilità della pagina (axe-core), senza rallentamenti. */
async function axeViolations(browser, path, auth, axeSource) {
  const context = await browser.newContext({
    ...(auth ? { storageState: STORAGE_STATE } : {}),
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto(new URL(path, BASE_URL).href, { waitUntil: 'networkidle', timeout: 60_000 });
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () => {
    // axe arriva con lo script iniettato nella pagina.
    const run = await window.axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
      },
    });
    return run.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
    }));
  });
  await context.close();
  return result;
}

function axeSourcePath() {
  const store = fileURLToPath(new URL('../../../node_modules/.pnpm/', import.meta.url));
  const dir = readdirSync(store).find((name) => name.startsWith('axe-core@'));
  if (!dir) throw new Error('axe-core non si trova in node_modules/.pnpm');
  return join(store, dir, 'node_modules', 'axe-core', 'axe.min.js');
}

const kb = (value) => (value / 1024).toFixed(0);
const s = (ms) => (ms / 1000).toFixed(2);

async function main() {
  const browser = await chromium.launch();
  const rows = [];
  const axeRows = [];
  const { readFile } = await import('node:fs/promises');
  const axeSource = WITH_AXE ? await readFile(axeSourcePath(), 'utf8') : '';
  for (const entry of pages()) {
    const path = entry.follow ? await resolveFollow(browser, entry) : entry.path;
    if (!path) {
      rows.push(`| ${entry.name} | — | non trovata | | | | | | | | |`);
      continue;
    }
    const runs = [];
    for (let i = 0; i < RUNS; i += 1) runs.push(await measureOnce(browser, path, entry.auth));
    const first = runs[0];
    const total = Object.values(first.bytes).reduce((a, b) => a + b, 0);
    rows.push(
      `| ${entry.name} | ${first.status} | ${kb(total)} | ${kb(first.bytes.html)} | ${kb(first.bytes.js)} | ` +
        `${kb(first.bytes.data)} | ${kb(first.bytes.img)} | ${s(median(runs.map((r) => r.ttfb)))} | ` +
        `${s(median(runs.map((r) => r.fcp)))} | ${s(median(runs.map((r) => r.lcp)))} | ` +
        `${s(median(runs.map((r) => r.ready)))} |`,
    );
    if (WITH_AXE) {
      const violations = await axeViolations(browser, path, entry.auth, axeSource);
      const byImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 };
      for (const v of violations) byImpact[v.impact ?? 'minor'] += v.nodes;
      const ids = violations.map((v) => `${v.id} (${v.impact}, ${v.nodes})`).join(', ') || '—';
      for (const v of violations) {
        console.error(`  ${entry.name} · ${v.id} (${v.impact}): ${v.targets.join(' | ')}`);
      }
      axeRows.push(
        `| ${entry.name} | ${byImpact.critical} | ${byImpact.serious} | ${byImpact.moderate} | ${byImpact.minor} | ${ids} |`,
      );
    }
    console.error(`misurata: ${entry.name}`);
  }
  await browser.close();
  console.info(
    '| Pagina | Stato | KB totali | HTML | JS | Dati | Immagini | TTFB s | FCP s | LCP s | Pronta s |',
  );
  console.info('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of rows) console.info(row);
  if (WITH_AXE) {
    console.info('');
    console.info('| Pagina | Critiche | Serie | Moderate | Minori | Regole (gravità, elementi) |');
    console.info('| --- | --- | --- | --- | --- | --- |');
    for (const row of axeRows) console.info(row);
  }
}

await main();
