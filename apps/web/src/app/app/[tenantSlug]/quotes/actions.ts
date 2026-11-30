'use server';

/**
 * Server action dei preventivi. Prezzi e totali sono calcolati SOLO dal servizio
 * (@floral/core) leggendo il catalogo del tenant: il client invia ID e quantità.
 * Contesto, errori, pagine da ricaricare e messaggi: `runTenantAction`.
 */
import {
  addCatalogItemToQuote,
  addCustomLineToQuote,
  changeQuoteStatus,
  createQuote,
  createQuoteFromConfiguration,
  emailQuoteToCustomer,
  markQuoteSent,
  removeQuoteLine,
  removeQuoteWeeklyPlan,
  revokePublicLink,
  saveQuoteWeeklyPlan,
  sharePublicLink,
  updateQuoteDetails,
  updateQuoteLineQuantity,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { serverEnv } from '@/lib/env';
import { formDataToObject } from '@/lib/form-data';
import { orderMailDeps } from '@/lib/order-mail';
import { runTenantAction, section } from '@/lib/tenant-action';

export async function createQuoteAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const customerId = formData.get('customerId');
    const configurationId = formData.get('configurationId');
    // Da un disegno del Diseñador: prezzo e distinta ricalcolati dal servizio.
    const { id } =
      typeof configurationId === 'string' && configurationId !== ''
        ? await createQuoteFromConfiguration(ctx, { configurationId, customerId })
        : await createQuote(ctx, { customerId });
    return { revalidate: routes.quotes.list(), redirectTo: routes.quotes.detail(id) };
  });
}

export async function addCatalogLineAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addCatalogItemToQuote(ctx, quoteId, formDataToObject(formData));
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.editor.lineAdded' };
  });
}

export async function addCustomLineAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addCustomLineToQuote(ctx, quoteId, formDataToObject(formData));
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.editor.lineAdded' };
  });
}

export async function updateLineQuantityAction(
  slug: string,
  quoteId: string,
  lineId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateQuoteLineQuantity(ctx, quoteId, lineId, formData.get('quantity'));
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.editor.lineUpdated' };
  });
}

export async function removeLineAction(
  slug: string,
  quoteId: string,
  lineId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeQuoteLine(ctx, quoteId, lineId);
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.editor.lineRemoved' };
  });
}

export async function updateDetailsAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateQuoteDetails(ctx, quoteId, formDataToObject(formData));
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.editor.detailsSaved' };
  });
}

/**
 * M7-1 la scheda «Ogni settimana»: giorno, fascia, da quando, per quanto, consegna o ritiro e il
 * costo di ogni consegna. Le regole di oggi della fioreria le ricontrolla il servizio.
 */
export async function saveWeeklyPlanAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await saveQuoteWeeklyPlan(ctx, quoteId, formDataToObject(formData));
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.weekly.saved' };
  });
}

/** M7-1 «Togli»: il preventivo torna a valere per un ordine solo. */
export async function removeWeeklyPlanAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeQuoteWeeklyPlan(ctx, quoteId);
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.weekly.removed' };
  });
}

/** Lo stato richiesto arriva dal pulsante premuto: il servizio verifica la transizione. */
export async function changeStatusAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    // M5-2: il preventivo di una richiesta, inviato, arriva a chi l'ha fatta per email.
    const status = await changeQuoteStatus(ctx, quoteId, formData.get('status'), orderMailDeps());
    return {
      revalidate: [section(routes.quotes.list()), section(routes.requests.list()), routes.home],
      success: (t) => t('quotes.editor.statusChanged', { status: t(`quotes.statuses.${status}`) }),
    };
  });
}

/**
 * «Segna come inviato» con la casella «Mandalo anche per email» (ADR-096): il passaggio a «Inviato»
 * e, se spuntata e possibile, l'email al cliente del banco. Il preventivo è inviato anche se l'email
 * non parte: il messaggio dice perché.
 */
export async function markQuoteSentAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await markQuoteSent(
      ctx,
      quoteId,
      { notifyCustomer: formData.get('notifyCustomer') },
      orderMailDeps(),
    );
    return {
      revalidate: [section(routes.quotes.list()), section(routes.requests.list()), routes.home],
      success: (t) =>
        result.customerNotified
          ? t('quotes.email.markedEmailed')
          : result.emailProblem
            ? t('quotes.email.markedNotEmailed', {
                reason: t(`errors.conflict.${result.emailProblem}`),
              })
            : t('quotes.editor.statusChanged', { status: t('quotes.statuses.SENT') }),
    };
  });
}

/** «Manda per email» su un preventivo già inviato (ADR-096): limiti e controlli nel servizio. */
export async function emailQuoteAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await emailQuoteToCustomer(ctx, quoteId, orderMailDeps());
    return { revalidate: routes.quotes.detail(quoteId), success: 'quotes.email.sent' };
  });
}

// -----------------------------------------------------------------------------
// Link pubblico per il cliente (ADR-056)
// -----------------------------------------------------------------------------

/** Crea il link (o lo rinnova con `renew=1`): il servizio ricontrolla permessi e stato. */
export async function shareQuoteLinkAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const renew = formData.get('renew') === '1';
    await sharePublicLink(
      ctx,
      serverEnv().BETTER_AUTH_SECRET,
      { kind: 'QUOTE', id: quoteId },
      {
        renew,
      },
    );
    return {
      revalidate: routes.quotes.detail(quoteId),
      success: renew ? 'shareLink.renewed' : 'shareLink.created',
    };
  });
}

export async function revokeQuoteLinkAction(
  slug: string,
  quoteId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await revokePublicLink(ctx, { kind: 'QUOTE', id: quoteId });
    return { revalidate: routes.quotes.detail(quoteId), success: 'shareLink.revoked' };
  });
}
