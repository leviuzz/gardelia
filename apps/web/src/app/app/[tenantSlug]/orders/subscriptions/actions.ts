'use server';

/**
 * Server action degli abbonamenti di consegne (M7-1, ADR-095): «Conferma l'abbonamento», «Salta
 * questa consegna», «Annulla il salto», «Termina l'abbonamento». Permessi, preventivo, date e
 * prezzi li decide SOLO il servizio; qui si dice cosa ricaricare e dove andare.
 */
import {
  createDeliverySubscription,
  endDeliverySubscription,
  skipSubscriptionDelivery,
  undoSubscriptionSkip,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { orderMailDeps } from '@/lib/order-mail';
import { runTenantAction, section } from '@/lib/tenant-action';

/**
 * «Conferma l'abbonamento» dal preventivo accettato: la richiesta si chiude, gli ordini dei
 * prossimi 2 giorni nascono subito (elenco, giorno, calendario, «Da gestire» cambiano).
 */
export async function createDeliverySubscriptionAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const created = await createDeliverySubscription(
      ctx,
      quoteId,
      formDataToObject(formData),
      orderMailDeps(),
    );
    return {
      revalidate: [
        section(routes.orders.list()),
        routes.quotes.detail(quoteId),
        section(routes.requests.list()),
        routes.home,
      ],
      redirectTo: routes.orders.subscription(created.id),
      success: created.existing
        ? 'orders.subscriptions.alreadyCreated'
        : 'orders.subscriptions.created',
    };
  });
}

/** «Salta questa consegna»: un giorno senza ordine, con una nota per la fioreria. */
export async function skipSubscriptionDeliveryAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await skipSubscriptionDelivery(
      ctx,
      subscriptionId,
      formDataToObject(formData),
      orderMailDeps(),
    );
    return {
      revalidate: section(routes.orders.list()),
      success: 'orders.subscriptions.skipped',
    };
  });
}

/** «Annulla il salto»: la consegna torna in programma (se manca poco, nasce il suo ordine). */
export async function undoSubscriptionSkipAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await undoSubscriptionSkip(ctx, subscriptionId, formDataToObject(formData), orderMailDeps());
    return {
      revalidate: section(routes.orders.list()),
      success: 'orders.subscriptions.skipUndone',
    };
  });
}

/** «Termina l'abbonamento»: non nascono più ordini; quelli già nati restano. */
export async function endDeliverySubscriptionAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await endDeliverySubscription(ctx, subscriptionId, formDataToObject(formData), orderMailDeps());
    return {
      revalidate: [section(routes.orders.list()), routes.home],
      success: 'orders.subscriptions.ended',
    };
  });
}
