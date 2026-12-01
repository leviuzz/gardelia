/**
 * Backup del database con la prova di ripristino (ADR-100): le regole pure, provate in
 * `test/backup.test.ts`. Lo script che le usa è `scripts/backup.ts`.
 *
 * Il repository è pubblico e i log di GitHub li legge chiunque. Quello che lo script stampa non
 * contiene mai indirizzi, utenti, password o nomi dei database, e nemmeno le righe contate: direbbero
 * quanti ordini o clienti ha la piattaforma. Si stampano solo quante tabelle, regole di accesso e
 * funzioni sono state confrontate, i nomi delle tabelle che non tornano e l'ultima migrazione (sono
 * tutti nel repository).
 */
import { scrubText } from '@floral/domain';

/** Quello che si confronta fra il database (nella fotografia del backup) e la copia ripristinata. */
export interface BackupInventory {
  /** Righe per tabella dello schema public. */
  readonly rows: Readonly<Record<string, number>>;
  /** Regole di accesso (policy RLS) dello schema public. */
  readonly policies: number;
  /** Tabelle con la Row-Level Security attiva e forzata. */
  readonly forcedRlsTables: number;
  readonly functions: number;
  /** L'ultima migrazione applicata, o null senza la tabella delle migrazioni. */
  readonly lastMigration: string | null;
  /** Migrazioni partite e mai finite (un deploy fallito a metà). */
  readonly unfinishedMigrations: number;
}

export type BackupProblem =
  | { readonly kind: 'no_tables' }
  | { readonly kind: 'missing_tables'; readonly tables: readonly string[] }
  | { readonly kind: 'extra_tables'; readonly tables: readonly string[] }
  | { readonly kind: 'rows'; readonly tables: readonly string[] }
  | { readonly kind: 'policies'; readonly source: number; readonly restored: number }
  | { readonly kind: 'forced_rls'; readonly source: number; readonly restored: number }
  | { readonly kind: 'functions'; readonly source: number; readonly restored: number }
  | {
      readonly kind: 'last_migration';
      readonly source: string | null;
      readonly restored: string | null;
    };

export type BackupWarning =
  | {
      readonly kind: 'repository_migration';
      readonly database: string | null;
      readonly repository: string | null;
    }
  | { readonly kind: 'unfinished_migrations'; readonly count: number };

/** Confronta il database (nella fotografia) con la copia ripristinata: vuoto = tutto torna. */
export function compareInventories(
  source: BackupInventory,
  restored: BackupInventory,
): readonly BackupProblem[] {
  const problems: BackupProblem[] = [];
  const sourceTables = Object.keys(source.rows).sort();
  const restoredTables = new Set(Object.keys(restored.rows));
  if (sourceTables.length === 0) problems.push({ kind: 'no_tables' });
  const missing = sourceTables.filter((table) => !restoredTables.has(table));
  if (missing.length > 0) problems.push({ kind: 'missing_tables', tables: missing });
  const extra = [...restoredTables].filter((table) => !(table in source.rows)).sort();
  if (extra.length > 0) problems.push({ kind: 'extra_tables', tables: extra });
  const rows = sourceTables.filter(
    (table) => restoredTables.has(table) && restored.rows[table] !== source.rows[table],
  );
  if (rows.length > 0) problems.push({ kind: 'rows', tables: rows });
  if (source.policies !== restored.policies) {
    problems.push({ kind: 'policies', source: source.policies, restored: restored.policies });
  }
  if (source.forcedRlsTables !== restored.forcedRlsTables) {
    problems.push({
      kind: 'forced_rls',
      source: source.forcedRlsTables,
      restored: restored.forcedRlsTables,
    });
  }
  if (source.functions !== restored.functions) {
    problems.push({ kind: 'functions', source: source.functions, restored: restored.functions });
  }
  if (source.lastMigration !== restored.lastMigration) {
    problems.push({
      kind: 'last_migration',
      source: source.lastMigration,
      restored: restored.lastMigration,
    });
  }
  return problems;
}

/**
 * Avvisi che non fermano il backup (la copia è buona): il database non è all'ultima migrazione del
 * repository (un deploy in corso o fallito) o ha migrazioni lasciate a metà.
 */
export function backupWarnings(
  source: BackupInventory,
  repositoryMigration: string | null,
): readonly BackupWarning[] {
  const warnings: BackupWarning[] = [];
  if (repositoryMigration !== null && source.lastMigration !== repositoryMigration) {
    warnings.push({
      kind: 'repository_migration',
      database: source.lastMigration,
      repository: repositoryMigration,
    });
  }
  if (source.unfinishedMigrations > 0) {
    warnings.push({ kind: 'unfinished_migrations', count: source.unfinishedMigrations });
  }
  return warnings;
}

const MAX_LISTED_TABLES = 20;

function tableList(tables: readonly string[]): string {
  const shown = tables.slice(0, MAX_LISTED_TABLES).join(', ');
  return tables.length > MAX_LISTED_TABLES
    ? `${shown} e altre ${tables.length - MAX_LISTED_TABLES}`
    : shown;
}

/** Il problema in italiano, per il log e il riassunto del lavoro: mai le righe contate. */
export function describeProblem(problem: BackupProblem): string {
  switch (problem.kind) {
    case 'no_tables':
      return 'Il database non ha tabelle: l’indirizzo punta al database giusto?';
    case 'missing_tables':
      return `Tabelle che mancano nella copia: ${tableList(problem.tables)}.`;
    case 'extra_tables':
      return `Tabelle in più nella copia (il database di prova non era vuoto?): ${tableList(problem.tables)}.`;
    case 'rows':
      return (
        `Righe diverse fra il database e la copia in: ${tableList(problem.tables)}. ` +
        'Se la copia ne ha meno, chi fa il backup non vede tutte le righe (Row-Level Security): ' +
        'vedi docs/RUNBOOK.md.'
      );
    case 'policies':
      return `Regole di accesso (RLS): ${problem.source} nel database, ${problem.restored} nella copia.`;
    case 'forced_rls':
      return `Tabelle con la RLS forzata: ${problem.source} nel database, ${problem.restored} nella copia.`;
    case 'functions':
      return `Funzioni: ${problem.source} nel database, ${problem.restored} nella copia.`;
    case 'last_migration':
      return `Ultima migrazione: ${problem.source ?? 'nessuna'} nel database, ${problem.restored ?? 'nessuna'} nella copia.`;
  }
}

export function describeWarning(warning: BackupWarning): string {
  switch (warning.kind) {
    case 'repository_migration':
      return (
        `Il database è alla migrazione ${warning.database ?? 'nessuna'}, il repository alla ` +
        `${warning.repository ?? 'nessuna'}: un deploy in corso o non riuscito? La copia è buona lo stesso.`
      );
    case 'unfinished_migrations':
      return `Migrazioni partite e non finite nel database: ${warning.count}. Guarda l’ultimo deploy.`;
  }
}

/** Le cartelle delle migrazioni di Prisma (`20261201000900_nome`): l'ultima per nome, o null. */
export function latestMigrationName(entries: readonly string[]): string | null {
  const migrations = entries.filter((entry) => /^\d{14}_[a-z0-9_]+$/.test(entry)).sort();
  return migrations.at(-1) ?? null;
}

/** La versione principale da `pg_dump --version` («pg_dump (PostgreSQL) 16.15 (Ubuntu …)»). */
export function pgToolMajor(versionOutput: string): number | null {
  const match = /\(PostgreSQL\)\s+(\d+)(?:\.\d+)?/.exec(versionOutput);
  return match ? Number(match[1]) : null;
}

/** La versione principale da `server_version_num` (170004 → 17). */
export function serverMajor(versionNum: string | number): number | null {
  const value = Number(versionNum);
  return Number.isInteger(value) && value >= 100000 ? Math.floor(value / 10000) : null;
}

/** Le versioni principali in gioco in un backup con la prova di ripristino. */
export interface PgVersions {
  /** Il database copiato. */
  readonly source: number;
  readonly dump: number;
  readonly restore: number;
  /** Il database in cui si rimette la copia. */
  readonly target: number;
}

/**
 * Perché con queste versioni la copia non si fa o non si rimette (null se va bene). pg_dump copia
 * un Postgres della sua versione o più vecchio; pg_restore legge le copie della sua versione o più
 * vecchie; il database in cui si rimette dev'essere almeno della versione degli strumenti, perché
 * pg_restore gli manda i comandi della sua versione (dalla 17 `SET transaction_timeout`, che un
 * Postgres 16 rifiuta) e Postgres non garantisce che una copia si carichi in una versione più
 * vecchia. Per questo i lavori di GitHub usano il client della versione del database
 * (`scripts/pg-client.sh`).
 */
export function pgVersionProblem(v: PgVersions): string | null {
  if (v.dump < v.source) {
    return `pg_dump ${v.dump} non può copiare Postgres ${v.source}: serve il client ${v.source} (BACKUP_PG_BIN).`;
  }
  if (v.restore < v.dump) {
    return `pg_restore ${v.restore} non legge una copia di pg_dump ${v.dump}: usa pg_dump e pg_restore della stessa versione (BACKUP_PG_BIN).`;
  }
  if (v.target < v.source) {
    return `Il database di prova è Postgres ${v.target}, più vecchio di quello copiato (${v.source}): serve un Postgres ${v.source} o più nuovo.`;
  }
  const tools = Math.max(v.dump, v.restore);
  if (v.target < tools) {
    return `Con il client ${tools} la copia non si rimette in Postgres ${v.target}: usa il client ${v.target} (BACKUP_PG_BIN).`;
  }
  return null;
}

/** Le opzioni di connessione che fanno vedere tutte le righe nonostante la RLS (ADR-021). */
export const BYPASS_RLS_OPTION = '-c app.bypass_rls=on';

export interface ChildConnection {
  /** L'indirizzo per `--dbname`, senza la password (che va in `PGPASSWORD`). */
  readonly dbname: string;
  readonly password: string | null;
}

/**
 * L'indirizzo per pg_dump e pg_restore: senza la password (la riga di comando si vede nella lista
 * dei processi) e, se serve, con le opzioni di connessione aggiunte a quelle che c'erano già.
 */
export function childConnection(url: string, extraOptions?: string): ChildConnection {
  const parsed = parsePostgresUrl(url);
  const params: [string, string][] = [];
  let options = extraOptions ?? null;
  for (const [key, value] of parsed.searchParams) {
    if (key === 'options') options = extraOptions ? `${value} ${extraOptions}` : value;
    else params.push([key, value]);
  }
  if (options !== null) params.push(['options', options]);
  const user = parsed.username ? `${encodeURIComponent(decodeURIComponent(parsed.username))}@` : '';
  const query = params
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return {
    dbname: `postgresql://${user}${parsed.host}${parsed.pathname}${query ? `?${query}` : ''}`,
    password: parsed.password ? decodeURIComponent(parsed.password) : null,
  };
}

function parsePostgresUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('backup_url_invalid');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('backup_url_invalid');
  }
  return parsed;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Sostituisce `word` solo dove non è un pezzo di una parola più lunga («postgres» in «PostgreSQL»). */
function replaceWord(text: string, word: string, label: string): string {
  return text.replace(new RegExp(`(?<![\\w-])${escapeRegExp(word)}(?![\\w-])`, 'gi'), label);
}

/** Un IPv6 («fe80::1», «2001:db8:0:0:0:0:0:1»), non un orario («07:23:11») né un cast («'a'::text»). */
function looksLikeIpv6(match: string): boolean {
  const colons = (match.match(/:/g) ?? []).length;
  const segments = match.split(':').filter((segment) => segment.length > 0).length;
  return segments >= 2 && (match.includes('::') || colons >= 3);
}

/**
 * Toglie da un testo (gli errori di pg_dump e pg_restore) quello che direbbe dov'è il database:
 * indirizzi completi, host (e il suo primo pezzo, che su Neon è l'endpoint), utenti, password, nome
 * del database e indirizzi IP.
 */
export function sanitizeBackupText(text: string, urls: readonly string[]): string {
  let out = text.replace(/postgres(?:ql)?:\/\/\S+/gi, '[indirizzo]');
  for (const url of urls) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    const password = decodeURIComponent(parsed.password);
    if (password.length > 0) out = out.split(password).join('[password]');
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    const words: [string, string][] = [
      [host, '[host]'],
      [host.split('.')[0] ?? '', '[host]'],
      [decodeURIComponent(parsed.username), '[utente]'],
      [decodeURIComponent(parsed.pathname.replace(/^\//, '')), '[database]'],
    ];
    for (const [word, label] of words) {
      if (word.length >= 3) out = replaceWord(out, word, label);
    }
  }
  return out
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(/(?<![\w:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])/gi, (match) =>
      looksLikeIpv6(match) ? '[ip]' : match,
    );
}

const TOOL_ERROR_LINE = /^(?:pg_dump|pg_restore):\s+(?:error|fatal|warning):/i;
const MAX_TOOL_ERROR_LINES = 5;

/**
 * Le righe d'errore di pg_dump e pg_restore da stampare. Le righe DETAIL, CONTEXT e «Command was»
 * di Postgres possono contenere i valori di una riga del database (una chiave, un'email, la riga di
 * un COPY): non si stampano mai. Delle righe d'errore si tiene la parte prima del valore citato
 * («invalid input syntax for type uuid: "…"»), poi si tolgono indirizzi, email, telefoni e token.
 * Per i dettagli si ripristina la copia in locale (docs/RUNBOOK.md).
 */
export function toolErrorSummary(stderr: string, urls: readonly string[]): string {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => TOOL_ERROR_LINE.test(line))
    .slice(-MAX_TOOL_ERROR_LINES)
    .map((line) => safeErrorLine(line, urls));
  return lines.length > 0 ? lines.join('\n') : '(nessun dettaglio stampabile)';
}

/**
 * Una riga d'errore (di pg_dump, pg_restore o del database) senza il valore citato dopo il
 * messaggio di Postgres, senza indirizzi, email, telefoni e token.
 */
export function safeErrorLine(line: string, urls: readonly string[]): string {
  const error = line.indexOf('ERROR:');
  const value = line.indexOf(': "', error === -1 ? 0 : error + 'ERROR:'.length);
  const cut = value === -1 ? line : `${line.slice(0, value)}: […]`;
  return scrubText(sanitizeBackupText(cut, urls));
}

/** Un nome di tabella fra virgolette doppie, per le query costruite dallo script. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export interface BackupReport {
  /** La versione principale del database copiato: per rimettere la copia serve quel pg_restore. */
  readonly postgresMajor: number;
  readonly tables: number;
  readonly policies: number;
  readonly forcedRlsTables: number;
  readonly functions: number;
  readonly lastMigration: string | null;
  readonly problems: readonly BackupProblem[];
  readonly warnings: readonly BackupWarning[];
  readonly seconds: number;
}

/** Il riassunto in Markdown per la pagina del lavoro su GitHub: solo conteggi dello schema. */
export function backupSummaryMarkdown(report: BackupReport): string {
  const ok = report.problems.length === 0;
  const lines = [
    `### ${ok ? '✅ Backup fatto e ripristino verificato' : '❌ Il ripristino della copia non torna'}`,
    '',
    `- Tabelle confrontate: ${report.tables}, ${ok ? 'righe uguali in tutte' : 'vedi sotto'}`,
    `- Regole di accesso (RLS): ${report.policies}; tabelle con la RLS forzata: ${report.forcedRlsTables}`,
    `- Funzioni: ${report.functions}`,
    `- Ultima migrazione: ${report.lastMigration ?? 'nessuna'}`,
    `- Postgres ${report.postgresMajor}: la copia si rimette con pg_restore ${report.postgresMajor}`,
    `- Tempo: ${report.seconds} s`,
  ];
  if (!ok) {
    lines.push('', '**Problemi**', '', ...report.problems.map((p) => `- ${describeProblem(p)}`));
  }
  if (report.warnings.length > 0) {
    lines.push('', '**Avvisi**', '', ...report.warnings.map((w) => `- ${describeWarning(w)}`));
  }
  return `${lines.join('\n')}\n`;
}
