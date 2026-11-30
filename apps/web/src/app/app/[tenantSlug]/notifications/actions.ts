'use server';

/**
 * «Le mie notifiche» (ADR-096): la persona collegata accende o spegne il suo riassunto del giorno.
 * Il servizio cambia solo la riga di chi è collegato (`ctx.membershipId`), mai quella di altri.
 */
import { updateMyNotificationSettings } from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { formDataToObject } from '@/lib/form-data';
import { runTenantAction } from '@/lib/tenant-action';

export async function updateNotificationsAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateMyNotificationSettings(ctx, formDataToObject(formData));
    return { revalidate: routes.notifications, success: 'notifications.saved' };
  });
}
