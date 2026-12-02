/**
 * CLI di piattaforma (M8-2, ADR-094): le opinioni segnalate dalle fiorerie e non ancora decise, dalla
 * più vecchia. Stampa solo id, fioreria, giorno, motivo, stelle e stato: mai il testo né i nomi (i
 * log del workflow sono pubblici). Il testo si legge nella vetrina, in /f/<fioreria>/opiniones.
 *
 *   pnpm platform:reported-reviews --operator <email SUPER_ADMIN>
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { config as loadEnv } from 'dotenv';
import { disconnectDb, waitForDatabase } from '@floral/db';
import { AppError, ValidationError } from '../src/errors';
import { listReportedReviews } from '../src/platform';

const USAGE = `Uso:
  pnpm platform:reported-reviews --operator <email>`;

async function main(): Promise<void> {
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
  const { values } = parseArgs({
    options: {
      operator: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    console.info(USAGE);
    return;
  }
  if (!values.operator) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL non configurata.');
  // Il database di Neon può essere spento: lo sveglia prima di cominciare (fino a 30 s).
  await waitForDatabase();
  const rows = await listReportedReviews({ operatorEmail: values.operator });
  if (rows.length === 0) {
    console.info('Nessuna opinione segnalata da decidere.');
    return;
  }
  console.info(`Opinioni segnalate da decidere: ${rows.length}.`);
  for (const row of rows) {
    console.info(
      [
        row.reviewId,
        `/f/${row.tenantSlug}/opiniones`,
        row.reportedAt.toISOString().slice(0, 10),
        row.reason,
        `${row.rating} stelle`,
        row.status,
      ].join(' · '),
    );
  }
  console.info('Per decidere: hide-review (nascondi) o keep-review (tieni), con l’id.');
}

main()
  .catch((error: unknown) => {
    if (error instanceof AppError) {
      console.error(`Operazione rifiutata: ${error.message}`);
      if (error instanceof ValidationError) console.error(error.fieldErrors);
    } else {
      console.error(error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
