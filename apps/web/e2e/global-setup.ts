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
}
