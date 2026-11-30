'use server';

/**
 * Azioni di chi compra sulle sue richieste (M5, ADR-089): «Cancelar solicitud» e, con M5-2,
 * «Aceptar cotización», «No, gracias» e i messaggi con la fioreria. La persona arriva SOLO dalla
 * sessione; l'ID della richiesta (e del preventivo con la versione vista) viene dal browser e vale
 * solo se la richiesta è sua (`withBuyerRequest`).
 */
import {
  acceptBuyerServiceQuote,
  acceptBuyerSubscriptionChange,
  answerCareBookingProposal,
  cancelBuyerDeliverySubscription,
  cancelBuyerServiceRequest,
  declineBuyerServiceQuote,
  declineBuyerSubscriptionChange,
  markBuyerServiceRequestRead,
  pauseBuyerSubscription,
  postBuyerServiceRequestMessage,
  resumeBuyerSubscription,
  skipBuyerSubscriptionDelivery,
  undoBuyerSubscriptionSkip,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { runBuyerAction } from '@/lib/buyer';
import { formDataToObject } from '@/lib/form-data';
import { orderMailDeps } from '@/lib/order-mail';
import { getRequestMeta } from '@/lib/request-meta';
import { accountRoutes } from '@/lib/routes';
import { optionalUploadedBytes } from '@/lib/uploads';

function requestPaths(requestId: string): readonly string[] {
  return [accountRoutes.requests.detail(requestId), accountRoutes.home];
}

export async function cancelServiceRequestAction(
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(async ({ ctx }) => {
    await cancelBuyerServiceRequest(ctx, requestId, orderMailDeps());
    return { revalidate: requestPaths(requestId), success: 'account.requests.cancelled' };
  });
}

/** «Aceptar cotización»: il preventivo e la versione vista arrivano dal modulo. */
export async function acceptServiceQuoteAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await acceptBuyerServiceQuote(
        ctx,
        requestId,
        formDataToObject(formData),
        orderMailDeps(),
        await getRequestMeta(),
      );
      return { revalidate: requestPaths(requestId), success: 'account.requests.quote.accepted' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** «No, gracias», con un motivo facoltativo. */
export async function declineServiceQuoteAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await declineBuyerServiceQuote(
        ctx,
        requestId,
        formDataToObject(formData),
        orderMailDeps(),
        await getRequestMeta(),
      );
      return { revalidate: requestPaths(requestId), success: 'account.requests.quote.declined' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** Un messaggio alla fioreria: testo e/o una foto (il modulo la riduce prima dell'invio). */
export async function postServiceRequestMessageAction(
  requestId: string,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      const photo = await optionalUploadedBytes(formData);
      await postBuyerServiceRequestMessage(
        ctx,
        requestId,
        { body: formData.get('body'), submitKey: formData.get('submitKey') },
        photo,
        orderMailDeps(),
      );
      return { revalidate: requestPaths(requestId), success: 'account.requests.messages.sent' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** Il filo si è visto: i messaggi della fioreria non sono più nuovi (senza ricaricare la pagina). */
export async function markServiceRequestReadAction(requestId: string): Promise<ActionState> {
  return runBuyerAction(async ({ ctx }) => {
    await markBuyerServiceRequestRead(ctx, requestId);
    return {};
  });
}

/** M6-1: «Aceptar» o «No, gracias» alla fascia proposta dalla fioreria (sul giro visto). */
export async function answerCareBookingAction(
  requestId: string,
  accepted: boolean,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await answerCareBookingProposal(
        ctx,
        requestId,
        formDataToObject(formData),
        accepted,
        orderMailDeps(),
      );
      return {
        revalidate: requestPaths(requestId),
        success: accepted
          ? 'account.requests.booking.accepted'
          : 'account.requests.booking.declined',
      };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/**
 * M7-1 «Saltar esta entrega»: il giorno arriva dal modulo; il servizio controlla che sia una
 * consegna della propria suscripción, fino a 3 giorni prima.
 */
export async function skipSubscriptionDeliveryAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await skipBuyerSubscriptionDelivery(ctx, requestId, formDataToObject(formData));
      return { revalidate: requestPaths(requestId), success: 'account.subscription.skipped' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** M7-1 «Quiero recibirla»: solo un salto proprio, fino a 3 giorni prima. */
export async function undoSubscriptionSkipAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await undoBuyerSubscriptionSkip(ctx, requestId, formDataToObject(formData));
      return { revalidate: requestPaths(requestId), success: 'account.subscription.restored' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** M7-1 «Cancelar suscripción»: niente più ordini; quello già nato resta. I gestori lo sanno. */
export async function cancelSubscriptionAction(
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await cancelBuyerDeliverySubscription(ctx, requestId, orderMailDeps());
      return { revalidate: requestPaths(requestId), success: 'account.subscription.cancelled' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/**
 * M7-2 «Pausar mis entregas»: il giorno d'inizio e il ritorno arrivano dal modulo; il servizio
 * controlla che siano consegne della propria suscripción che si possono ancora cambiare.
 */
export async function pauseSubscriptionAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await pauseBuyerSubscription(ctx, requestId, formDataToObject(formData), orderMailDeps());
      return { revalidate: requestPaths(requestId), success: 'account.subscription.pause.paused' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** M7-2 «Reanudar» (o «Cancelar la pausa»): solo una pausa propria. */
export async function resumeSubscriptionAction(
  requestId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await resumeBuyerSubscription(ctx, requestId, orderMailDeps());
      return { revalidate: requestPaths(requestId), success: 'account.subscription.pause.resumed' };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** M7-2 «Aceptar cambio»: solo il cambio visto, se è ancora quello in attesa. */
export async function acceptSubscriptionChangeAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await acceptBuyerSubscriptionChange(
        ctx,
        requestId,
        formDataToObject(formData),
        orderMailDeps(),
      );
      return {
        revalidate: requestPaths(requestId),
        success: 'account.subscription.change.acceptedToast',
      };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}

/** M7-2 «No, gracias»: il motivo è facoltativo e lo legge solo la fioreria. */
export async function declineSubscriptionChangeAction(
  requestId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await declineBuyerSubscriptionChange(
        ctx,
        requestId,
        formDataToObject(formData),
        orderMailDeps(),
      );
      return {
        revalidate: requestPaths(requestId),
        success: 'account.subscription.change.declinedToast',
      };
    },
    { next: accountRoutes.requests.detail(requestId) },
  );
}
