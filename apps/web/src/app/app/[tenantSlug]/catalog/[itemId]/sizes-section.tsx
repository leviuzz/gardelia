import { Layers } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getCatalogSizes, type CatalogItemDto, type TenantContext } from '@floral/core';
import { isSizeItemType } from '@floral/domain';
import { AvailabilityBadge } from '@/components/common/status-badges';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { addCatalogSizeAction, removeCatalogSizeAction, renameCatalogSizeAction } from '../actions';
import { AddSizeDialog, RemoveSizeButton, RenameSizeDialog } from './size-forms';

/**
 * La sezione delle misure di un prodotto (M2-1, ADR-091): il gruppo con i prezzi, «Aggiungi una
 * misura», «Cambia nome» e «Togli dalle misure». Su una misura dice di chi è e porta al principale,
 * che decide nome, negozio e occasioni.
 */
export async function SizesSection({
  ctx,
  item,
}: {
  readonly ctx: TenantContext;
  readonly item: CatalogItemDto;
}) {
  if (!isSizeItemType(item.type)) return null;
  const t = await getTranslations('catalog.sizes');
  const sizes = await getCatalogSizes(ctx, item.id);
  const routes = tenantRoutes(ctx.tenantSlug);
  const slug = ctx.tenantSlug;
  const { main } = sizes;
  // Senza tamaños e senza permesso di scrivere non c'è niente da mostrare.
  if (sizes.role === 'standalone' && !sizes.canWrite) return null;
  const rows = [main, ...sizes.sizes].sort((a, b) => a.priceMinor - b.priceMinor);

  return (
    <Card data-testid="catalog-sizes">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-display text-xl">
          <Layers className="size-5 text-primary" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('subtitle')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {sizes.role === 'size' ? (
          <Alert variant="info" data-testid="catalog-size-of">
            <AlertDescription>
              {t('sizeOf', { label: item.sizeLabel ?? '', main: main.name })}{' '}
              <Link href={routes.catalog.item(main.id)} className="font-medium underline">
                {t('openMain')}
              </Link>
            </AlertDescription>
          </Alert>
        ) : null}

        {sizes.role === 'standalone' ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="divide-y rounded-xl border px-4">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {row.id === item.id ? (
                      row.sizeLabel
                    ) : (
                      <Link href={routes.catalog.item(row.id)} className="hover:underline">
                        {row.sizeLabel}
                      </Link>
                    )}
                    {row.id === main.id ? (
                      <Badge variant="secondary" className="ml-2">
                        {t('mainBadge')}
                      </Badge>
                    ) : null}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
                    <span className="tabular-nums">{money(row.priceMinor, item.currency)}</span>
                    <AvailabilityBadge availability={row.availability} />
                  </div>
                </div>
                {sizes.canWrite ? (
                  <div className="flex items-center gap-1">
                    <RenameSizeDialog
                      action={renameCatalogSizeAction.bind(null, slug, row.id)}
                      current={row.sizeLabel ?? ''}
                    />
                    {row.id !== main.id ? (
                      <RemoveSizeButton
                        action={removeCatalogSizeAction.bind(null, slug, row.id)}
                        name={row.name}
                      />
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {sizes.archivedSizes.length > 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('archivedCount', { count: sizes.archivedSizes.length })}
          </p>
        ) : null}

        {sizes.canAdd ? (
          <AddSizeDialog
            action={addCatalogSizeAction.bind(null, slug, main.id)}
            needsMainLabel={main.sizeLabel === null}
            candidates={sizes.linkCandidates}
          />
        ) : sizes.canWrite && sizes.role !== 'size' && main.status === 'ACTIVE' ? (
          <p className="text-sm text-muted-foreground">{t('full', { limit: sizes.limit })}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
