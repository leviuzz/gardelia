'use server';

/**
 * «Ya no quiero este resumen» (ADR-096). Pagina pubblica, senza sessione: il link arriva dal client
 * (legato con `.bind()`) e lo verifica il core (firma HMAC); fioreria e persona vengono solo dal
 * link verificato.
 */
import { redirect } from 'next/navigation';
import { turnOffDailySummary } from '@floral/core';
import { serverEnv } from '@/lib/env';
import { getRequestMeta } from '@/lib/request-meta';
import { dailySummaryOffRoutes } from '@/lib/routes';

export async function turnOffDailySummaryAction(token: string): Promise<void> {
  await turnOffDailySummary(serverEnv().BETTER_AUTH_SECRET, token, await getRequestMeta());
  // Stessa pagina, che ora mostra la conferma (funziona anche senza JavaScript).
  redirect(dailySummaryOffRoutes.page(token));
}
