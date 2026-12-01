import { Flower } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import {
  getEntitlements,
  hasPermission,
  type CatalogItemDto,
  type TenantContext,
} from '@floral/core';
import { BRAND, designerItemAccess, designerItemProblem, isDesignerItemType } from '@floral/domain';
import { ActionButton } from '@/components/form/action-button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { upgradePlanCode } from '@/lib/plan-tiers';
import { tenantRoutes } from '@/lib/routes';
import { setItemInDesignerAction } from '../actions';

/**
 * «Disegna il tuo ramo» nella pagina di un fiore, verde, carta, vaso o accessorio (M9-1, ADR-092):
 * il consenso dell'articolo, con il prezzo per pezzo che chi compra vedrà. Se l'articolo non si può
 * offrire (senza foto, una misura, archiviato) lo dice. Solo con il Designer di bouquet nel piano;
 * senza «Disegna il tuo ramo» nel livello (ADR-102) un articolo già offerto si può solo togliere.
 */
export async function DesignerSection({
  ctx,
  item,
}: {
  readonly ctx: TenantContext;
  readonly item: CatalogItemDto;
}) {
  if (!isDesignerItemType(item.type)) return null;
  const entitlements = await getEntitlements(ctx);
  // Fuori dal livello: niente «Offri»; un articolo già offerto si toglie (come le Impostazioni).
  const access = designerItemAccess({ ...entitlements, isDesignerOnline: item.isDesignerOnline });
  if (access === 'none') return null;
  const t = await getTranslations('catalog.designer');
  const tAll = await getTranslations();
  const missingPlan =
    access === 'withdrawOnly' ? await upgradePlanCode(ctx, 'storefrontDesigner') : null;
  const canWrite = hasPermission(ctx, 'catalog:write');
  const routes = tenantRoutes(ctx.tenantSlug);
  const problem = designerItemProblem({
    type: item.type,
    status: item.status,
    sizeOfItemId: item.sizeOf?.id ?? null,
    photoCount: item.coverPhotoId ? 1 : 0,
  });

  return (
    <Card data-testid="catalog-designer">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 font-display text-xl">
          <Flower className="size-5 text-primary" aria-hidden="true" />
          {t('title')}
          {item.isDesignerOnline ? (
            <Badge variant="success">{t('offeredBadge')}</Badge>
          ) : (
            <Badge variant="secondary">{t('notOfferedBadge')}</Badge>
          )}
        </CardTitle>
        <CardDescription>{t('subtitle')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {missingPlan ? (
          <p className="text-sm text-muted-foreground" data-testid="catalog-designer-plan">
            {t('planMissing', {
              plan: `${BRAND.productName} ${tAll(`plans.names.${missingPlan}`)}`,
            })}
          </p>
        ) : null}
        {!item.isDesignerOnline && problem ? (
          <p className="text-sm text-muted-foreground" data-testid="catalog-designer-problem">
            {t(`problem.${problem}`)}
          </p>
        ) : null}
        {canWrite && (item.isDesignerOnline || problem === null) ? (
          <ActionButton
            action={setItemInDesignerAction.bind(
              null,
              ctx.tenantSlug,
              item.id,
              !item.isDesignerOnline,
            )}
            variant={item.isDesignerOnline ? 'outline' : 'default'}
            icon={<Flower />}
          >
            {item.isDesignerOnline ? t('withdraw') : t('offer')}
          </ActionButton>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {t('priceVisible')}{' '}
          <Link
            href={`${routes.settings.store}#store-designer`}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {t('settingsLink')}
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
