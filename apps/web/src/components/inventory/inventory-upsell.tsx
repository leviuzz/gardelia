import 'server-only';
import { getTranslations } from 'next-intl/server';
import { hasPermission, type TenantContext } from '@floral/core';
import { BRAND } from '@floral/domain';
import { PlanUpsell } from '@/components/plan-upsell';
import { upgradePlanCode } from '@/lib/plan-tiers';
import { tenantRoutes } from '@/lib/routes';

/** Invito all'upgrade dell'inventario (piano senza `inventory`): mai una funzione finta. */
export async function InventoryUpsell({ ctx }: { ctx: TenantContext }) {
  const t = await getTranslations();
  const canSeePlan = hasPermission(ctx, 'billing:read');
  const plan = await upgradePlanCode(ctx, 'inventory');
  return (
    <PlanUpsell
      title={t('inventory.upsell.title', {
        plan: `${BRAND.productName} ${t(`plans.names.${plan}`)}`,
      })}
      body={t('inventory.upsell.body')}
      hint={canSeePlan ? t('inventory.upsell.ownerHint') : t('inventory.upsell.teamHint')}
      planHref={canSeePlan ? tenantRoutes(ctx.tenantSlug).settings.plan : undefined}
      planLabel={t('inventory.upsell.seePlan')}
    />
  );
}
