import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Le migrazioni che scrivono dati (UPDATE, INSERT, DELETE fuori dai corpi delle funzioni) lo fanno
 * dentro l'apertura della RLS: `SELECT set_config('app.bypass_rls', 'on', false);` prima e
 * `SELECT set_config('app.bypass_rls', '', false);` dopo. Con FORCE ROW LEVEL SECURITY anche il
 * ruolo delle migrazioni (proprietario delle tabelle, non BYPASSRLS) è soggetto alle policy: senza,
 * l'istruzione non vede righe e non fa niente, senza errori (revisione di M8: il riempimento di
 * "firstResponseAt" in 20261130220000_order_reviews).
 */
const MIGRATIONS = new URL('../prisma/migrations/', import.meta.url);

/** Le istruzioni di prima, una per una, con il perché (ognuna è stata controllata). */
const KNOWN = new Map<string, string>([
  // I piani di Gardelia: la stessa migrazione accende la RLS sulla tabella dopo l'INSERT.
  ['20261121063820_plans_subscriptions', 'INSERT INTO "SaasPlan"'],
  // Se l'UPDATE non vede righe e una fioreria ha l'anticipo 0, il CHECK aggiunto subito dopo
  // ferma la migrazione: non può passare in silenzio (in staging è passata).
  ['20261130090000_delivery_calendar', 'UPDATE "OnlineStore"'],
  // Le funzioni della scadenza ricadono sui giorni della fioreria quando l'ordine non li ha.
  ['20261130170000_order_accept_days', 'UPDATE "Order"'],
  // Ripetuta con la RLS aperta da 20261130235000_order_first_response_backfill.
  ['20261130220000_order_reviews', 'UPDATE "Order"'],
]);

function dataStatements(sql: string): { statement: string; wrapped: boolean }[] {
  const code = sql
    .replace(/\$\$[\s\S]*?\$\$/g, '$$body$$')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  const found: { statement: string; wrapped: boolean }[] = [];
  for (const match of code.matchAll(/^\s*(UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+("?\w+"?)/gim)) {
    const before = code.slice(0, match.index);
    const opened = before.lastIndexOf("set_config('app.bypass_rls', 'on'");
    const closed = before.lastIndexOf("set_config('app.bypass_rls', ''");
    found.push({
      statement: `${match[1]!.toUpperCase().replace(/\s+/g, ' ')} ${match[2]}`,
      wrapped: opened !== -1 && opened > closed,
    });
  }
  return found;
}

describe('migrazioni di dati', () => {
  it('scrivono dati solo con la RLS aperta (e la richiudono)', () => {
    const problems: string[] = [];
    for (const entry of readdirSync(MIGRATIONS, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sql = readFileSync(new URL(`${entry.name}/migration.sql`, MIGRATIONS), 'utf8');
      for (const { statement, wrapped } of dataStatements(sql)) {
        if (wrapped || KNOWN.get(entry.name) === statement) continue;
        problems.push(`${entry.name}: ${statement}`);
      }
      const opens = sql.match(/set_config\('app\.bypass_rls', 'on', false\)/g)?.length ?? 0;
      const closes = sql.match(/set_config\('app\.bypass_rls', '', false\)/g)?.length ?? 0;
      if (opens !== closes) problems.push(`${entry.name}: RLS aperta ${opens}, chiusa ${closes}`);
    }
    expect(problems).toEqual([]);
  });

  it('il controllo trova un UPDATE senza RLS aperta e accetta quello dentro', () => {
    expect(dataStatements('UPDATE "Order" SET x = 1;')).toEqual([
      { statement: 'UPDATE "Order"', wrapped: false },
    ]);
    expect(
      dataStatements(
        [
          "SELECT set_config('app.bypass_rls', 'on', false);",
          'UPDATE "Order" SET x = 1;',
          "SELECT set_config('app.bypass_rls', '', false);",
          'DELETE FROM "Order";',
        ].join('\n'),
      ),
    ).toEqual([
      { statement: 'UPDATE "Order"', wrapped: true },
      { statement: 'DELETE FROM "Order"', wrapped: false },
    ]);
    // I corpi delle funzioni non contano: aprono la RLS da sé.
    expect(
      dataStatements('CREATE FUNCTION f() AS $$ BEGIN UPDATE "Order" SET x = 1; END; $$;'),
    ).toEqual([]);
  });
});
