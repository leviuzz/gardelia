import { ChevronRight, Download, Gem, Info, MapPinOff, Sprout, Store, Trash2 } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import {
  getBuilderSettings,
  getDeliverySettings,
  getEntitlements,
  getLetterhead,
  getOpeningHours,
  getPlacesProvider,
  getTenantSettings,
  hasPermission,
} from '@floral/core';
import {
  DELIVERY_CAPACITY_LIMITS,
  DELIVERY_CLOSURE_LIMITS,
  addDays,
  DELIVERY_LIMITS,
  MX_REGIONS,
  MX_TIMEZONES,
  QUOTE_LIMITS,
  TENANT_DELETION,
  WEEKDAYS_FROM_MONDAY,
  closedButDelivering,
  formatTimeOfDay,
  isCurrencyCode,
  minorToDecimalString,
  toIsoDate,
  todayInTimeZone,
} from '@floral/domain';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money, phoneForInput } from '@/lib/format';
import { serverEnv } from '@/lib/env';
import { publicStoreRoutes, tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import {
  addDeliveryClosureAction,
  addDeliveryFeeTierAction,
  addDeliveryWindowAction,
  removeDeliveryClosureAction,
  removeDeliveryFeeTierAction,
  removeDeliveryWindowAction,
  updateDeliveryWindowAction,
  saveDeliveryDayPlanAction,
  removeDeliveryDayPlanAction,
  removeStoreImageAction,
  updateBuilderSettingsAction,
  updateDeliverySettingsAction,
  updateLegalAction,
  updateLocationAction,
  updateOpeningHoursAction,
  updateProfileAction,
  updateQuoteSettingsAction,
  uploadStoreImageAction,
} from './actions';
import {
  DeliveryClosuresEditor,
  DeliveryDayPlansEditor,
  DeliveryDefaultsForm,
  DeliveryFeeTiersEditor,
  DeliveryWindowsEditor,
} from './delivery-forms';
import {
  BuilderSettingsForm,
  LegalForm,
  LocationForm,
  ProfileForm,
  QuoteSettingsForm,
} from './settings-forms';
import { OpeningHoursForm } from './opening-hours-form';
import { StoreImageField } from './store/store-forms';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings');
  return { title: t('title') };
}

export default async function SettingsPage({ params }: PageProps<'/app/[tenantSlug]/settings'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'tenant:settings:update')) return <Forbidden />;

  const { tenant, location } = await getTenantSettings(ctx);
  const t = await getTranslations();
  const slug = ctx.tenantSlug;
  const canEditLegal = hasPermission(ctx, 'tenant:legal:update');
  // Il cargo per l'armado esiste solo se il piano include il Builder.
  const builder = (await getEntitlements(ctx)).bouquetBuilder
    ? await getBuilderSettings(ctx)
    : null;
  const [delivery, hours, letterhead] = await Promise.all([
    getDeliverySettings(ctx),
    getOpeningHours(ctx),
    getLetterhead(ctx),
  ]);
  const format = await getFormatter();
  // 22/11/2026 è una domenica (0): da lì si ricavano i nomi dei giorni nella lingua di chi guarda.
  const weekdays = WEEKDAYS_FROM_MONDAY.map((value) => {
    const name = format.dateTime(new Date(Date.UTC(2026, 10, 22 + value, 12)), {
      weekday: 'long',
      timeZone: 'UTC',
    });
    return { value, label: name.charAt(0).toLocaleUpperCase() + name.slice(1) };
  });
  // M4-1: i nomi brevi per dire in quali giorni vale una fascia («lun, mar, sáb»).
  const shortDay = (value: number) =>
    format.dateTime(new Date(Date.UTC(2026, 10, 22 + value, 12)), {
      weekday: 'short',
      timeZone: 'UTC',
    });
  const daysLabel = (days: readonly number[]) =>
    days.length === 7
      ? t('settings.delivery.everyDay')
      : WEEKDAYS_FROM_MONDAY.filter((day) => days.includes(day))
          .map(shortDay)
          .join(', ');
  // Le date delle chiusure come giorni di calendario (mezzogiorno UTC: nessun fuso le sposta).
  const calendarDay = (iso: string) => new Date(`${iso}T12:00:00Z`);
  // M4-2: un giorno preparato o di punta («sábado 14 de febrero»).
  const dayLabel = (iso: string) =>
    format.dateTime(calendarDay(iso), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const rangeLabel = (startDate: string, endDate: string) =>
    startDate === endDate
      ? format.dateTime(calendarDay(startDate), {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        })
      : format.dateTimeRange(calendarDay(startDate), calendarDay(endDate), {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        });
  // Tienda chiusa ma con consegne e ritiri quel giorno: due impostazioni diverse, si avvisa.
  const closedButOpenForOrders = closedButDelivering(hours.days, delivery.closedWeekdays).map(
    (weekday) => weekdays.find((day) => day.value === weekday)?.label ?? String(weekday),
  );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('settings.title')} description={t('settings.subtitle')} />

      {hasPermission(ctx, 'billing:read') ? (
        <Link
          href={tenantRoutes(slug).settings.plan}
          className="flex items-center gap-4 rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground">
            <Gem className="size-5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{t('plans.settingsLink')}</span>
            <span className="block text-sm text-muted-foreground">
              {t('plans.settingsLinkBody')}
            </span>
          </span>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
        </Link>
      ) : null}

      {/* Floral Care (ADR-075): tariffe, servizi e fasce di uscita della cura delle piante. */}
      <Link
        href={tenantRoutes(slug).settings.care}
        className="flex items-center gap-4 rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
          <Sprout className="size-5" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{t('care.settings.link')}</span>
          <span className="block text-sm text-muted-foreground">{t('care.settings.linkBody')}</span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
      </Link>

      {/* "Mi tienda en línea" (ADR-065): la pagina pubblica con i prodotti. */}
      <Link
        href={tenantRoutes(slug).settings.store}
        className="flex items-center gap-4 rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
          <Store className="size-5" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{t('store.settingsLink')}</span>
          <span className="block text-sm text-muted-foreground">{t('store.settingsLinkBody')}</span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
      </Link>

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.profileTitle')}</CardTitle>
          <CardDescription>{t('settings.profileSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <dl className="grid gap-3 rounded-xl bg-muted/50 p-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">{t('settings.shopUrl')}</dt>
              <dd>
                {/* Il link del negozio online (M1-2): si gestisce in Impostazioni → Negozio online. */}
                <Link
                  href={tenantRoutes(tenant.slug).settings.store}
                  className="font-mono text-xs break-all text-primary hover:underline"
                >
                  {`${serverEnv().APP_URL.replace(/\/+$/, '')}${publicStoreRoutes(tenant.slug).home}`}
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('settings.currency')}</dt>
              <dd className="font-medium">{tenant.currency}</dd>
            </div>
          </dl>
          <StoreImageField
            kind="LOGO"
            imageSrc={
              letterhead.logoId
                ? tenantRoutes(slug).settings.storeImage('LOGO', letterhead.logoId)
                : null
            }
            upload={uploadStoreImageAction.bind(null, slug, 'LOGO')}
            removeAction={removeStoreImageAction.bind(null, slug, 'LOGO')}
          />
          <ProfileForm
            action={updateProfileAction.bind(null, slug)}
            timezones={MX_TIMEZONES.map((id) => ({ id, label: t(`timezones.${id}`) }))}
            defaults={{
              displayName: tenant.displayName,
              contactEmail: tenant.contactEmail ?? '',
              contactPhone: phoneForInput(tenant.contactPhone),
              timezone: tenant.timezone,
            }}
          />
        </CardContent>
      </Card>

      {/* Ancora per il link della tienda en línea ("la tua sede non è sulla mappa"). */}
      <Card id="location" className="scroll-mt-24">
        <CardHeader>
          <CardTitle>{t('settings.locationTitle')}</CardTitle>
          <CardDescription>{t('settings.locationSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <LocationForm
            action={updateLocationAction.bind(null, slug)}
            onMap={delivery.origin !== null}
            regions={MX_REGIONS.map(({ code, name }) => ({ code, name }))}
            defaults={{
              addressLine1: location?.addressLine1 ?? '',
              addressLine2: location?.addressLine2 ?? '',
              neighborhood: location?.neighborhood ?? '',
              city: location?.city ?? '',
              region: location?.region ?? 'AGU',
              postalCode: location?.postalCode ?? '',
              phone: phoneForInput(location?.phone ?? null),
              deliveryRadiusKm: location?.deliveryRadiusKm?.toString() ?? '',
              placeId: location?.placeId ?? '',
            }}
          />
        </CardContent>
      </Card>

      <Card id="hours" className="scroll-mt-24">
        <CardHeader>
          <CardTitle>{t('settings.hours.title')}</CardTitle>
          <CardDescription>{t('settings.hours.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {closedButOpenForOrders.length > 0 ? (
            <Alert variant="info" data-testid="hours-delivery-mismatch">
              <Info aria-hidden="true" />
              <AlertDescription>
                {t('settings.hours.deliveryMismatch', {
                  days: closedButOpenForOrders.join(', '),
                })}
              </AlertDescription>
            </Alert>
          ) : null}
          <OpeningHoursForm
            action={updateOpeningHoursAction.bind(null, slug)}
            days={weekdays.map(({ value, label }) => ({
              weekday: value,
              label,
              ranges: (hours.days.find((day) => day.weekday === value)?.ranges ?? []).map(
                (range) => ({
                  start: formatTimeOfDay(range.start),
                  end: formatTimeOfDay(range.end),
                }),
              ),
            }))}
          />
        </CardContent>
      </Card>

      <Card id="delivery" className="scroll-mt-24">
        <CardHeader>
          <CardTitle>{t('settings.delivery.title')}</CardTitle>
          <CardDescription>{t('settings.delivery.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-8">
          <DeliveryDefaultsForm
            action={updateDeliverySettingsAction.bind(null, slug)}
            currency={tenant.currency}
            weekdays={weekdays}
            defaults={{
              closedWeekdays: delivery.closedWeekdays,
              defaultFee:
                delivery.defaultFeeMinor > 0 && isCurrencyCode(tenant.currency)
                  ? minorToDecimalString(delivery.defaultFeeMinor, tenant.currency)
                  : '',
              dailyCapacity: delivery.dailyCapacity === null ? '' : String(delivery.dailyCapacity),
            }}
          />
          <section className="grid gap-3 border-t pt-6">
            <div>
              <h3 className="text-sm font-medium">{t('settings.delivery.tiersTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('settings.delivery.tiersHint')}
              </p>
            </div>
            {/* Senza la posizione della tienda (o senza Google) le fasce non si possono usare. */}
            {delivery.origin === null ? (
              <Alert variant="warning">
                <MapPinOff aria-hidden="true" />
                <AlertDescription>
                  {getPlacesProvider() === null
                    ? t('settings.delivery.tiersNoGoogle')
                    : t('settings.delivery.tiersNoLocation')}
                </AlertDescription>
              </Alert>
            ) : null}
            <DeliveryFeeTiersEditor
              addAction={addDeliveryFeeTierAction.bind(null, slug)}
              max={DELIVERY_LIMITS.feeTiers}
              currency={tenant.currency}
              tiers={delivery.feeTiers.map((tier) => ({
                id: tier.id,
                distanceLabel: t('settings.delivery.tierUpTo', { km: tier.maxKm }),
                feeLabel: money(tier.feeMinor, tenant.currency),
                removeAction: removeDeliveryFeeTierAction.bind(null, slug, tier.id),
              }))}
            />
          </section>
          <section className="grid gap-3 border-t pt-6">
            <div>
              <h3 className="text-sm font-medium">{t('settings.delivery.windowsTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('settings.delivery.windowsHint')}
              </p>
            </div>
            <DeliveryWindowsEditor
              addAction={addDeliveryWindowAction.bind(null, slug)}
              max={DELIVERY_LIMITS.windows}
              weekdays={weekdays}
              windows={delivery.windows.map((window) => ({
                id: window.id,
                label: t('orders.window', { start: window.start, end: window.end }),
                weekdays: window.weekdays,
                daysLabel: daysLabel(window.weekdays),
                capacity: window.capacity,
                removeAction: removeDeliveryWindowAction.bind(null, slug, window.id),
                editAction: updateDeliveryWindowAction.bind(null, slug, window.id),
              }))}
            />
          </section>
          <section id="closures" className="grid scroll-mt-24 gap-3 border-t pt-6">
            <div>
              <h3 className="text-sm font-medium">{t('settings.delivery.closuresTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('settings.delivery.closuresHint')}
              </p>
            </div>
            <DeliveryClosuresEditor
              addAction={addDeliveryClosureAction.bind(null, slug)}
              max={DELIVERY_CLOSURE_LIMITS.upcoming}
              today={toIsoDate(todayInTimeZone(ctx.timezone))}
              closures={delivery.closures.map((closure) => ({
                id: closure.id,
                rangeLabel: rangeLabel(closure.startDate, closure.endDate),
                note: closure.note,
                openOrders: closure.openOrders,
                subscriptionDeliveries: closure.subscriptionDeliveries,
                removeAction: removeDeliveryClosureAction.bind(null, slug, closure.id),
              }))}
            />
          </section>
          <section id="special-days" className="grid scroll-mt-24 gap-3 border-t pt-6">
            <div>
              <h3 className="text-sm font-medium">{t('settings.delivery.dayPlansTitle')}</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('settings.delivery.dayPlansHint')}
              </p>
            </div>
            <DeliveryDayPlansEditor
              saveAction={saveDeliveryDayPlanAction.bind(null, slug)}
              max={DELIVERY_CAPACITY_LIMITS.upcomingPlans}
              today={toIsoDate(todayInTimeZone(ctx.timezone))}
              lastDay={toIsoDate(
                addDays(todayInTimeZone(ctx.timezone), DELIVERY_CAPACITY_LIMITS.horizonDays),
              )}
              usualDaily={delivery.dailyCapacity}
              windows={delivery.windows.map((window) => ({
                id: window.id,
                label: t('orders.window', { start: window.start, end: window.end }),
                weekdays: window.weekdays,
                capacity: window.capacity,
              }))}
              plans={delivery.dayPlans.map((plan) => ({
                id: plan.id,
                date: plan.date,
                dateLabel: dayLabel(plan.date),
                peakLabel: plan.peak ? t(`care.blocks.peakDays.${plan.peak}`) : null,
                dailyCapacity: plan.dailyCapacity,
                windows: plan.windows,
                orders: plan.orders,
                removeAction: removeDeliveryDayPlanAction.bind(null, slug, plan.id),
              }))}
              peaks={delivery.peakDays.map((peak) => ({
                date: peak.date,
                dateLabel: dayLabel(peak.date),
                label: t(`care.blocks.peakDays.${peak.key}`),
              }))}
            />
          </section>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.quotes.title')}</CardTitle>
          <CardDescription>{t('settings.quotes.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <QuoteSettingsForm
            action={updateQuoteSettingsAction.bind(null, slug)}
            validityDays={tenant.quoteValidityDays}
            maxDays={QUOTE_LIMITS.validityDaysMax}
          />
        </CardContent>
      </Card>

      {builder ? (
        <Card id="builder-settings" className="scroll-mt-20">
          <CardHeader>
            <CardTitle>{t('builder.settings.title')}</CardTitle>
            <CardDescription>{t('builder.settings.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <BuilderSettingsForm
              action={updateBuilderSettingsAction.bind(null, slug)}
              currency={tenant.currency}
              laborFee={
                builder.laborFeeMinor > 0 && isCurrencyCode(tenant.currency)
                  ? minorToDecimalString(builder.laborFeeMinor, tenant.currency)
                  : ''
              }
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.legalTitle')}</CardTitle>
          <CardDescription>
            {canEditLegal ? t('settings.legalSubtitle') : t('settings.legalReadOnly')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LegalForm
            action={updateLegalAction.bind(null, slug)}
            readOnly={!canEditLegal}
            defaults={{ legalName: tenant.legalName ?? '', taxId: tenant.taxId ?? '' }}
          />
        </CardContent>
      </Card>

      {/* I dati della fioreria in uno ZIP di CSV (ADR-079): solo il titolare. */}
      {hasPermission(ctx, 'tenant:export') ? (
        <Card id="data" className="scroll-mt-24" data-testid="export-data">
          <CardHeader>
            <CardTitle>{t('settings.export.title')}</CardTitle>
            <CardDescription>{t('settings.export.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            <div>
              <Button asChild variant="outline">
                {/* File generato dal server: si scarica, non si apre come pagina. */}
                <a href={tenantRoutes(slug).settings.exportData} download>
                  <Download />
                  {t('settings.export.download')}
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('settings.export.hint')}</p>
          </CardContent>
        </Card>
      ) : null}

      {/* Zona di pericolo: solo il titolare elimina la fioreria (ADR-074). */}
      {hasPermission(ctx, 'tenant:delete') ? (
        <Card className="border-destructive/30" data-testid="danger-zone">
          <CardHeader>
            <CardTitle>{t('settings.deleteShop.title')}</CardTitle>
            <CardDescription>
              {t('settings.deleteShop.subtitle', { days: TENANT_DELETION.graceDays })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline" className="text-destructive hover:text-destructive">
              <Link href={tenantRoutes(slug).settings.deleteShop}>
                <Trash2 />
                {t('settings.deleteShop.open')}
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
