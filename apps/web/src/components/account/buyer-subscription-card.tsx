import { CalendarX2, Package, Repeat, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import type { BuyerDeliverySubscriptionDto } from '@floral/core';
import { BuyerSubscriptionChangeActions } from '@/components/account/buyer-subscription-change-actions';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { SubscriptionChangeDiff } from '@/components/orders/subscription-change-diff';
import {
  PauseSubscriptionDialog,
  ResumeSubscriptionDialog,
} from '@/components/orders/subscription-forms';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ActionState } from '@/lib/action-state';
import { money } from '@/lib/format';
import { calendarDate } from '@/lib/quote-ui';
import { accountRoutes } from '@/lib/routes';
import { DELIVERY_STATE_BADGE, endReasonKey, weekdayName } from '@/lib/weekly-ui';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * «Tu suscripción» nella pagina della richiesta (M7-1, ADR-095): il piano, il prezzo di ogni
 * consegna, le prossime consegne con «Saltar esta entrega» e «Quiero recibirla» fino a 3 giorni
 * prima, «Ver pedido», gli ultimi pedidos e «Cancelar suscripción». Finita: il motivo e il messaggio
 * della fioreria. M7-2: la pausa («Pausar mis entregas», «Reanudar», «Cancelar la pausa») e il cambio
 * proposto dalla fioreria («Aceptar cambio», «No, gracias»), poi la risposta data. I pulsanti li
 * decide il servizio (`canSkip`, `canUndo`, `canCancel`, `canPauseFrom`, `canResume`, `canAnswer`).
 */
export async function BuyerSubscriptionCard({
  subscription,
  shop,
  skip,
  undo,
  cancel,
  pause,
  resume,
  acceptChange,
  declineChange,
  againHref,
}: {
  readonly subscription: BuyerDeliverySubscriptionDto;
  readonly shop: string;
  readonly skip: Action;
  readonly undo: Action;
  readonly cancel: Action;
  readonly pause: Action;
  readonly resume: Action;
  readonly acceptChange: Action;
  readonly declineChange: Action;
  /** «Pedirla otra vez»: la pagina del servizio nella vetrina. */
  readonly againHref: string;
}) {
  const t = await getTranslations('account.subscription');
  const tOrders = await getTranslations('orders');
  const format = await getFormatter();
  const locale = await getLocale();
  const fmt = (minor: number) => money(minor, subscription.currency);
  const longDate = (value: string) =>
    format.dateTime(calendarDate(value), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const shortDate = (value: string) =>
    format.dateTime(calendarDate(value), { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const open = subscription.status === 'ACTIVE' || subscription.status === 'PAUSED';
  const items = subscription.perDelivery.subtotalMinor - subscription.perDelivery.discountMinor;
  const dayLabel = (value: Date) => format.dateTime(value, { day: 'numeric', month: 'long' });
  const pauseState = subscription.pause;
  const pauseText = pauseState
    ? t(
        `pause.${pauseState.running ? 'running' : 'scheduled'}${
          pauseState.resumeDate ? 'Until' : pauseState.byBuyer ? 'Open' : 'OpenShop'
        }`,
        {
          shop,
          from: longDate(pauseState.startDate),
          back: pauseState.resumeDate ? longDate(pauseState.resumeDate) : '',
        },
      )
    : null;
  const pauseStarts = subscription.upcoming
    .filter((delivery) => delivery.canPauseFrom)
    .map((delivery) => ({ value: delivery.date, label: longDate(delivery.date) }));
  const pauseDates = subscription.upcoming.map((delivery) => ({
    value: delivery.date,
    label: longDate(delivery.date),
  }));
  const change = subscription.change;

  return (
    <Card data-testid="buyer-subscription">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Repeat className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('title')}
          <span className="text-sm font-normal text-muted-foreground tabular-nums">
            {subscription.numberLabel}
          </span>
          <Badge
            variant={open && !pauseState?.running ? 'success' : 'muted'}
            data-testid="buyer-subscription-status"
          >
            {open
              ? pauseState?.running
                ? t('statusPaused')
                : t('statusActive')
              : t('statusEnded')}
          </Badge>
        </CardTitle>
        <CardDescription>
          {[
            t('every', { weekday: weekdayName(subscription.weekday, locale) }),
            subscription.windowStart && subscription.windowEnd
              ? tOrders('window', { start: subscription.windowStart, end: subscription.windowEnd })
              : tOrders('allDay'),
            tOrders(`modes.${subscription.fulfillmentMode}`),
          ].join(' · ')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        {change?.status === 'PENDING' && change.canAnswer ? (
          <div
            className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-4"
            data-testid="buyer-subscription-change"
          >
            <p className="font-medium">{t('change.title', { shop })}</p>
            <p className="text-muted-foreground">{t('change.body')}</p>
            {change.message ? (
              <p className="break-words whitespace-pre-line">
                {t('change.message', { shop, message: change.message })}
              </p>
            ) : null}
            <SubscriptionChangeDiff
              before={change.before}
              after={change.after}
              diff={change.diff}
              currency={subscription.currency}
            />
            <p className="text-muted-foreground">
              {change.effectiveFrom
                ? t('change.effective', { date: longDate(change.effectiveFrom) })
                : t('change.effectiveNone')}
            </p>
            <BuyerSubscriptionChangeActions
              accept={acceptChange}
              decline={declineChange}
              changeId={change.id}
              shop={shop}
              total={fmt(change.after.totalMinor)}
            />
          </div>
        ) : change?.status === 'APPLIED' && change.answeredAt ? (
          <p className="text-muted-foreground" data-testid="buyer-subscription-change-state">
            {t('change.accepted', {
              date: dayLabel(change.answeredAt),
              from: change.effectiveFrom ? longDate(change.effectiveFrom) : 'none',
            })}
          </p>
        ) : change?.status === 'DECLINED' && change.answeredAt ? (
          <p className="text-muted-foreground" data-testid="buyer-subscription-change-state">
            {t('change.declined', { date: dayLabel(change.answeredAt) })}
          </p>
        ) : null}

        {open ? null : (
          <Alert variant="info" data-testid="buyer-subscription-ended">
            <AlertDescription className="space-y-1">
              <p>
                {t(`endedBy.${endReasonKey(subscription.endReason)}`, {
                  shop,
                  date: subscription.endedAt
                    ? format.dateTime(subscription.endedAt, { day: 'numeric', month: 'long' })
                    : shortDate(subscription.endDate ?? subscription.startDate),
                })}
              </p>
              {subscription.endMessage ? (
                <p className="break-words whitespace-pre-line">
                  {t('endMessage', { shop, message: subscription.endMessage })}
                </p>
              ) : null}
              <Link href={againHref} className="font-medium underline-offset-4 hover:underline">
                {t('again')}
              </Link>
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-1">
          <p>
            {subscription.endDate
              ? t('periodEnd', {
                  from: shortDate(subscription.startDate),
                  to: shortDate(subscription.endDate),
                  count: subscription.deliveryCount ?? 0,
                })
              : t('periodOpen', { from: shortDate(subscription.startDate) })}
          </p>
          <p className="font-medium" data-testid="buyer-subscription-price">
            {subscription.perDelivery.deliveryFeeMinor > 0
              ? t('perDeliveryWithFee', {
                  items: fmt(items),
                  fee: fmt(subscription.perDelivery.deliveryFeeMinor),
                  total: fmt(subscription.perDelivery.totalMinor),
                })
              : t('perDelivery', { total: fmt(subscription.perDelivery.totalMinor) })}
          </p>
          <ul className="text-muted-foreground">
            {subscription.lines.map((line, index) => (
              <li key={index} className="break-words">
                {line.quantity} × {line.description}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t('payNote', { shop })}</p>
        </div>

        {open && (pauseState || pauseStarts.length > 0) ? (
          <div
            className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
            data-testid="buyer-subscription-pause"
          >
            <div className="min-w-0 space-y-1">
              {pauseState && pauseText ? (
                <>
                  <p className="font-medium" data-testid="buyer-subscription-pause-state">
                    {pauseText}
                  </p>
                  {pauseState.byBuyer ? null : (
                    <p className="text-xs text-muted-foreground">{t('pause.byShop', { shop })}</p>
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">{t('pause.hint')}</p>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {pauseState ? (
                subscription.canResume ? (
                  <ResumeSubscriptionDialog
                    action={resume}
                    notice={false}
                    testId="buyer-resume"
                    labels={{
                      open: pauseState.running ? t('pause.resume') : t('pause.cancel'),
                      title: pauseState.running ? t('pause.resumeTitle') : t('pause.cancelTitle'),
                      body: t('pause.resumeBody', { shop }),
                      submit: pauseState.running ? t('pause.resume') : t('pause.cancel'),
                    }}
                  />
                ) : null
              ) : (
                <PauseSubscriptionDialog
                  action={pause}
                  starts={pauseStarts}
                  dates={pauseDates}
                  notice={false}
                  testId="buyer-pause-open"
                  labels={{
                    open: t('pause.open'),
                    title: t('pause.title'),
                    body: t('pause.body', { shop }),
                    from: t('pause.from'),
                    back: t('pause.back'),
                    backOpen: t('pause.backOpen'),
                    submit: t('pause.submit'),
                  }}
                />
              )}
            </div>
          </div>
        ) : null}

        {open && subscription.upcoming.length > 0 ? (
          <div className="space-y-2">
            <h3 className="font-medium">{t('upcoming')}</h3>
            <ul className="divide-y rounded-lg border" data-testid="buyer-subscription-deliveries">
              {subscription.upcoming.map((delivery) => (
                <li
                  key={delivery.date}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                  data-testid={`buyer-delivery-${delivery.date}`}
                >
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium first-letter:uppercase">{longDate(delivery.date)}</p>
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <Badge variant={DELIVERY_STATE_BADGE[delivery.state]}>
                        {delivery.state === 'SKIPPED' && delivery.skipReason
                          ? t(`skippedBy.${delivery.skipReason}`, { shop })
                          : t(`states.${delivery.state}`, { shop })}
                      </Badge>
                      {delivery.canSkip || delivery.canUndo ? (
                        <span>{t('changeUntil', { date: shortDate(delivery.changeUntil) })}</span>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {delivery.order ? (
                      <Button asChild variant="outline" size="sm">
                        <Link href={accountRoutes.orders.detail(delivery.order.id)}>
                          <Package />
                          {t('viewOrder', { number: delivery.order.numberLabel })}
                        </Link>
                      </Button>
                    ) : null}
                    {delivery.canSkip ? (
                      <ConfirmActionDialog
                        action={skip}
                        fields={{ date: delivery.date }}
                        confirmVariant="default"
                        trigger={
                          <Button
                            variant="outline"
                            size="sm"
                            data-testid={`buyer-skip-${delivery.date}`}
                          >
                            <CalendarX2 />
                            {t('skip')}
                          </Button>
                        }
                        title={t('skipTitle', { date: longDate(delivery.date) })}
                        description={t('skipBody', { shop })}
                        confirmLabel={t('skipConfirm')}
                      />
                    ) : null}
                    {delivery.canUndo ? (
                      <ConfirmActionDialog
                        action={undo}
                        fields={{ date: delivery.date }}
                        confirmVariant="default"
                        trigger={
                          <Button
                            variant="outline"
                            size="sm"
                            data-testid={`buyer-undo-${delivery.date}`}
                          >
                            <Undo2 />
                            {t('undo')}
                          </Button>
                        }
                        title={t('undoTitle', { date: longDate(delivery.date) })}
                        description={t('undoBody', { shop })}
                        confirmLabel={t('undoConfirm')}
                      />
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {subscription.orders.length > 0 ? (
          <div className="space-y-2">
            <h3 className="font-medium">{t('orders')}</h3>
            <ul className="grid gap-1.5">
              {subscription.orders.map((order) => (
                <li key={order.id}>
                  <Link
                    href={accountRoutes.orders.detail(order.id)}
                    className="flex flex-wrap items-center justify-between gap-2 hover:underline"
                  >
                    <span>
                      <span className="tabular-nums">{order.numberLabel}</span> ·{' '}
                      {shortDate(order.date)}
                    </span>
                    <Badge variant="secondary">{tOrders(`statuses.${order.status}`)}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {subscription.canCancel ? (
          <ConfirmActionDialog
            action={cancel}
            trigger={
              <Button variant="outline" data-testid="buyer-subscription-cancel">
                {t('cancel')}
              </Button>
            }
            title={t('cancelTitle')}
            description={t('cancelBody', { shop })}
            confirmLabel={t('cancelConfirm')}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
