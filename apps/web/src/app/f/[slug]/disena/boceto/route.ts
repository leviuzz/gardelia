/**
 * Il boceto del ramo disegnato in «Diseña tu ramo» (M9-1, ADR-092): solo per chi ha il conto (il
 * boceto è lavoro del server), con un tetto di richieste per persona. Il disegno è quello del cookie
 * della fioreria, rifatto dal core sugli articoli offerti di adesso; `?v=` cambia con il disegno,
 * così il browser tiene quello di prima per 5 minuti e non ne mostra uno vecchio.
 */
import { getStoreDesignerSketch } from '@floral/core';
import { privateImageResponse } from '@/lib/image-response';
import { readDesignCookie } from '@/lib/public-store';
import { requestWindow } from '@/lib/request-window';
import { getSession } from '@/lib/session';

/** Chi cambia il ramo ne vede qualche boceto al minuto; chi ripete la richiesta di continuo no. */
const allowSketch = requestWindow({ windowMs: 60_000, max: 30 });

export async function GET(
  _request: Request,
  { params }: RouteContext<'/f/[slug]/disena/boceto'>,
): Promise<Response> {
  const { slug } = await params;
  const session = await getSession();
  if (!session) return new Response(null, { status: 404 });
  if (!allowSketch(session.user.id)) return new Response(null, { status: 429 });
  const image = await getStoreDesignerSketch(
    // V1: chi compra è in Messico (primo mercato, D-02), come negli altri moduli del conto.
    { userId: session.user.id, country: 'MX' },
    slug,
    await readDesignCookie(),
  );
  if (!image) return new Response(null, { status: 404 });
  return privateImageResponse(image, { maxAgeSeconds: 300 });
}
