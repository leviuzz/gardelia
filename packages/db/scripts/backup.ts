/**
 * Backup del database con la prova di ripristino (ADR-100). Lo lancia ogni notte GitHub
 * (`.github/workflows/backup.yml`) e lo prova la CI a ogni push sul database delle prove E2E.
 *
 * 1. Prende una fotografia coerente del database (`pg_export_snapshot`, transazione REPEATABLE
 *    READ) e, nella stessa fotografia, conta le righe di ogni tabella, le regole di accesso (RLS),
 *    le funzioni e l'ultima migrazione.
 * 2. pg_dump copia quella stessa fotografia (`--snapshot`), con `app.bypass_rls=on` nelle opzioni
 *    della connessione: con la RLS forzata anche il proprietario vede solo le righe che le policy
 *    lasciano passare (ADR-021).
 * 3. pg_restore ripristina la copia in un database vuoto e lo script ricontrolla tutto: tabelle,
 *    righe, regole, funzioni, ultima migrazione. Se qualcosa non torna esce con un errore.
 *
 * Variabili (mai stampate): BACKUP_DATABASE_URL (connessione diretta, non il pooler di Neon),
 * BACKUP_RESTORE_URL (un database vuoto), BACKUP_FILE (dove scrivere la copia, formato custom di
 * pg_dump), BACKUP_PG_BIN (facoltativa: la cartella di pg_dump e pg_restore della versione giusta).
 * Su GitHub il riassunto va anche nella pagina del lavoro (GITHUB_STEP_SUMMARY).
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  BYPASS_RLS_OPTION,
  backupSummaryMarkdown,
  backupWarnings,
  childConnection,
  compareInventories,
  describeProblem,
  describeWarning,
  latestMigrationName,
  pgToolMajor,
  pgVersionProblem,
  quoteIdent,
  safeErrorLine,
  serverMajor,
  toolErrorSummary,
  type BackupInventory,
} from './backup-lib';

const onGitHub = process.env.GITHUB_ACTIONS === 'true';

class BackupError extends Error {}

function fail(message: string): never {
  throw new BackupError(message);
}

function report(level: 'error' | 'warning' | 'info', message: string): void {
  if (level === 'info') console.info(message);
  else if (onGitHub) console.info(`::${level}::${message}`);
  else if (level === 'error') console.error(message);
  else console.warn(message);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) fail(`Manca ${name}: vedi docs/RUNBOOK.md (backup).`);
  return value;
}

function toolPath(tool: 'pg_dump' | 'pg_restore'): string {
  const bin = process.env.BACKUP_PG_BIN?.trim();
  return bin ? join(bin, tool) : tool;
}

function toolMajor(tool: 'pg_dump' | 'pg_restore'): number {
  const result = spawnSync(toolPath(tool), ['--version'], { encoding: 'utf8' });
  const major = result.status === 0 ? pgToolMajor(result.stdout) : null;
  if (major === null) fail(`${tool} non si trova o non risponde: installa il client di Postgres.`);
  return major;
}

/** Lancia pg_dump o pg_restore con la password nell'ambiente; gli errori escono ripuliti. */
function runTool(
  tool: 'pg_dump' | 'pg_restore',
  args: readonly string[],
  password: string | null,
  urls: readonly string[],
): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, PGAPPNAME: 'gardelia-backup' };
  delete env.PGPASSWORD;
  if (password !== null) env.PGPASSWORD = password;
  return new Promise((resolve, reject) => {
    const child = spawn(toolPath(tool), args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      // Basta la coda: gli errori veri sono alla fine.
      stderr = (stderr + chunk).slice(-20_000);
    });
    child.on('error', () => reject(new BackupError(`${tool} non è partito.`)));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new BackupError(
          `${tool} è finito con il codice ${code}.\n${toolErrorSummary(stderr, urls)}`,
        ),
      );
    });
  });
}

async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url, application_name: 'gardelia-backup' });
  try {
    await client.connect();
  } catch {
    // Il messaggio di pg direbbe host e utente: qui si dice solo quale database.
    throw new BackupError('Connessione non riuscita: controlla l’indirizzo e la password.');
  }
  return client;
}

async function readInventory(client: pg.Client): Promise<BackupInventory> {
  const tables = await client.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
  );
  const rows: Record<string, number> = {};
  for (const { name } of tables.rows) {
    const count = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM public.${quoteIdent(name)}`,
    );
    rows[name] = Number(count.rows[0]?.n ?? 0);
  }
  const numbers = await client.query<{ policies: number; forced: number; functions: number }>(
    `SELECT
       (SELECT count(*)::int FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') AS policies,
       (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
            AND c.relrowsecurity AND c.relforcerowsecurity) AS forced,
       (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public') AS functions`,
  );
  let lastMigration: string | null = null;
  let unfinishedMigrations = 0;
  if ('_prisma_migrations' in rows) {
    const migrations = await client.query<{ last: string | null; unfinished: number }>(
      `SELECT
         (SELECT migration_name FROM public."_prisma_migrations"
            WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
            ORDER BY migration_name DESC LIMIT 1) AS last,
         (SELECT count(*)::int FROM public."_prisma_migrations"
            WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished`,
    );
    lastMigration = migrations.rows[0]?.last ?? null;
    unfinishedMigrations = migrations.rows[0]?.unfinished ?? 0;
  }
  const counts = numbers.rows[0];
  return {
    rows,
    policies: counts?.policies ?? 0,
    forcedRlsTables: counts?.forced ?? 0,
    functions: counts?.functions ?? 0,
    lastMigration,
    unfinishedMigrations,
  };
}

async function serverMajorOf(client: pg.Client): Promise<number> {
  const result = await client.query<{ v: string }>(
    `SELECT current_setting('server_version_num') AS v`,
  );
  const major = serverMajor(result.rows[0]?.v ?? '');
  if (major === null) fail('Versione di Postgres non riconosciuta.');
  return major;
}

function repositoryMigration(): string | null {
  try {
    return latestMigrationName(
      readdirSync(fileURLToPath(new URL('../prisma/migrations', import.meta.url))),
    );
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const sourceUrl = requiredEnv('BACKUP_DATABASE_URL');
  const restoreUrl = requiredEnv('BACKUP_RESTORE_URL');
  const file = requiredEnv('BACKUP_FILE');
  try {
    await backup(sourceUrl, restoreUrl, file);
  } catch (error) {
    // Un errore del database (es. una tabella che il ruolo del backup non può leggere) esce con il
    // suo codice e il messaggio ripulito: nomi di tabelle sì, host, utenti e database no.
    if (error instanceof pg.DatabaseError) {
      throw new BackupError(
        `Errore del database (${error.code ?? '?'}): ${safeErrorLine(error.message, [sourceUrl, restoreUrl])}`,
      );
    }
    throw error;
  }
}

async function backup(sourceUrl: string, restoreUrl: string, file: string): Promise<void> {
  const started = Date.now();
  const urls = [sourceUrl, restoreUrl];
  let sourceChild: ReturnType<typeof childConnection>;
  let restoreChild: ReturnType<typeof childConnection>;
  try {
    sourceChild = childConnection(sourceUrl, BYPASS_RLS_OPTION);
    restoreChild = childConnection(restoreUrl);
  } catch {
    fail('BACKUP_DATABASE_URL e BACKUP_RESTORE_URL devono essere indirizzi postgresql://.');
  }
  const dumpMajor = toolMajor('pg_dump');
  const restoreMajor = toolMajor('pg_restore');

  // 0. Il database di prova, prima della copia (che può durare minuti): la versione, e vuoto.
  const target = await connect(restoreUrl);
  let targetMajor: number;
  try {
    targetMajor = await serverMajorOf(target);
    const existing = await target.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
    );
    if ((existing.rows[0]?.n ?? 0) > 0) {
      fail('Il database di prova non è vuoto: il ripristino va provato in un database nuovo.');
    }
  } finally {
    await target.end().catch(() => undefined);
  }

  // 1. La fotografia, e i conteggi nella stessa fotografia.
  const source = await connect(sourceUrl);
  let sourceInventory: BackupInventory;
  let sourceMajor: number;
  try {
    // Le regole di accesso lasciano passare tutto solo con questa impostazione (ADR-021).
    await source.query(`SET app.bypass_rls = 'on'`);
    await source.query('SET idle_in_transaction_session_timeout = 0');
    await source.query('SET statement_timeout = 0');
    // Se le policy non guardassero più questa impostazione, fotografia e copia vedrebbero tutte e
    // due zero righe nelle tabelle protette e il confronto tornerebbe lo stesso: meglio fermarsi.
    const bypass = await source.query<{ exists: boolean }>(
      `SELECT to_regprocedure('public.app_rls_bypass()') IS NOT NULL AS exists`,
    );
    if (bypass.rows[0]?.exists) {
      const on = await source.query<{ on: boolean }>('SELECT public.app_rls_bypass() AS on');
      if (on.rows[0]?.on !== true) {
        fail('Le regole di accesso (RLS) non lasciano vedere tutte le righe al ruolo del backup.');
      }
    }
    sourceMajor = await serverMajorOf(source);
    const versionProblem = pgVersionProblem({
      source: sourceMajor,
      dump: dumpMajor,
      restore: restoreMajor,
      target: targetMajor,
    });
    if (versionProblem) fail(versionProblem);
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const snapshot = await source.query<{ id: string }>('SELECT pg_export_snapshot() AS id');
    const snapshotId = snapshot.rows[0]?.id;
    if (!snapshotId) fail('Fotografia del database non riuscita.');
    sourceInventory = await readInventory(source);
    report('info', `Fotografia presa: ${Object.keys(sourceInventory.rows).length} tabelle.`);

    // 2. La copia di quella fotografia (la transazione resta aperta finché pg_dump l'ha presa).
    await runTool(
      'pg_dump',
      [
        '--format=custom',
        '--no-password',
        `--snapshot=${snapshotId}`,
        '--enable-row-security',
        `--file=${file}`,
        `--dbname=${sourceChild.dbname}`,
      ],
      sourceChild.password,
      urls,
    );
    await source.query('COMMIT');
    report('info', 'Copia fatta.');
  } finally {
    await source.end().catch(() => undefined);
  }

  // 3. Il ripristino nel database di prova (vuoto, controllato al passo 0), poi il confronto.
  await runTool(
    'pg_restore',
    [
      '--no-owner',
      '--no-acl',
      '--exit-on-error',
      '--no-password',
      `--dbname=${restoreChild.dbname}`,
      file,
    ],
    restoreChild.password,
    urls,
  );
  report('info', 'Ripristino nel database di prova fatto.');

  const restored = await connect(restoreUrl);
  let restoredInventory: BackupInventory;
  try {
    // Con un ruolo che non è superuser la RLS forzata vale anche nella copia.
    await restored.query(`SET app.bypass_rls = 'on'`);
    restoredInventory = await readInventory(restored);
  } finally {
    await restored.end().catch(() => undefined);
  }

  const problems = compareInventories(sourceInventory, restoredInventory);
  const warnings = backupWarnings(sourceInventory, repositoryMigration());
  const result = {
    postgresMajor: sourceMajor,
    tables: Object.keys(sourceInventory.rows).length,
    policies: sourceInventory.policies,
    forcedRlsTables: sourceInventory.forcedRlsTables,
    functions: sourceInventory.functions,
    lastMigration: sourceInventory.lastMigration,
    problems,
    warnings,
    seconds: Math.round((Date.now() - started) / 1000),
  };
  for (const warning of warnings) report('warning', describeWarning(warning));
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) appendFileSync(summaryFile, backupSummaryMarkdown(result));
  if (problems.length > 0) {
    for (const problem of problems) report('error', describeProblem(problem));
    process.exitCode = 1;
    return;
  }
  report(
    'info',
    `Ripristino verificato (Postgres ${result.postgresMajor}): ${result.tables} tabelle con le stesse righe, ${result.policies} regole ` +
      `di accesso, ${result.forcedRlsTables} tabelle con la RLS forzata, ${result.functions} funzioni, ` +
      `ultima migrazione ${result.lastMigration ?? 'nessuna'} (${result.seconds} s).`,
  );
}

try {
  await main();
} catch (error) {
  const message =
    error instanceof BackupError
      ? error.message
      : 'Errore inatteso durante il backup (i dettagli non si stampano: il log è pubblico).';
  report('error', message);
  process.exitCode = 1;
}
