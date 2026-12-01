import {
  ArrowLeft,
  Ban,
  Check,
  Coins,
  History,
  RotateCcw,
  Minus,
  ShieldCheck,
  Sparkles,
  Store,
  Users,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getPlatformShop } from '@floral/core/admin';
import {
  AI_CREDIT_GRANT_LIMITS,
  FEATURE_ENTITLEMENTS,
  PLAN_CODES,
  PLAN_EXTRA_USERS_MAX,
  PLATFORM_CREDIT_FEATURES,
  PLATFORM_NOTE_MAX_LENGTH,
  SUBSCRIPTION_STATUSES,
} from '@floral/domain';
import { PageHeader } from '@/components/page-header';
import { PlatformActiveBadge, PlatformShopBadges } from '@/components/platform/platform-badges';
import {
  StepUpDialog,
  StepUpSelect,
  StepUpTextField,
  StepUpTextarea,
} from '@/components/platform/step-up-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { orNotFound } from '@/lib/care-portal';
import { getPlatformContext, platformMetadata } from '@/lib/platform';
import { periodLastInstant, platformDateInputValue } from '@/lib/platform-ui';
import { platformRoutes } from '@/lib/routes';
import { PlatformLogRows } from '../../log-rows';
import {
  changeShopPlanAction,
  grantShopCreditsAction,
  reactivateShopAction,
  suspendShopAction,
} from './actions';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.shop.title');
}

/**
 * Pannello della piattaforma (ADR-099): la scheda di una fioreria, letta con la RLS accesa nel suo
 * contesto. Aprirla va nel registro (una volta ogni 10 minuti). Dati, piano e funzioni, crediti,
 * numeri, negozio, squadra e storia delle operazioni; le modifiche nei dialoghi del codice.
 */
export default async function PlatformShopPage({
  params,
}: PageProps<'/piattaforma/fiorerie/[tenantId]'>) {
  const { tenantId } = await params;
  const pctx = await getPlatformContext();
  const shop = await orNotFound(getPlatformShop(pctx, tenantId));
  const [t, tAll, format] = await Promise.all([
    getTranslations('platform'),
    getTranslations(),
    getFormatter(),
  ]);
  const date = (value: Date) => format.dateTime(value, { dateStyle: 'medium' });
  // Il mese dei crediti è quello della fioreria (`aiQuotaPeriod`), nel suo fuso.
  const shopDay = (value: Date) =>
    format.dateTime(value, { dateStyle: 'medium', timeZone: shop.timezone });
  const subscription = shop.plan.subscription;
  const now = new Date();
  const planName = (code: string) => tAll(`plans.names.${code}`);
  const yesNo = (value: boolean) => (value ? tAll('common.yes') : tAll('common.no'));
  const deletionPending = shop.status === 'ARCHIVED' && shop.deleteAfter !== null;
  const images = shop.imageCredits;
  // Utenti extra: valgono solo con un abbonamento ancora valido (ADR-102).
  const extraUsers = subscription?.grantsAccess ? subscription.extraUsers : 0;
  const noteField = (required: boolean, hint: string) => (
    <StepUpTextarea
      name="note"
      label={required ? t('shop.reasonLabel') : t('shop.noteLabel')}
      hint={hint}
      required={required}
      maxLength={PLATFORM_NOTE_MAX_LENGTH}
    />
  );

  return (
    <div className="space-y-6">
      <Link
        href={platformRoutes.shops()}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t('shops.title')}
      </Link>
      <PageHeader
        title={<span className="break-words">{shop.name}</span>}
        description={
          <span className="grid gap-2">
            <span className="font-mono text-xs break-all">{shop.slug}</span>
            <PlatformShopBadges
              status={shop.status}
              mode={shop.mode}
              deletionPending={deletionPending}
            />
          </span>
        }
      />

      <div className="flex flex-wrap gap-2" data-testid="platform-shop-actions">
        <StepUpDialog
          action={changeShopPlanAction.bind(null, shop.id)}
          trigger={
            <Button variant="outline">
              <Sparkles aria-hidden="true" />
              {t('shop.plan.change')}
            </Button>
          }
          title={t('shop.plan.title', { shop: shop.name })}
          summary={<p>{t('shop.plan.summary')}</p>}
          confirmLabel={t('shop.plan.confirm')}
        >
          <StepUpSelect
            name="planCode"
            label={t('shop.plan.planLabel')}
            options={PLAN_CODES.map((code) => ({ value: code, label: planName(code) }))}
            defaultValue={subscription?.planCode ?? shop.plan.planCode}
            required
          />
          <StepUpSelect
            name="status"
            label={t('shop.plan.statusLabel')}
            options={SUBSCRIPTION_STATUSES.map((status) => ({
              value: status,
              label: tAll(`plans.statuses.${status}`),
            }))}
            defaultValue={subscription?.status ?? 'PILOT'}
            required
          />
          <StepUpTextField
            name="until"
            type="date"
            label={t('shop.plan.untilLabel')}
            hint={t('shop.plan.untilHint')}
            min={platformDateInputValue(now)}
            defaultValue={
              subscription?.currentPeriodEnd && subscription.currentPeriodEnd > now
                ? platformDateInputValue(subscription.currentPeriodEnd)
                : undefined
            }
          />
          <StepUpTextField
            name="extraUsers"
            type="number"
            inputMode="numeric"
            label={t('shop.plan.extraUsersLabel')}
            hint={t('shop.plan.extraUsersHint')}
            min={0}
            max={PLAN_EXTRA_USERS_MAX}
            defaultValue={String(subscription?.extraUsers ?? 0)}
          />
          {noteField(false, t('shop.noteHint'))}
        </StepUpDialog>

        <StepUpDialog
          action={grantShopCreditsAction.bind(null, shop.id)}
          trigger={
            <Button variant="outline">
              <Coins aria-hidden="true" />
              {t('shop.credits.add')}
            </Button>
          }
          title={t('shop.credits.title', { shop: shop.name })}
          summary={<p>{t('shop.credits.summary')}</p>}
          confirmLabel={t('shop.credits.confirm')}
        >
          <StepUpSelect
            name="feature"
            label={t('shop.credits.featureLabel')}
            options={PLATFORM_CREDIT_FEATURES.map((feature) => ({
              value: feature,
              label: t(`shop.credits.features.${feature}`),
            }))}
            required
          />
          <StepUpTextField
            name="units"
            type="number"
            inputMode="numeric"
            label={t('shop.credits.unitsLabel')}
            min={AI_CREDIT_GRANT_LIMITS.min}
            max={AI_CREDIT_GRANT_LIMITS.max}
            required
          />
          {noteField(false, t('shop.noteHint'))}
        </StepUpDialog>

        {shop.status === 'ACTIVE' ? (
          <StepUpDialog
            action={suspendShopAction.bind(null, shop.id)}
            trigger={
              <Button variant="outline" className="text-destructive">
                <Ban aria-hidden="true" />
                {t('shop.suspend.action')}
              </Button>
            }
            title={t('shop.suspend.title', { shop: shop.name })}
            summary={
              <>
                <p>{t('shop.suspend.summary')}</p>
                <p>{t('shop.suspend.email')}</p>
              </>
            }
            confirmLabel={t('shop.suspend.confirm')}
            confirmVariant="destructive"
          >
            {noteField(true, t('shop.suspend.reasonHint'))}
          </StepUpDialog>
        ) : null}
        {shop.status === 'SUSPENDED' ? (
          <StepUpDialog
            action={reactivateShopAction.bind(null, shop.id)}
            trigger={
              <Button variant="outline">
                <RotateCcw aria-hidden="true" />
                {t('shop.reactivate.action')}
              </Button>
            }
            title={t('shop.reactivate.title', { shop: shop.name })}
            summary={<p>{t('shop.reactivate.summary')}</p>}
            confirmLabel={t('shop.reactivate.confirm')}
          >
            {noteField(false, t('shop.noteHint'))}
          </StepUpDialog>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Store className="size-4 text-primary" aria-hidden="true" />
              {t('shop.data.title')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <Item label={t('shop.data.legalName')} value={shop.legalName ?? '—'} />
              <Item label={t('shop.data.contactEmail')} value={shop.contactEmail ?? '—'} />
              <Item label={t('shop.data.contactPhone')} value={shop.contactPhone ?? '—'} />
              <Item
                label={t('shop.data.market')}
                value={`${shop.country} · ${shop.currency} · ${shop.timezone}`}
              />
              <Item label={t('shop.data.created')} value={date(shop.createdAt)} />
              {shop.deleteAfter ? (
                <Item label={t('shop.data.deleteAfter')} value={date(shop.deleteAfter)} />
              ) : null}
            </dl>
          </CardContent>
        </Card>

        <Card data-testid="platform-shop-plan">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" aria-hidden="true" />
              {t('shop.plan.cardTitle')}
            </CardTitle>
            <CardDescription>
              {shop.plan.allFeaturesIncluded ? t('shop.plan.allIncluded') : null}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <p className="text-base font-semibold">
              {t('shop.plan.effective', { plan: planName(shop.plan.planCode) })}
            </p>
            {subscription ? (
              <p className="text-muted-foreground">
                {t('shop.plan.subscription', {
                  plan: planName(subscription.planCode),
                  status: tAll(`plans.statuses.${subscription.status}`),
                })}{' '}
                {subscription.currentPeriodEnd
                  ? t('shop.plan.until', { date: date(subscription.currentPeriodEnd) })
                  : t('shop.plan.noEnd')}
                {subscription.grantsAccess ? null : ` · ${t('shop.plan.lapsed')}`}
              </p>
            ) : (
              <p className="text-muted-foreground">{t('shop.plan.none')}</p>
            )}
            <p data-testid="platform-shop-seats">
              {shop.seats.limit === null
                ? t('shop.plan.seatsUnlimited', { used: shop.seats.used })
                : t('shop.plan.seats', {
                    used: shop.seats.used,
                    limit: shop.seats.limit,
                    included: shop.plan.planEntitlements.includedUsers,
                    extra: extraUsers,
                  })}
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {FEATURE_ENTITLEMENTS.map((feature) => {
                const included = shop.plan.entitlements[feature];
                return (
                  <li key={feature}>
                    <Badge variant={included ? 'success' : 'muted'}>
                      {included ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />}
                      {t(`shop.plan.features.${feature}`)}
                      <span className="sr-only">
                        {' · '}
                        {included
                          ? tAll('plans.compare.included')
                          : tAll('plans.compare.notIncluded')}
                      </span>
                    </Badge>
                  </li>
                );
              })}
              <li>
                <Badge variant="outline">
                  {t('shop.plan.aiPerMonth', { count: shop.plan.entitlements.aiPreviewsPerMonth })}
                </Badge>
              </li>
            </ul>
          </CardContent>
        </Card>

        <Card data-testid="platform-shop-credits">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Coins className="size-4 text-primary" aria-hidden="true" />
              {t('shop.credits.cardTitle')}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <div className="grid gap-1">
              <p className="font-medium">{t('shop.credits.features.BOUQUET_PREVIEW')}</p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                <Item
                  label={t('shop.credits.included')}
                  value={t('shop.credits.usedOf', {
                    used: images.includedUsed,
                    limit: images.includedLimit,
                  })}
                />
                <Item label={t('shop.credits.extraGranted')} value={String(images.extraGranted)} />
                <Item label={t('shop.credits.extraUsed')} value={String(images.extraUsed)} />
                <Item label={t('shop.credits.remaining')} value={String(images.remaining)} />
                <Item
                  label={t('shop.credits.period')}
                  value={`${shopDay(images.periodStart)} – ${shopDay(periodLastInstant(images.periodEnd))}`}
                />
              </dl>
            </div>
            <div className="grid gap-1">
              <p className="font-medium">{t('shop.credits.features.PLANT_ASSISTANT')}</p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                <Item
                  label={t('shop.credits.purchased')}
                  value={String(shop.assistantCredits.purchased)}
                />
                <Item
                  label={t('shop.credits.allocated')}
                  value={String(shop.assistantCredits.allocated)}
                />
                <Item
                  label={t('shop.credits.available')}
                  value={String(shop.assistantCredits.available)}
                />
              </dl>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('shop.counts.title')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              <Item
                label={t('shop.counts.orders')}
                value={t('shop.counts.ordersValue', {
                  count: shop.counts.ordersLast30Days,
                  online: shop.counts.onlineOrdersLast30Days,
                })}
              />
              <Item label={t('shop.counts.customers')} value={String(shop.counts.customers)} />
              <Item label={t('shop.counts.catalog')} value={String(shop.counts.catalogItems)} />
              <Item label={t('shop.counts.care')} value={String(shop.counts.careContracts)} />
              <Item
                label={t('shop.counts.deliveries')}
                value={String(shop.counts.deliverySubscriptions)}
              />
            </dl>
            <div className="grid gap-1">
              <p className="font-medium">{t('shop.store.title')}</p>
              {shop.store ? (
                <ul className="flex flex-wrap gap-1.5">
                  <li>
                    <Badge variant={shop.store.published ? 'success' : 'muted'}>
                      {shop.store.published ? t('shops.storePublished') : t('shops.storeHidden')}
                    </Badge>
                  </li>
                  <li>
                    <Badge variant="outline">
                      {t('shop.store.orders', { value: yesNo(shop.store.ordersEnabled) })}
                    </Badge>
                  </li>
                  <li>
                    <Badge variant="outline">
                      {t('shop.store.designer', { value: yesNo(shop.store.designerEnabled) })}
                    </Badge>
                  </li>
                </ul>
              ) : (
                <p className="text-muted-foreground">{t('shop.store.none')}</p>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="size-4 text-primary" aria-hidden="true" />
            {t('shop.team.title')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y rounded-xl border text-sm" data-testid="platform-shop-team">
            {shop.team.map((member) => (
              <li key={member.membershipId} className="grid gap-1.5 p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={platformRoutes.person(member.userId)}
                    prefetch={false}
                    className="min-w-0 font-medium break-all hover:underline"
                  >
                    {member.email}
                  </Link>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant="secondary">{tAll(`roles.${member.role}`)}</Badge>
                    {member.status === 'SUSPENDED' ? (
                      <Badge variant="muted">{t('shop.team.deactivated')}</Badge>
                    ) : null}
                    {member.userStatus === 'SUSPENDED' ? (
                      <PlatformActiveBadge status="SUSPENDED" />
                    ) : null}
                  </span>
                </div>
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span className="break-words">{member.name}</span>
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="size-3.5" aria-hidden="true" />
                    {member.twoFactorEnabled ? t('twoFactorOn') : t('twoFactorOff')}
                  </span>
                  {member.emailVerified ? null : <span>{t('emailNotVerified')}</span>}
                </p>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <History className="size-4 text-primary" aria-hidden="true" />
            {t('shop.history.title')}
          </CardTitle>
          <CardDescription>{t('shop.history.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          {shop.history.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('shop.history.empty')}</p>
          ) : (
            <PlatformLogRows rows={shop.history} showShop={false} testId="platform-shop-history" />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Un dato della scheda: etichetta piccola e valore. */
function Item({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words">{value}</dd>
    </div>
  );
}
