/**
 * «Ya no quiero este resumen» con un clic dal riassunto del giorno della squadra (ADR-096, RFC 8058:
 * intestazioni List-Unsubscribe e List-Unsubscribe-Post): il programma di posta manda un POST, senza
 * pagina. Il link firmato è la sola prova richiesta. Un GET (anteprime dei link, scanner) non spegne
 * mai niente: porta alla pagina con il pulsante di conferma.
 */
import { logger, turnOffDailySummary } from '@floral/core';
import { serverEnv } from '@/lib/env';
import { dailySummaryOffRoutes } from '@/lib/routes';

export const dynamic = 'force-dynamic';

type Context = RouteContext<'/api/avisos/[token]'>;

export async function POST(_request: Request, { params }: Context): Promise<Response> {
  const { token } = await params;
  try {
    const info = await turnOffDailySummary(serverEnv().BETTER_AUTH_SECRET, token);
    return new Response(null, { status: info ? 200 : 404 });
  } catch (error) {
    logger.error({ err: error }, 'riassunto del giorno spento con un clic non riuscito');
    return new Response(null, { status: 500 });
  }
}

export async function GET(_request: Request, { params }: Context): Promise<Response> {
  const { token } = await params;
  return Response.redirect(new URL(dailySummaryOffRoutes.page(token), serverEnv().APP_URL), 303);
}
