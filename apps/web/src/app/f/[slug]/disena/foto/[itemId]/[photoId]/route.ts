/**
 * Foto di un articolo offerto in «Diseña tu ramo» (M9-1, ADR-092): solo articoli con il consenso
 * della fioreria, attivi, di una tienda pubblicata con «Disegna il tuo ramo» acceso. Niente
 * sessione: il servizio ricontrolla tutto.
 */
import { getStoreDesignerItemPhoto } from '@floral/core';
import { photoVariant, publicStoreImageResponse } from '@/lib/image-response';

export async function GET(
  request: Request,
  { params }: RouteContext<'/f/[slug]/disena/foto/[itemId]/[photoId]'>,
): Promise<Response> {
  const { slug, itemId, photoId } = await params;
  const image = await getStoreDesignerItemPhoto(slug, itemId, photoId, photoVariant(request));
  if (!image) return new Response(null, { status: 404 });
  return publicStoreImageResponse(image);
}
