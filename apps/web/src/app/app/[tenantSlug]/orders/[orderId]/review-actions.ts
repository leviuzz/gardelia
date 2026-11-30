'use server';

/**
 * Server action dell'opinione di un ordine online e di «Ripeti l'ordine» (M8-2, ADR-094). L'ordine
 * legato con `.bind()` arriva dal browser: il servizio lo cerca solo nella fioreria della sessione
 * (un ID di un'altra fioreria risponde 404 con l'evento di sicurezza).
 */
import { replyToOrderReview, repeatOrder, reportOrderReview } from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runTenantAction } from '@/lib/tenant-action';

/** «Rispondi» (o «Cambia risposta»): la risposta pubblica; vuota toglie quella che c'era. */
export async function replyOrderReviewAction(
  slug: string,
  orderId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { removed } = await replyToOrderReview(ctx, orderId, formDataToObject(formData));
    return {
      revalidate: [routes.orders.detail(orderId), routes.orders.reviews()],
      success: removed ? 'orders.review.replyRemoved' : 'orders.review.replied',
    };
  });
}

/** «Segnala a Gardelia»: un motivo pronto, con «Altro motivo» la nota. Una volta sola. */
export async function reportOrderReviewAction(
  slug: string,
  orderId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await reportOrderReview(ctx, orderId, formDataToObject(formData));
    return {
      revalidate: [routes.orders.detail(orderId), routes.orders.reviews()],
      success: 'orders.review.reported',
    };
  });
}

/**
 * «Ripeti l'ordine»: una bozza per lo stesso cliente ai prezzi di oggi, poi la sua pagina (dice da
 * quale ordine nasce e, all'arrivo, quante righe non si sono ripetute).
 */
export async function repeatOrderAction(
  slug: string,
  orderId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const repeated = await repeatOrder(ctx, orderId);
    return {
      revalidate: routes.orders.list(),
      redirectTo: routes.orders.detail(
        repeated.orderId,
        repeated.skipped > 0 ? { saltati: String(repeated.skipped) } : undefined,
      ),
    };
  });
}
