'use server';

/**
 * Pannello della piattaforma (ADR-099), panoramica: gli interruttori «Immagini con l'IA» e
 * «Asistente de plantas». Il contesto e il codice dell'app li controlla `runPlatformAction` prima
 * del lavoro; quale interruttore e se metterlo in pausa arrivano dal modulo e li valida il servizio.
 */
import { setPlatformSwitch } from '@floral/core/admin';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runPlatformAction, section } from '@/lib/platform-action';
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
