import 'server-only';
import { getFormatter } from 'next-intl/server';
import {
  checkPlatformStepUp,
  type PlatformContext,
  type PlatformStepUpResult,
} from '@floral/core/admin';
import type { ActionState } from './action-state';
import { getPlatformContext } from './platform';
import { verifyPlatformCode } from './platform-step-up';
import { PLATFORM_TIME_ZONE } from './platform-ui';
import {
  nextOutcomeDeps,
  settleAction,
  type ActionOutcome,
  type OutcomeDeps,
  type Translate,
} from './tenant-action';

export { section } from './tenant-action';

/**
 * Ossatura delle server action del pannello della piattaforma (ADR-099), sul modello di
 * `runTenantAction`. Ogni MODIFICA passa da `runPlatformAction`, in quest'ordine:
 *  1. il contesto del pannello (`getPlatformContext`), FUORI dal try: il 404 di chi non è
 *     l'amministratore e il rimando all'accesso passano così come sono;
 *  2-4. `checkPlatformStepUp` del core, un tentativo alla volta per amministratore (con richieste in
 *     parallelo nessuno prova più di 5 codici prima del blocco):
 *     - il blocco dei 15 minuti (5 codici sbagliati in 15 minuti): durante il blocco il codice non
 *       si controlla nemmeno, e l'errore dice fino a che ora (fuso del Messico);
 *     - il formato del codice (6 cifre): un errore di battitura è un errore del campo e NON conta;
 *     - il codice dell'app, controllato da Better Auth: sbagliato = un evento di sicurezza che
 *       conta per il blocco, ed errore del campo; niente cambia;
 *  5. solo adesso il lavoro, con gli esiti di `settleAction` (pagine da ricaricare, messaggio).
 * Le sole letture con un modulo («Cerca per email») passano da `runPlatformQuery`: contesto, poi il
 * lavoro, senza codice. Gli argomenti legati con `.bind()` (gli ID) arrivano dal browser: li
 * ricontrollano i servizi.
 */

export interface PlatformActionScope {
  readonly pctx: PlatformContext;
}

export type PlatformActionWork = (scope: PlatformActionScope) => Promise<ActionOutcome>;

/** Dipendenze del runner: quelle vere in produzione, finte nei test. */
export interface PlatformActionDeps extends OutcomeDeps {
  readonly resolveContext: () => Promise<PlatformContext>;
  /** Blocco, formato e codice dell'app (Better Auth, con la sessione), uno alla volta. */
  readonly checkCode: (pctx: PlatformContext, rawCode: unknown) => Promise<PlatformStepUpResult>;
  /** L'ora di fine del blocco, nel fuso del Messico. */
  readonly formatTime: (at: Date) => Promise<string>;
}

/** Un errore del campo del codice: si mostra accanto al campo, nel dialogo che resta aperto. */
async function codeError(
  deps: OutcomeDeps,
  message: (t: Translate) => string,
): Promise<ActionState> {
  const text = message(await deps.translator());
  return { status: 'error', message: text, fieldErrors: { code: text } };
}

/** Il runner delle modifiche con le dipendenze esplicite (testabile senza Next.js né database). */
export async function executePlatformAction(
  deps: PlatformActionDeps,
  formData: FormData,
  work: PlatformActionWork,
): Promise<ActionState> {
  // 1. Fuori dal try: 404 e rimandi di Next devono propagarsi così come sono.
  const pctx = await deps.resolveContext();
  // 2-4. Blocco, formato e codice, uno alla volta per amministratore. Un errore del controllo
  // (database, Better Auth) diventa lo stato del modulo, come gli errori del lavoro: il dialogo
  // resta aperto con il messaggio, mai la pagina d'errore.
  let check: PlatformStepUpResult;
  try {
    check = await deps.checkCode(pctx, formData.get('code'));
  } catch (error) {
    return deps.toErrorState(error);
  }
  switch (check.kind) {
    case 'locked': {
      // Il codice non si è controllato (non nascono errori nuovi, la fine non si sposta).
      const time = await deps.formatTime(check.until);
      return codeError(deps, (t) => t('platform.stepUp.locked', { time }));
    }
    case 'malformed':
      // Un errore di battitura: non è un tentativo.
      return codeError(deps, (t) => t('platform.stepUp.format'));
    case 'wrong':
      // Già contato per il blocco.
      return codeError(deps, (t) => t('platform.stepUp.wrong'));
    case 'ok':
      // 5. Il lavoro.
      return settleAction(deps, () => work({ pctx }));
  }
}

/** Il runner delle letture con un modulo: contesto, poi il lavoro, senza codice. */
export async function executePlatformQuery(
  deps: Pick<PlatformActionDeps, 'resolveContext'> & OutcomeDeps,
  work: PlatformActionWork,
): Promise<ActionState> {
  const pctx = await deps.resolveContext();
  return settleAction(deps, () => work({ pctx }));
}

const nextDeps: PlatformActionDeps = {
  ...nextOutcomeDeps,
  resolveContext: getPlatformContext,
  checkCode: (pctx, rawCode) => checkPlatformStepUp(pctx, rawCode, verifyPlatformCode),
  formatTime: async (at) =>
    (await getFormatter()).dateTime(at, { timeStyle: 'short', timeZone: PLATFORM_TIME_ZONE }),
};

/**
 * Una modifica del pannello. Uso:
 *
 *   export async function suspendShopAction(tenantId: string, _prev: ActionState,
 *                                           formData: FormData): Promise<ActionState> {
 *     return runPlatformAction(formData, async ({ pctx }) => {
 *       await suspendPlatformShop(pctx, tenantId, formDataToObject(formData), mailDeps);
 *       return { revalidate: section(platformRoutes.home), success: 'platform.shop.suspended' };
 *     });
 *   }
 */
export function runPlatformAction(
  formData: FormData,
  work: PlatformActionWork,
): Promise<ActionState> {
  return executePlatformAction(nextDeps, formData, work);
}

/** Una lettura del pannello con un modulo (es. «Cerca per email»): senza codice. */
export function runPlatformQuery(work: PlatformActionWork): Promise<ActionState> {
  return executePlatformQuery(nextDeps, work);
}
