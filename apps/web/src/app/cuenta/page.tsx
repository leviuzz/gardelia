import {
  ArrowRight,
  CalendarHeart,
  ChevronRight,
  Download,
  Leaf,
  Megaphone,
  Repeat,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Store,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import {
  getBuyerAccountDeletionBlockers,
  getPlacesProvider,
  listBuyerDeliverySubscriptions,
  listBuyerOccasions,
  listBuyerOrders,
  listBuyerShopPromotions,
  listBuyerServiceRequests,
  listMyCareContracts,
  listUserTenants,
  openBuyerAccount,
} from '@floral/core';
import { MX_REGIONS } from '@floral/domain';
import { DeleteAccountButton } from '@/components/account/delete-account';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { AddressBook } from '@/components/addresses/address-book';
import { SignOutButton } from '@/components/auth/sign-out-button';
import { PlacesConfigProvider } from '@/components/form/address-search';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getBuyerContext } from '@/lib/buyer';
import { serverEnv } from '@/lib/env';
import { money, phoneForInput } from '@/lib/format';
import { ORDER_STATUS_BADGE } from '@/lib/order-ui';
import { calendarDate } from '@/lib/quote-ui';
import { SERVICE_REQUEST_STATUS_BADGE } from '@/lib/service-request-ui';
import { weekdayName } from '@/lib/weekly-ui';
import {
  accountRoutes,
  buyerRoutes,
  legalRoutes,
  publicStoreRoutes,
  securityRoutes,
} from '@/lib/routes';
import {
  addBuyerAddressAction,
  archiveBuyerAddressAction,
  cancelBuyerOrderAction,
  stopShopPromotionsAction,
  updateBuyerAddressAction,
  updateBuyerProfileAction,
} from './actions';
import { BuyerProfileForm } from './profile-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account');
  return { title: t('title') };
}

const REGIONS = MX_REGIONS.map(({ code, name }) => ({ code, name }));
const REGION_NAMES = new Map<string, string>(REGIONS.map((region) => [region.code, region.name]));

/**
 * "Mi cuenta" di chi compra (blocco C1): i suoi ordini online (C4, ADR-067), dati di contatto e
 * indirizzi di consegna salvati. Aprirla la prima volta crea il conto cliente; da lì l'accesso porta
 * qui invece che alla creazione di una fioreria.
 */
export default async function AccountPage() {
  const ctx = await getBuyerContext();
  const [
    account,
    shops,
    orders,
    deletionBlockers,
    careContracts,
    requests,
    specialDates,
    shopPromotions,
    deliverySubscriptions,
  ] = await Promise.all([
    openBuyerAccount(ctx),
    listUserTenants(ctx.userId),
    listBuyerOrders(ctx, serverEnv().BETTER_AUTH_SECRET),
    getBuyerAccountDeletionBlockers(ctx),
    listMyCareContracts(ctx),
    listBuyerServiceRequests(ctx),
    // M8-1: «Mis fechas especiales» e «Promociones de tus florerías».
    listBuyerOccasions(ctx),
    listBuyerShopPromotions(ctx),
    // M7-2: «Flores cada semana», gli abbonamenti della persona in tutte le fiorerie.
    listBuyerDeliverySubscriptions(ctx),
  ]);
  const remindedDates = specialDates.filter((date) => date.remind).length;
  const t = await getTranslations();
  const format = await getFormatter();
  const locale = await getLocale();
  const careUnread = careContracts.reduce((total, contract) => total + contract.unreadMessages, 0);
  // M6-2a: un prezzo nuovo da guardare in Mi Floral Care.
  const carePricePending = careContracts.some((contract) => contract.priceChangePending);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">{t('account.title')}</h1>
        <p className="mt-2 text-muted-foreground">
          {t('account.greeting', { name: account.name })}
        </p>
      </div>

      <Card id="pedidos" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>{t('account.orders.title')}</CardTitle>
          <CardDescription>{t('account.orders.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          {orders.length === 0 ? (
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
              <span className="flex size-10 items-center justify-center rounded-xl bg-secondary text-primary">
                <ShoppingBag className="size-5" aria-hidden="true" />
              </span>
              <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                {t('account.orders.empty')}
              </p>
              <Button asChild variant="outline" size="sm">
                <Link href={buyerRoutes.home}>{t('account.orders.find')}</Link>
              </Button>
            </div>
          ) : (
            <ul className="divide-y rounded-xl border">
              {orders.map((order) => (
                <li key={order.orderId}>
                  {/* La pagina dell'ordine nel conto (M3): messaggi, passi, «Pedir de nuevo». */}
                  <Link
                    href={accountRoutes.orders.detail(order.orderId)}
                    className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
                  >
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block truncate font-medium">{order.shopName}</span>
                      <span className="block text-sm text-muted-foreground first-letter:uppercase">
                        <span className="tabular-nums">{order.numberLabel}</span>
                        {order.scheduledDate
                          ? ` · ${format.dateTime(calendarDate(order.scheduledDate), {
                              weekday: 'short',
                              day: 'numeric',
                              month: 'short',
                              timeZone: 'UTC',
                            })}`
                          : ''}
                        {` · ${t(`orders.modes.${order.fulfillmentMode}`)}`}
                      </span>
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex flex-wrap gap-1.5">
                          <Badge variant={ORDER_STATUS_BADGE[order.status]}>
                            {t(`account.orders.statuses.${order.status}`)}
                          </Badge>
                          {/* M7-1: una consegna dell'abbonamento «Flores cada semana». */}
                          {order.fromSubscription ? (
                            <Badge variant="secondary" data-testid="order-from-subscription">
                              {t('serviceNames.WEEKLY')}
                            </Badge>
                          ) : null}
                          {order.changesToConfirm ? (
                            <Badge variant="warning" data-testid="order-changes-to-confirm">
                              {t('account.orders.changesToConfirm')}
                            </Badge>
                          ) : null}
                          {order.newMessages > 0 ? (
                            <Badge variant="info" data-testid="order-new-messages">
                              {t('account.orders.newMessages', { count: order.newMessages })}
                            </Badge>
                          ) : null}
                        </span>
                        <span className="text-sm font-medium tabular-nums">
                          {money(order.totalMinor, order.currency)}
                        </span>
                      </span>
                    </span>
                    <ChevronRight
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </Link>
                  {/* M8-2: chiuso e con la tienda che prende ancora ordini: «Pedir de nuevo» da
                      qui, con gli stessi dati di consegna (una rotta della vetrina: il carrello
                      della fioreria vale solo lì). */}
                  {order.canReorder ? (
                    <div className="px-4 pb-3">
                      <form method="post" action={publicStoreRoutes(order.shopSlug).reorder}>
                        <input type="hidden" name="orderId" value={order.orderId} />
                        <Button
                          type="submit"
                          variant="outline"
                          size="sm"
                          data-testid="order-row-reorder"
                        >
                          <RotateCcw />
                          {t('account.orderPage.reorder')}
                        </Button>
                      </form>
                    </div>
                  ) : null}
                  {/* Ancora da accettare: chi l'ha fatto può annullarlo da qui. */}
                  {order.status === 'PENDING_ACCEPTANCE' ? (
                    <div className="px-4 pb-3">
                      <ConfirmActionDialog
                        action={cancelBuyerOrderAction.bind(null, order.orderId)}
                        trigger={
                          <Button variant="outline" size="sm">
                            {t('account.orders.cancel')}
                          </Button>
                        }
                        title={t('account.orders.cancelTitle', { number: order.numberLabel })}
                        description={t('account.orders.cancelBody', { shop: order.shopName })}
                        confirmLabel={t('account.orders.cancelConfirm')}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* M5: le richieste dei servizi della vetrina. */}
      {requests.length > 0 ? (
        <Card id="solicitudes" className="scroll-mt-20" data-testid="account-requests">
          <CardHeader>
            <CardTitle>{t('account.requests.title')}</CardTitle>
            <CardDescription>{t('account.requests.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y rounded-xl border">
              {requests.map((request) => (
                <li key={request.id}>
                  <Link
                    href={accountRoutes.requests.detail(request.id)}
                    className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
                  >
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block truncate font-medium">{request.shop.name}</span>
                      <span className="block text-sm text-muted-foreground">
                        <span className="tabular-nums">{request.numberLabel}</span>
                        {` · ${request.serviceName ?? t(`serviceNames.${request.kind}`)}`}
                        {request.preferredDate
                          ? ` · ${format.dateTime(calendarDate(request.preferredDate), {
                              day: 'numeric',
                              month: 'short',
                              timeZone: 'UTC',
                            })}`
                          : ''}
                      </span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {/* M7-1: la richiesta «Flores cada semana» diventata abbonamento. */}
                        {request.subscriptionStatus ? (
                          <Badge
                            variant={
                              request.subscriptionStatus === 'ACTIVE' ||
                              request.subscriptionStatus === 'PAUSED'
                                ? 'success'
                                : 'muted'
                            }
                            data-testid="request-subscription-status"
                          >
                            {request.subscriptionStatus === 'ACTIVE' ||
                            request.subscriptionStatus === 'PAUSED'
                              ? t('account.subscription.listActive')
                              : t('account.subscription.listEnded')}
                          </Badge>
                        ) : (
                          <Badge variant={SERVICE_REQUEST_STATUS_BADGE[request.status]}>
                            {t(`account.requests.statuses.${request.status}`)}
                          </Badge>
                        )}
                        {request.newMessages > 0 ? (
                          <Badge variant="warning">
                            {t('account.requests.newMessages', { count: request.newMessages })}
                          </Badge>
                        ) : null}
                      </span>
                    </span>
                    <ChevronRight
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {/* M7-2: «Flores cada semana», con la prossima consegna, la pausa e il cambio da guardare. */}
      {deliverySubscriptions.length > 0 ? (
        <Card id="suscripciones" className="scroll-mt-20" data-testid="account-subscriptions">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Repeat className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('account.subscription.mine.title')}
            </CardTitle>
            <CardDescription>{t('account.subscription.mine.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y rounded-xl border">
              {deliverySubscriptions.map((subscription) => {
                const open = subscription.status === 'ACTIVE' || subscription.status === 'PAUSED';
                return (
                  <li key={subscription.requestId} data-testid="account-subscription-row">
                    <Link
                      href={accountRoutes.requests.detail(subscription.requestId)}
                      className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40"
                    >
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="block truncate font-medium">{subscription.shopName}</span>
                        <span className="block text-sm text-muted-foreground">
                          {[
                            subscription.numberLabel,
                            t('account.subscription.every', {
                              weekday: weekdayName(subscription.weekday, locale),
                            }),
                            subscription.windowStart && subscription.windowEnd
                              ? t('orders.window', {
                                  start: subscription.windowStart,
                                  end: subscription.windowEnd,
                                })
                              : t('orders.allDay'),
                            t('account.subscription.mine.perDelivery', {
                              total: money(
                                subscription.perDeliveryTotalMinor,
                                subscription.currency,
                              ),
                            }),
                          ].join(' · ')}
                        </span>
                        {open && subscription.nextDelivery ? (
                          <span className="block text-sm">
                            {t('account.subscription.mine.next', {
                              date: format.dateTime(calendarDate(subscription.nextDelivery), {
                                weekday: 'long',
                                day: 'numeric',
                                month: 'long',
                                timeZone: 'UTC',
                              }),
                            })}
                          </span>
                        ) : null}
                        <span className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={open && !subscription.paused ? 'success' : 'muted'}
                            data-testid="account-subscription-status"
                          >
                            {open
                              ? subscription.paused
                                ? t('account.subscription.statusPaused')
                                : t('account.subscription.statusActive')
                              : t('account.subscription.statusEnded')}
                          </Badge>
                          {subscription.changePending ? (
                            <Badge variant="warning" data-testid="account-subscription-change">
                              {t('account.subscription.mine.changePending')}
                            </Badge>
                          ) : null}
                        </span>
                      </span>
                      <ChevronRight
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {careContracts.length > 0 ? (
        <Card data-testid="account-floral-care">
          <CardContent className="flex flex-wrap items-center gap-3 pt-6">
            <span className="flex size-10 items-center justify-center rounded-xl bg-secondary text-primary">
              <Leaf className="size-5" aria-hidden="true" />
            </span>
            <p className="min-w-0 flex-1 text-sm">
              <span className="block font-medium">{t('account.care.title')}</span>
              <span className="text-muted-foreground">
                {t('account.care.cardBody', { count: careContracts.length })}
              </span>
              {careUnread > 0 ? (
                <Badge variant="info" className="mt-1">
                  {t('account.care.unread', { count: careUnread })}
                </Badge>
              ) : null}
              {carePricePending ? (
                <Badge variant="warning" className="mt-1 ml-1">
                  {t('account.care.priceChangePending')}
                </Badge>
              ) : null}
            </p>
            <Button asChild variant="outline" size="sm">
              <Link href={accountRoutes.care.home}>
                {t('account.care.open')}
                <ArrowRight />
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {/* M8-1: le date speciali della persona, con il promemoria di Gardelia. */}
      <Card data-testid="account-dates">
        <CardContent className="flex flex-wrap items-center gap-3 pt-6">
          <span className="flex size-10 items-center justify-center rounded-xl bg-secondary text-primary">
            <CalendarHeart className="size-5" aria-hidden="true" />
          </span>
          <p className="min-w-0 flex-1 text-sm">
            <span className="block font-medium">{t('account.dates.title')}</span>
            <span className="text-muted-foreground">
              {specialDates.length === 0
                ? t('account.dates.cardEmpty')
                : t('account.dates.cardBody', {
                    count: specialDates.length,
                    reminded: remindedDates,
                  })}
            </span>
          </p>
          <Button asChild variant="outline" size="sm">
            <Link href={accountRoutes.dates}>
              {t('account.dates.open')}
              <ArrowRight />
            </Link>
          </Button>
        </CardContent>
      </Card>

      {/* M8-1: le fiorerie che possono mandare promozioni, con «Ya no quiero». */}
      {shopPromotions.length > 0 ? (
        <Card id="promociones" className="scroll-mt-20" data-testid="account-promotions">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Megaphone className="size-4 text-primary" aria-hidden="true" />
              {t('account.promotions.title')}
            </CardTitle>
            <CardDescription>{t('account.promotions.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {shopPromotions.map((shop) => (
                <li
                  key={shop.shopSlug}
                  className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="block font-medium break-words">{shop.shopName}</span>
                    {shop.since ? (
                      <span className="text-muted-foreground">
                        {t('account.promotions.since', {
                          date: format.dateTime(new Date(shop.since), { dateStyle: 'medium' }),
                        })}
                      </span>
                    ) : null}
                  </p>
                  <ConfirmActionDialog
                    action={stopShopPromotionsAction.bind(null, shop.shopSlug)}
                    trigger={
                      <Button type="button" variant="outline" size="sm">
                        {t('account.promotions.stop')}
                      </Button>
                    }
                    title={t('account.promotions.stopTitle', { shop: shop.shopName })}
                    description={t('account.promotions.stopBody', { shop: shop.shopName })}
                    confirmLabel={t('account.promotions.stop')}
                  />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {shops.length > 0 ? (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 pt-6">
            <span className="flex size-10 items-center justify-center rounded-xl bg-secondary text-primary">
              <Store className="size-5" aria-hidden="true" />
            </span>
            <p className="min-w-0 flex-1 text-sm">{t('account.shopsBody')}</p>
            <Button asChild variant="outline" size="sm">
              <Link href="/app">
                {t('account.shopsCta')}
                <ArrowRight />
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('account.dataTitle')}</CardTitle>
          <CardDescription>{t('account.dataSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <dl className="grid gap-3 text-sm">
            <div>
              <dt className="text-muted-foreground">{t('account.name')}</dt>
              <dd className="font-medium break-words">{account.name}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('account.email')}</dt>
              <dd className="font-medium break-all">{account.email}</dd>
            </div>
          </dl>
          <BuyerProfileForm
            action={updateBuyerProfileAction}
            defaultPhone={phoneForInput(account.phone)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('customers.addresses.title')}</CardTitle>
          <CardDescription>{t('account.addressesSubtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          {/* "Buscar dirección" con Google Places se c'è la chiave (ADR-059). */}
          <PlacesConfigProvider enabled={getPlacesProvider() !== null} near={null}>
            <AddressBook
              canWrite
              addAction={addBuyerAddressAction}
              regions={REGIONS}
              addresses={account.addresses.map((address) => ({
                ...address,
                regionName: REGION_NAMES.get(address.region) ?? address.region,
                updateAction: updateBuyerAddressAction.bind(null, address.id),
                archiveAction: archiveBuyerAddressAction.bind(null, address.id),
              }))}
            />
          </PlacesConfigProvider>
        </CardContent>
      </Card>

      {shops.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('account.floristTitle')}</CardTitle>
            <CardDescription>{t('account.floristBody')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline">
              <Link href="/onboarding">
                <Store />
                {t('account.floristCta')}
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {/* Verifica in due passaggi e dispositivi collegati (ADR-077). */}
      <Link
        href={securityRoutes.home({ volver: accountRoutes.home })}
        className="flex items-center gap-4 rounded-2xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
          <ShieldCheck className="size-5" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{t('security.title')}</span>
          <span className="block text-sm text-muted-foreground">{t('security.linkBody')}</span>
        </span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
      </Link>

      <Card id="privacidad" className="scroll-mt-20">
        <CardHeader>
          <CardTitle>{t('account.privacy.title')}</CardTitle>
          <CardDescription>
            {t.rich('account.privacy.subtitle', {
              privacy: (chunks) => (
                <Link
                  href={legalRoutes.privacy}
                  className="font-medium text-primary hover:underline"
                >
                  {chunks}
                </Link>
              ),
            })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col items-start gap-1">
            <Button asChild variant="outline">
              {/* Documento generato dal server: si scarica, non si apre come pagina. */}
              <a href={accountRoutes.data} download>
                <Download />
                {t('account.privacy.download')}
              </a>
            </Button>
            <p className="text-xs text-muted-foreground">{t('account.privacy.downloadHint')}</p>
          </div>
          {deletionBlockers.length > 0 ? (
            <div className="space-y-1 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">{t('account.privacy.cannotDelete')}</p>
              <ul className="list-disc space-y-1 pl-5">
                {deletionBlockers.map((blocker) => (
                  <li key={blocker}>{t(`account.privacy.blockers.${blocker}`)}</li>
                ))}
              </ul>
            </div>
          ) : (
            <DeleteAccountButton />
          )}
        </CardContent>
      </Card>

      <div className="mx-auto max-w-xs">
        <SignOutButton label={t('auth.signOut')} redirectTo="/" />
      </div>
    </div>
  );
}
