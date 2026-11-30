import {
  ArrowLeft,
  CalendarHeart,
  FileText,
  Lock,
  Mail,
  Package,
  Phone,
  Repeat,
  UserRound,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getServiceRequest, hasPermission } from '@floral/core';
import { orderMessagePages } from '@floral/domain';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { ActionButton } from '@/components/form/action-button';
import { Forbidden } from '@/components/forbidden';
import { PageHeader } from '@/components/page-header';
import { CareBookingCard } from '@/components/requests/care-booking-card';
import { ServiceRequestDetails } from '@/components/requests/service-request-details';
import { ServiceRequestMessagesCard } from '@/components/requests/service-request-messages-card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { orNotFound } from '@/lib/care-portal';
import { money } from '@/lib/format';
import { tenantRoutes } from '@/lib/routes';
import { SERVICE_REQUEST_STATUS_BADGE } from '@/lib/service-request-ui';
import { getTenantContext } from '@/lib/tenant';
import {
  acceptCareBookingAction,
  closeServiceRequestAction,
  declineServiceRequestAction,
  prepareCareContractAction,
  prepareServiceQuoteAction,
  proposeCareBookingAction,
} from '../actions';
import { DeclineRequestForm } from './decline-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('requests');
  return { title: t('title') };
}

/**
 * Una richiesta di servizio (M5, ADR-089): quello che ha scritto chi compra, le foto (rotte private),
 * il cliente del CRM con telefono ed email, «Rifiuta» per proprietario e gerente finché è aperta.
 * M5-2: il preventivo legato («Prepara preventivo», il «no» di chi compra), «Crea l'ordine» dal
 * preventivo accettato, «Crea il contratto» per Floral Care, «Chiudi la richiesta» e i messaggi.
 * Un ID di un'altra fioreria risponde 404 con l'evento di sicurezza.
 */
export default async function ServiceRequestPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/requests/[requestId]'>) {
  const { tenantSlug, requestId } = await params;
  const query = await searchParams;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'requests:read')) return <Forbidden />;
  const {
    request,
    customer,
    buyerDeleted,
    canDecline,
    quote,
    quoteDeclined,
    order,
    subscription,
    canPrepareQuote,
    canCreateOrder,
    canCreateSubscription,
    canCreateContract,
    canClose,
    booking,
  } = await orNotFound(getServiceRequest(ctx, requestId));
  const t = await getTranslations();
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const serviceName = request.service.name ?? t(`serviceNames.${request.service.kind}`);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={routes.requests.list()}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t('requests.title')}
      </Link>
      <PageHeader
        title={`${request.numberLabel} · ${serviceName}`}
        description={t('requests.receivedLong', {
          date: format.dateTime(request.createdAt, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            hour: 'numeric',
            minute: '2-digit',
            timeZone: ctx.timezone,
          }),
        })}
      />
      <Badge variant={SERVICE_REQUEST_STATUS_BADGE[request.status]} data-testid="request-status">
        {t(`requests.statuses.${request.status}`)}
      </Badge>

      {request.status === 'DECLINED' && request.declineReason ? (
        <Alert variant="info">
          <AlertDescription className="space-y-1">
            <p className="font-medium">{t('requests.declinedTitle')}</p>
            <p className="whitespace-pre-line">{request.declineReason}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t('requests.customerTitle')}</CardTitle>
          {buyerDeleted ? <CardDescription>{t('requests.buyerDeleted')}</CardDescription> : null}
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2 text-sm">
            <li className="flex items-center gap-2">
              <UserRound className="size-4 text-primary" aria-hidden="true" />
              {customer ? (
                <Link
                  href={routes.customers.detail(customer.id)}
                  className="font-medium text-primary hover:underline"
                >
                  {customer.displayName}
                </Link>
              ) : (
                t('requests.deletedBuyer')
              )}
            </li>
            <li className="flex items-center gap-2">
              <Phone className="size-4 text-primary" aria-hidden="true" />
              <a href={`tel:${request.contactPhone}`} className="hover:underline">
                {request.contactPhone}
              </a>
            </li>
            {customer?.email ? (
              <li className="flex items-center gap-2">
                <Mail className="size-4 text-primary" aria-hidden="true" />
                <a href={`mailto:${customer.email}`} className="break-all hover:underline">
                  {customer.email}
                </a>
              </li>
            ) : null}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('requests.detailsTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ServiceRequestDetails
            request={request}
            photoSrc={(photoId, thumb) => routes.requests.photo(request.id, photoId, { thumb })}
          />
        </CardContent>
      </Card>

      {canDecline ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('requests.decline.title')}</CardTitle>
            <CardDescription>{t('requests.decline.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <DeclineRequestForm
              action={declineServiceRequestAction.bind(null, ctx.tenantSlug, request.id)}
            />
          </CardContent>
        </Card>
      ) : request.status === 'NEW' && !hasPermission(ctx, 'requests:write') ? (
        <p className="text-sm text-muted-foreground">{t('requests.staffHint')}</p>
      ) : null}
      {booking ? (
        <CareBookingCard
          booking={booking}
          accept={acceptCareBookingAction.bind(null, ctx.tenantSlug, request.id)}
          propose={proposeCareBookingAction.bind(null, ctx.tenantSlug, request.id)}
          contractHref={
            booking.subscription ? routes.subscriptions.detail(booking.subscription.id) : null
          }
          datesLookupPath={routes.subscriptions.dateSlots()}
        />
      ) : null}
      {booking ? null : (
        <Card data-testid="request-quote-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('requests.quote.title')}
            </CardTitle>
            <CardDescription>{t('requests.quote.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {quoteDeclined ? (
              <Alert variant="warning" data-testid="request-quote-declined">
                <AlertDescription className="space-y-1">
                  <p className="font-medium">{t('requests.quote.declinedTitle')}</p>
                  <p className="whitespace-pre-line">
                    {quoteDeclined.reason ?? t('requests.quote.declinedNoReason')}
                  </p>
                </AlertDescription>
              </Alert>
            ) : null}
            {quote ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span className="tabular-nums">{quote.numberLabel}</span>
                    <Badge variant="secondary" data-testid="request-quote-status">
                      {t(`quotes.statuses.${quote.status}`)}
                    </Badge>
                  </p>
                  <p className="text-sm text-muted-foreground tabular-nums">
                    {money(quote.totalMinor, quote.currency)}
                    {quote.validUntil
                      ? ` · ${t('requests.quote.validUntil', {
                          date: format.dateTime(new Date(`${quote.validUntil}T12:00:00Z`), {
                            day: 'numeric',
                            month: 'long',
                            timeZone: 'UTC',
                          }),
                        })}`
                      : null}
                  </p>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link href={routes.quotes.detail(quote.id)}>{t('requests.quote.open')}</Link>
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{t('requests.quote.none')}</p>
            )}
            {canPrepareQuote ? (
              <ActionButton
                action={prepareServiceQuoteAction.bind(null, ctx.tenantSlug, request.id)}
                icon={<FileText />}
                data-testid="request-prepare-quote"
              >
                {quote ? t('requests.quote.prepareAnother') : t('requests.quote.prepare')}
              </ActionButton>
            ) : null}
            {!customer && request.status === 'NEW' ? (
              <p className="text-sm text-muted-foreground">{t('requests.quote.noCustomer')}</p>
            ) : null}
          </CardContent>
        </Card>
      )}

      {canCreateOrder && quote ? (
        <Card data-testid="request-create-order">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Package className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('requests.order.title')}
            </CardTitle>
            <CardDescription>{t('requests.order.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link href={routes.quotes.toOrder(quote.id)}>{t('requests.order.create')}</Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}
      {canCreateSubscription && quote ? (
        <Card data-testid="request-create-subscription">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Repeat className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('requests.subscription.title')}
            </CardTitle>
            <CardDescription>{t('requests.subscription.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link href={routes.orders.newSubscription(quote.id)}>
                {t('requests.subscription.create')}
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}
      {subscription ? (
        <Alert variant="success" data-testid="request-subscription">
          <Repeat aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t('requests.subscription.created', { number: subscription.numberLabel })}
            <Link
              href={routes.orders.subscription(subscription.id)}
              className="font-medium underline-offset-4 hover:underline"
            >
              {t('requests.subscription.open')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
      {order ? (
        <Alert variant="success" data-testid="request-order">
          <Package aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t('requests.order.created', { number: order.numberLabel })}
            <Link
              href={routes.orders.detail(order.id)}
              className="font-medium underline-offset-4 hover:underline"
            >
              {t('requests.order.open')}
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}

      {canCreateContract ? (
        <Card data-testid="request-care-contract">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarHeart className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('requests.care.title')}
            </CardTitle>
            <CardDescription>{t('requests.care.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ActionButton
              action={prepareCareContractAction.bind(null, ctx.tenantSlug, request.id)}
              icon={<CalendarHeart />}
            >
              {t('requests.care.create')}
            </ActionButton>
          </CardContent>
        </Card>
      ) : null}

      <ServiceRequestMessagesCard
        ctx={ctx}
        requestId={request.id}
        buyerName={buyerDeleted ? null : (customer?.displayName ?? null)}
        pages={orderMessagePages(query.mensajes)}
      />

      {canClose ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('requests.close.title')}</CardTitle>
            <CardDescription>{t('requests.close.subtitle')}</CardDescription>
          </CardHeader>
          <CardContent>
            <ConfirmActionDialog
              action={closeServiceRequestAction.bind(null, ctx.tenantSlug, request.id)}
              trigger={
                <Button variant="outline" data-testid="request-close">
                  <Lock aria-hidden="true" />
                  {t('requests.close.action')}
                </Button>
              }
              title={t('requests.close.confirmTitle', { number: request.numberLabel })}
              description={t('requests.close.confirmBody')}
              confirmLabel={t('requests.close.confirm')}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
