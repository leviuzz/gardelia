import 'server-only';

/**
 * Risposta per un'immagine privata servita dall'app (foto del catalogo, Mis ramos, anteprime
 * AI). Il file di un ID non cambia mai: cache privata del browser, mai condivisa.
 */
export function privateImageResponse(
  image: { bytes: Uint8Array; contentType: string },
  options: {
    readonly downloadName?: string;
    /**
     * Secondi di cache del browser. Di default un giorno (il file di un ID non cambia); la pagina
     * del cliente (ADR-084) ne usa pochi, così una revoca dell'accesso vale presto.
     */
    readonly maxAgeSeconds?: number;
  } = {},
): Response {
  const extension =
    image.contentType === 'image/png' ? 'png' : image.contentType === 'image/webp' ? 'webp' : 'jpg';
  return new Response(Buffer.from(image.bytes), {
    headers: {
      'Content-Type': image.contentType,
      'Cache-Control':
        options.maxAgeSeconds === undefined
          ? 'private, max-age=86400, immutable'
          : `private, max-age=${options.maxAgeSeconds}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      // Nome del file per "Descargar": solo lettere, numeri e trattini.
      ...(options.downloadName
        ? {
            'Content-Disposition': `attachment; filename="${options.downloadName.replace(/[^a-z0-9-]/gi, '')}.${extension}"`,
          }
        : {}),
    },
  });
}

/** Secondi in cui la rete di Vercel tiene una foto pubblica della vetrina (R3, ADR-101, PROPOSTO). */
export const PUBLIC_STORE_IMAGE_CDN_SECONDS = 3600;

/**
 * Foto pubbliche della vetrina (logo, copertina, prodotti, servizi, «Diseña tu ramo»): come le altre
 * per il browser, e in più la rete di Vercel le tiene un'ora (R3, ADR-101), così chi apre la
 * vetrina le riceve da vicino e senza passare dal database. `Vercel-CDN-Cache-Control` vale solo
 * per Vercel e prevale su `private` (che resta per tutte le altre cache). Il prezzo: una foto tolta
 * o una tienda ritirata o sospesa restano raggiungibili al più un'ora per chi ha già l'indirizzo
 * (`docs/RUNBOOK.md`: svuotare la cache di Vercel). Solo per rotte senza sessione né cookie: la
 * stessa risposta per tutti (lo controlla `test/conventions.test.ts`).
 */
export function publicStoreImageResponse(image: {
  bytes: Uint8Array;
  contentType: string;
}): Response {
  const response = privateImageResponse(image);
  response.headers.set('Vercel-CDN-Cache-Control', `max-age=${PUBLIC_STORE_IMAGE_CDN_SECONDS}`);
  return response;
}

/** `?size=thumb` → miniatura; qualsiasi altro valore → versione grande. */
export function photoVariant(request: Request): 'thumb' | 'full' {
  return new URL(request.url).searchParams.get('size') === 'thumb' ? 'thumb' : 'full';
}

const CATALOG_PHOTO_VARIANTS = ['thumb', 'full', 'cutout', 'cutout-thumb'] as const;

/**
 * Foto del catalogo: anche `?size=cutout` / `cutout-thumb` (versione senza fondo, ADR-033).
 * Valori sconosciuti → versione grande.
 */
export function catalogPhotoVariant(request: Request): (typeof CATALOG_PHOTO_VARIANTS)[number] {
  const size = new URL(request.url).searchParams.get('size');
  return CATALOG_PHOTO_VARIANTS.find((variant) => variant === size) ?? 'full';
}

export const notFoundResponse = () => new Response('Not found', { status: 404 });
