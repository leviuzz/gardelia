/**
 * M6-2b «Date scelte a mano»: le fasce di un giorno con il posto di adesso, per il calendario del
 * modulo del contratto, di «Aggiungi date» e della proposta di altre date a una prenotazione. Solo
 * lettura; chi non può scrivere i contratti (o un contratto di un'altra fioreria) riceve 404.
 */
import {
  ForbiddenError,
  NotFoundError,
  PlanRequiredError,
  previewCareDateSlots,
} from '@floral/core';
import { getTenantContext } from '@/lib/tenant';

export async function GET(
  request: Request,
  { params }: RouteContext<'/app/[tenantSlug]/subscriptions/date-slots'>,
): Promise<Response> {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  const query = new URL(request.url).searchParams;
  try {
    const result = await previewCareDateSlots(ctx, {
      date: query.get('date'),
      seats: query.get('seats'),
      subscriptionId: query.get('subscription'),
    });
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (
      error instanceof ForbiddenError ||
      error instanceof NotFoundError ||
      error instanceof PlanRequiredError
    ) {
      return new Response(null, { status: 404 });
    }
    throw error;
  }
}
