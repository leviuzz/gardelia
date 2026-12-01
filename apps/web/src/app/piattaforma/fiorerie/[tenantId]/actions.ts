'use server';

/**
 * Pannello della piattaforma (ADR-099), la scheda di una fioreria: «Cambia piano», «Aggiungi
 * crediti», «Sospendi la fioreria» e «Riattiva». Ognuna passa da `runPlatformAction` (contesto,
 * blocco, codice dell'app, poi il lavoro). L'ID della fioreria, legato con `.bind()`, arriva dal
 * browser: lo ricontrolla il servizio (fioreria esistente, stato giusto).
 */
import {
  changePlatformShopPlan,
  grantPlatformShopCredits,
  reactivatePlatformShop,
  suspendPlatformShop,
} from '@floral/core/admin';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runPlatformAction, section } from '@/lib/platform-action';
import { platformShopMailDeps } from '@/lib/platform-contact';
import { platformRoutes } from '@/lib/routes';

export async function changeShopPlanAction(
  tenantId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    await changePlatformShopPlan(pctx, tenantId, formDataToObject(formData));
    return { revalidate: section(platformRoutes.home), success: 'platform.shop.plan.changed' };
  });
}

export async function grantShopCreditsAction(
  tenantId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    const result = await grantPlatformShopCredits(pctx, tenantId, formDataToObject(formData));
    return {
      revalidate: section(platformRoutes.home),
      success: (t) => t(`platform.shop.credits.granted.${result.feature}`, { count: result.units }),
    };
  });
}

/** Sospesa: i titolari ricevono un'email (senza il motivo) dopo il commit. */
export async function suspendShopAction(
  tenantId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    await suspendPlatformShop(
      pctx,
      tenantId,
      formDataToObject(formData),
      await platformShopMailDeps(),
    );
    return { revalidate: section(platformRoutes.home), success: 'platform.shop.suspend.done' };
  });
}

/** Riattivata: torna tutto com'era, e i titolari ricevono un'email. */
export async function reactivateShopAction(
  tenantId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    await reactivatePlatformShop(
      pctx,
      tenantId,
      formDataToObject(formData),
      await platformShopMailDeps(),
    );
    return { revalidate: section(platformRoutes.home), success: 'platform.shop.reactivate.done' };
  });
}
