'use server';

/**
 * Server action dei crediti dell'Asistente de plantas lato fioreria (ADR-085, blocco 6b). Il
 * contratto legato con `.bind()` arriva dal browser: il servizio lo cerca solo nella fioreria della
 * sessione, controlla il permesso (proprietario e gerente) e il saldo della fioreria.
 */
import {
  approveAssistantPack,
  declineAssistantPack,
  disableContractAssistant,
  enableContractAssistant,
  giveAssistantCredits,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { carePriceMailDeps } from '@/lib/care-portal';
import { formDataToObject } from '@/lib/form-data';
import { runTenantAction } from '@/lib/tenant-action';

/** «Dar créditos» a un contratto attivo o in pausa. */
export async function giveAssistantCreditsAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await giveAssistantCredits(ctx, subscriptionId, { credits: formData.get('credits') });
    return {
      revalidate: [routes.subscriptions.detail(subscriptionId), routes.settings.care],
      success: 'care.assistant.card.done',
    };
  });
}

/** M6-3 «Attiva l'assistente» su un contratto confermato (con l'avviso al cliente). */
export async function enableContractAssistantAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await enableContractAssistant(ctx, subscriptionId, {
      customerNotified: formData.get('customerNotified'),
    });
    return {
      revalidate: [routes.subscriptions.detail(subscriptionId), routes.settings.care],
      success: 'care.assistant.toggle.enabled',
    };
  });
}

/** M6-3 «Togli l'assistente»: dal mese dopo niente domande né canone (con l'avviso al cliente). */
export async function disableContractAssistantAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await disableContractAssistant(ctx, subscriptionId, {
      customerNotified: formData.get('customerNotified'),
    });
    return {
      revalidate: [routes.subscriptions.detail(subscriptionId), routes.settings.care],
      success: 'care.assistant.toggle.disabled',
    };
  });
}

/**
 * M6-3b «Approva» il pacchetto chiesto dal cliente: crediti dal saldo della fioreria, il prezzo nel
 * prossimo addebito. Contratto e richiesta legati con `.bind()` vengono dal browser: il servizio
 * cerca la richiesta solo nella fioreria della sessione e la ricontrolla sotto i lock.
 */
export async function approveAssistantPackAction(
  slug: string,
  subscriptionId: string,
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await approveAssistantPack(ctx, requestId, carePriceMailDeps());
    return {
      revalidate: [
        routes.subscriptions.detail(subscriptionId),
        routes.subscriptions.list(),
        routes.home,
        routes.settings.care,
      ],
      success: 'care.assistant.pack.approved',
    };
  });
}

/** M6-3b «Rifiuta» il pacchetto, con un motivo facoltativo per il cliente. */
export async function declineAssistantPackAction(
  slug: string,
  subscriptionId: string,
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await declineAssistantPack(ctx, requestId, formDataToObject(formData), carePriceMailDeps());
    return {
      revalidate: [
        routes.subscriptions.detail(subscriptionId),
        routes.subscriptions.list(),
        routes.home,
      ],
      success: 'care.assistant.pack.declined',
    };
  });
}
