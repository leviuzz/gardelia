import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Convenzioni del web controllate in automatico (CLAUDE.md §4.6, PLATFORM_PLAN §5): una server
 * action nuova che salta il contesto della fioreria, o un percorso scritto a mano, fanno fallire
 * i test invece di arrivare in produzione.
 */
const src = fileURLToPath(new URL('../src', import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

const read = (file: string) => readFileSync(file, 'utf8');

/** Tag di apertura `<form …>` di un file JSX, anche su più righe e con `=>` negli attributi. */
function formTags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(/<form\b/g)) {
    let depth = 0;
    for (let i = match.index; i < text.length; i += 1) {
      const char = text[i];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (char === '>' && depth === 0) {
        tags.push(text.slice(match.index, i + 1).replace(/\s+/g, ' '));
        break;
      }
    }
  }
  return tags;
}

describe('convenzioni del web', () => {
  it('ogni area con un layout ha la sua pagina d’errore dentro il layout, con ErrorState (ADR-101)', () => {
    const app = join(src, 'app');
    const layouts = sourceFiles(app)
      .filter((file) => basename(file) === 'layout.tsx')
      .map((file) => relative(app, join(file, '..')))
      .filter((dir) => dir !== '');
    expect(layouts.length).toBeGreaterThanOrEqual(5);
    for (const dir of [...layouts, '', 'f/[slug]']) {
      const file = join(app, dir, 'error.tsx');
      expect(existsSync(file), `${dir || '/'}: manca error.tsx`).toBe(true);
      expect(read(file), `${dir || '/'}: error.tsx senza ErrorState`).toContain('<ErrorState');
    }
  });

  it('nessun loading.tsx: una pagina che non c’è risponderebbe 200 invece di 404 (ADR-101)', () => {
    // Un confine di caricamento fa partire la risposta prima della pagina: il notFound() della
    // pagina arriva tardi e lo stato resta 200 (CLAUDE.md §4.7). Il segno del caricamento è la barra
    // in alto del layout principale, che non tocca le risposte.
    const app = join(src, 'app');
    const loading = sourceFiles(app).filter((file) =>
      /^loading\.(tsx|ts|jsx|js)$/.test(basename(file)),
    );
    expect(loading.map((file) => relative(app, file))).toEqual([]);
    const root = read(join(app, 'layout.tsx'));
    expect(root).toContain('<NavigationProgress />');
  });

  it('la zona principale è sempre Main, la meta di «Saltar al contenido» (ADR-101)', () => {
    // Un `<main>` scritto a mano non ha l'id del link del layout principale: da tastiera il salto
    // non porterebbe da nessuna parte. Fa eccezione global-error.tsx, che ha il suo `<html>`.
    const raw = sourceFiles(src).filter(
      (file) =>
        file.endsWith('.tsx') &&
        !file.endsWith(join('components', 'common', 'main.tsx')) &&
        !file.endsWith(join('app', 'global-error.tsx')) &&
        /<main[\s>]/.test(read(file)),
    );
    expect(raw.map((file) => relative(src, file))).toEqual([]);
    const root = read(join(src, 'app', 'layout.tsx'));
    expect(root).toContain('href={`#${MAIN_CONTENT_ID}`}');
    expect(read(join(src, 'components', 'common', 'main.tsx'))).toContain('id={MAIN_CONTENT_ID}');
  });

  it('un ID dell’indirizzo si legge una volta prima delle letture in parallelo (ADR-101)', () => {
    // Ogni servizio che riceve un ID di un'altra fioreria scrive un evento di sicurezza (notFound di
    // core/src/audit.ts): con due letture in parallelo sullo stesso ID non ancora controllato una
    // sola visita ne lascerebbe due. Prima il record della pagina, poi il resto con il suo `id`.
    // Solo nella fioreria: «Mi cuenta» e il portale non scrivono eventi (un ID altrui è invisibile).
    const pages = sourceFiles(join(src, 'app', 'app', '[tenantSlug]')).filter(
      (file) => basename(file) === 'page.tsx',
    );
    const doubled: string[] = [];
    for (const file of pages) {
      const text = read(file);
      const params = /const \{([^}]*)\} = await params;/.exec(text)?.[1];
      if (!params) continue;
      const names = params
        .split(',')
        .map((name) => name.trim())
        .filter((name) => /^\w+$/.test(name) && name !== 'tenantSlug' && name !== 'slug');
      for (const match of text.matchAll(/Promise\.all\(/g)) {
        let depth = 0;
        let end = match.index + 'Promise.all'.length;
        for (; end < text.length; end += 1) {
          if (text[end] === '(') depth += 1;
          else if (text[end] === ')' && (depth -= 1) === 0) break;
        }
        const block = text.slice(match.index, end);
        for (const name of names) {
          const reads = block.match(new RegExp(`\\(\\s*ctx\\s*,\\s*${name}\\b`, 'g')) ?? [];
          if (reads.length > 1) doubled.push(`${relative(src, file)}: ${name}`);
        }
      }
    }
    expect(pages.length).toBeGreaterThan(50);
    expect(doubled).toEqual([]);
  });

  it('nessun testo più chiaro di text-muted-foreground: il contrasto non basterebbe (ADR-101)', () => {
    // `text-muted-foreground` è già vicino al minimo di 4,5:1: con un'opacità in più un testo scende
    // sotto (axe l'ha trovato nel catalogo, nel conteggio delle righe della ricetta). Fanno eccezione
    // le stelle vuote (icone: il voto è scritto per i lettori di schermo) e i giorni spenti del
    // calendario (pulsanti `disabled`: WCAG 1.4.3 non chiede il contrasto ai controlli inattivi).
    const allowed = [
      join('components', 'reviews', 'stars.tsx'),
      join('components', 'reviews', 'star-rating-input.tsx'),
      join('components', 'public', 'delivery-calendar.tsx'),
    ];
    const faded = sourceFiles(src)
      .map((file) => relative(src, file))
      .filter(
        (file) =>
          !allowed.includes(file) &&
          /(^|["'`\s])text-muted-foreground\/\d+/.test(read(join(src, file))),
      );
    expect(faded).toEqual([]);
  });

  it('si stampa solo con PrintButton, e i pulsanti non vanno sul foglio (R4, ADR-101)', () => {
    const printers = sourceFiles(src).filter((file) => read(file).includes('window.print('));
    expect(printers.map((file) => relative(src, file))).toEqual([
      join('components', 'common', 'print-button.tsx'),
    ]);
    expect(read(join(src, 'components', 'common', 'print-button.tsx'))).toContain('print:hidden');
    // Le azioni dell'intestazione delle pagine (stampa, WhatsApp, modifiche) non si stampano.
    expect(read(join(src, 'components', 'page-header.tsx'))).toMatch(
      /\{actions \? <div className="[^"]*print:hidden[^"]*">/,
    );
  });

  it('solo le foto pubbliche della vetrina vanno nella cache di Vercel, mai una risposta personale (ADR-101)', () => {
    // `publicStoreImageResponse` fa tenere la risposta un'ora alla rete di Vercel, uguale per tutti:
    // vale solo per le rotte della vetrina che non leggono la sessione né i cookie.
    const users = sourceFiles(src).filter(
      (file) =>
        !file.endsWith(join('lib', 'image-response.ts')) &&
        read(file).includes('publicStoreImageResponse'),
    );
    expect(users.map((file) => relative(src, file)).sort()).toEqual(
      [
        'app/f/[slug]/disena/foto/[itemId]/[photoId]/route.ts',
        'app/f/[slug]/imagen/[kind]/[imageId]/route.ts',
        'app/f/[slug]/p/[itemId]/foto/[photoId]/route.ts',
        'app/f/[slug]/servicios/[serviceId]/foto/[photoId]/route.ts',
      ].map((path) => join(...path.split('/'))),
    );
    for (const file of users) {
      const text = read(file);
      expect(text, relative(src, file)).not.toMatch(
        /getSession|cookies\(|headers\(|readCartCookie|readDesignCookie|requestWindow/,
      );
    }
  });

  it('ogni server action della fioreria passa da runTenantAction (contesto per primo)', () => {
    const actionFiles = sourceFiles(join(src, 'app/app/[tenantSlug]')).filter((file) =>
      read(file).startsWith("'use server';"),
    );
    expect(actionFiles.length).toBeGreaterThanOrEqual(7);

    const problems: string[] = [];
    for (const file of actionFiles) {
      const text = read(file);
      const where = relative(src, file);
      // Solo funzioni dichiarate: un `export const` sfuggirebbe al controllo qui sotto.
      if (/^export (const|let|default|\{)/m.test(text))
        problems.push(`${where}: export non ammesso`);
      const actions = text.split(/^export async function /m).slice(1);
      if (actions.length === 0) problems.push(`${where}: nessuna azione`);
      for (const body of actions) {
        const name = body.slice(0, body.indexOf('('));
        if (!/^\s*return runTenantAction\(slug, /m.test(body)) problems.push(`${where}: ${name}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('ogni server action di "Mi cuenta" passa da runBuyerAction (persona dalla sessione per prima)', () => {
    const actionFiles = sourceFiles(join(src, 'app/cuenta')).filter((file) =>
      read(file).startsWith("'use server';"),
    );
    expect(actionFiles.length).toBeGreaterThanOrEqual(2);
    const problems: string[] = [];
    for (const file of actionFiles) {
      const text = read(file);
      const where = relative(src, file);
      if (/^export (const|let|default|\{)/m.test(text)) {
        problems.push(`${where}: export non ammesso`);
      }
      const actions = text.split(/^export async function /m).slice(1);
      if (actions.length === 0) problems.push(`${where}: nessuna azione`);
      for (const body of actions) {
        const name = body.slice(0, body.indexOf('('));
        // L'invito si accetta con il suo percorso: la riga prima del return lo calcola.
        if (!/^\s*return runBuyerAction\(/m.test(body)) problems.push(`${where}: ${name}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('i moduli gestiti solo in JavaScript usano POST: prima dell’idratazione niente dati nell’URL', () => {
    // Un `<form onSubmit>` senza `action` inviato prima che React colleghi i gestori parte come
    // modulo HTML: con il GET predefinito email e password finirebbero nell'indirizzo (cronologia,
    // log dell'hosting). I moduli con `action` (server action) funzionano anche senza JavaScript.
    const offenders: string[] = [];
    let clientForms = 0;
    for (const file of sourceFiles(src).filter((path) => path.endsWith('.tsx'))) {
      for (const tag of formTags(read(file))) {
        if (!tag.includes('onSubmit=') || /\saction=/.test(tag)) continue;
        clientForms += 1;
        if (!/\smethod="post"/.test(tag)) offenders.push(`${relative(src, file)}: ${tag}`);
      }
    }
    expect(clientForms).toBeGreaterThanOrEqual(7);
    expect(offenders).toEqual([]);
  });

  it('ogni server action del pannello della piattaforma passa da runPlatformAction o runPlatformQuery', () => {
    // ADR-099: contesto del pannello per primo, poi (per le modifiche) blocco e codice dell'app.
    const actionFiles = sourceFiles(join(src, 'app/piattaforma')).filter((file) =>
      read(file).startsWith("'use server';"),
    );
    expect(actionFiles.length).toBeGreaterThanOrEqual(5);
    const problems: string[] = [];
    let actions = 0;
    for (const file of actionFiles) {
      const text = read(file);
      const where = relative(src, file);
      if (/^export (const|let|default|\{)/m.test(text)) {
        problems.push(`${where}: export non ammesso`);
      }
      const bodies = text.split(/^export async function /m).slice(1);
      if (bodies.length === 0) problems.push(`${where}: nessuna azione`);
      for (const body of bodies) {
        actions += 1;
        const name = body.slice(0, body.indexOf('('));
        if (!/^\s*return runPlatform(Action|Query)\(/m.test(body)) {
          problems.push(`${where}: ${name}`);
        }
      }
    }
    expect(actions).toBeGreaterThanOrEqual(12);
    expect(problems).toEqual([]);
  });

  it('ogni pagina del pannello della piattaforma chiede chi entra (il layout non protegge)', () => {
    const pages = sourceFiles(join(src, 'app/piattaforma')).filter(
      (file) => basename(file) === 'page.tsx',
    );
    expect(pages.length).toBeGreaterThanOrEqual(7);
    const offenders = pages
      .filter((file) => !/\bgetPlatform(Context|Access)\(/.test(read(file)))
      .map((file) => relative(src, file));
    expect(offenders).toEqual([]);
  });

  it('un PlatformContext nasce solo da resolvePlatformAccess: nessun cast nel web', () => {
    const offenders = sourceFiles(src)
      .filter((file) => /\bas\s+PlatformContext\b/.test(read(file)))
      .map((file) => relative(src, file));
    expect(offenders).toEqual([]);
  });

  it('nessun percorso /piattaforma scritto a mano fuori da lib/routes.ts', () => {
    // I tipi delle rotte (`PageProps<'/piattaforma/…'>`) non sono indirizzi.
    const offenders = sourceFiles(src)
      .filter((file) => !file.endsWith(join('lib', 'routes.ts')))
      .filter((file) => /(?<!Props<)['"`]\/piattaforma/.test(read(file)))
      .map((file) => relative(src, file));
    expect(offenders).toEqual([]);
  });

  it('nessun percorso /app/… scritto a mano fuori da lib/routes.ts', () => {
    const offenders = sourceFiles(src)
      .filter((file) => !file.endsWith(join('lib', 'routes.ts')))
      .filter((file) => /`\/app\/\$\{/.test(read(file)))
      .map((file) => relative(src, file));
    expect(offenders).toEqual([]);
  });

  it('nessun pezzo «…Tx» di @floral/core nel web: lavorano in una transazione già aperta, senza permessi', () => {
    // CLAUDE.md §4.5: il web chiama solo i servizi, che controllano permessi e piano per primi. I
    // pezzi `…Tx` (es. `createCareDraftTx`) escono dall'indice con `export *` ma sono di core
    // (revisione di M6).
    const offenders: string[] = [];
    for (const file of sourceFiles(src)) {
      const text = read(file);
      for (const match of text.matchAll(
        /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'@floral\/core(?:\/[^']*)?'/g,
      )) {
        const names = (match[1] ?? '')
          .split(',')
          .map((part) =>
            part
              .replace(/^\s*type\s+/, '')
              .split(/\s+as\s+/)[0]!
              .trim(),
          )
          .filter((name) => /Tx$/.test(name));
        offenders.push(...names.map((name) => `${relative(src, file)}: ${name}`));
      }
    }
    expect(offenders).toEqual([]);
  });
});
