import { describe, expect, it } from 'vitest';
import {
  BYPASS_RLS_OPTION,
  backupSummaryMarkdown,
  backupWarnings,
  childConnection,
  compareInventories,
  describeProblem,
  latestMigrationName,
  pgToolMajor,
  pgVersionProblem,
  quoteIdent,
  safeErrorLine,
  sanitizeBackupText,
  serverMajor,
  toolErrorSummary,
  type BackupInventory,
} from '../scripts/backup-lib';

/**
 * Backup con la prova di ripristino (ADR-100): le regole pure. Lo script vero lo prova la CI a ogni
 * push (passo «Backup con la prova di ripristino» del lavoro E2E), sul database delle prove.
 */

const SOURCE: BackupInventory = {
  rows: { Customer: 3637, Order: 1137, Tenant: 771, _prisma_migrations: 140 },
  policies: 186,
  forcedRlsTables: 108,
  functions: 79,
  lastMigration: '20261201000900_platform_health',
  unfinishedMigrations: 0,
};

const NEON_URL =
  'postgresql://gardelia_backup:S3gr3t0%2Fx@ep-quiet-bird-a1b2c3d4.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require';

describe('il confronto fra il database e la copia ripristinata', () => {
  it('tutto uguale: nessun problema', () => {
    expect(compareInventories(SOURCE, { ...SOURCE, rows: { ...SOURCE.rows } })).toEqual([]);
  });

  it('tabelle mancanti, in più e righe diverse, con i soli nomi', () => {
    const restored: BackupInventory = {
      ...SOURCE,
      rows: { Customer: 3600, Order: 1137, Extra: 0, _prisma_migrations: 140 },
    };
    const problems = compareInventories(SOURCE, restored);
    expect(problems).toEqual([
      { kind: 'missing_tables', tables: ['Tenant'] },
      { kind: 'extra_tables', tables: ['Extra'] },
      { kind: 'rows', tables: ['Customer'] },
    ]);
    // Le righe contate non si stampano mai: direbbero quanti clienti ha la piattaforma.
    const text = problems.map(describeProblem).join('\n');
    expect(text).toContain('Customer');
    expect(text).not.toMatch(/3637|3600|1137/);
  });

  it('regole di accesso, RLS forzata, funzioni e ultima migrazione', () => {
    const restored: BackupInventory = {
      ...SOURCE,
      policies: 180,
      forcedRlsTables: 100,
      functions: 70,
      lastMigration: '20261130000000_older',
    };
    expect(compareInventories(SOURCE, restored).map((problem) => problem.kind)).toEqual([
      'policies',
      'forced_rls',
      'functions',
      'last_migration',
    ]);
  });

  it('un database senza tabelle è un problema, anche se la copia è uguale', () => {
    const empty: BackupInventory = { ...SOURCE, rows: {} };
    expect(compareInventories(empty, empty)).toEqual([{ kind: 'no_tables' }]);
  });

  it('il riassunto dice quante tabelle e regole, mai quante righe', () => {
    const summary = backupSummaryMarkdown({
      postgresMajor: 16,
      tables: 4,
      policies: 186,
      forcedRlsTables: 108,
      functions: 79,
      lastMigration: SOURCE.lastMigration,
      problems: [],
      warnings: [],
      seconds: 6,
    });
    expect(summary).toContain('✅');
    expect(summary).toContain('Tabelle confrontate: 4');
    expect(summary).toContain('Postgres 16: la copia si rimette con pg_restore 16');
    expect(summary).not.toMatch(/3637|1137|771/);
  });
});

describe('gli avvisi che non fermano il backup', () => {
  it('il database non è all’ultima migrazione del repository, o ne ha una a metà', () => {
    expect(backupWarnings(SOURCE, SOURCE.lastMigration)).toEqual([]);
    expect(backupWarnings(SOURCE, null)).toEqual([]);
    expect(backupWarnings({ ...SOURCE, unfinishedMigrations: 1 }, '20261202000000_newer')).toEqual([
      {
        kind: 'repository_migration',
        database: SOURCE.lastMigration,
        repository: '20261202000000_newer',
      },
      { kind: 'unfinished_migrations', count: 1 },
    ]);
  });

  it('l’ultima migrazione del repository è la cartella con il nome più alto', () => {
    expect(
      latestMigrationName([
        'migration_lock.toml',
        '20261121043506_init',
        '20261201000900_platform_health',
        '20261130100000_care_pauses',
        'README.md',
      ]),
    ).toBe('20261201000900_platform_health');
    expect(latestMigrationName(['migration_lock.toml'])).toBeNull();
  });
});

describe('le versioni di Postgres', () => {
  it('dal client e dal server', () => {
    expect(pgToolMajor('pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)')).toBe(16);
    expect(pgToolMajor('pg_restore (PostgreSQL) 17.2')).toBe(17);
    expect(pgToolMajor('qualcos’altro')).toBeNull();
    expect(serverMajor('170004')).toBe(17);
    expect(serverMajor(160015)).toBe(16);
    expect(serverMajor('16.15')).toBeNull();
  });

  it('la copia si fa con un client almeno della versione del database e si rimette in un Postgres almeno della versione del client', () => {
    expect(pgVersionProblem({ source: 16, dump: 16, restore: 16, target: 16 })).toBeNull();
    // Un client più nuovo copia un Postgres più vecchio, e la copia va in un Postgres nuovo.
    expect(pgVersionProblem({ source: 16, dump: 17, restore: 17, target: 17 })).toBeNull();
    // Il caso della CI del 01/12: client 17 della macchina di GitHub, database 16.
    expect(pgVersionProblem({ source: 16, dump: 17, restore: 17, target: 16 })).toBe(
      'Con il client 17 la copia non si rimette in Postgres 16: usa il client 16 (BACKUP_PG_BIN).',
    );
    expect(pgVersionProblem({ source: 17, dump: 16, restore: 16, target: 17 })).toMatch(
      /^pg_dump 16 non può copiare Postgres 17/,
    );
    expect(pgVersionProblem({ source: 16, dump: 17, restore: 16, target: 17 })).toMatch(
      /^pg_restore 16 non legge una copia di pg_dump 17/,
    );
    expect(pgVersionProblem({ source: 17, dump: 17, restore: 17, target: 16 })).toMatch(
      /^Il database di prova è Postgres 16, più vecchio di quello copiato \(17\)/,
    );
  });
});

describe('l’indirizzo per pg_dump e pg_restore', () => {
  it('senza la password, con le opzioni che fanno vedere tutte le righe', () => {
    const child = childConnection(NEON_URL, BYPASS_RLS_OPTION);
    expect(child.password).toBe('S3gr3t0/x');
    expect(child.dbname).not.toContain('S3gr3t0');
    expect(child.dbname).toBe(
      'postgresql://gardelia_backup@ep-quiet-bird-a1b2c3d4.us-east-2.aws.neon.tech/neondb' +
        '?sslmode=require&channel_binding=require&options=-c%20app.bypass_rls%3Don',
    );
  });

  it('le opzioni che c’erano restano, con la nuova in fondo', () => {
    const child = childConnection(
      'postgres://u:p@localhost:5433/db?options=-c%20search_path%3Dpublic',
      BYPASS_RLS_OPTION,
    );
    expect(child.dbname).toBe(
      'postgresql://u@localhost:5433/db?options=-c%20search_path%3Dpublic%20-c%20app.bypass_rls%3Don',
    );
  });

  it('senza password e senza opzioni l’indirizzo resta com’è', () => {
    expect(childConnection('postgresql://floral_owner@localhost/floral_dev')).toEqual({
      dbname: 'postgresql://floral_owner@localhost/floral_dev',
      password: null,
    });
  });

  it('rifiuta quello che non è un indirizzo di Postgres', () => {
    expect(() => childConnection('https://example.com/db')).toThrow('backup_url_invalid');
    expect(() => childConnection('non un indirizzo')).toThrow('backup_url_invalid');
  });
});

describe('i log pubblici non dicono dov’è il database', () => {
  it('toglie indirizzi, host, endpoint, utente, password, database e IP', () => {
    const text = [
      `connection to server at "ep-quiet-bird-a1b2c3d4.us-east-2.aws.neon.tech" (3.18.2.200), port 5432 failed`,
      'endpoint ep-quiet-bird-a1b2c3d4 is disabled',
      'password authentication failed for user "gardelia_backup" (S3gr3t0/x)',
      'database "neondb" does not exist',
      `retry ${NEON_URL}`,
      'IPv6 2600:1f16:12a::5 unreachable',
    ].join('\n');
    const clean = sanitizeBackupText(text, [NEON_URL]);
    for (const secret of [
      'neon.tech',
      'ep-quiet-bird',
      'gardelia_backup',
      'S3gr3t0',
      'neondb',
      '3.18.2.200',
      '2600:1f16',
    ]) {
      expect(clean).not.toContain(secret);
    }
    expect(clean).toContain('[host]');
    expect(clean).toContain('[ip]');
  });

  it('non rovina «PostgreSQL», gli orari e i cast', () => {
    const url = 'postgresql://postgres:restore@localhost:5433/postgres';
    expect(sanitizeBackupText('PostgreSQL 17 alle 07:23:11, valore 1::integer', [url])).toBe(
      'PostgreSQL 17 alle 07:23:11, valore 1::integer',
    );
  });

  it('degli errori di pg_restore restano le righe d’errore, mai DETAIL, CONTEXT o i comandi', () => {
    const stderr = [
      'pg_restore: error: could not execute query: ERROR:  insert or update on table "CareCharge" violates foreign key constraint "CareCharge_tenantId_customerId_fkey"',
      'DETAIL:  Key (tenantId, customerId)=(01a1fc6e-597b-7a60-b1f8-6fecc993d7f0, 01a20c3a-c382-71a1-a287-858f7cbb0608) is not present in table "Customer".',
      'Command was: ALTER TABLE ONLY public."CareCharge"',
      '    ADD CONSTRAINT "CareCharge_tenantId_customerId_fkey" FOREIGN KEY ("tenantId", "customerId");',
      'pg_restore: error: COPY failed for table "Customer": ERROR:  invalid input syntax for type uuid: "lucia@example.com"',
      'CONTEXT:  COPY Customer, line 1, column email: "lucia@example.com, +52 55 1234 5678"',
    ].join('\n');
    const summary = toolErrorSummary(stderr, [NEON_URL]);
    expect(summary.split('\n')).toEqual([
      'pg_restore: error: could not execute query: ERROR:  insert or update on table "CareCharge" violates foreign key constraint "CareCharge_tenantId_customerId_fkey"',
      'pg_restore: error: COPY failed for table "Customer": ERROR:  invalid input syntax for type uuid: […]',
    ]);
    expect(toolErrorSummary('qualcosa senza righe d’errore', [NEON_URL])).toBe(
      '(nessun dettaglio stampabile)',
    );
  });

  it('un errore del database senza il valore citato e senza email o telefoni', () => {
    expect(safeErrorLine('permission denied for table Customer', [NEON_URL])).toBe(
      'permission denied for table Customer',
    );
    expect(safeErrorLine('invalid input syntax for type uuid: "lucia"', [NEON_URL])).toBe(
      'invalid input syntax for type uuid: […]',
    );
    expect(safeErrorLine('scrivi a lucia@example.com o al +52 55 1234 5678', [])).not.toMatch(
      /lucia|1234 5678/,
    );
  });

  it('i nomi delle tabelle fra virgolette doppie', () => {
    expect(quoteIdent('Customer')).toBe('"Customer"');
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });
});
