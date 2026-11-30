'use server';

/**
 * Server action degli abbonamenti di consegne (M7-1, ADR-095): «Conferma l'abbonamento», «Salta
 * questa consegna», «Annulla il salto», «Termina l'abbonamento»; M7-2: «Metti in pausa»,
 * «Riprendi», il cambio («Manda al cliente» o «Applica il cambio»), «Ritira», «Tieni com'era».
 * Permessi, preventivo, date e prezzi li decide SOLO il servizio; qui si dice cosa ricaricare e dove
 * andare.
 */
import {
  createDeliverySubscription,
  endDeliverySubscription,
  keepDeliverySubscriptionAfterDecline,
  pauseDeliverySubscription,
  proposeDeliverySubscriptionChange,
  resumeDeliverySubscription,
  skipSubscriptionDelivery,
  undoSubscriptionSkip,
  withdrawDeliverySubscriptionChange,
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

/** M7-2: «Metti in pausa» dalla consegna del… fino a… (o finché non la si riprende). */
export async function pauseDeliverySubscriptionAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await pauseDeliverySubscription(
      ctx,
      subscriptionId,
      formDataToObject(formData),
      orderMailDeps(),
    );
    return {
      revalidate: [section(routes.orders.list()), routes.home],
      success: 'orders.subscriptions.pause.paused',
    };
  });
}

/** M7-2: «Riprendi» (o «Annulla la pausa»): le consegne tornano da oggi. */
export async function resumeDeliverySubscriptionAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await resumeDeliverySubscription(
      ctx,
      subscriptionId,
      formDataToObject(formData),
      orderMailDeps(),
    );
    return {
      revalidate: [section(routes.orders.list()), routes.home],
      success: 'orders.subscriptions.pause.resumed',
    };
  });
}

/**
 * M7-2: il cambio dell'abbonamento: a chi ha il conto aspetta il suo sì, al banco vale subito. Si
 * torna alla pagina dell'abbonamento.
 */
export async function proposeDeliverySubscriptionChangeAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await proposeDeliverySubscriptionChange(
      ctx,
      subscriptionId,
      formDataToObject(formData),
      orderMailDeps(),
    );
    return {
      revalidate: [section(routes.orders.list()), routes.home],
      redirectTo: routes.orders.subscription(subscriptionId),
      success:
        result.status === 'PENDING'
          ? 'orders.subscriptions.change.sent'
          : 'orders.subscriptions.change.applied',
    };
  });
}

/** M7-2: «Ritira» il cambio che aspetta la risposta del cliente. */
export async function withdrawDeliverySubscriptionChangeAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await withdrawDeliverySubscriptionChange(ctx, subscriptionId);
    return {
      revalidate: section(routes.orders.list()),
      success: 'orders.subscriptions.change.withdrawn',
    };
  });
}

/** M7-2: «Tieni com'era» dopo il «no» del cliente: esce da «Da gestire». */
export async function keepDeliverySubscriptionAfterDeclineAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await keepDeliverySubscriptionAfterDecline(ctx, subscriptionId);
    return {
      revalidate: [section(routes.orders.list()), routes.home],
      success: 'orders.subscriptions.change.kept',
    };
  });
}
