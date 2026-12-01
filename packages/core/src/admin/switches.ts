/**
 * Il pannello della piattaforma (ADR-099): gli interruttori «Immagini con l'IA» e «Asistente de
 * plantas» («In funzione» o «In pausa»). Il cambio passa dal nucleo condiviso con la CLI.
 */
import { getDb, withSystemContext } from '@floral/db';
import { platformSwitchSchema, toFieldErrors } from '@floral/domain';
import { ValidationError } from '../errors';
import { readPlatformSwitchesTx, type PlatformSwitchesDto } from '../platform-switches';
import {
  logSwitchChanged,
  setPlatformSwitchTx,
  type PlatformSwitchResult,
} from '../platform/switches';
import { assertPlatformContext, type PlatformContext } from './context';
import { panelOperatorTx } from './internals';

export async function getPlatformSwitchesForPanel(
  pctx: PlatformContext,
): Promise<PlatformSwitchesDto> {
  assertPlatformContext(pctx);
  return withSystemContext(
    getDb(),
    { reason: 'platform: interruttori (pannello)' },
    readPlatformSwitchesTx,
  );
}

/** «Metti in pausa» o «Riprendi» (`switchName`, `paused`). */
export async function setPlatformSwitch(
  pctx: PlatformContext,
  raw: unknown,
): Promise<PlatformSwitchResult> {
  assertPlatformContext(pctx);
  const parsed = platformSwitchSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const result = await withSystemContext(
    getDb(),
    { reason: `platform: interruttore ${parsed.data.switchName} dal pannello` },
    async (tx) => setPlatformSwitchTx(tx, await panelOperatorTx(tx, pctx), parsed.data),
  );
  logSwitchChanged(result);
  return result;
}
