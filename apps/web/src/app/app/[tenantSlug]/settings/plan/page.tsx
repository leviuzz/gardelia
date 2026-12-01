import {
  ArrowLeft,
  Check,
  Clock,
  Coins,
  Info,
  Lock,
  MessageCircle,
  Minus,
  TriangleExclamationPoint,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import {
  getAiQuota,
  getTeamSeats,
  getTenantPlan,
  hasPermission,
  isAiPreviewAvailable,
} from '@floral/core';
import {
  BRAND,
  lowestPlanWith,
  type FeatureEntitlement,
  type PlanCode,
  type PlanEntitlements,
} from '@floral/domain';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { aiCreditsWhatsappLink, platformWhatsappLink } from '@/lib/platform-contact';
import { planCatalog } from '@/lib/plan-tiers';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('plans');
  return { title: t('title') };
}

type FeatureState = 'included' | 'upgrade' | 'soon' | 'credits';

/** Le funzioni a interruttore nell'ordine della pagina e del confronto (ADR-102). */
const TIER_FEATURES: readonly FeatureEntitlement[] = [
  'inventory',
  'floralCare',
  'bouquetBuilder',
  'storefrontDesigner',
];

export default async function PlanPage({ params }: PageProps<'/app/[tenantSlug]/settings/plan'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'billing:read')) return <Forbidden />;
  const [plan, catalog, seats] = await Promise.all([
    getTenantPlan(ctx),
    planCatalog(ctx),
    getTeamSeats(ctx),
  ]);
  const t = await getTranslations();
  const format = await getFormatter();
  const subscription = plan.subscription;
  const tierName = (code: string) => t(`plans.names.${code as PlanCode}`);
  const planName = (code: string) => `${BRAND.productName} ${tierName(code)}`;
  const featureTitle = (feature: FeatureEntitlement) =>
    feature === 'inventory'
      ? t('inventory.planFeature.title')
      : t(`plans.features.${feature}.title`);
  const featureBody = (feature: FeatureEntitlement) =>
    feature === 'inventory' ? t('inventory.planFeature.body') : t(`plans.features.${feature}.body`);
  const upgradeTo = (feature: FeatureEntitlement) =>
    t('plans.featureStates.upgrade', {
      plan: tierName(lowestPlanWith(feature, catalog) ?? 'PREMIUM'),
    });

  // Fase di prova o «Pilota» (D-29, ADR-102): tutte le funzioni; le immagini con i crediti.
  const tester = plan.allFeaturesIncluded;
  const pilot = subscription?.grantsAccess === true && subscription.status === 'PILOT';
  // Utenti extra: valgono solo con un abbonamento ancora valido.
  const extraUsers = subscription?.grantsAccess ? subscription.extraUsers : 0;
  // Le anteprime AI compaiono come incluse solo quando funzionano davvero (provider attivo).
  const aiLive = isAiPreviewAvailable();
  const aiIncluded = plan.entitlements.bouquetBuilder && plan.entitlements.aiPreviewsPerMonth > 0;
  const aiQuota = aiLive && (aiIncluded || tester) ? await getAiQuota(ctx) : null;
  const firstWithImages = catalog.find(
    (tier) => tier.entitlements.bouquetBuilder && tier.entitlements.aiPreviewsPerMonth > 0,
  );
  const aiState: FeatureState = !aiLive
    ? 'soon'
    : tester
      ? 'credits'
      : aiIncluded
        ? 'included'
        : 'upgrade';
  const aiBody = !aiLive
    ? t('plans.features.aiPreviewsSoon.body')
    : tester
      ? t('plans.tester.aiBody')
      : t('plans.features.aiPreviews.body', {
          count: aiIncluded
            ? plan.entitlements.aiPreviewsPerMonth
            : (firstWithImages?.entitlements.aiPreviewsPerMonth ?? 0),
        });
  const creditsLink = tester
    ? aiCreditsWhatsappLink(t('plans.creditsWhatsappText', { shop: ctx.tenantName }))
    : null;
  const changeLink = platformWhatsappLink(
    t('plans.compare.whatsappText', { shop: ctx.tenantName }),
  );

  const features: {
    key: string;
    state: FeatureState;
    title?: string;
    body?: string;
    /** «Nel Profesional»: il livello più basso che la include, per lo stato `upgrade`. */
    upgrade?: string;
  }[] = [
    { key: 'catalog', state: 'included' },
    { key: 'customersQuotes', state: 'included' },
    { key: 'orders', state: 'included' },
    {
      key: 'team',
      state: 'included',
      body:
        seats.limit === null
          ? t('plans.features.teamUnlimited.body')
          : t('plans.features.teamLimit.body', { limit: seats.limit, used: seats.used }),
    },
    ...TIER_FEATURES.map((feature) => ({
      key: feature,
      state: (plan.entitlements[feature] ? 'included' : 'upgrade') as FeatureState,
      title: featureTitle(feature),
      body: featureBody(feature),
      upgrade: upgradeTo(feature),
    })),
    {
      key: 'aiPreviews',
      state: aiState,
      body: aiBody,
      upgrade: t('plans.featureStates.upgrade', {
        plan: tierName(firstWithImages?.code ?? 'PREMIUM'),
      }),
    },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={tenantRoutes(ctx.tenantSlug).settings.general}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t('settings.title')}
      </Link>
      <PageHeader title={t('plans.title')} description={t('plans.subtitle')} />

      {!tester && subscription && !subscription.grantsAccess ? (
        <Alert variant="warning">
          <TriangleExclamationPoint aria-hidden="true" />
          <AlertDescription>
            {t('plans.lapsed', {
              plan: planName(subscription.planCode),
              fallback: planName(plan.planCode),
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        {tester ? (
          <CardHeader>
            <CardDescription>
              {pilot ? t('plans.pilotLabel') : t('plans.tester.label')}
            </CardDescription>
            <CardTitle className="font-display text-2xl">
              <span data-testid="current-plan">{t('plans.tester.title')}</span>
            </CardTitle>
            <CardDescription>
              {t('plans.tester.body', { product: BRAND.productName })}
            </CardDescription>
          </CardHeader>
        ) : (
          <CardHeader>
            <CardDescription>{t('plans.current')}</CardDescription>
            <CardTitle className="flex flex-wrap items-center gap-3 font-display text-2xl">
              <span data-testid="current-plan">{planName(plan.planCode)}</span>
              {subscription?.grantsAccess ? (
                <Badge variant="accent" className="font-sans">
                  {t(`plans.statuses.${subscription.status}`)}
                </Badge>
              ) : null}
            </CardTitle>
            <CardDescription>
              {subscription?.grantsAccess
                ? subscription.currentPeriodEnd
                  ? t('plans.validUntil', {
                      date: format.dateTime(subscription.currentPeriodEnd, {
                        dateStyle: 'long',
                        timeZone: ctx.timezone,
                      }),
                    })
                  : t('plans.noEndDate')
                : t('plans.defaultPlan')}
            </CardDescription>
          </CardHeader>
        )}
        <CardContent>
          <ul className="divide-y rounded-xl border">
            {features.map((feature) => (
              <li
                key={feature.key}
                className="flex items-start gap-3 px-4 py-3"
                data-testid={`plan-feature-${feature.key}`}
              >
                <span
                  className={
                    feature.state === 'included'
                      ? 'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-success text-white'
                      : 'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground'
                  }
                  aria-hidden="true"
                >
                  {feature.state === 'included' ? (
                    <Check className="size-3.5" />
                  ) : feature.state === 'upgrade' ? (
                    <Lock className="size-3" />
                  ) : feature.state === 'credits' ? (
                    <Coins className="size-3" />
                  ) : (
                    <Clock className="size-3" />
                  )}
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">
                    {feature.title ?? t(`plans.features.${feature.key}.title`)}
                  </p>
                  <p className="text-muted-foreground">
                    {feature.body ?? t(`plans.features.${feature.key}.body`)}
                  </p>
                </div>
                <Badge
                  variant={
                    feature.state === 'included'
                      ? 'success'
                      : feature.state === 'upgrade' || feature.state === 'credits'
                        ? 'outline'
                        : 'muted'
                  }
                >
                  {feature.state === 'upgrade'
                    ? feature.upgrade
                    : t(`plans.featureStates.${feature.state}`)}
                </Badge>
              </li>
            ))}
          </ul>
          {aiQuota ? (
            <div
              className="mt-4 space-y-1 rounded-xl bg-muted/40 p-4 text-sm"
              data-testid="ai-usage"
            >
              {aiQuota.includedLimit > 0 ? (
                <p className="font-medium">
                  {t('plans.aiUsage', { used: aiQuota.includedUsed, limit: aiQuota.includedLimit })}
                </p>
              ) : null}
              {aiQuota.includedLimit === 0 ? (
                <p className="font-medium">
                  {t('plans.credits', { count: aiQuota.extraRemaining })}
                </p>
              ) : aiQuota.extraRemaining > 0 ? (
                <p className="text-muted-foreground">
                  {t('plans.aiExtra', { count: aiQuota.extraRemaining })}
                </p>
              ) : null}
              {tester ? (
                creditsLink ? (
                  <Button asChild variant="outline" size="sm" className="mt-2">
                    <a href={creditsLink} target="_blank" rel="noopener noreferrer">
                      <MessageCircle />
                      {t('plans.creditsWhatsapp')}
                    </a>
                  </Button>
                ) : (
                  <p className="text-muted-foreground">
                    {t('plans.creditsNoContact', { product: BRAND.productName })}
                  </p>
                )
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card data-testid="plan-compare">
        <CardHeader>
          <CardTitle>{t('plans.compare.title')}</CardTitle>
          <CardDescription>
            {t('plans.compare.description', { product: BRAND.productName })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="grid gap-3 md:grid-cols-3">
            {catalog.map((tier) => (
              <TierCard
                key={tier.code}
                name={planName(tier.code)}
                code={tier.code}
                entitlements={tier.entitlements}
                current={!tester && plan.planCode === tier.code}
                labels={{
                  current: t('plans.compare.current'),
                  all: t('plans.compare.all'),
                  included: t('plans.compare.included'),
                  notIncluded: t('plans.compare.notIncluded'),
                  users: t('plans.compare.users', { count: tier.entitlements.includedUsers }),
                  extraUsers:
                    !tester && plan.planCode === tier.code && extraUsers > 0
                      ? t('plans.compare.extraUsers', { count: extraUsers })
                      : null,
                  images: t('plans.compare.images', {
                    count: tier.entitlements.aiPreviewsPerMonth,
                  }),
                  feature: featureTitle,
                }}
              />
            ))}
          </ul>
          {changeLink ? (
            <Button asChild variant="outline" size="sm">
              <a href={changeLink} target="_blank" rel="noopener noreferrer">
                <MessageCircle />
                {t('plans.compare.whatsapp')}
              </a>
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('plans.compare.noContact', { product: BRAND.productName })}
            </p>
          )}
        </CardContent>
      </Card>

      {tester ? null : (
        <Alert variant="info">
          <Info aria-hidden="true" />
          <AlertDescription>
            {t('plans.pilotNote', { product: BRAND.productName })}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

/** Un livello nel confronto: le funzioni a interruttore con il segno, utenti e immagini. */
function TierCard({
  name,
  code,
  entitlements,
  current,
  labels,
}: {
  name: string;
  code: PlanCode;
  entitlements: PlanEntitlements;
  current: boolean;
  labels: {
    current: string;
    all: string;
    included: string;
    notIncluded: string;
    users: string;
    /** «+ 2 utenti extra», solo sul livello in uso con utenti extra. */
    extraUsers: string | null;
    images: string;
    feature: (feature: FeatureEntitlement) => string;
  };
}) {
  return (
    <li
      className={
        current ? 'rounded-xl border-2 border-primary p-4 text-sm' : 'rounded-xl border p-4 text-sm'
      }
      data-testid={`plan-tier-${code}`}
    >
      <h3 className="flex flex-wrap items-center gap-2 font-semibold">
        {name}
        {current ? <Badge variant="accent">{labels.current}</Badge> : null}
      </h3>
      <ul className="mt-3 space-y-2">
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
          <span>{labels.all}</span>
        </li>
        {TIER_FEATURES.map((feature) => {
          const included = entitlements[feature];
          return (
            <li
              key={feature}
              className={
                included ? 'flex items-start gap-2' : 'flex items-start gap-2 text-muted-foreground'
              }
            >
              {included ? (
                <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
              ) : (
                <Minus className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <span>
                {labels.feature(feature)}
                <span className="sr-only">
                  {' · '}
                  {included ? labels.included : labels.notIncluded}
                </span>
              </span>
            </li>
          );
        })}
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
          <span>
            {labels.users}
            {labels.extraUsers ? <> {labels.extraUsers}</> : null}
          </span>
        </li>
        <li className="flex items-start gap-2">
          <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
          <span>{labels.images}</span>
        </li>
      </ul>
    </li>
  );
}
