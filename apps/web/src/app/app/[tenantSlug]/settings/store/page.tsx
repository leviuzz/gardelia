import {
  ArrowLeft,
  CameraOff,
  Check,
  CircleAlert,
  EyeOff,
  Flower,
  Globe,
  MapPinOff,
  Scissors,
  Star,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import {
  getOnlineStoreSettings,
  getPlacesProvider,
  getStoreDesignerSettings,
  getStorefrontServicesSettings,
  hasPermission,
  listFeaturedItems,
} from '@floral/core';
import {
  BRAND,
  DESIGNER_STEPS,
  STORE_LIMITS,
  minorToDecimalString,
  whatsappShareLink,
} from '@floral/domain';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { ActionButton } from '@/components/form/action-button';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { serverEnv } from '@/lib/env';
import { money } from '@/lib/format';
import { upgradePlanCode } from '@/lib/plan-tiers';
import { publicStoreRoutes, tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import {
  removeStoreImageAction,
  setOnlineStorePublishedAction,
  updateOnlineOrderSettingsAction,
  updateOnlineStoreAction,
  updateStoreArrangeAction,
  updateStoreDesignerAction,
  updateStorePoliciesAction,
  uploadStoreImageAction,
} from '../actions';
import {
  OnlineOrdersForm,
  StoreArrangeForm,
  StoreDesignerForm,
  StoreImageField,
  StoreInfoForm,
  StoreLinkCard,
  StorePoliciesForm,
} from './store-forms';
import { StoreReadinessCard } from './store-readiness';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('store');
  return { title: t('title') };
}

/**
 * "Mi tienda en línea" (marketplace, blocco C2, ADR-065): stato della pagina pubblica, cosa manca
 * per pubblicarla, ordini online (C4, ADR-067), presentazione e forme di pagamento.
 */
export default async function StoreSettingsPage({
  params,
}: PageProps<'/app/[tenantSlug]/settings/store'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'tenant:settings:update')) return <Forbidden />;
  const [settings, featured, serviceSettings, designer] = await Promise.all([
    getOnlineStoreSettings(ctx),
    listFeaturedItems(ctx),
    getStorefrontServicesSettings(ctx),
    getStoreDesignerSettings(ctx),
  ]);
  // Il livello da nominare solo se «Disegna il tuo ramo» manca (una lettura in meno, ADR-102).
  const designerPlan = designer.included ? null : await upgradePlanCode(ctx, 'storefrontDesigner');
  const services = {
    published: [...serviceSettings.presets, ...serviceSettings.custom].filter(
      (service) => service.isPublished,
    ).length,
  };
  const t = await getTranslations();
  const slug = ctx.tenantSlug;
  const routes = tenantRoutes(slug);
  const url = `${serverEnv().APP_URL.replace(/\/+$/, '')}${publicStoreRoutes(slug).home}`;
  const blockers = new Set(settings.blockers);

  const requirements = [
    {
      key: 'items',
      done: !blockers.has('store_needs_items'),
      label: t('store.requirementItems', { count: settings.onlineItems }),
      href: routes.catalog.list(),
      action: t('store.goToCatalog'),
    },
    {
      key: 'contact',
      done: !blockers.has('store_needs_contact'),
      label: t('store.requirementContact'),
      href: routes.settings.general,
      action: t('store.goToProfile'),
    },
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={routes.settings.general}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t('settings.title')}
      </Link>
      <PageHeader title={t('store.title')} description={t('store.subtitle')} />

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('store.statusTitle')}
            {settings.isPublished ? (
              <Badge variant="success">{t('store.published')}</Badge>
            ) : (
              <Badge variant="secondary">{t('store.notPublished')}</Badge>
            )}
          </CardTitle>
          <CardDescription>
            {settings.isPublished
              ? settings.ordersEnabled
                ? t('store.publishedBodyOrders')
                : t('store.publishedBody')
              : t('store.notPublishedBody')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Senza la posizione di Google la tienda la trova solo chi cerca la città (ADR-066). */}
          {!settings.onMap && getPlacesProvider() !== null ? (
            <Alert variant="warning" data-testid="store-off-map">
              <MapPinOff aria-hidden="true" />
              <AlertDescription className="space-y-1">
                <p>{t('store.offMap')}</p>
                <Link
                  href={`${routes.settings.general}#location`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {t('store.offMapAction')}
                </Link>
              </AlertDescription>
            </Alert>
          ) : null}
          {settings.isPublished ? (
            <>
              <ConfirmActionDialog
                action={setOnlineStorePublishedAction.bind(null, slug, false)}
                title={t('store.unpublishTitle')}
                description={t('store.unpublishBody')}
                confirmLabel={t('store.unpublish')}
                trigger={
                  <Button variant="ghost">
                    <EyeOff />
                    {t('store.unpublish')}
                  </Button>
                }
              />
            </>
          ) : (
            <>
              <ul className="grid gap-2">
                {requirements.map((item) => (
                  <li
                    key={item.key}
                    className="flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm"
                  >
                    {item.done ? (
                      <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />
                    ) : (
                      <CircleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1">
                      {item.label}
                      <span className="sr-only">
                        {item.done ? ` · ${t('store.done')}` : ` · ${t('store.missing')}`}
                      </span>
                    </span>
                    {item.done ? null : (
                      <Link href={item.href} className="font-medium text-primary hover:underline">
                        {item.action}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
              <ActionButton
                action={setOnlineStorePublishedAction.bind(null, slug, true)}
                icon={<Globe />}
                disabled={settings.blockers.length > 0}
              >
                {t('store.publish')}
              </ActionButton>
            </>
          )}
          {/* Il link si vede sempre (M1-2): prima di pubblicare si prepara il QR. */}
          <StoreLinkCard
            url={url}
            whatsappHref={whatsappShareLink(t('store.shareText', { url }))}
            published={settings.isPublished}
            previewHref={routes.settings.storePreview()}
            qrFileName={`${slug}-qr.png`}
          />
        </CardContent>
      </Card>

      <StoreReadinessCard slug={slug} settings={settings} />

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('store.orders.title')}
            {settings.ordersEnabled ? (
              <Badge variant="success">{t('store.orders.on')}</Badge>
            ) : (
              <Badge variant="secondary">{t('store.orders.off')}</Badge>
            )}
          </CardTitle>
          <CardDescription>{t('store.orders.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {settings.pendingOrders > 0 ? (
            <p className="text-sm">
              <Link
                href={routes.orders.list({ when: 'pending' })}
                className="font-medium text-primary hover:underline"
              >
                {t('store.orders.pending', { count: settings.pendingOrders })}
              </Link>
            </p>
          ) : null}
          {!settings.ordersEnabled && settings.ordersBlockers.length > 0 ? (
            <ul className="grid gap-2">
              {settings.ordersBlockers.map((blocker) => (
                <li
                  key={blocker}
                  className="flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm"
                >
                  <CircleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
                  <span className="min-w-0 flex-1">{t(`store.orders.blockers.${blocker}`)}</span>
                  <Link
                    href={
                      blocker === 'store_needs_payment' ? '#store-info' : routes.settings.general
                    }
                    className="font-medium text-primary hover:underline"
                  >
                    {blocker === 'store_needs_payment'
                      ? t('store.orders.goToPayment')
                      : t('store.goToProfile')}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          <OnlineOrdersForm
            action={updateOnlineOrderSettingsAction.bind(null, slug)}
            canEnable={settings.ordersBlockers.length === 0}
            defaults={{
              ordersEnabled: settings.ordersEnabled,
              minLeadDays: settings.minLeadDays,
              staffCanAccept: settings.staffCanAccept,
              fulfillment: settings.fulfillment,
              sameDayCutoff: settings.sameDayCutoff,
              acceptDays: settings.acceptDays,
            }}
          />
          {settings.ordersEnabled && !settings.isPublished ? (
            <p className="text-sm text-muted-foreground">{t('store.orders.notPublished')}</p>
          ) : null}
        </CardContent>
      </Card>

      {/* M2-2: «Ármalo en ramo» per i fiori a stelo. */}
      <Card id="store-arrange" className="scroll-mt-20" data-testid="store-arrange">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {t('store.arrange.title')}
            {settings.arrange.enabled ? (
              <Badge variant="success">{t('store.arrange.on')}</Badge>
            ) : (
              <Badge variant="secondary">{t('store.arrange.off')}</Badge>
            )}
          </CardTitle>
          <CardDescription>{t('store.arrange.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <StoreArrangeForm
            action={updateStoreArrangeAction.bind(null, slug)}
            defaults={{
              enabled: settings.arrange.enabled,
              fee:
                settings.arrange.feeMinor === null
                  ? ''
                  : minorToDecimalString(settings.arrange.feeMinor, ctx.currency),
              paperItemId: settings.arrange.paperItemId ?? '',
            }}
            papers={settings.arrange.papers.map((paper) => ({
              id: paper.id,
              name: paper.name,
              colors: paper.colors.map((color) => t(`catalog.colors.${color}`)),
            }))}
            paperGone={
              settings.arrange.paperItemId !== null &&
              !settings.arrange.papers.some((paper) => paper.id === settings.arrange.paperItemId)
            }
          />
        </CardContent>
      </Card>

      {/* M9-1: «Disegna il tuo ramo», il ramo composto da chi compra. Vive con il Designer di bouquet:
          senza nel piano la scheda resta solo se l'interruttore è rimasto acceso, per spegnerlo. */}
      {designer.included || designer.enabled ? (
        <Card id="store-designer" className="scroll-mt-20" data-testid="store-designer">
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              {t('store.designer.title')}
              {designer.enabled && designer.included ? (
                <Badge variant="success">{t('store.designer.on')}</Badge>
              ) : (
                <Badge variant="secondary">{t('store.designer.off')}</Badge>
              )}
            </CardTitle>
            <CardDescription>{t('store.designer.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {designer.included ? null : (
              <Alert variant="warning" data-testid="store-designer-plan">
                <CircleAlert aria-hidden="true" />
                <AlertDescription>
                  {t('store.designer.planMissing', {
                    plan: `${BRAND.productName} ${t(`plans.names.${designerPlan ?? 'PREMIUM'}`)}`,
                  })}
                </AlertDescription>
              </Alert>
            )}
            <StoreDesignerForm
              action={updateStoreDesignerAction.bind(null, slug)}
              enabled={designer.enabled}
              canEnable={designer.ordersEnabled && designer.included}
              ordersEnabled={designer.ordersEnabled}
            />
            <p className="text-sm text-muted-foreground">
              {t('store.designer.labor', {
                fee: money(designer.laborFeeMinor, designer.currency),
              })}{' '}
              <Link
                href={`${routes.settings.general}#builder-settings`}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                {t('store.designer.laborLink')}
              </Link>
            </p>
            <div className="space-y-2">
              <p className="text-sm font-medium">{t('store.designer.offeredTitle')}</p>
              <ul
                className="grid gap-1.5 text-sm sm:grid-cols-2"
                data-testid="store-designer-counts"
              >
                {DESIGNER_STEPS.map((step) => (
                  <li
                    key={step}
                    className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
                  >
                    <span>{t(`store.designer.steps.${step}`)}</span>
                    <span className="font-medium tabular-nums">{designer.offered[step]}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                {t('store.designer.limit', { limit: designer.limit })}{' '}
                <Link
                  href={routes.catalog.list({ designer: 'yes' })}
                  className="font-medium text-primary underline-offset-4 hover:underline"
                >
                  {t('store.designer.catalogLink')}
                </Link>
              </p>
            </div>
            {designer.enabled && designer.offered.FLOWER === 0 ? (
              <Alert variant="warning" data-testid="store-designer-no-flower">
                <Flower aria-hidden="true" />
                <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{t('store.designer.noFlower')}</span>
                  <Link
                    href={routes.catalog.list({ designer: 'no', type: 'CUT_FLOWER' })}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {t('store.designer.offerFlowers')}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : null}
            {designer.offeredWithoutPhoto > 0 ? (
              <Alert variant="warning">
                <CameraOff aria-hidden="true" />
                <AlertDescription>
                  {t('store.designer.withoutPhoto', { count: designer.offeredWithoutPhoto })}
                </AlertDescription>
              </Alert>
            ) : null}
            {designer.withoutCutout > 0 ? (
              <Alert variant="info">
                <Scissors aria-hidden="true" />
                <AlertDescription>
                  {t('store.designer.withoutCutout', { count: designer.withoutCutout })}
                </AlertDescription>
              </Alert>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/* M5: i servizi in vetrina hanno la loro pagina. */}
      <Card id="store-services" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>{t('storeServices.title')}</CardTitle>
          <CardDescription>{t('storeServices.cardBody')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm" data-testid="store-services-count">
            {t('storeServices.cardCount', { count: services.published })}
          </p>
          <Button asChild variant="outline">
            <Link href={routes.settings.storeServices}>{t('storeServices.manage')}</Link>
          </Button>
        </CardContent>
      </Card>

      <Card id="store-images" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>{t('store.imagesTitle')}</CardTitle>
          <CardDescription>{t('store.imagesSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-8 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <StoreImageField
            kind="LOGO"
            imageSrc={settings.logoId ? routes.settings.storeImage('LOGO', settings.logoId) : null}
            upload={uploadStoreImageAction.bind(null, slug, 'LOGO')}
            removeAction={removeStoreImageAction.bind(null, slug, 'LOGO')}
          />
          <StoreImageField
            kind="COVER"
            imageSrc={
              settings.coverId ? routes.settings.storeImage('COVER', settings.coverId) : null
            }
            upload={uploadStoreImageAction.bind(null, slug, 'COVER')}
            removeAction={removeStoreImageAction.bind(null, slug, 'COVER')}
          />
        </CardContent>
      </Card>

      <Card id="store-info" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>{t('store.infoTitle')}</CardTitle>
          <CardDescription>{t('store.infoSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <StoreInfoForm
            action={updateOnlineStoreAction.bind(null, slug)}
            defaults={{
              description: settings.description ?? '',
              paymentMethods: settings.paymentMethods,
              paymentInstructions: settings.paymentInstructions ?? '',
            }}
          />
        </CardContent>
      </Card>

      <Card id="store-policies" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>{t('store.policies.title')}</CardTitle>
          <CardDescription>{t('store.policies.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <StorePoliciesForm
            action={updateStorePoliciesAction.bind(null, slug)}
            defaults={{
              policyChanges: settings.policies.policyChanges ?? '',
              policyCancellations: settings.policies.policyCancellations ?? '',
              policySubstitutions: settings.policies.policySubstitutions ?? '',
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('store.productsTitle')}</CardTitle>
          <CardDescription>{t('store.productsBody')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm">{t('store.productsCount', { count: settings.onlineItems })}</p>
          {/* «In evidenza» (M1): la riga «Destacados» della vetrina, scelta con la stella. */}
          <div className="space-y-2" data-testid="store-featured">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Star className="size-4 text-warning" aria-hidden="true" />
              {t('store.featured.title', {
                count: featured.length,
                max: STORE_LIMITS.featured,
              })}
            </p>
            {featured.length > 0 ? (
              <ol className="list-decimal space-y-1 pl-6 text-sm">
                {featured.map((item) => (
                  <li key={item.id}>
                    <Link
                      href={routes.catalog.item(item.id)}
                      className="text-primary hover:underline"
                    >
                      {item.name}
                    </Link>
                  </li>
                ))}
              </ol>
            ) : null}
            <p className="text-xs text-muted-foreground">{t('store.featured.hint')}</p>
          </div>
          <Button asChild variant="outline">
            <Link href={routes.catalog.list()}>{t('store.goToCatalog')}</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
