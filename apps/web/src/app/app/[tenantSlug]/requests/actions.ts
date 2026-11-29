'use server';

/**
 * Azioni sulle richieste (M5, ADR-089): «Rifiuta», e con M5-2 «Prepara preventivo», «Chiudi la
 * richiesta», «Crea il contratto» (Floral Care) e i messaggi. I permessi li controlla il servizio;
 * gli ID legati con `.bind()` vengono dal browser: un ID di un'altra fioreria è un 404 con l'evento
 * di sicurezza.
 */
import {
  acceptCareBooking,
  closeServiceRequest,
  declineServiceRequest,
  markServiceRequestThreadRead,
  postServiceRequestMessage,
  prepareCareContractFromRequest,
  proposeCareBooking,
  quoteFromServiceRequest,
  removeServiceRequestMessagePhoto,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { orderMailDeps } from '@/lib/order-mail';
import { runTenantAction } from '@/lib/tenant-action';
import { optionalUploadedBytes } from '@/lib/uploads';

export async function declineServiceRequestAction(
  slug: string,
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await declineServiceRequest(ctx, requestId, formDataToObject(formData), orderMailDeps());
    return {
      revalidate: [routes.requests.list(), routes.requests.detail(requestId), routes.home],
      success: 'requests.declined',
    };
  });
}

/** «Prepara preventivo»: apre il preventivo della richiesta (quello aperto, o uno nuovo). */
export async function prepareServiceQuoteAction(
  slug: string,
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { quoteId } = await quoteFromServiceRequest(ctx, requestId);
    return {
      revalidate: [routes.requests.detail(requestId), routes.quotes.list()],
      redirectTo: routes.quotes.detail(quoteId),
    };
  });
}

/** «Chiudi la richiesta»: gestita fuori; il preventivo ancora aperto si annulla. */
export async function closeServiceRequestAction(
  slug: string,
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await closeServiceRequest(ctx, requestId);
    return {
      revalidate: [routes.requests.list(), routes.requests.detail(requestId), routes.home],
      success: 'requests.closedToast',
    };
  });
}

/** «Crea il contratto» (Floral Care): l'indirizzo in rubrica, poi il modulo del contratto. */
export async function prepareCareContractAction(
  slug: string,
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const draft = await prepareCareContractFromRequest(ctx, requestId);
    return {
      revalidate: routes.customers.detail(draft.customerId),
      redirectTo: routes.subscriptions.new(draft.customerId, {
        address: draft.customerAddressId ?? undefined,
      }),
    };
  });
}

/** Un messaggio della fioreria: testo e/o una foto (il modulo la riduce prima dell'invio). */
export async function postServiceRequestMessageAction(
  slug: string,
  requestId: string,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const photo = await optionalUploadedBytes(formData);
    await postServiceRequestMessage(
      ctx,
      requestId,
      { body: formData.get('body'), submitKey: formData.get('submitKey') },
      photo,
      orderMailDeps(),
    );
    return { revalidate: routes.requests.detail(requestId), success: 'requests.messages.sent' };
  });
}

/** Il filo si è visto: i messaggi di chi compra sono letti (senza ricaricare la pagina). */
export async function markServiceRequestThreadReadAction(
  slug: string,
  requestId: string,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx }) => {
    await markServiceRequestThreadRead(ctx, requestId);
    return {};
  });
}

/** «Togli la foto» di un messaggio (proprietario e gerente): i file si cancellano subito. */
export async function removeServiceRequestMessagePhotoAction(
  slug: string,
  requestId: string,
  messageId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeServiceRequestMessagePhoto(ctx, requestId, messageId);
    return {
      revalidate: routes.requests.detail(requestId),
      success: 'requests.messages.photoRemoved',
    };
  });
}

/** M6-1 «Accetta la prenotazione»: il contratto parte da solo e Mi Floral Care si apre. */
export async function acceptCareBookingAction(
  slug: string,
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { subscriptionId } = await acceptCareBooking(ctx, requestId, orderMailDeps());
    return {
      revalidate: [
        routes.requests.list(),
        routes.requests.detail(requestId),
        routes.subscriptions.list(),
        routes.home,
      ],
      redirectTo: routes.subscriptions.detail(subscriptionId),
      success: 'requests.booking.acceptedToast',
    };
  });
}

/** M6-1 «Proponi un'altra fascia»: fasce, primo giorno e messaggio dal modulo. */
export async function proposeCareBookingAction(
  slug: string,
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await proposeCareBooking(
      ctx,
      requestId,
      formDataToObject(formData, ['slotIds', 'customDates']),
      orderMailDeps(),
    );
    return {
      revalidate: [routes.requests.list(), routes.requests.detail(requestId), routes.home],
      success: 'requests.booking.proposedToast',
    };
  });
}
