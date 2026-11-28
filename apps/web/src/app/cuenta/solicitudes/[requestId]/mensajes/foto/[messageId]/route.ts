/**
 * La foto di un messaggio della propria richiesta (M5-2, ADR-089; `?size=thumb` per la miniatura):
 * solo con la sessione e la richiesta sua (404 altrimenti), mai una foto tolta o cancellata. Cache
 * breve, come le foto dei messaggi degli ordini.
 */
import { NotFoundError, getBuyerServiceRequestMessagePhoto } from '@floral/core';
import { photoVariant, privateImageResponse } from '@/lib/image-response';
import { getSession } from '@/lib/session';

export async function GET(
  request: Request,
  { params }: RouteContext<'/cuenta/solicitudes/[requestId]/mensajes/foto/[messageId]'>,
): Promise<Response> {
  const { requestId, messageId } = await params;
  const session = await getSession();
  if (!session) return new Response(null, { status: 404 });
  try {
    const image = await getBuyerServiceRequestMessagePhoto(
      { userId: session.user.id, country: 'MX' },
      requestId,
      messageId,
      photoVariant(request),
    );
    return privateImageResponse(image, { maxAgeSeconds: 300 });
  } catch (error) {
    if (error instanceof NotFoundError) return new Response(null, { status: 404 });
    throw error;
  }
}
