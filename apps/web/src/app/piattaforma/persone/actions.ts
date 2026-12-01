'use server';

/**
 * Pannello della piattaforma (ADR-099): «Cerca per email». È una lettura (niente codice dell'app):
 * passa da `runPlatformQuery`, e la persona trovata si apre con il suo ID. L'email arriva con un
 * POST e non va mai nell'indirizzo della pagina (cronologia, log dell'hosting).
 */
import { ValidationError } from '@floral/core';
import { findPlatformPersonByEmail } from '@floral/core/admin';
import type { ActionState } from '@/lib/action-state';
import { runPlatformQuery } from '@/lib/platform-action';
import { platformRoutes } from '@/lib/routes';

export async function findPersonAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformQuery(async ({ pctx }) => {
    const userId = await findPlatformPersonByEmail(pctx, formData.get('email'));
    if (!userId) throw new ValidationError({ email: 'platform_person_not_found' });
    return { redirectTo: platformRoutes.person(userId) };
  });
}
