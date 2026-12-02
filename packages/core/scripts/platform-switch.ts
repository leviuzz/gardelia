/**
 * CLI di piattaforma (riserva del pannello, ADR-099): mette in pausa o riprende le immagini con l'IA
 * o l'Asistente de plantas, per tutte le fiorerie.
 *
 *  - ai-images: nessuna richiesta nuova; i lavori in coda (anche i ritagli delle foto) aspettano e
 *    partono alla ripresa; nessun credito consumato.
 *  - assistant: nessuna consulta nuova; i crediti non cambiano.
 *
 *   pnpm platform:switch --operator <email SUPER_ADMIN> --switch ai-images|assistant \
 *     --paused true|false
 */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { config as loadEnv } from 'dotenv';
import { disconnectDb, waitForDatabase } from '@floral/db';
import type { PlatformSwitch } from '@floral/domain';
import { AppError, ValidationError } from '../src/errors';
import { changePlatformSwitch } from '../src/platform';

const USAGE = `Uso:
  pnpm platform:switch --operator <email> --switch ai-images|assistant --paused true|false`;

const SWITCHES: Record<string, PlatformSwitch> = {
  'ai-images': 'AI_IMAGES',
  assistant: 'PLANT_ASSISTANT',
};

const LABELS: Record<PlatformSwitch, string> = {
  AI_IMAGES: 'Immagini con l’IA',
  PLANT_ASSISTANT: 'Asistente de plantas',
};

function parsePaused(value: string | undefined): boolean | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
}

async function main(): Promise<void> {
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
  const { values } = parseArgs({
    options: {
      operator: { type: 'string' },
      switch: { type: 'string' },
      paused: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    console.info(USAGE);
    return;
  }
  const switchName = SWITCHES[values.switch?.trim().toLowerCase() ?? ''];
  const paused = parsePaused(values.paused);
  if (!values.operator || !switchName || paused === null) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL non configurata.');
  // Il database di Neon può essere spento: lo sveglia prima di cominciare (fino a 30 s).
  await waitForDatabase();
  const result = await changePlatformSwitch({ operatorEmail: values.operator, switchName, paused });
  const state = result.paused ? 'in pausa' : 'in funzione';
  console.info(
    result.changed
      ? `${LABELS[result.switchName]}: ora ${state}.`
      : `${LABELS[result.switchName]}: era già ${state}, nessun cambio.`,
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
