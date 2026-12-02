/**
 * CLI di piattaforma (riserva del pannello, ADR-099): sospende o riattiva una persona. Sospesa, non
 * entra più (l'errore generico dell'accesso) e le sue sessioni si chiudono; nessuna email. Mai sé
 * stessi né un altro amministratore. Il motivo resta nel registro: mai dati personali.
 *
 *   pnpm platform:person-status --operator <email SUPER_ADMIN> --email <email della persona> \
 *     --action suspend|reactivate [--note "motivo"]
 *
 * Per sospendere il motivo è obbligatorio.
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { config as loadEnv } from 'dotenv';
import { disconnectDb, waitForDatabase } from '@floral/db';
import { AppError, ValidationError } from '../src/errors';
import { changeUserStatus, type PlatformStatusAction } from '../src/platform';

const USAGE = `Uso:
  pnpm platform:person-status --operator <email> --email <email della persona>
                              --action suspend|reactivate [--note "motivo"]   (obbligatorio per suspend)`;

const ACTIONS: readonly PlatformStatusAction[] = ['suspend', 'reactivate'];

async function main(): Promise<void> {
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
  const { values } = parseArgs({
    options: {
      operator: { type: 'string' },
      email: { type: 'string' },
      action: { type: 'string' },
      note: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    console.info(USAGE);
    return;
  }
  const action = ACTIONS.find((item) => item === values.action?.trim().toLowerCase());
  if (!values.operator || !values.email || !action) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL non configurata.');
  // Il database di Neon può essere spento: lo sveglia prima di cominciare (fino a 30 s).
  await waitForDatabase();
  const result = await changeUserStatus({
    operatorEmail: values.operator,
    email: values.email,
    action,
    note: values.note ?? null,
  });
  console.info(
    result.status === 'SUSPENDED'
      ? `Persona sospesa: non entra più. Sessioni chiuse: ${result.sessionsClosed}.`
      : 'Persona riattivata: può entrare di nuovo.',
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
