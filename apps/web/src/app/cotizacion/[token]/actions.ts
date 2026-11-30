'use server';

/**
 * "Aceptar cotización" dal link pubblico (ADR-056). Pagina senza sessione: il token arriva dal
 * client (legato con .bind()) e lo verifica il core (firma, link attivo); la fioreria e il
 * preventivo vengono solo dal link verificato. Si accetta solo con un clic (POST): l'anteprima
 * automatica di un link in WhatsApp non accetta nulla.
 */
import { redirect } from 'next/navigation';
import { acceptPublicQuote } from '@floral/core';
import { serverEnv } from '@/lib/env';
import { orderMailDeps } from '@/lib/order-mail';
import { getRequestMeta } from '@/lib/request-meta';

export async function acceptQuoteAction(token: string): Promise<void> {
  // ADR-096: proprietari e gerenti ricevono l'email dell'accettazione (dopo il commit, una volta).
  await acceptPublicQuote(
    serverEnv().BETTER_AUTH_SECRET,
    token,
    await getRequestMeta(),
    orderMailDeps(),
  );
  // Stessa pagina, che ora mostra l'esito (funziona anche senza JavaScript).
  redirect(`/cotizacion/${encodeURIComponent(token)}`);
}
