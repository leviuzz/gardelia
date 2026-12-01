'use server';

/**
 * Server action dei contratti di Floral Care (ADR-075): il servizio di @floral/core valida l'input
 * e ricontrolla permessi, piano e fioreria; il prezzo lo calcola solo il server. Gli ID legati con
 * .bind() arrivano dal client: non sono affidabili (il servizio cerca tutto dentro la fioreria).
 */
import {
  addCareContractDates,
  addCarePlant,
  changeCareSchedule,
  confirmCareContract,
  createCareContract,
  createCareExtraVisit,
  createCareQuote,
  discardCareContract,
  endCareContract,
  keepCarePriceAfterDecline,
  pauseCareContract,
  removeCarePlant,
  resumeCareContract,
  repriceCareContract,
  sendCarePriceChange,
  updateCareContractDetails,
  updateCareContractDraft,
  updateCarePlant,
  withdrawCarePriceChange,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { carePriceMailDeps } from '@/lib/care-portal';
import { formDataToObject } from '@/lib/form-data';
import type { TenantRoutes } from '@/lib/routes';
import { runTenantAction, section, type Translate } from '@/lib/tenant-action';

const CONTRACT_LISTS = ['slotIds', 'serviceIds', 'customDates'] as const;

/** Il contratto cambia: elenco e schede, l'Agenda (visite) e i clienti (scheda con i contratti). */
function careSections(routes: TenantRoutes) {
  return [
    section(routes.subscriptions.list()),
    section(routes.agenda.day()),
    section(routes.customers.list()),
  ];
}

function generatedMessage(
  base: string,
  result: {
    readonly scheduled: number;
    readonly toReschedule: number;
    readonly cancelledByBlock?: number;
  },
) {
  return (t: Translate) => {
    const parts = [t(base, { count: result.scheduled })];
    if (result.toReschedule > 0) {
      parts.push(t('care.slots.toReschedule', { count: result.toReschedule }));
    }
    // Le visite nate in un giorno chiuso con «Cancelar» (ADR-083): annullate dalla fioreria.
    if (result.cancelledByBlock && result.cancelledByBlock > 0) {
      parts.push(t('care.slots.cancelledByBlock', { count: result.cancelledByBlock }));
    }
    return parts.join(' ');
  };
}

/**
 * «¿Para qué cliente es el contrato?»: con il cliente scelto si apre il modulo. Il cliente arriva dal
 * browser: la pagina del modulo lo cerca solo nella fioreria della sessione (404 altrimenti).
 */
export async function chooseCareContractCustomerAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ routes }) => {
    const customerId = formData.get('customerId');
    return {
      redirectTo: routes.subscriptions.new(typeof customerId === 'string' ? customerId : ''),
    };
  });
}

export async function createCareContractAction(
  slug: string,
  customerId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { id } = await createCareContract(
      ctx,
      customerId,
      formDataToObject(formData, CONTRACT_LISTS),
    );
    // Dopo il redirect il toast non c'è più: la scheda lo dice con `?created=1`.
    return {
      revalidate: careSections(routes),
      redirectTo: routes.subscriptions.detail(id, { created: 1 }),
    };
  });
}

export async function updateCareContractDraftAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateCareContractDraft(ctx, subscriptionId, formDataToObject(formData, CONTRACT_LISTS));
    return {
      revalidate: careSections(routes),
      redirectTo: routes.subscriptions.detail(subscriptionId),
    };
  });
}

export async function updateCareContractDetailsAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateCareContractDetails(
      ctx,
      subscriptionId,
      formDataToObject(formData, ['serviceIds']),
    );
    return { revalidate: careSections(routes), success: 'care.contracts.saved' };
  });
}

export async function discardCareContractAction(
  slug: string,
  subscriptionId: string,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await discardCareContract(ctx, subscriptionId);
    return {
      revalidate: careSections(routes),
      redirectTo: routes.subscriptions.list({ view: 'closed' }),
    };
  });
}

export async function confirmCareContractAction(
  slug: string,
  subscriptionId: string,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await confirmCareContract(ctx, subscriptionId);
    return {
      revalidate: careSections(routes),
      success: generatedMessage('care.contracts.confirmed', result),
    };
  });
}

export async function repriceCareContractAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { changed } = await repriceCareContract(ctx, subscriptionId, formDataToObject(formData));
    return {
      revalidate: careSections(routes),
      success: changed ? 'care.contracts.repriced' : 'care.contracts.priceSame',
    };
  });
}

/**
 * M6-2a: il prezzo nuovo va al cliente in Mi Floral Care (e per email, dopo il commit); si ricarica
 * anche la Home per «Da gestire».
 */
export async function sendCarePriceChangeAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { recipients } = await sendCarePriceChange(ctx, subscriptionId, carePriceMailDeps());
    return {
      revalidate: [...careSections(routes), routes.home],
      success: (t) => t('care.priceChange.sent', { count: recipients }),
    };
  });
}

/** `changeId` arriva dal client: il servizio lo cerca solo nel contratto e nella fioreria. */
export async function withdrawCarePriceChangeAction(
  slug: string,
  subscriptionId: string,
  changeId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await withdrawCarePriceChange(ctx, subscriptionId, changeId);
    return {
      revalidate: [...careSections(routes), routes.home],
      success: 'care.priceChange.withdrawn',
    };
  });
}

export async function keepCarePriceAction(
  slug: string,
  subscriptionId: string,
  changeId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await keepCarePriceAfterDecline(ctx, subscriptionId, changeId);
    return {
      revalidate: [...careSections(routes), routes.home],
      success: 'care.priceChange.kept',
    };
  });
}

export async function changeCareScheduleAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await changeCareSchedule(
      ctx,
      subscriptionId,
      formDataToObject(formData, ['slotIds']),
    );
    return {
      revalidate: careSections(routes),
      success: generatedMessage('care.contracts.scheduleChanged', result),
    };
  });
}

/** M6-2b «Aggiungi date»: le visite nascono subito, con «Sì, ho avvisato il cliente». */
export async function addCareContractDatesAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await addCareContractDates(
      ctx,
      subscriptionId,
      formDataToObject(formData, ['customDates']),
    );
    return {
      revalidate: careSections(routes),
      success: generatedMessage('care.dates.added', result),
    };
  });
}

export async function endCareContractAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await endCareContract(ctx, subscriptionId, formDataToObject(formData));
    return {
      revalidate: careSections(routes),
      success: (t) =>
        t(result.ended ? 'care.contracts.endedNow' : 'care.contracts.endScheduled', {
          count: result.cancelled,
        }),
    };
  });
}

/** ADR-097 «Metti in pausa»: il servizio annulla le visite dei giorni di pausa. */
export async function pauseCareContractAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await pauseCareContract(ctx, subscriptionId, formDataToObject(formData));
    return {
      revalidate: careSections(routes),
      success: (t) => t('care.pause.paused', { count: result.cancelled }),
    };
  });
}

/** ADR-097 «Riprendi» o «Annulla la pausa»: le visite tornano con le regole del contratto. */
export async function resumeCareContractAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const result = await resumeCareContract(ctx, subscriptionId, formDataToObject(formData));
    return {
      revalidate: careSections(routes),
      success: generatedMessage(
        result.cancelledBeforeStart ? 'care.pause.cancelled' : 'care.pause.resumed',
        result,
      ),
    };
  });
}

export async function addCarePlantAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addCarePlant(ctx, subscriptionId, formDataToObject(formData));
    return {
      revalidate: routes.subscriptions.detail(subscriptionId),
      success: 'care.plants.added',
    };
  });
}

/** `subscriptionId` serve solo a ricaricare la pagina: la pianta si cerca dentro la fioreria. */
export async function updateCarePlantAction(
  slug: string,
  subscriptionId: string,
  plantId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateCarePlant(ctx, plantId, formDataToObject(formData));
    return {
      revalidate: routes.subscriptions.detail(subscriptionId),
      success: 'care.plants.updated',
    };
  });
}

export async function removeCarePlantAction(
  slug: string,
  subscriptionId: string,
  plantId: string,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeCarePlant(ctx, plantId);
    return {
      revalidate: routes.subscriptions.detail(subscriptionId),
      success: 'care.plants.removed',
    };
  });
}

// -----------------------------------------------------------------------------
// Visite extra e cotizaciones dal contratto (ADR-078, blocco 2b)
// -----------------------------------------------------------------------------

/**
 * "Visita extra": in un orario il modulo manda una scelta "AAAA-MM-GG_idFascia" (qui si separa),
 * a un'ora libera giorno, inizio e fine. Il servizio ricontrolla tutto e calcola il costo.
 */
export async function createCareExtraVisitAction(
  slug: string,
  subscriptionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const input = formDataToObject(formData);
    const placement = input.placement === 'TIME' ? 'TIME' : 'SLOT';
    const option = typeof input.option === 'string' ? input.option : '';
    const [date = '', slotId = ''] = option.split('_');
    await createCareExtraVisit(
      ctx,
      subscriptionId,
      placement === 'SLOT' ? { ...input, placement, date, slotId } : { ...input, placement },
    );
    return {
      revalidate: [...careSections(routes), routes.agenda.followUps()],
      success: 'care.extra.created',
    };
  });
}

/**
 * "Cotizar" dal contratto (o da un avviso): la cotización nasce in bozza, legata al contratto, e
 * si apre nell'editor. `purpose` e `followUpId` arrivano dal client: li ricontrolla il servizio.
 */
export async function createCareQuoteAction(
  slug: string,
  subscriptionId: string,
  purpose: string,
  followUpId: string | null,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const quote = await createCareQuote(ctx, subscriptionId, {
      purpose,
      followUpId: followUpId ?? '',
    });
    return {
      revalidate: [
        section(routes.subscriptions.list()),
        section(routes.quotes.list()),
        routes.agenda.followUps(),
      ],
      redirectTo: routes.quotes.detail(quote.id),
    };
  });
}
