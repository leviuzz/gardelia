import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import esMX from '../messages/es-MX.json';
import {
  analyzeClientMessages,
  compactPaths,
  hasWrittenNamespace,
  moduleInfo,
} from '../scripts/client-messages.mjs';
import {
  pickClientMessages,
  pickMessagePaths,
  type ClientMessageArea,
} from '../src/i18n/client-messages';
import CLIENT_MESSAGES from '../src/i18n/client-messages.json';

const web = fileURLToPath(new URL('..', import.meta.url));

/** Il tetto dei testi al browser per zona, in KB compressi (es-MX intero ≈ 107 KB). */
const BUDGET_KB: Record<ClientMessageArea, number> = {
  root: 10,
  storefront: 14,
  account: 24,
  auth: 9,
  security: 10,
  platform: 8,
  shop: 70,
};

describe('testi al browser per zona (R3, ADR-101)', () => {
  const analysis = analyzeClientMessages(web);

  it('i componenti del browser usano solo namespace scritti e testi che esistono', () => {
    expect(analysis.problems).toEqual([]);
  });

  it('gli elenchi di client-messages.json sono quelli del codice', () => {
    // Se fallisce: `pnpm --filter @floral/web i18n:client` e il commit di client-messages.json.
    expect(CLIENT_MESSAGES).toEqual(analysis.areas);
  });

  it('ogni zona resta sotto il suo tetto in KB compressi', () => {
    const areas = Object.keys(CLIENT_MESSAGES) as ClientMessageArea[];
    expect(areas.sort()).toEqual(Object.keys(BUDGET_KB).sort());
    for (const area of areas) {
      const kb = gzipSync(JSON.stringify(pickClientMessages(esMX, area))).length / 1024;
      expect(kb, area).toBeLessThanOrEqual(BUDGET_KB[area]);
    }
  });
});

describe('pickMessagePaths', () => {
  const messages = {
    common: { save: 'Guardar', cancel: 'Cancelar' },
    care: { visitWork: { title: 'Visita', done: 'Hecho' }, dates: { title: 'Fechas' }, x: 'y' },
    orders: { title: 'Pedidos' },
  };

  it('prende i namespace interi e i pezzi, con la stessa forma', () => {
    expect(pickMessagePaths(messages, ['common', 'care.visitWork'])).toEqual({
      common: messages.common,
      care: { visitWork: messages.care.visitWork },
    });
  });

  it('un namespace intero copre i suoi pezzi, in qualunque ordine', () => {
    const picked = pickMessagePaths(messages, ['care.visitWork', 'care', 'care.dates.title']);
    expect(picked).toEqual({ care: messages.care });
  });

  it('due pezzi dello stesso namespace stanno insieme; un testo singolo va bene', () => {
    expect(pickMessagePaths(messages, ['care.dates', 'care.visitWork.done', 'care.x'])).toEqual({
      care: { dates: messages.care.dates, visitWork: { done: 'Hecho' }, x: 'y' },
    });
  });

  it('un elenco (t.raw) si copia com’è', () => {
    const withList = { customers: { months: ['ene', 'feb'], title: 'Clientes' } };
    expect(pickMessagePaths(withList, ['customers.months'])).toEqual({
      customers: { months: ['ene', 'feb'] },
    });
    expect(pickMessagePaths(withList, ['customers.months.0'])).toEqual({
      customers: { months: ['ene', 'feb'] },
    });
  });

  it('un percorso che non c’è non aggiunge niente', () => {
    expect(pickMessagePaths(messages, ['nope', 'care.nope.deeper', 'common.save.deeper'])).toEqual({
      care: {},
      common: { save: 'Guardar' },
    });
  });
});

describe('analisi dei testi del browser (casi finti)', () => {
  const root = mkdtempSync(join(tmpdir(), 'client-messages-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write(
    'messages/es-MX.json',
    JSON.stringify({
      a: { b: 'x', c: 'y' },
      d: { e: 'z' },
      f: { g: 'w' },
      nav: { home: 'Inicio' },
    }),
  );
  write(
    'src/app/layout.tsx',
    "import { Bar } from '@/components/bar';\nconst m = pickClientMessages(all, 'root');\n",
  );
  write('src/app/page.tsx', "import { Widget } from '../components/widget';\n");
  write('src/app/zona/layout.tsx', "const m = pickClientMessages(await getMessages(), 'zona');\n");
  write('src/app/zona/page.tsx', "import { Store } from '@/components/store';\n");
  write('src/components/bar.tsx', "'use client';\nconst t = useTranslations('a.b');\n");
  write(
    'src/components/widget.tsx',
    "'use client';\nimport { helper } from './helper';\nconst t = useTranslations();\nt('nav.home'); cn('a b');\n",
  );
  write('src/components/helper.ts', "export const x = useTranslations('d');\n");
  write(
    'src/components/store.tsx',
    "import { Inner } from './inner';\nconst m = pickClientMessages(messages, 'vetrina');\n",
  );
  write(
    'src/components/inner.tsx',
    "'use client';\nexport function Inner({ ns }: { readonly ns: 'a.c' | 'f' }) { useTranslations(ns); }\n",
  );

  it('segue gli import, il «use client», i provider annidati e le chiavi intere', () => {
    const { areas, problems } = analyzeClientMessages(root);
    expect(problems).toEqual([]);
    expect(areas).toEqual({ root: ['a.b', 'd', 'nav.home'], vetrina: ['a.c', 'f'], zona: [] });
  });

  it('segnala namespace non scritti, useMessages() e testi che non esistono', () => {
    write(
      'src/components/bar.tsx',
      "'use client';\nconst t = useTranslations(name);\nuseMessages();\nuseTranslations('a.zz');\n",
    );
    const { problems } = analyzeClientMessages(root);
    expect(problems).toHaveLength(3);
    expect(problems.join('\n')).toMatch(/useTranslations\(name\)/);
    expect(problems.join('\n')).toMatch(/useMessages\(\)/);
    expect(problems.join('\n')).toMatch(/«a\.zz» non c'è/);
  });

  it('compactPaths toglie i pezzi già coperti e i doppioni', () => {
    expect(compactPaths(['care.x', 'care', 'orders.a', 'orders.a', 'ordersX'])).toEqual([
      'care',
      'orders.a',
      'ordersX',
    ]);
  });
});

describe('chiavi che cambiano con useTranslations() senza namespace', () => {
  const root = mkdtempSync(join(tmpdir(), 'client-messages-dynamic-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write(
    'messages/es-MX.json',
    JSON.stringify({
      roles: { OWNER: 'Propietario', STAFF: 'Personal' },
      orders: { statusDraft: 'Borrador', title: 'Pedidos' },
      nav: { home: 'Inicio' },
    }),
  );
  write('src/app/layout.tsx', "const m = pickClientMessages(all, 'root');\n");
  write('src/app/page.tsx', "import { Team } from '@/components/team';\n");

  it('il namespace scritto prima della parte che cambia arriva al browser (anche una parola)', () => {
    // Il caso trovato dall'E2E: `roles` non arrivava a «Squadra» e il menu mostrava «roles.OWNER».
    write(
      'src/components/team.tsx',
      "'use client';\nconst t = useTranslations();\nt(`roles.${role}`); t(`orders.status${suffix}`); t('nav.home');\n",
    );
    const { areas, problems } = analyzeClientMessages(root);
    expect(problems).toEqual([]);
    expect(areas.root).toEqual(['nav.home', 'orders', 'roles']);
  });

  it('una chiave senza il namespace scritto è un problema', () => {
    write(
      'src/components/team.tsx',
      "'use client';\nconst tAll = useTranslations();\ntAll(key); tAll(`${ns}.title`); tAll.rich(`roles${x}`);\n",
    );
    const { problems } = analyzeClientMessages(root);
    expect(problems).toEqual([
      'src/components/team.tsx: tAll(…) con una chiave senza il namespace scritto',
    ]);
  });

  it('hasWrittenNamespace: scritta, o con il namespace prima della parte che cambia', () => {
    expect(hasWrittenNamespace("'nav.home')")).toBe(true);
    expect(hasWrittenNamespace('"nav.home")')).toBe(true);
    expect(hasWrittenNamespace('`nav.home`)')).toBe(true);
    expect(hasWrittenNamespace('`roles.${role}`)')).toBe(true);
    expect(hasWrittenNamespace('`a.b${x}`)')).toBe(true);
    expect(hasWrittenNamespace('`roles${x}`)')).toBe(false);
    expect(hasWrittenNamespace('`${ns}.title`)')).toBe(false);
    expect(hasWrittenNamespace('key)')).toBe(false);
  });
});

describe('i moduli letti con il parser di TypeScript (revisione della rifinitura)', () => {
  it('un commento con un apostrofo dentro un import su più righe non lo nasconde', () => {
    const info = moduleInfo(
      "import {\n  a, // l'ordine\n  b,\n} from './x';\nimport type { T } from './tipi';\n" +
        "const lazy = () => import('./lazy');\nexport { c } from './y';\n",
      'f.tsx',
    );
    expect(info.imports.map((entry) => entry.spec)).toEqual(['./x', './lazy', './y']);
    expect(info.imports[0]?.names).toEqual(['a', 'b']);
  });

  it("'use client' dopo un commento resta del browser; dopo il codice no", () => {
    const comment =
      "// Il carrello (M1-1)\n/* l'altra riga */\n'use client';\nexport const x = 1;\n";
    expect(moduleInfo(comment, 'f.tsx').client).toBe(true);
    expect(moduleInfo("export const x = 1;\n'use client';\n", 'f.tsx').client).toBe(false);
  });

  it('fuori dal provider la cornice; dentro il contenuto; le schede costruite a parte non contano', () => {
    const info = moduleInfo(
      [
        "import { Shell } from './shell';",
        'function card() { return <Card />; }',
        'export function View() {',
        '  return (',
        '    <Shell aside={<Aside />}>',
        "      <NextIntlClientProvider messages={pickClientMessages(m, 'vetrina')}>",
        '        <Inner />',
        '        {card()}',
        '      </NextIntlClientProvider>',
        '    </Shell>',
        '  );',
        '}',
      ].join('\n'),
      'view.tsx',
    );
    expect([...info.outside].sort()).toEqual(['Aside', 'Shell']);
    expect([...info.inside].sort()).toEqual(['Inner', 'NextIntlClientProvider']);
  });

  const root = mkdtempSync(join(tmpdir(), 'client-messages-parser-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  it('i tre casi insieme: ogni testo arriva alla zona che lo mostra', () => {
    write('messages/es-MX.json', JSON.stringify({ a: { b: 'x', c: 'y' }, d: { e: 'z' } }));
    write('src/app/layout.tsx', "const m = pickClientMessages(all, 'root');\n");
    write(
      'src/app/page.tsx',
      "import { View } from '@/components/view';\nexport default function Page() { return <View />; }\n",
    );
    write(
      'src/components/view.tsx',
      [
        "import { Frame } from './frame';",
        "import { Inner } from './inner';",
        "import { Card } from './card';",
        'function card() { return <Card />; }',
        'export function View() {',
        '  return (',
        '    <Frame>',
        "      <NextIntlClientProvider messages={pickClientMessages(m, 'vetrina')}>",
        '        <Inner />',
        '        {card()}',
        '      </NextIntlClientProvider>',
        '    </Frame>',
        '  );',
        '}',
      ].join('\n'),
    );
    // Fuori dal provider: i suoi testi vanno alla zona di sopra.
    write(
      'src/components/frame.tsx',
      "'use client';\nexport function Frame() { useTranslations('a.b'); }\n",
    );
    // Un commento prima della direttiva.
    write(
      'src/components/inner.tsx',
      "// Il contenuto della vetrina\n'use client';\nexport function Inner() { useTranslations('a.c'); }\n",
    );
    // Un import su più righe con un apostrofo in un commento.
    write(
      'src/components/card.tsx',
      "'use client';\nimport {\n  x, // l'ordine\n} from './card-texts';\nexport function Card() {}\n",
    );
    write('src/components/card-texts.ts', "export const x = () => useTranslations('d');\n");
    const { areas, problems } = analyzeClientMessages(root);
    expect(problems).toEqual([]);
    expect(areas).toEqual({ root: ['a.b'], vetrina: ['a.c', 'd'] });
  });
});
