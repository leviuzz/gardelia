/**
 * Mettere in pausa e riprendere le immagini con l'IA e l'Asistente de plantas (ADR-099), dalla CLI
 * (riserva su GitHub) o dal pannello. La riga degli interruttori si crea al primo cambio; chi ha
 * cambiato cosa sta nel registro (`platform.switch_changed`, senza fioreria).
 *
 *  - Immagini in pausa: nessuna richiesta nuova (`ai_paused`); i lavori in coda, anche i ritagli
 *    delle foto, aspettano e partono alla ripresa (`app_claim_ai_job` non ne prende); nessun credito.
 *  - Assistente in pausa: nessuna consulta nuova (`assistant_paused`); i crediti non cambiano.
 */
import { getDb, withSystemContext, type TransactionClient } from '@floral/db';
import { AUDIT_ACTIONS, type PlatformSwitch } from '@floral/domain';
import { logger } from '../logger';
import { PLATFORM_SWITCH_FIELDS, readPlatformSwitchesTx } from '../platform-switches';
import { cliActor, operatorByEmailTx, recordPlatformAuditTx, type PlatformActor } from './operator';

export interface PlatformSwitchChange {
  readonly switchName: PlatformSwitch;
  readonly paused: boolean;
}

export interface PlatformSwitchResult extends PlatformSwitchChange {
  /** false = era già così: nessun cambio, nessun registro. */
  readonly changed: boolean;
}

/** Cambia un interruttore nella transazione di sistema di chi chiama. */
export async function setPlatformSwitchTx(
  tx: TransactionClient,
  actor: PlatformActor,
  change: PlatformSwitchChange,
): Promise<PlatformSwitchResult> {
  // Un cambio alla volta: due pause contemporanee non scrivono due righe del registro.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:platform-switches'))`;
  const field = PLATFORM_SWITCH_FIELDS[change.switchName];
  const current = await readPlatformSwitchesTx(tx);
  if (current[field] === change.paused) return { ...change, changed: false };
  const data =
    field === 'aiImagesPaused'
      ? { aiImagesPaused: change.paused }
      : { plantAssistantPaused: change.paused };
  await tx.platformSettings.upsert({
    where: { id: 1 },
    create: { id: 1, ...data },
    update: data,
  });
  await recordPlatformAuditTx(tx, actor, {
    tenantId: null,
    action: AUDIT_ACTIONS.platformSwitchChanged,
    entityType: 'PlatformSettings',
    entityId: null,
    metadata: { switch: change.switchName, paused: change.paused },
  });
  return { ...change, changed: true };
}

/** CLI: `platform:switch --switch ai-images|assistant --paused true|false`. */
export async function changePlatformSwitch(input: {
  readonly operatorEmail: string;
  readonly switchName: PlatformSwitch;
  readonly paused: boolean;
}): Promise<PlatformSwitchResult> {
  const change = { switchName: input.switchName, paused: input.paused };
  const result = await withSystemContext(
    getDb(),
    {
      reason: `platform: interruttore ${change.switchName} (${change.paused ? 'pausa' : 'ripresa'})`,
    },
    async (tx) => {
      const actor = cliActor(await operatorByEmailTx(tx, input.operatorEmail));
      return setPlatformSwitchTx(tx, actor, change);
    },
  );
  logSwitchChanged(result);
  return result;
}

/** Il log di un interruttore cambiato (CLI e pannello). */
export function logSwitchChanged(result: PlatformSwitchResult): void {
  logger.warn(
    { switch: result.switchName, paused: result.paused, changed: result.changed },
    'interruttore della piattaforma',
  );
}
