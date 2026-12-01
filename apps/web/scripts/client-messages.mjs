/**
 * I testi che servono al browser, zona per zona (rifinitura R3, ADR-101).
 *
 * next-intl manda al browser i `messages` del `NextIntlClientProvider` più vicino: senza scelta
 * era tutto il catalogo (es-MX ~107 KB compressi) dentro ogni pagina. Ogni zona con il suo
 * provider (il layout principale, la fioreria, «Mi cuenta», il pannello, l'accesso, la sicurezza,
 * la vetrina) riceve solo i percorsi che usano i suoi componenti del browser.
 *
 * Questo script trova quei percorsi leggendo il codice:
 * - parte dai file delle rotte di `src/app` (page, layout, error, not-found, template, default);
 *   la zona di un file è quella del layout più vicino che chiama `pickClientMessages(…, 'zona')`;
 * - segue gli import (alias `@/` e percorsi relativi, anche `import()`), letti con il parser di
 *   TypeScript (commenti, stringhe e `import type` come li vede il compilatore); un modulo che apre
 *   un suo provider (`pickClientMessages(…, 'altra')`) porta nell'altra zona i componenti che mette
 *   dentro `<NextIntlClientProvider>`, mentre quelli che mette fuori restano nella zona di sopra
 *   (un layout sta dentro il provider del layout più vicino sopra di lui);
 * - i moduli del browser sono quelli con 'use client' e tutto quello che importano: i loro
 *   `useTranslations('a.b')` danno il percorso `a.b`; con `useTranslations()` senza namespace
 *   contano le chiavi intere scritte nelle chiamate (`t('nav.account')`) e, per una chiave che
 *   cambia (`` t(`roles.${role}`) ``), il namespace scritto prima della parte che cambia (`roles`);
 * - un namespace non letterale, `useMessages()` o, con `useTranslations()`, una chiave senza una
 *   parte scritta (`t(chiave)`, `` t(`${x}.titolo`) ``) in un modulo del browser è un problema.
 *
 * Uso: `pnpm --filter @floral/web i18n:client` riscrive `src/i18n/client-messages.json`;
 * `test/client-messages.test.ts` controlla che sia aggiornato e che non ci siano problemi.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROUTE_FILE = /^(page|layout|error|not-found|template|default)\.tsx$/;
const PROVIDER = /pickClientMessages\(\s*[^,()]+(?:\([^()]*\))?\s*,\s*'([a-zA-Z]+)'\s*\)/;
const USE_TRANSLATIONS = /useTranslations\(([^)]*)\)/g;
const LITERAL = /^\s*(?:'([^']*)'|"([^"]*)")\s*$/;
const KEY_CALL =
  /\b[A-Za-z_$][\w$]*(?:\.(?:rich|markup|raw|has))?\(\s*(?:'([^']+)'|"([^"]+)"|`([^`$]*)(?:\$\{|`))/g;
const KEY_PATH = /^[A-Za-z][\w-]*(?:\.[A-Za-z0-9_-]+)*$/;
/** `const t = useTranslations()`: le variabili dei testi senza namespace. */
const ROOT_TRANSLATOR = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*useTranslations\(\s*\)/g;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(tsx|ts)$/.test(name)) out.push(full);
  }
  return out;
}

/** Il valore di un percorso nei testi (o undefined). */
function lookup(messages, path) {
  let node = messages;
  for (const part of path.split('.')) {
    if (node === null || typeof node !== 'object' || !(part in node)) return undefined;
    node = node[part];
  }
  return node;
}

/**
 * L'inizio dell'argomento di `t(…)`: una chiave scritta (`'nav.home'`), o una che cambia con il
 * namespace scritto prima della parte che cambia (`` `roles.${role}` ``).
 */
export function hasWrittenNamespace(arg) {
  if (arg.startsWith("'") || arg.startsWith('"')) return true;
  if (!arg.startsWith('`')) return false;
  const body = arg.slice(1);
  const dynamic = body.indexOf('${');
  const end = body.indexOf('`');
  if (dynamic === -1 || (end !== -1 && end < dynamic)) return true;
  return body.slice(0, dynamic).includes('.');
}

/**
 * Quello che serve di un modulo, letto con il parser di TypeScript (R3, ADR-101; la revisione ha
 * trovato i limiti della lettura con le espressioni regolari: un commento con un apostrofo dentro
 * un import su più righe lo nascondeva, un commento prima di 'use client' lo faceva sembrare del
 * server):
 * - `client`: comincia con la direttiva 'use client' (anche dopo un commento);
 * - `imports`: i moduli importati con il loro nome locale (`import type` escluso, perché non porta
 *   codice al browser), anche `export … from` e `import()`;
 * - `inside` e `outside`: i nomi usati come tag JSX dentro e fuori da `<NextIntlClientProvider>`.
 */
export function moduleInfo(text, fileName) {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  let client = false;
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    if (statement.expression.text === 'use client') client = true;
  }
  const imports = [];
  const providers = [];
  const tags = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause?.isTypeOnly) {
        const names = [];
        if (clause?.name) names.push(clause.name.text);
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) names.push(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements)
            if (!element.isTypeOnly) names.push(element.name.text);
        }
        imports.push({ spec: node.moduleSpecifier.text, names });
      }
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({ spec: node.moduleSpecifier.text, names: [] });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      imports.push({ spec: node.arguments[0].text, names: [] });
    }
    if (
      ts.isJsxElement(node) &&
      jsxTagName(node.openingElement.tagName) === 'NextIntlClientProvider'
    ) {
      providers.push({
        start: node.getStart(source),
        end: node.getEnd(),
        root: returnedRoot(node),
      });
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = jsxTagName(node.tagName);
      if (name) tags.push([name, node.getStart(source)]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // «Fuori» è solo ciò che sta nello stesso JSX del provider (lo stesso `return`) ma non dentro di
  // lui, come la cornice della vetrina attorno al provider; il JSX di altre funzioni del file (una
  // scheda costruita a parte e messa dentro il provider) non si sa dove finisce e non conta.
  const inside = new Set();
  const outside = new Set();
  for (const provider of providers) {
    const [rootStart, rootEnd] = [provider.root.getStart(source), provider.root.getEnd()];
    for (const [name, at] of tags) {
      if (at >= provider.start && at < provider.end) inside.add(name);
      else if (at >= rootStart && at < rootEnd) outside.add(name);
    }
  }
  return { client, imports, inside, outside };
}

/** L'espressione restituita (o il corpo di una funzione freccia) che contiene il nodo. */
function returnedRoot(node) {
  let current = node;
  while (
    current.parent &&
    !ts.isReturnStatement(current.parent) &&
    !ts.isFunctionLike(current.parent) &&
    !ts.isSourceFile(current.parent) &&
    !ts.isBlock(current.parent)
  ) {
    current = current.parent;
  }
  return current;
}

/** Il nome di un tag JSX (`Foo`, o `Foo` di `Foo.Bar`); null per gli elementi HTML (`div`). */
function jsxTagName(tag) {
  let node = tag;
  while (ts.isPropertyAccessExpression(node)) node = node.expression;
  return ts.isIdentifier(node) ? node.text : null;
}

/** Toglie i percorsi già coperti da uno più corto (`care` copre `care.visitWork`). */
export function compactPaths(paths) {
  const sorted = [...new Set(paths)].sort();
  return sorted.filter(
    (path) => !sorted.some((other) => other !== path && path.startsWith(`${other}.`)),
  );
}

export function analyzeClientMessages(webDir) {
  const src = join(webDir, 'src');
  const app = join(src, 'app');
  const messages = JSON.parse(readFileSync(join(webDir, 'messages', 'es-MX.json'), 'utf8'));
  const topLevel = new Set(Object.keys(messages));
  const cache = new Map();
  const read = (file) => {
    if (!cache.has(file)) cache.set(file, readFileSync(file, 'utf8'));
    return cache.get(file);
  };
  const rel = (file) => relative(webDir, file);
  const problems = new Set();

  function resolveImport(from, spec) {
    let base;
    if (spec.startsWith('@/')) base = join(src, spec.slice(2));
    else if (spec.startsWith('.')) base = resolve(dirname(from), spec);
    else return null;
    for (const candidate of [
      base,
      `${base}.tsx`,
      `${base}.ts`,
      join(base, 'index.tsx'),
      join(base, 'index.ts'),
    ]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
  }

  const infos = new Map();
  const info = (file) => {
    if (!infos.has(file)) infos.set(file, moduleInfo(read(file), file));
    return infos.get(file);
  };

  /** I moduli del progetto importati da un file, con i nomi locali che ne vengono. */
  function imports(file) {
    const out = [];
    for (const { spec, names } of info(file).imports) {
      const target = resolveImport(file, spec);
      if (target && /\.(tsx|ts)$/.test(target)) out.push({ target, names });
    }
    return out;
  }

  const providerArea = (file) => read(file).match(PROVIDER)?.[1] ?? null;

  /**
   * La zona di un file delle rotte: il layout più vicino con il suo provider. Un layout sta dentro
   * il provider di quello di sopra (quello che mette dentro il suo è della sua zona); il layout
   * principale, senza niente sopra, è della sua.
   */
  function routerArea(file) {
    const isLayout = basename(file) === 'layout.tsx';
    const start = isLayout ? dirname(dirname(file)) : dirname(file);
    for (let dir = start; dir.startsWith(app); dir = dirname(dir)) {
      const layout = join(dir, 'layout.tsx');
      if (existsSync(layout)) {
        const area = providerArea(layout);
        if (area) return area;
      }
      if (dir === app) break;
    }
    return isLayout ? providerArea(file) : null;
  }

  /** I percorsi dei testi usati da un modulo del browser. */
  function pathsOf(file) {
    const text = read(file);
    const out = [];
    let rootForm = false;
    for (const match of text.matchAll(USE_TRANSLATIONS)) {
      const arg = match[1];
      if (arg.trim() === '') {
        rootForm = true;
        continue;
      }
      const literal = arg.match(LITERAL);
      if (literal) {
        out.push(literal[1] ?? literal[2]);
        continue;
      }
      // Un namespace da una prop va dichiarato nello stesso file come unione di stringhe
      // (`readonly namespace: 'care.dates' | 'serviceRequest.care.dates'`): contano tutte.
      const name = arg.trim();
      const declared = /^[A-Za-z_$][\w$]*$/.test(name)
        ? text.match(new RegExp(`\\b${name}\\??\\s*:\\s*('[^']+'(?:\\s*\\|\\s*'[^']+')*)`))
        : null;
      if (declared) out.push(...[...declared[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
      else problems.add(`${rel(file)}: useTranslations(${name}) senza un namespace scritto`);
    }
    if (/\buseMessages\(/.test(text)) {
      problems.add(`${rel(file)}: useMessages() manda al browser tutti i testi della zona`);
    }
    if (rootForm) {
      for (const match of text.matchAll(KEY_CALL)) {
        const template = match[3] !== undefined;
        const raw = match[1] ?? match[2] ?? match[3];
        // Una chiave che cambia (`roles.${role}`): conta la parte scritta fino all'ultimo punto
        // (`roles`), anche di una parola sola. Una chiave intera scritta vuole almeno un punto:
        // `cn('a b')` o `Error('x')` non sono testi.
        const key = template ? raw.slice(0, Math.max(raw.lastIndexOf('.'), 0)) : raw;
        if (!KEY_PATH.test(key) || !topLevel.has(key.split('.')[0])) continue;
        if (!template && !key.includes('.')) continue;
        out.push(key);
      }
      // Con le variabili dei testi senza namespace (`const t = useTranslations()`) ogni chiave ha
      // scritto almeno il namespace: se no non si può seguire e il testo non arriva al browser.
      for (const [, name] of text.matchAll(ROOT_TRANSLATOR)) {
        const calls = new RegExp(
          `\\b${name.replace(/\$/g, '\\$')}(?:\\.(?:rich|markup|raw|has))?\\(\\s*([^)]{0,120})`,
          'g',
        );
        for (const [, arg] of text.matchAll(calls)) {
          if (!hasWrittenNamespace(arg)) {
            problems.add(`${rel(file)}: ${name}(…) con una chiave senza il namespace scritto`);
          }
        }
      }
    }
    return out;
  }

  const byArea = new Map();
  const add = (area, path, file) => {
    if (!byArea.has(area)) byArea.set(area, new Map());
    const paths = byArea.get(area);
    if (!paths.has(path)) paths.set(path, new Set());
    paths.get(path).add(rel(file));
  };

  const seen = new Set();
  const stack = [];
  for (const file of walk(app).filter((name) => ROUTE_FILE.test(name.split(/[\\/]/).pop()))) {
    const area = routerArea(file);
    if (area === null) {
      problems.add(`${rel(file)}: nessun layout sopra con pickClientMessages`);
      continue;
    }
    stack.push([file, area, false]);
  }
  while (stack.length > 0) {
    const [file, outerArea, outerClient] = stack.pop();
    const client = outerClient || info(file).client;
    const own = providerArea(file);
    const area = own ?? outerArea;
    const key = `${file}|${outerArea}|${client}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!byArea.has(area)) byArea.set(area, new Map());
    if (client) for (const path of pathsOf(file)) add(area, path, file);
    const { inside, outside } = info(file);
    for (const { target, names } of imports(file)) {
      if (!own || own === outerArea) {
        stack.push([target, area, client]);
        continue;
      }
      // Un modulo che apre il suo provider: i componenti messi fuori da `<NextIntlClientProvider>`
      // ricevono i testi della zona di sopra, quelli dentro (e il resto) della sua.
      const used = names.filter((name) => inside.has(name) || outside.has(name));
      if (names.some((name) => outside.has(name))) stack.push([target, outerArea, client]);
      if (used.length === 0 || names.some((name) => inside.has(name))) {
        stack.push([target, area, client]);
      }
    }
  }

  const areas = {};
  for (const [area, paths] of [...byArea.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    for (const [path, files] of paths) {
      if (lookup(messages, path) === undefined) {
        problems.add(`${[...files].join(', ')}: «${path}» non c'è in messages/es-MX.json`);
      }
    }
    areas[area] = compactPaths([...paths.keys()]);
  }
  return { areas, problems: [...problems].sort() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const webDir = fileURLToPath(new URL('..', import.meta.url));
  const { areas, problems } = analyzeClientMessages(webDir);
  for (const problem of problems) console.error(`problema: ${problem}`);
  const target = join(webDir, 'src', 'i18n', 'client-messages.json');
  // Già nella forma di Prettier, così `pnpm format:check` resta verde senza un passo in più.
  const prettier = await import('prettier');
  const options = (await prettier.resolveConfig(target)) ?? {};
  writeFileSync(
    target,
    await prettier.format(JSON.stringify(areas), { ...options, filepath: target }),
  );
  console.info(`scritto ${relative(process.cwd(), target)}`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
