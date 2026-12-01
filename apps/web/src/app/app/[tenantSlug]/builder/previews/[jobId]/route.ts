/**
 * Immagine di un'anteprima AI: servita solo a chi è membro della fioreria proprietaria e ha il
 * piano con il Builder. Mai URL pubblici dell'archivio. `?size=thumb` la miniatura per l'elenco dei
 * disegni e «Tutte le versioni» (ADR-098), `?download=1` la scarica. Regole comuni:
 * lib/private-image-route.ts.
 */
import { getAiPreviewImage } from '@floral/core';
import { photoVariant } from '@/lib/image-response';
import { privateImageRoute } from '@/lib/private-image-route';

export const GET = privateImageRoute<RouteContext<'/app/[tenantSlug]/builder/previews/[jobId]'>>(
  (ctx, { jobId }, request) => getAiPreviewImage(ctx, jobId, photoVariant(request)),
  {
    downloadName: (request) =>
      new URL(request.url).searchParams.get('download') === '1' ? 'ramo' : undefined,
  },
);
