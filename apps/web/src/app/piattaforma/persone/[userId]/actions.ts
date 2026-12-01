'use server';

/**
 * Pannello della piattaforma (ADR-099), la scheda di una persona: «Conferma l'email», «Aggiungi a
 * una fioreria», «Azzera la verifica in due passaggi», «Sospendi» e «Riattiva». Ognuna passa da
 * `runPlatformAction` (contesto, blocco, codice dell'app, poi il lavoro). L'ID della persona,
 * legato con `.bind()`, arriva dal browser: lo ricontrolla il servizio, che rifiuta sé stessi e gli
 * altri amministratori.
 */
import { ValidationError } from '@floral/core';
import {
  addPlatformPersonToShop,
  confirmPlatformPersonEmail,
  reactivatePlatformPerson,
  resetPlatformPersonTwoFactor,
  suspendPlatformPerson,
} from '@floral/core/admin';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runPlatformAction, section } from '@/lib/platform-action';
import { platformRoutes } from '@/lib/routes';

export async function confirmPersonEmailAction(
  userId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    const result = await confirmPlatformPersonEmail(pctx, userId);
    return {
      revalidate: section(platformRoutes.home),
      success: result.emailConfirmed
        ? 'platform.person.confirmEmail.done'
        : 'platform.person.confirmEmail.already',
    };
  });
}

export async function addPersonToShopAction(
  userId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    const raw = formDataToObject(formData);
    const result = await addPlatformPersonToShop(pctx, userId, raw).catch((error: unknown) => {
      // «Revisa este valor» non basta: l'indirizzo non è di una fioreria attiva.
      if (error instanceof ValidationError && error.fieldErrors.tenantSlug === 'invalid') {
        throw new ValidationError({ tenantSlug: 'platform_shop_unknown' });
      }
      throw error;
    });
    const done = result.added ? 'added' : 'already';
    return {
      revalidate: section(platformRoutes.home),
      success: (t) =>
        t(`platform.person.addToShop.${done}`, {
          shop: result.tenantSlug,
          role: t(`roles.${result.role}`),
        }),
    };
  });
}

export async function resetPersonTwoFactorAction(
  userId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    // «Ho verificato chi è»: il testo generico del consenso parla delle foto (il servizio
    // ricontrolla comunque la casella).
    if (formData.get('identityChecked') !== 'on') {
      throw new ValidationError({ identityChecked: 'platform_identity_unchecked' });
    }
    const result = await resetPlatformPersonTwoFactor(pctx, userId, formDataToObject(formData));
    return {
      revalidate: section(platformRoutes.home),
      success: (t) =>
        t(
          result.wasEnabled
            ? 'platform.person.resetTwoFactor.done'
            : 'platform.person.resetTwoFactor.wasOff',
          { count: result.sessionsClosed },
        ),
    };
  });
}

/** Sospesa: le sue sessioni si chiudono e non entra più; nessuna email. */
export async function suspendPersonAction(
  userId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    const result = await suspendPlatformPerson(pctx, userId, formDataToObject(formData));
    return {
      revalidate: section(platformRoutes.home),
      success: (t) => t('platform.person.suspend.done', { count: result.sessionsClosed }),
    };
  });
}

export async function reactivatePersonAction(
  userId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    await reactivatePlatformPerson(pctx, userId, formDataToObject(formData));
    return { revalidate: section(platformRoutes.home), success: 'platform.person.reactivate.done' };
  });
}
