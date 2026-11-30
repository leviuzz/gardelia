import {
  ArrowLeft,
  CalendarCheck2,
  FileText,
  Inbox,
  MapPin,
  Pencil,
  Store,
  Undo2,
  Undo,
  X,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { cache } from 'react';
import {
  NotFoundError,
  getDeliverySubscription,
  hasPermission,
  type DeliverySubscriptionDetailDto,
  type TenantContext,
} from '@floral/core';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { OrderStatusBadge, PaymentStatusBadge } from '@/components/common/status-badges';
import { Forbidden } from '@/components/forbidden';
import { SubscriptionChangeDiff } from '@/components/orders/subscription-change-diff';
import {
  EndSubscriptionDialog,
  PauseSubscriptionDialog,
  ResumeSubscriptionDialog,
  SkipDeliveryDialog,
} from '@/components/orders/subscription-forms';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { calendarDate } from '@/lib/quote-ui';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { DELIVERY_STATE_BADGE, endReasonKey, weekdayName } from '@/lib/weekly-ui';
import {
  endDeliverySubscriptionAction,
  keepDeliverySubscriptionAfterDeclineAction,
  pauseDeliverySubscriptionAction,
  resumeDeliverySubscriptionAction,
  skipSubscriptionDeliveryAction,
  undoSubscriptionSkipAction,
  withdrawDeliverySubscriptionChangeAction,
} from '../actions';

/** Una sola lettura per richiesta (metadata + pagina condividono il risultato). */
const loadSubscription = cache(
  async (ctx: TenantContext, subscriptionId: string): Promise<DeliverySubscriptionDetailDto> => {
    try {
      return await getDeliverySubscription(ctx, subscriptionId);
    } catch (error) {
      if (error instanceof NotFoundError) notFound();
      throw error;
    }
  },
);

export async function generateMetadata({
  params,
}: PageProps<'/app/[tenantSlug]/orders/subscriptions/[subscriptionId]'>): Promise<Metadata> {
  const { tenantSlug, subscriptionId } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'subscriptions:read')) return {};
  const subscription = await loadSubscription(ctx, subscriptionId);
  return { title: subscription.numberLabel };
}

/**
 * «Abbonamento SUS-0012» (M7-1, ADR-095): il piano, le voci e il prezzo di ogni consegna, dove si
 * consegna, le prossime 8 consegne con «Salta questa consegna» e «Annulla il salto», gli ordini nati
 * con stato e pagamento, «Termina l'abbonamento». M7-2: la pausa («Metti in pausa», «Riprendi») e
 * il cambio («Cambia l'abbonamento», in attesa con «Ritira», il «no» con «Tieni com'era», l'ultimo
 * applicato). Tutta la squadra la vede; cambia solo chi può scrivere (proprietario e gerente).
 */
export default async function DeliverySubscriptionPage({
  params,
}: PageProps<'/app/[tenantSlug]/orders/subscriptions/[subscriptionId]'>) {
  const { tenantSlug, subscriptionId } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'subscriptions:read')) return <Forbidden />;
  const subscription = await loadSubscription(ctx, subscriptionId);
  const t = await getTranslations();
  const format = await getFormatter();
  const locale = await getLocale();
  const slug = ctx.tenantSlug;
  const routes = tenantRoutes(slug);
  const fmt = (minor: number) => money(minor, subscription.currency);
  const longDate = (value: string) =>
    format.dateTime(calendarDate(value), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const shortDate = (value: string) =>
    format.dateTime(calendarDate(value), { dateStyle: 'medium', timeZone: 'UTC' });
  const open = subscription.status === 'ACTIVE' || subscription.status === 'PAUSED';
  const address = subscription.address;
  const dateTimeLabel = (value: Date) =>
    format.dateTime(value, { dateStyle: 'long', timeZone: ctx.timezone });
  const pause = subscription.pause;
  const pauseText = pause
    ? t(
        `orders.subscriptions.pause.${pause.running ? 'running' : 'scheduled'}${
          pause.resumeDate ? 'Until' : 'Open'
        }`,
        {
          from: longDate(pause.startDate),
          back: pause.resumeDate ? longDate(pause.resumeDate) : '',
        },
      )
    : null;
  const pauseStarts = subscription.deliveries
    .filter((delivery) => delivery.canPauseFrom)
    .map((delivery) => ({ value: delivery.date, label: longDate(delivery.date) }));
  const pauseDates = subscription.deliveries.map((delivery) => ({
    value: delivery.date,
    label: longDate(delivery.date),
  }));
  const change = subscription.change;
  const declined = change?.status === 'DECLINED' && !change.handled;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Link
        href={routes.orders.subscriptions(open ? undefined : { filter: 'ended' })}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t('orders.subscriptions.backToList')}
      </Link>

      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="tabular-nums">{subscription.numberLabel}</span>
            <Badge variant={open ? 'success' : 'muted'} className="font-sans">
              {open
                ? t('orders.subscriptions.statusActive')
                : t('orders.subscriptions.statusEnded')}
            </Badge>
          </span>
        }
        description={
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            <Link
              href={routes.customers.detail(subscription.customer.id)}
              className="font-medium text-foreground hover:underline"
            >
              {subscription.customer.displayName}
            </Link>
            {subscription.quote ? (
              <Link
                href={routes.quotes.detail(subscription.quote.id)}
                className="inline-flex items-center gap-1 hover:underline"
              >
                <FileText className="size-3.5" aria-hidden="true" />
                {t('orders.subscriptions.fromQuote', { number: subscription.quote.numberLabel })}
              </Link>
            ) : null}
            {subscription.request && hasPermission(ctx, 'requests:read') ? (
              <Link
                href={routes.requests.detail(subscription.request.id)}
                className="inline-flex items-center gap-1 hover:underline"
              >
                <Inbox className="size-3.5" aria-hidden="true" />
                {t('orders.subscriptions.fromRequest', {
                  number: subscription.request.numberLabel,
                })}
              </Link>
            ) : null}
          </span>
        }
      />

      {open ? null : (
        <Alert variant="info" data-testid="subscription-ended">
          <AlertDescription className="space-y-1">
            <p>
              {t(`orders.subscriptions.endedBy.${endReasonKey(subscription.endReason)}`, {
                date: subscription.endedAt
                  ? format.dateTime(subscription.endedAt, {
                      dateStyle: 'long',
                      timeZone: ctx.timezone,
                    })
                  : shortDate(subscription.endDate ?? subscription.startDate),
              })}
            </p>
            {subscription.endMessage ? (
              <p className="text-sm break-words whitespace-pre-line">
                {t('orders.subscriptions.endMessage', { message: subscription.endMessage })}
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-6">
          {open ? (
            <Card>
              <CardHeader>
                <CardTitle>{t('orders.subscriptions.upcomingTitle')}</CardTitle>
                <CardDescription>
                  {subscription.online
                    ? t('orders.subscriptions.upcomingHintOnline')
                    : t('orders.subscriptions.upcomingHintCounter')}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="divide-y" data-testid="subscription-deliveries">
                  {subscription.deliveries.map((delivery) => (
                    <li
                      key={delivery.date}
                      className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                      data-testid={`subscription-delivery-${delivery.date}`}
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="text-sm font-medium first-letter:uppercase">
                          {longDate(delivery.date)}
                        </p>
                        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <Badge variant={DELIVERY_STATE_BADGE[delivery.state]}>
                            {delivery.state === 'SKIPPED' && delivery.skipReason
                              ? t(`orders.subscriptions.skippedBy.${delivery.skipReason}`)
                              : t(`orders.subscriptions.states.${delivery.state}`)}
                          </Badge>
                          {delivery.order ? (
                            <Link
                              href={routes.orders.detail(delivery.order.id)}
                              className="font-medium text-foreground tabular-nums hover:underline"
                            >
                              {delivery.order.numberLabel}
                            </Link>
                          ) : null}
                        </p>
                      </div>
                      {delivery.shopCanSkip || delivery.shopCanUndo ? (
                        <div className="flex shrink-0 flex-wrap gap-2">
                          {delivery.shopCanSkip ? (
                            <SkipDeliveryDialog
                              action={skipSubscriptionDeliveryAction.bind(
                                null,
                                slug,
                                subscription.id,
                              )}
                              date={delivery.date}
                              dateLabel={longDate(delivery.date)}
                              online={subscription.online}
                            />
                          ) : null}
                          {delivery.shopCanUndo ? (
                            <ConfirmActionDialog
                              action={undoSubscriptionSkipAction.bind(null, slug, subscription.id)}
                              fields={{ date: delivery.date }}
                              confirmVariant="default"
                              trigger={
                                <Button
                                  variant="outline"
                                  size="sm"
                                  data-testid={`subscription-undo-${delivery.date}`}
                                >
                                  <Undo2 />
                                  {t('orders.subscriptions.undo.open')}
                                </Button>
                              }
                              title={t('orders.subscriptions.undo.title', {
                                date: longDate(delivery.date),
                              })}
                              description={
                                delivery.state === 'CLOSED' || delivery.skipReason === 'CLOSED'
                                  ? t('orders.subscriptions.undo.bodyClosed')
                                  : subscription.online
                                    ? t('orders.subscriptions.undo.bodyOnline')
                                    : t('orders.subscriptions.undo.bodyCounter')
                              }
                              confirmLabel={t('orders.subscriptions.undo.submit')}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>{t('orders.subscriptions.ordersTitle')}</CardTitle>
              <CardDescription>{t('orders.subscriptions.ordersHint')}</CardDescription>
            </CardHeader>
            <CardContent>
              {subscription.orders.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('orders.subscriptions.noOrders')}
                </p>
              ) : (
                <ul className="divide-y" data-testid="subscription-orders">
                  {subscription.orders.map((order) => (
                    <li key={order.id}>
                      <Link
                        href={routes.orders.detail(order.id)}
                        className="flex flex-col gap-1.5 py-3 text-sm transition-colors first:pt-0 last:pb-0 hover:text-foreground sm:flex-row sm:items-center sm:justify-between"
                      >
                        <span className="min-w-0">
                          <span className="font-medium tabular-nums">{order.numberLabel}</span>
                          {' · '}
                          <span className="text-muted-foreground">{shortDate(order.date)}</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <OrderStatusBadge status={order.status} />
                          <PaymentStatusBadge status={order.paymentStatus} />
                          <span className="tabular-nums">{fmt(order.totalMinor)}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {open ? (
            <Card data-testid="subscription-pause">
              <CardHeader>
                <CardTitle>{t('orders.subscriptions.pause.title')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {pause && pauseText ? (
                  <>
                    <p data-testid="subscription-pause-state">{pauseText}</p>
                    {pause.byBuyer ? (
                      <p className="text-xs text-muted-foreground">
                        {t('orders.subscriptions.pause.byBuyer')}
                      </p>
                    ) : null}
                    {subscription.canResume ? (
                      <ResumeSubscriptionDialog
                        action={resumeDeliverySubscriptionAction.bind(null, slug, subscription.id)}
                        notice={!subscription.online}
                        testId="subscription-resume"
                        labels={{
                          open: pause.running
                            ? t('orders.subscriptions.pause.resume')
                            : t('orders.subscriptions.pause.cancel'),
                          title: pause.running
                            ? t('orders.subscriptions.pause.resumeTitle')
                            : t('orders.subscriptions.pause.cancelTitle'),
                          body: subscription.online
                            ? t('orders.subscriptions.pause.resumeBodyOnline')
                            : t('orders.subscriptions.pause.resumeBodyCounter'),
                          submit: pause.running
                            ? t('orders.subscriptions.pause.resume')
                            : t('orders.subscriptions.pause.cancel'),
                        }}
                      />
                    ) : null}
                  </>
                ) : (
                  <>
                    <p className="text-muted-foreground">{t('orders.subscriptions.pause.none')}</p>
                    {subscription.canWrite && pauseStarts.length > 0 ? (
                      <PauseSubscriptionDialog
                        action={pauseDeliverySubscriptionAction.bind(null, slug, subscription.id)}
                        starts={pauseStarts}
                        dates={pauseDates}
                        notice={!subscription.online}
                        testId="subscription-pause-open"
                        labels={{
                          open: t('orders.subscriptions.pause.open'),
                          title: t('orders.subscriptions.pause.dialogTitle'),
                          body: subscription.online
                            ? t('orders.subscriptions.pause.bodyOnline')
                            : t('orders.subscriptions.pause.bodyCounter'),
                          from: t('orders.subscriptions.pause.from'),
                          back: t('orders.subscriptions.pause.back'),
                          backOpen: t('orders.subscriptions.pause.backOpen'),
                          submit: t('orders.subscriptions.pause.submit'),
                        }}
                      />
                    ) : null}
                  </>
                )}
              </CardContent>
            </Card>
          ) : null}

          {open || change ? (
            <Card data-testid="subscription-change">
              <CardHeader>
                <CardTitle>{t('orders.subscriptions.change.title')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                {change?.status === 'PENDING' ? (
                  <>
                    <p data-testid="subscription-change-state">
                      {t('orders.subscriptions.change.pending', {
                        date: dateTimeLabel(change.sentAt),
                      })}
                    </p>
                    <SubscriptionChangeDiff
                      before={change.before}
                      after={change.after}
                      diff={change.diff}
                      currency={subscription.currency}
                    />
                    {change.message ? (
                      <p className="break-words whitespace-pre-line text-muted-foreground">
                        {t('orders.subscriptions.change.yourMessage', { message: change.message })}
                      </p>
                    ) : null}
                    {subscription.canWrite ? (
                      <ConfirmActionDialog
                        action={withdrawDeliverySubscriptionChangeAction.bind(
                          null,
                          slug,
                          subscription.id,
                        )}
                        trigger={
                          <Button variant="outline" size="sm" data-testid="subscription-withdraw">
                            <Undo />
                            {t('orders.subscriptions.change.withdraw')}
                          </Button>
                        }
                        title={t('orders.subscriptions.change.withdrawTitle')}
                        description={t('orders.subscriptions.change.withdrawBody')}
                        confirmLabel={t('orders.subscriptions.change.withdraw')}
                      />
                    ) : null}
                  </>
                ) : declined ? (
                  <>
                    <p data-testid="subscription-change-state">
                      {t('orders.subscriptions.change.declined', {
                        date: change.answeredAt ? dateTimeLabel(change.answeredAt) : '',
                      })}
                    </p>
                    {change.declineReason ? (
                      <p className="break-words whitespace-pre-line text-muted-foreground">
                        {t('orders.subscriptions.change.reason', { reason: change.declineReason })}
                      </p>
                    ) : null}
                    <SubscriptionChangeDiff
                      before={change.before}
                      after={change.after}
                      diff={change.diff}
                      currency={subscription.currency}
                    />
                    {subscription.canWrite ? (
                      <ConfirmActionDialog
                        action={keepDeliverySubscriptionAfterDeclineAction.bind(
                          null,
                          slug,
                          subscription.id,
                        )}
                        confirmVariant="default"
                        trigger={
                          <Button variant="outline" size="sm" data-testid="subscription-keep">
                            <X />
                            {t('orders.subscriptions.change.keep')}
                          </Button>
                        }
                        title={t('orders.subscriptions.change.keepTitle')}
                        description={t('orders.subscriptions.change.keepBody')}
                        confirmLabel={t('orders.subscriptions.change.keep')}
                      />
                    ) : null}
                  </>
                ) : change?.status === 'APPLIED' ? (
                  <p data-testid="subscription-change-state">
                    {t(
                      change.answeredByBuyer
                        ? 'orders.subscriptions.change.appliedAccepted'
                        : 'orders.subscriptions.change.appliedCounter',
                      {
                        date: change.appliedAt ? dateTimeLabel(change.appliedAt) : '',
                        from: change.effectiveFrom ? longDate(change.effectiveFrom) : 'none',
                      },
                    )}
                  </p>
                ) : (
                  <p className="text-muted-foreground">{t('orders.subscriptions.change.none')}</p>
                )}
                {subscription.canPropose ? (
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    data-testid="subscription-change-open"
                  >
                    <Link href={routes.orders.subscriptionChange(subscription.id)}>
                      <Pencil />
                      {declined
                        ? t('orders.subscriptions.change.proposeAnother')
                        : t('orders.subscriptions.change.open')}
                    </Link>
                  </Button>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>{t('orders.subscriptions.planTitle')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-1 text-sm">
                <p className="flex items-start gap-2" data-testid="subscription-plan">
                  <CalendarCheck2
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span>
                    {[
                      t('orders.subscriptions.every', {
                        weekday: weekdayName(subscription.weekday, locale),
                      }),
                      subscription.windowStart && subscription.windowEnd
                        ? t('orders.window', {
                            start: subscription.windowStart,
                            end: subscription.windowEnd,
                          })
                        : t('orders.allDay'),
                    ].join(' · ')}
                  </span>
                </p>
                <p className="pl-6 text-muted-foreground">
                  {subscription.endDate
                    ? t('orders.subscriptions.fromTo', {
                        from: shortDate(subscription.startDate),
                        to: shortDate(subscription.endDate),
                      })
                    : t('orders.subscriptions.fromOpen', {
                        from: shortDate(subscription.startDate),
                      })}
                </p>
              </div>
              <ul className="grid gap-1.5 border-t pt-3 text-sm">
                {subscription.lines.map((line) => (
                  <li key={line.id} className="flex justify-between gap-4">
                    <span className="min-w-0 break-words">
                      {line.quantity} × {line.description}
                    </span>
                    <span className="shrink-0 tabular-nums">{fmt(line.lineTotalMinor)}</span>
                  </li>
                ))}
              </ul>
              <dl className="grid gap-1.5 border-t pt-3 text-sm">
                {subscription.discountMinor > 0 ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{t('quotes.editor.discount')}</dt>
                    <dd className="tabular-nums">−{fmt(subscription.discountMinor)}</dd>
                  </div>
                ) : null}
                {subscription.fulfillmentMode === 'DELIVERY' ? (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">
                      {t('orders.subscriptions.deliveryFee')}
                    </dt>
                    <dd className="tabular-nums">{fmt(subscription.deliveryFeeMinor)}</dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-4 font-semibold">
                  <dt>{t('orders.subscriptions.perDeliveryTotal')}</dt>
                  <dd className="tabular-nums" data-testid="subscription-total">
                    {fmt(subscription.perDeliveryTotalMinor)}
                  </dd>
                </div>
              </dl>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('orders.subscriptions.priceNote')}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t(`orders.modes.${subscription.fulfillmentMode}`)}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-sm">
              {subscription.fulfillmentMode === 'PICKUP' ? (
                <p className="flex items-start gap-2 text-muted-foreground">
                  <Store className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  {t('orders.subscriptions.pickupHint')}
                </p>
              ) : address ? (
                <>
                  <p className="flex items-start gap-2">
                    <MapPin
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 break-words">
                      {[
                        address.addressLine1,
                        address.addressLine2,
                        address.neighborhood,
                        address.city,
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </p>
                  {address.recipientName ? (
                    <p className="text-muted-foreground">
                      {t('orders.subscriptions.recipient', { name: address.recipientName })}
                    </p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">
                    {t('orders.subscriptions.addressHint')}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">{t('orders.subscriptions.noAddress')}</p>
              )}
              {subscription.online ? null : (
                <p className="pt-2 text-xs text-muted-foreground">
                  {t('orders.subscriptions.counterNote')}
                </p>
              )}
            </CardContent>
          </Card>

          {subscription.canWrite ? (
            <div className="flex justify-end">
              <EndSubscriptionDialog
                action={endDeliverySubscriptionAction.bind(null, slug, subscription.id)}
                online={subscription.online}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
