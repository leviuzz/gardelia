'use server';

/**
 * Pannello della piattaforma (ADR-099): «Nascondi» o «Tieni» un'opinione segnalata, con una nota
 * facoltativa (resta sull'opinione, mai nel registro). Passa da `runPlatformAction`; l'ID
 * dell'opinione (legato con `.bind()`) e la decisione arrivano dal browser e li ricontrolla il
 * servizio.
 */
import { moderatePlatformReview } from '@floral/core/admin';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runPlatformAction, section } from '@/lib/platform-action';
import { platformRoutes } from '@/lib/routes';

export async function moderateReviewAction(
  reviewId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runPlatformAction(formData, async ({ pctx }) => {
    const result = await moderatePlatformReview(pctx, reviewId, formDataToObject(formData));
    return {
      revalidate: section(platformRoutes.home),
      success: result.status === 'HIDDEN' ? 'platform.reviews.hidden' : 'platform.reviews.kept',
    };
  });
}
