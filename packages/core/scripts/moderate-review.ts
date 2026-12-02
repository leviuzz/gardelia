/**
 * CLI di piattaforma (M8-2, ADR-094): Gardelia decide su un'opinione segnalata. «HIDE» la nasconde
 * (non si vede nella vetrina né conta nella media; chi l'ha scritta lo legge nel suo ordine), «KEEP»
 * la tiene visibile. La nota resta sull'opinione per Gardelia, mai nel registro né nei log.
 *
 *   pnpm platform:moderate-review --operator <email SUPER_ADMIN> --review <id> --decision HIDE|KEEP [--note <testo>]
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { config as loadEnv } from 'dotenv';
import { disconnectDb, waitForDatabase } from '@floral/db';
import { AppError, ValidationError } from '../src/errors';
import { moderateReview } from '../src/platform';

const USAGE = `Uso:
  pnpm platform:moderate-review --operator <email> --review <id> --decision HIDE|KEEP [--note <testo>]`;

async function main(): Promise<void> {
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
  const { values } = parseArgs({
    options: {
      operator: { type: 'string' },
      review: { type: 'string' },
      decision: { type: 'string' },
      note: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    console.info(USAGE);
    return;
  }
  if (!values.operator || !values.review || !values.decision) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL non configurata.');
  // Il database di Neon può essere spento: lo sveglia prima di cominciare (fino a 30 s).
  await waitForDatabase();
  const result = await moderateReview({
    operatorEmail: values.operator,
    reviewId: values.review,
    decision: values.decision.trim().toUpperCase(),
    note: values.note ?? '',
  });
  console.info(
    result.status === 'HIDDEN'
      ? `Opinione nascosta: non si vede più in /f/${result.tenantSlug}.`
      : `Opinione tenuta: resta visibile in /f/${result.tenantSlug}/opiniones.`,
  );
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
