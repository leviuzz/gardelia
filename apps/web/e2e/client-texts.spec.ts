import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

/**
 * I testi dei componenti del browser, pagina per pagina (R3, ADR-101). Ogni zona manda al browser
 * solo i suoi elenchi (`src/i18n/client-messages.json`): un testo fuori elenco compare come errore
 * della console (next-intl) e come chiave sulla pagina («roles.OWNER»). Qui si aprono tutte le
 * pagine senza parti variabili della fioreria, di «Mi cuenta» e di «Sicurezza», lette dalle
 * cartelle di `src/app`: una pagina nuova entra da sola.
 */
const APP = fileURLToPath(new URL('../src/app', import.meta.url));
const SHOP = 'las-camelias';

/** Gli indirizzi delle pagine sotto `dir` senza segmenti variabili (`[id]`). */
function staticPages(dir: string, url: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const here = entries.some((entry) => entry.isFile() && entry.name === 'page.tsx') ? [url] : [];
  return [
    ...here,
    ...entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('['))
      .flatMap((entry) => {
        // Un gruppo `(nome)` non entra nell'indirizzo.
        const segment = entry.name.startsWith('(') ? '' : `/${entry.name}`;
        return staticPages(join(dir, entry.name), `${url}${segment}`);
      }),
  ];
}

const PAGES = [
  ...staticPages(join(APP, 'app', '[tenantSlug]'), `/app/${SHOP}`),
  ...staticPages(join(APP, 'cuenta'), '/cuenta'),
  ...staticPages(join(APP, 'seguridad'), '/seguridad'),
];

test.use({ storageState: 'e2e/.auth/owner.json' });

test('nessun testo manca nel browser: fioreria, «Mi cuenta» e «Sicurezza» (R3, ADR-101)', async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect(PAGES.length).toBeGreaterThan(50);
  const missing: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /MISSING_MESSAGE|INSUFFICIENT_PATH/.test(message.text())) {
      missing.push(`${new URL(page.url()).pathname}: ${message.text()}`);
    }
  });
  for (const path of PAGES) {
    await page.goto(path);
    // L'errore arriva quando i componenti del browser prendono vita, dopo il caricamento.
    await page.waitForLoadState('networkidle');
  }
  expect(missing).toEqual([]);
});
