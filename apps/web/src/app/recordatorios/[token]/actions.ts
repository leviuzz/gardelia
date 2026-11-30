'use server';

/**
 * «Ya no quiero este recordatorio» (M8-1, ADR-094). Pagina pubblica, senza sessione: il link arriva
 * dal client (legato con `.bind()`) e lo verifica il core (firma HMAC); persona e data vengono solo
 * dal link verificato.
 */
import { redirect } from 'next/navigation';
import { turnOffBuyerReminder } from '@floral/core';
import { serverEnv } from '@/lib/env';
import { reminderRoutes } from '@/lib/routes';

export async function turnOffReminderAction(token: string): Promise<void> {
  await turnOffBuyerReminder(serverEnv().BETTER_AUTH_SECRET, token);
  // Stessa pagina, che ora mostra la conferma (funziona anche senza JavaScript).
  redirect(reminderRoutes.page(token));
}
