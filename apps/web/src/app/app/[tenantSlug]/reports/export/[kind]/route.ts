/**
 * «Scarica CSV» dei Report (ADR-103): la tabella principale di una scheda per Excel. Solo chi
 * gestisce (`reports:read`, controllato nel servizio); per gli altri, e per un tipo che non esiste,
 * la risposta è 404 come per lo ZIP della fioreria: non si rivela perché non si vede.
 */
import { ForbiddenError, exportReport, isReportExportKind } from '@floral/core';
import { getTenantContext } from '@/lib/tenant';

export async function GET(
  request: Request,
  { params }: RouteContext<'/app/[tenantSlug]/reports/export/[kind]'>,
): Promise<Response> {
  const { tenantSlug, kind } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!isReportExportKind(kind)) return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  try {
    const file = await exportReport(ctx, kind, {
      mes: query.get('mes') ?? undefined,
      ano: query.get('ano') ?? undefined,
    });
    return new Response(file.csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        // Il nome viene dal server (tipo e periodo): solo lettere, numeri, trattini e punti.
        'Content-Disposition': `attachment; filename="${file.fileName.replace(/[^a-z0-9.-]/gi, '')}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return new Response(null, { status: 404 });
    throw error;
  }
}
