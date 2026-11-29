import { ArrowDown, ArrowUp, Gift } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getCatalogExtras, type CatalogItemDto, type TenantContext } from '@floral/core';
import { canHaveExtras } from '@floral/domain';
import { AvailabilityBadge } from '@/components/common/status-badges';
import { ActionButton } from '@/components/form/action-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import {
  addCatalogExtraAction,
  moveCatalogExtraAction,
  removeCatalogExtraAction,
} from '../actions';
import { AddExtraDialog, RemoveExtraButton } from './extras-forms';

/**
 * La sezione «Complementi» di un prodotto (M2-2, ADR-091): fino a 6 accessori o floreros da
 * proporre con un ramo, una pianta o dei fiori, nell'ordine della fioreria («Agregar complemento»,
 * le frecce e «Togli»). Chi compra vede solo quelli nel negozio. Su una misura dice che decide il
 * principale e porta lì.
 */
export async function ExtrasSection({
  ctx,
  item,
}: {
  readonly ctx: TenantContext;
  readonly item: CatalogItemDto;
}) {
  if (!canHaveExtras(item.type)) return null;
  const t = await getTranslations('catalog.extras');
  const tTypes = await getTranslations('catalog.types');
  const extras = await getCatalogExtras(ctx, item.id);
  if (extras.role === 'none') return null;
  // Senza complementi e senza permesso di scrivere non c'è niente da mostrare.
  if (extras.role === 'owner' && extras.extras.length === 0 && !extras.canWrite) return null;
  const routes = tenantRoutes(ctx.tenantSlug);
  const slug = ctx.tenantSlug;
  // Quelli che chi compra non vede: fuori dal negozio o archiviati, poi gli esauriti (la vetrina
  // mostra solo i complementi ordinabili).
  const hidden = extras.extras.filter((extra) => !extra.isOnline || extra.status !== 'ACTIVE');
  const soldOut = extras.extras.filter(
    (extra) => extra.isOnline && extra.status === 'ACTIVE' && !extra.shownInStore,
  );

  return (
    <Card data-testid="catalog-extras">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-display text-xl">
          <Gift className="size-5 text-primary" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('subtitle', { limit: extras.limit })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {extras.role === 'size' ? (
          <Alert variant="info" data-testid="catalog-extras-of-main">
            <AlertDescription>
              {t('sizeOf', { main: extras.owner.name })}{' '}
              <Link href={routes.catalog.item(extras.owner.id)} className="font-medium underline">
                {t('openMain')}
              </Link>
            </AlertDescription>
          </Alert>
        ) : extras.extras.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ol className="divide-y rounded-xl border px-4">
            {extras.extras.map((extra, index) => (
              <li key={extra.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <Link
                    href={routes.catalog.item(extra.id)}
                    className="font-medium break-words hover:underline"
                  >
                    {extra.name}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
                    <span className="tabular-nums">{money(extra.priceMinor, item.currency)}</span>
                    <Badge variant="outline">{tTypes(extra.type)}</Badge>
                    {extra.status === 'ARCHIVED' ? (
                      <Badge variant="muted">{t('archived')}</Badge>
                    ) : !extra.isOnline ? (
                      <Badge variant="warning">{t('notOnline')}</Badge>
                    ) : (
                      <AvailabilityBadge availability={extra.availability} />
                    )}
                  </div>
                </div>
                {extras.canWrite ? (
                  <div className="flex items-center gap-1">
                    <ActionButton
                      action={moveCatalogExtraAction.bind(null, slug, item.id, extra.id, 'earlier')}
                      variant="outline"
                      size="icon"
                      icon={<ArrowUp />}
                      disabled={index === 0}
                      aria-label={t('moveEarlier', { name: extra.name })}
                    />
                    <ActionButton
                      action={moveCatalogExtraAction.bind(null, slug, item.id, extra.id, 'later')}
                      variant="outline"
                      size="icon"
                      icon={<ArrowDown />}
                      disabled={index === extras.extras.length - 1}
                      aria-label={t('moveLater', { name: extra.name })}
                    />
                    <RemoveExtraButton
                      action={removeCatalogExtraAction.bind(null, slug, item.id, extra.id)}
                      name={extra.name}
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        )}

        {hidden.length > 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('hiddenCount', { count: hidden.length })}
          </p>
        ) : null}
        {soldOut.length > 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="catalog-extras-sold-out">
            {t('soldOutCount', { count: soldOut.length })}
          </p>
        ) : null}

        {extras.canAdd ? (
          extras.candidates.length > 0 ? (
            <AddExtraDialog
              action={addCatalogExtraAction.bind(null, slug, item.id)}
              candidates={extras.candidates.map((candidate) => ({
                id: candidate.id,
                name: candidate.name,
                type: tTypes(candidate.type),
              }))}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{t('noCandidates')}</p>
          )
        ) : extras.role === 'owner' && extras.canWrite && extras.extras.length >= extras.limit ? (
          <p className="text-sm text-muted-foreground">{t('full', { limit: extras.limit })}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
