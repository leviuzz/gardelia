'use server';

/**
 * «Mis fechas especiales» (M8-1, ADR-094). Chi compra arriva SOLO dalla sessione
 * (`runBuyerAction`); l'ID di una data legato con `.bind()` viene dal browser e il servizio lo cerca
 * solo fra quelle della persona (RLS per utente): quello di un'altra persona risponde 404.
 */
import { addBuyerOccasion, removeBuyerOccasion, updateBuyerOccasion } from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { runBuyerAction } from '@/lib/buyer';
import { formDataToObject } from '@/lib/form-data';
import { accountRoutes } from '@/lib/routes';

export async function addBuyerOccasionAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await addBuyerOccasion(ctx, formDataToObject(formData));
      return {
        revalidate: [accountRoutes.dates, accountRoutes.home],
        success: 'account.dates.added',
      };
    },
    { next: accountRoutes.dates },
  );
}

export async function updateBuyerOccasionAction(
  occasionId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await updateBuyerOccasion(ctx, occasionId, formDataToObject(formData));
      return { revalidate: accountRoutes.dates, success: 'account.dates.updated' };
    },
    { next: accountRoutes.dates },
  );
}

export async function removeBuyerOccasionAction(
  occasionId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runBuyerAction(
    async ({ ctx }) => {
      await removeBuyerOccasion(ctx, occasionId);
      return {
        revalidate: [accountRoutes.dates, accountRoutes.home],
        success: 'account.dates.removed',
      };
    },
    { next: accountRoutes.dates },
  );
}
