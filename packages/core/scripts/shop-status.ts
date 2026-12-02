/**
 * CLI di piattaforma (riserva del pannello, ADR-099): sospende o riattiva una fioreria. Sospesa, la
 * squadra non entra e vetrina, ricerca, link pubblici e pagine di chi compra non la mostrano;
 * riattivata, torna tutto com'era. Il motivo resta nel registro: mai dati personali. Da qui nessuna
 * email ai titolari (i log del workflow sono pubblici): le manda il pannello.
 *
 *   pnpm platform:shop-status --operator <email SUPER_ADMIN> --tenant <slug> \
 *     --action suspend|reactivate [--note "motivo"]
 *
 * Per sospendere il motivo è obbligatorio.
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { config as loadEnv } from 'dotenv';
import { disconnectDb, waitForDatabase } from '@floral/db';
import { AppError, ValidationError } from '../src/errors';
import { changeTenantStatus, type PlatformStatusAction } from '../src/platform';

const USAGE = `Uso:
  pnpm platform:shop-status --operator <email> --tenant <slug> --action suspend|reactivate
                            [--note "motivo"]   (obbligatorio per suspend)`;

const ACTIONS: readonly PlatformStatusAction[] = ['suspend', 'reactivate'];

async function main(): Promise<void> {
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
  const { values } = parseArgs({
    options: {
      operator: { type: 'string' },
      tenant: { type: 'string' },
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
  if (!values.operator || !values.tenant || !action) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL non configurata.');
  // Il database di Neon può essere spento: lo sveglia prima di cominciare (fino a 30 s).
  await waitForDatabase();
  const result = await changeTenantStatus({
    operatorEmail: values.operator,
    tenantSlug: values.tenant,
    action,
    note: values.note ?? null,
  });
  console.info(
    result.status === 'SUSPENDED'
      ? `Fioreria "${result.tenantSlug}" sospesa: la squadra non entra e i clienti non la vedono.`
      : `Fioreria "${result.tenantSlug}" riattivata: torna tutto com'era.`,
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
