import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAIL_PORT } from '../playwright.config';
import { startMailSink } from './support/mail-sink';
import { MAIL_DIR } from './support/mailbox';
import { runSystemSql } from './support/sql';

/**
 * - avvia il pozzo SMTP (le email dell'app finiscono in e2e/.mail/*.json);
 * - garantisce i dati demo con il seed (idempotente, non distruttivo);
 * - rimette in funzione gli interruttori della piattaforma (ADR-099): una pausa rimasta da
 *   un'esecuzione interrotta fermerebbe le immagini con l'IA e l'assistente di tutte le prove.
 */
export default async function globalSetup(): Promise<void> {
  rmSync(MAIL_DIR, { recursive: true, force: true });
  const server = await startMailSink(MAIL_PORT, MAIL_DIR);
  (globalThis as { __mailSink?: typeof server }).__mailSink = server;

  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
  execFileSync('pnpm', ['--filter', '@floral/db', 'run', 'seed'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  runSystemSql('DELETE FROM "PlatformSettings"');
  // Ogni esecuzione dà crediti dell'Asistente de plantas ai contratti di prova: in locale il saldo
  // della fioreria demo scende di giro in giro e, finito, le prove dei pacchetti fallirebbero (in CI
  // il database è nuovo e il seed basta). Sotto i 100 crediti se ne aggiungono 200, come farebbe
  // l'operazione di piattaforma.
  runSystemSql(`
    INSERT INTO "AiCreditGrant" ("id", "tenantId", "feature", "units", "note", "grantedById")
    SELECT gen_random_uuid(), t.id, 'PLANT_ASSISTANT', 200, 'e2e: ricarica locale', m."userId"
    FROM "Tenant" t
    JOIN "Membership" m ON m."tenantId" = t.id AND m.role = 'OWNER'
    WHERE t.slug = 'las-camelias'
      AND (SELECT COALESCE(SUM(g.units), 0) FROM "AiCreditGrant" g
           WHERE g."tenantId" = t.id AND g.feature = 'PLANT_ASSISTANT')
        - (SELECT COALESCE(SUM(a.credits), 0) FROM "AssistantCreditAllocation" a
           WHERE a."tenantId" = t.id) < 100
    LIMIT 1;
  `);
}
