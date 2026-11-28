/**
 * La foto di un messaggio di una richiesta (M5-2, ADR-089; `?size=thumb` per la miniatura): solo per
 * chi vede le richieste della fioreria, e solo finché non è tolta né cancellata. Mai URL pubblici.
 * Regole comuni: lib/private-image-route.ts.
 */
import { getServiceRequestMessagePhotoImage } from '@floral/core';
import { photoVariant } from '@/lib/image-response';
import { privateImageRoute } from '@/lib/private-image-route';

export const GET = privateImageRoute<
  RouteContext<'/app/[tenantSlug]/requests/[requestId]/messages/photos/[messageId]'>
>((ctx, { requestId, messageId }, request) =>
  getServiceRequestMessagePhotoImage(ctx, requestId, messageId, photoVariant(request)),
);
