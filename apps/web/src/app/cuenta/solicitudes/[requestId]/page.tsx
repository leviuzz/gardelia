import { ArrowLeft, CircleCheck, FileText, Package, Store, XCircle } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { getBuyerServiceRequest } from '@floral/core';
import { orderMessagePages } from '@floral/domain';
import { BuyerCareBookingCard } from '@/components/account/buyer-care-booking-card';
import { BuyerRequestMessagesCard } from '@/components/account/buyer-request-messages-card';
import { BuyerServiceQuoteActions } from '@/components/account/buyer-service-quote-actions';
import { BuyerSubscriptionCard } from '@/components/account/buyer-subscription-card';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { ServiceRequestDetails } from '@/components/requests/service-request-details';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getBuyerContext } from '@/lib/buyer';
import { orNotFound } from '@/lib/care-portal';
import { money } from '@/lib/format';
import { accountRoutes, publicStoreRoutes } from '@/lib/routes';
import { SERVICE_REQUEST_STATUS_BADGE } from '@/lib/service-request-ui';
import { weekdayName } from '@/lib/weekly-ui';
import {
  acceptServiceQuoteAction,
  acceptSubscriptionChangeAction,
  answerCareBookingAction,
  cancelServiceRequestAction,
  cancelSubscriptionAction,
  declineServiceQuoteAction,
  declineSubscriptionChangeAction,
  pauseSubscriptionAction,
  resumeSubscriptionAction,
  skipSubscriptionDeliveryAction,
  undoSubscriptionSkipAction,
} from '../actions';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * Una richiesta di servizio nel conto di chi l'ha fatta (M5, ADR-089): lo stato, quello che ha
 * scritto e le foto, il motivo se la fioreria non può, «Cancelar solicitud» finché non ha accettato
 * un preventivo. M5-2: il preventivo inviato con le righe, «Aceptar cotización» e «No, gracias»,
 * «Ver mi pedido» quando la fioreria ha fatto l'ordine, i messaggi. La richiesta di un'altra persona
 * risponde 404.
 */
export default async function BuyerServiceRequestPage({
  params,
  searchParams,
}: PageProps<'/cuenta/solicitudes/[requestId]'>) {
  const { requestId } = await params;
  const query = await searchParams;
  const ctx = await getBuyerContext(accountRoutes.requests.detail(requestId));
  const pages = orderMessagePages(query.mensajes);
  const {
    shop,
    request,
    canCancel,
    quote,
    quoteDeclined,
    order,
    thread,
    timeZone,
    booking,
    subscription,
  } = await orNotFound(getBuyerServiceRequest(ctx, requestId, { messagePages: pages }));
  const t = await getTranslations();
  const format = await getFormatter();
  const locale = await getLocale();
  // M7-1: il preventivo di «Flores cada semana» vale per una consegna e si ripete.
  const weekly = quote?.weeklyPlan ?? null;
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T12:00:00Z`), {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const serviceName = request.service.name ?? t(`serviceNames.${request.service.kind}`);

  return (
    <div className="space-y-6">
      <Link
        href={accountRoutes.requests.list}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t('account.requests.back')}
      </Link>

      {query.enviada === '1' ? (
        <Alert variant="success" data-testid="request-sent">
          <CircleCheck aria-hidden="true" />
          <AlertDescription>{t('account.requests.sent', { shop: shop.name })}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <h1 className="font-display text-3xl font-semibold tracking-tight break-words">
          {serviceName}
        </h1>
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="tabular-nums">{request.numberLabel}</span>
          <span aria-hidden="true">·</span>
          <Link
            href={publicStoreRoutes(shop.slug).home}
            className="inline-flex items-center gap-1 hover:text-foreground"
          >
            <Store className="size-4" aria-hidden="true" />
            {shop.name}
          </Link>
          <span aria-hidden="true">·</span>
          {format.dateTime(request.createdAt, { day: 'numeric', month: 'long', year: 'numeric' })}
        </p>
        <Badge variant={SERVICE_REQUEST_STATUS_BADGE[request.status]} data-testid="request-status">
          {booking
            ? t(`account.requests.bookingStatuses.${request.status}`)
            : t(`account.requests.statuses.${request.status}`)}
        </Badge>
        <p className="text-sm text-muted-foreground">
          {subscription
            ? t('account.subscription.requestHint', { shop: shop.name })
            : booking
              ? t(`account.requests.bookingStatusHints.${request.status}`, { shop: shop.name })
              : t(`account.requests.statusHints.${request.status}`, { shop: shop.name })}
        </p>
      </div>

      {request.status === 'DECLINED' && request.declineReason ? (
        <Alert variant="destructive" data-testid="request-declined">
          <XCircle aria-hidden="true" />
          <AlertDescription className="space-y-1">
            <p className="font-medium">
              {t('account.requests.declinedTitle', { shop: shop.name })}
            </p>
            <p className="whitespace-pre-line">{request.declineReason}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {order ? (
        <Alert variant="success" data-testid="request-order">
          <Package aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t('account.requests.orderReady', { shop: shop.name, number: order.numberLabel })}
            <Link
              href={accountRoutes.orders.detail(order.id)}
              className="font-medium underline-offset-4 hover:underline"
            >
              {t('account.requests.orderOpen')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {quoteDeclined ? (
        <Alert variant="info" data-testid="request-quote-declined">
          <AlertDescription>
            {t('account.requests.quote.youDeclined', { shop: shop.name })}
          </AlertDescription>
        </Alert>
      ) : null}

      {booking ? (
        <BuyerCareBookingCard
          booking={booking}
          shop={shop.name}
          accept={answerCareBookingAction.bind(null, request.id, true)}
          decline={answerCareBookingAction.bind(null, request.id, false)}
          contractHref={
            booking.subscriptionId ? accountRoutes.care.contract(booking.subscriptionId) : null
          }
        />
      ) : null}

      {subscription ? (
        <BuyerSubscriptionCard
          subscription={subscription}
          shop={shop.name}
          skip={skipSubscriptionDeliveryAction.bind(null, request.id)}
          undo={undoSubscriptionSkipAction.bind(null, request.id)}
          cancel={cancelSubscriptionAction.bind(null, request.id)}
          pause={pauseSubscriptionAction.bind(null, request.id)}
          resume={resumeSubscriptionAction.bind(null, request.id)}
          acceptChange={acceptSubscriptionChangeAction.bind(null, request.id)}
          declineChange={declineSubscriptionChangeAction.bind(null, request.id)}
          againHref={publicStoreRoutes(shop.slug).service(request.service.id)}
        />
      ) : null}

      {quote ? (
        <Card data-testid="request-quote">
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('account.requests.quote.title')}
              <span className="text-sm font-normal text-muted-foreground tabular-nums">
                {quote.numberLabel}
              </span>
            </CardTitle>
            <CardDescription>
              {quote.status === 'EXPIRED' && quote.validUntil
                ? t('account.requests.quote.expired', { date: day(quote.validUntil) })
                : quote.status === 'ACCEPTED'
                  ? t('account.requests.quote.acceptedHint', { shop: shop.name })
                  : quote.validUntil
                    ? t('account.requests.quote.validUntil', { date: day(quote.validUntil) })
                    : t('account.requests.quote.subtitle', { shop: shop.name })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {quote.title ? <p className="font-medium">{quote.title}</p> : null}
            {weekly ? (
              <div
                className="space-y-1 rounded-lg bg-muted/40 p-3 text-sm"
                data-testid="request-quote-plan"
              >
                <p className="font-medium">
                  {[
                    t('account.subscription.every', {
                      weekday: weekdayName(weekly.weekday, locale),
                    }),
                    weekly.windowStart && weekly.windowEnd
                      ? t('orders.window', { start: weekly.windowStart, end: weekly.windowEnd })
                      : t('orders.allDay'),
                    t(`orders.modes.${weekly.fulfillmentMode}`),
                  ].join(' · ')}
                </p>
                <p>
                  {weekly.endDate
                    ? t('account.subscription.planEnd', {
                        first: day(weekly.firstDelivery),
                        to: day(weekly.endDate),
                        count: weekly.deliveries ?? 0,
                      })
                    : t('account.subscription.planOpen', { first: day(weekly.firstDelivery) })}
                </p>
                <p className="text-muted-foreground">{t('account.subscription.oneDelivery')}</p>
              </div>
            ) : null}
            <ul className="divide-y rounded-lg border text-sm" data-testid="request-quote-lines">
              {quote.lines.map((line) => (
                <li key={line.id} className="flex items-start justify-between gap-3 p-3">
                  <span className="min-w-0 break-words">
                    <span className="tabular-nums">{line.quantity} ×</span> {line.description}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {money(line.lineTotalMinor, quote.currency)}
                  </span>
                </li>
              ))}
            </ul>
            <dl className="grid gap-1 text-sm">
              {quote.discountMinor > 0 ? (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">
                      {t('account.requests.quote.subtotal')}
                    </dt>
                    <dd className="tabular-nums">{money(quote.subtotalMinor, quote.currency)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">
                      {t('account.requests.quote.discount')}
                    </dt>
                    <dd className="tabular-nums">−{money(quote.discountMinor, quote.currency)}</dd>
                  </div>
                </>
              ) : null}
              {weekly && weekly.deliveryFeeMinor > 0 ? (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t('account.subscription.fee')}</dt>
                  <dd className="tabular-nums">{money(weekly.deliveryFeeMinor, quote.currency)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-3 text-base font-semibold">
                <dt>
                  {weekly
                    ? t('account.subscription.perDeliveryLabel')
                    : t('account.requests.quote.total')}
                </dt>
                <dd className="tabular-nums" data-testid="request-quote-total">
                  {money(weekly ? weekly.perDeliveryTotalMinor : quote.totalMinor, quote.currency)}
                </dd>
              </div>
            </dl>
            {weekly ? (
              <p className="text-sm text-muted-foreground">
                {t('account.subscription.payNote', { shop: shop.name })}
              </p>
            ) : null}
            {quote.notes ? (
              <p className="text-sm whitespace-pre-line text-muted-foreground">{quote.notes}</p>
            ) : null}
            {quote.canAnswer ? (
              <BuyerServiceQuoteActions
                accept={acceptServiceQuoteAction.bind(null, request.id)}
                decline={declineServiceQuoteAction.bind(null, request.id)}
                quoteId={quote.id}
                version={quote.version}
                shop={shop.name}
                total={money(
                  weekly ? weekly.perDeliveryTotalMinor : quote.totalMinor,
                  quote.currency,
                )}
                weekly={weekly !== null}
              />
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <BuyerRequestMessagesCard
        requestId={request.id}
        thread={thread}
        shopName={shop.name}
        pages={pages}
        timeZone={timeZone}
      />

      <Card>
        <CardHeader>
          <CardTitle>{t('account.requests.whatYouSent')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ServiceRequestDetails
            request={request}
            photoSrc={(photoId, thumb) =>
              accountRoutes.requests.photo(request.id, photoId, { thumb })
            }
          />
        </CardContent>
      </Card>

      {canCancel ? (
        <ConfirmActionDialog
          action={cancelServiceRequestAction.bind(null, request.id)}
          trigger={
            <Button variant="outline" data-testid="request-cancel">
              {t('account.requests.cancel')}
            </Button>
          }
          title={t('account.requests.cancelTitle', { number: request.numberLabel })}
          description={t('account.requests.cancelBody', { shop: shop.name })}
          confirmLabel={t('account.requests.cancelConfirm')}
        />
      ) : null}
    </div>
  );
}
