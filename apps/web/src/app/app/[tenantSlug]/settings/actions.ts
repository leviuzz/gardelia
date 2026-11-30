'use server';

/**
 * Server action delle impostazioni e del team: il servizio di @floral/core valida l'input e
 * ricontrolla permessi e fioreria. Contesto, errori, pagine da ricaricare e messaggi:
 * `runTenantAction`. Gli ID legati con .bind() arrivano dal client: non sono affidabili.
 */
import {
  addDeliveryFeeTier,
  addDeliveryClosure,
  addDeliveryWindow,
  changeMemberRole,
  getMailer,
  inviteMember,
  removeDeliveryFeeTier,
  removeDeliveryClosure,
  removeDeliveryWindow,
  revokeInvitation,
  removeStoreImage,
  setMemberActive,
  setOnlineStorePublished,
  setStoreImage,
  updateBuilderSettings,
  updateDeliverySettings,
  updateDeliveryWindow,
  saveDeliveryDayPlan,
  removeDeliveryDayPlan,
  updateOnlineOrderSettings,
  updateOnlineStore,
  updateStoreArrange,
  updateStoreDesigner,
  updateStorePolicies,
  updateOpeningHours,
  updatePrimaryLocation,
  updateQuoteSettings,
  updateTenantLegal,
  updateTenantProfile,
} from '@floral/core';
import {
  OPENING_HOURS_FORM_KEYS,
  deliveryDayPlanFromForm,
  storeArrangeFormSchema,
  storeDesignerFormSchema,
} from '@floral/domain';
import type { ActionState } from '@/lib/action-state';
import { serverEnv } from '@/lib/env';
import { formDataToObject, parseForm } from '@/lib/form-data';
import { uploadedBytes } from '@/lib/uploads';
import { runTenantAction, section } from '@/lib/tenant-action';

export async function updateProfileAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateTenantProfile(ctx, formDataToObject(formData));
    // Il nome della fioreria compare in tutte le pagine (menu, intestazioni).
    return { revalidate: section(routes.home), success: 'settings.saved' };
  });
}

export async function updateOpeningHoursAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateOpeningHours(ctx, formDataToObject(formData, OPENING_HOURS_FORM_KEYS));
    // L'orario si vede anche nella tienda en línea e nelle cotizaciones.
    return {
      revalidate: [routes.settings.general, section(routes.quotes.list())],
      success: 'settings.hours.saved',
    };
  });
}

export async function updateQuoteSettingsAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateQuoteSettings(ctx, formDataToObject(formData));
    return { revalidate: routes.settings.general, success: 'settings.quotes.saved' };
  });
}

export async function updateBuilderSettingsAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateBuilderSettings(ctx, formDataToObject(formData));
    return { revalidate: section(routes.builder.list()), success: 'builder.settings.saved' };
  });
}

export async function updateLegalAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateTenantLegal(ctx, formDataToObject(formData));
    return { revalidate: routes.settings.general, success: 'settings.saved' };
  });
}

export async function updateLocationAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updatePrimaryLocation(ctx, formDataToObject(formData));
    return { revalidate: routes.settings.general, success: 'settings.saved' };
  });
}

/** L'invito resta anche se l'email non parte: lo si dice come errore, con la pagina aggiornata. */
export async function inviteMemberAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const data = formDataToObject(formData);
    const { emailSent } = await inviteMember(ctx, data, {
      mailer: getMailer(),
      appUrl: serverEnv().APP_URL,
    });
    const email = String(data.email ?? '').toLowerCase();
    return emailSent
      ? { revalidate: routes.settings.team, success: (t) => t('team.invited', { email }) }
      : { revalidate: routes.settings.team, warning: 'team.invitedNoEmail' };
  });
}

export async function revokeInvitationAction(
  slug: string,
  invitationId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await revokeInvitation(ctx, invitationId);
    return { revalidate: routes.settings.team, success: 'team.revoked' };
  });
}

export async function changeRoleAction(
  slug: string,
  membershipId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await changeMemberRole(ctx, membershipId, { role: formData.get('role') });
    return { revalidate: routes.settings.team, success: 'team.roleChanged' };
  });
}

export async function setMemberActiveAction(
  slug: string,
  membershipId: string,
  active: boolean,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await setMemberActive(ctx, membershipId, active);
    return {
      revalidate: routes.settings.team,
      success: active ? 'team.reactivated' : 'team.deactivated',
    };
  });
}

// -----------------------------------------------------------------------------
// Consegne (ADR-055): le leggono i form degli ordini, che si ricaricano.
// -----------------------------------------------------------------------------

export async function updateDeliverySettingsAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateDeliverySettings(ctx, formDataToObject(formData, ['closedWeekdays']));
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.saved',
    };
  });
}

/**
 * Il modulo di una fascia con i suoi giorni: il campo c'è sempre, anche senza caselle spuntate, così
 * tutti i giorni tolti sono un errore e non «tutti i giorni» (M4-1).
 */
function windowForm(formData: FormData) {
  return {
    ...formDataToObject(formData, ['weekdays']),
    weekdays: formData.getAll('weekdays').filter((value) => typeof value === 'string'),
  };
}

export async function addDeliveryWindowAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addDeliveryWindow(ctx, windowForm(formData));
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.windowAdded',
    };
  });
}

/** «Cambia» di una fascia: i giorni (M4-1) e gli ordini al massimo (M4-2). */
export async function updateDeliveryWindowAction(
  slug: string,
  windowId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateDeliveryWindow(ctx, windowId, windowForm(formData));
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.windowSaved',
    };
  });
}

/** «Prepara il giorno» (M4-2): la data, gli ordini al giorno e quelli di ogni fascia. */
export async function saveDeliveryDayPlanAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { created } = await saveDeliveryDayPlan(ctx, deliveryDayPlanFromForm(formData.entries()));
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: created ? 'settings.delivery.dayPlanSaved' : 'settings.delivery.dayPlanUpdated',
    };
  });
}

export async function removeDeliveryDayPlanAction(
  slug: string,
  planId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeDeliveryDayPlan(ctx, planId);
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.dayPlanRemoved',
    };
  });
}

/** «Aggiungi chiusura» (M4-1): il messaggio dice quanti ordini cadono in quei giorni. */
export async function addDeliveryClosureAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { openOrders } = await addDeliveryClosure(ctx, formDataToObject(formData));
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success:
        openOrders > 0
          ? (t) => t('settings.delivery.closureAddedOrders', { count: openOrders })
          : 'settings.delivery.closureAdded',
    };
  });
}

export async function removeDeliveryClosureAction(
  slug: string,
  closureId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeDeliveryClosure(ctx, closureId);
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.closureRemoved',
    };
  });
}

/** Costo per distanza (ADR-069): "Hasta X km: $Y". */
export async function addDeliveryFeeTierAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addDeliveryFeeTier(ctx, formDataToObject(formData));
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.tierAdded',
    };
  });
}

export async function removeDeliveryFeeTierAction(
  slug: string,
  tierId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeDeliveryFeeTier(ctx, tierId);
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.tierRemoved',
    };
  });
}

export async function removeDeliveryWindowAction(
  slug: string,
  windowId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeDeliveryWindow(ctx, windowId);
    return {
      revalidate: [routes.settings.general, section(routes.orders.list())],
      success: 'settings.delivery.windowRemoved',
    };
  });
}

/** "Mi tienda en línea" (ADR-065): descrizione e forme di pagamento. */
export async function updateOnlineStoreAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateOnlineStore(ctx, formDataToObject(formData, ['paymentMethods']));
    return { revalidate: routes.settings.store, success: 'store.saved' };
  });
}

/** Politiche della fioreria verso chi compra (M1): testi suoi, nella vetrina e nell'ordine. */
export async function updateStorePoliciesAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateStorePolicies(ctx, formDataToObject(formData));
    return { revalidate: routes.settings.store, success: 'store.policies.saved' };
  });
}

/** «Confezione a mazzo» (M2-2): accesa o spenta, prezzo per mazzo e carta. */
export async function updateStoreArrangeAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateStoreArrange(ctx, parseForm(storeArrangeFormSchema(ctx.currency), formData));
    return { revalidate: routes.settings.store, success: 'store.arrange.saved' };
  });
}

/** «Disegna il tuo ramo» (M9-1): accesa o spenta; il servizio vuole gli ordini online accesi. */
export async function updateStoreDesignerAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateStoreDesigner(ctx, parseForm(storeDesignerFormSchema, formData));
    return { revalidate: routes.settings.store, success: 'store.designer.saved' };
  });
}

/** "Pedidos en línea": accesi o spenti e anticipo minimo (ADR-067). */
export async function updateOnlineOrderSettingsAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateOnlineOrderSettings(ctx, formDataToObject(formData));
    return { revalidate: routes.settings.store, success: 'store.orders.saved' };
  });
}

/** Pubblica (`true`) o ritira la tienda; il servizio ricontrolla permessi e requisiti. */
export async function setOnlineStorePublishedAction(
  slug: string,
  publish: boolean,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await setOnlineStorePublished(ctx, publish === true);
    return {
      revalidate: routes.settings.store,
      success: publish ? 'store.publishedToast' : 'store.unpublishedToast',
    };
  });
}

/** Logo o copertina della tienda (una foto per richiesta, come le foto del catalogo). */
export async function uploadStoreImageAction(
  slug: string,
  kind: 'LOGO' | 'COVER',
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await setStoreImage(ctx, kind, await uploadedBytes(formData));
    // Il logo si cambia anche da Ajustes e va nelle stampe.
    return { revalidate: [routes.settings.store, routes.settings.general] };
  });
}

export async function removeStoreImageAction(
  slug: string,
  kind: 'LOGO' | 'COVER',
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeStoreImage(ctx, kind);
    return {
      revalidate: [routes.settings.store, routes.settings.general],
      success: 'store.imageRemoved',
    };
  });
}
