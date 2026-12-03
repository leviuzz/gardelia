'use server';

/**
 * Pannello della piattaforma (ADR-099), panoramica: l'interruttore «Immagini con l'IA» (quello
 * dell'assistente delle piante è uscito con ADR-104). Il contesto e il codice dell'app li controlla `runPlatformAction` prima
 * del lavoro; quale interruttore e se metterlo in pausa arrivano dal modulo e li valida il servizio.
 * «Manda un errore di prova» (ADR-100) non cambia niente: passa da `runPlatformQuery`, senza codice.
 */
import { sendPlatformTestError, setPlatformSwitch } from '@floral/core/admin';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runPlatformAction, runPlatformQuery, section } from '@/lib/platform-action';
import { platformRoutes } from '@/lib/routes';

export async function setPlatformSwitchAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    const result = await setPlatformSwitch(pctx, formDataToObject(formData));
    return {
      revalidate: section(platformRoutes.home),
      success: (t) => {
        const name = t(`platform.switches.names.${result.switchName}`);
        if (!result.changed) return t('platform.switches.unchanged', { name });
        const done = result.paused ? 'pausedToast' : 'resumedToast';
        return t(`platform.switches.${done}`, { name });
      },
    };
  });
}

export async function sendTestErrorAction(
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runPlatformQuery(async ({ pctx }) => {
    const { reported } = sendPlatformTestError(pctx);
    return {
      success: reported ? 'platform.monitoring.testSent' : 'platform.monitoring.testNoSentry',
    };
  });
}
