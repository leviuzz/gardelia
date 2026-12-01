import { getTranslations } from 'next-intl/server';
import type { PlatformTenantMode, PlatformTenantStatus } from '@floral/domain';
import { Badge } from '@/components/ui/badge';

const SHOP_STATUS_VARIANT = {
  ACTIVE: 'success',
  SUSPENDED: 'danger',
  ARCHIVED: 'muted',
} as const satisfies Record<PlatformTenantStatus, string>;

/** Lo stato di una fioreria nel pannello della piattaforma (ADR-099), con demo e eliminazione. */
export async function PlatformShopBadges({
  status,
  mode,
  deletionPending,
}: {
  readonly status: PlatformTenantStatus;
  readonly mode: PlatformTenantMode;
  readonly deletionPending: boolean;
}) {
  const t = await getTranslations('platform');
  return (
    <span className="flex flex-wrap gap-1.5" data-testid="platform-shop-status">
      <Badge variant={SHOP_STATUS_VARIANT[status]}>{t(`statuses.${status}`)}</Badge>
      {mode === 'DEMO' ? <Badge variant="warning">{t('modes.DEMO')}</Badge> : null}
      {deletionPending ? <Badge variant="outline">{t('shops.deletionPending')}</Badge> : null}
    </span>
  );
}

/** Lo stato di una persona (conto) o di una membership: attiva o sospesa. */
export async function PlatformActiveBadge({
  status,
  testId,
}: {
  readonly status: 'ACTIVE' | 'SUSPENDED';
  readonly testId?: string;
}) {
  const t = await getTranslations('platform');
  return (
    <Badge variant={status === 'ACTIVE' ? 'success' : 'danger'} data-testid={testId}>
      {t(`personStatuses.${status}`)}
    </Badge>
  );
}
