/**
 * Il boceto del ramo disegnato in «Diseña tu ramo» (M9-1, ADR-092): solo per chi ha il conto (il
 * boceto è lavoro del server). Il disegno è quello del cookie della fioreria, rifatto dal core sugli
 * articoli offerti di adesso; `?v=` cambia con il disegno, così il browser non ne mostra uno vecchio.
 */
import { getStoreDesignerSketch } from '@floral/core';
import { privateImageResponse } from '@/lib/image-response';
import { readDesignCookie } from '@/lib/public-store';
import { getSession } from '@/lib/session';

export async function GET(
  _request: Request,
  { params }: RouteContext<'/f/[slug]/disena/boceto'>,
): Promise<Response> {
  const { slug } = await params;
  const session = await getSession();
  if (!session) return new Response(null, { status: 404 });
  const image = await getStoreDesignerSketch(
    // V1: chi compra è in Messico (primo mercato, D-02), come negli altri moduli del conto.
    { userId: session.user.id, country: 'MX' },
    slug,
    await readDesignCookie(),
  );
  if (!image) return new Response(null, { status: 404 });
  return privateImageResponse(image, { maxAgeSeconds: 300 });
}
