import { ArrowLeft, CalendarX2, Info } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import {
  ConflictError,
  NotFoundError,
  hasPermission,
  previewDeliverySubscription,
  type DeliverySubscriptionDraftDto,
} from '@floral/core';
import { isUuid } from '@floral/domain';
import { CreateSubscriptionForm } from '@/components/orders/subscription-forms';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { calendarDate } from '@/lib/quote-ui';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { weekdayName } from '@/lib/weekly-ui';
import { createDeliverySubscriptionAction } from '../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('orders.subscriptions.create');
  return { title: t('title') };
}

/**
 * «Trasforma in abbonamento» (M7-1, ADR-095): dal preventivo accettato con il piano della
 * settimana. Il piano, le prime 8 consegne (quelle in un giorno chiuso salteranno, e lo diciamo),
 * dove si consegna e, per un cliente del banco, «Sì, ho avvisato il cliente»; poi «Conferma
 * l'abbonamento». Con l'abbonamento già nato si va lì.
 */
export default async function NewDeliverySubscriptionPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/orders/subscriptions/new'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  const routes = tenantRoutes(ctx.tenantSlug);
  const quoteId = (await searchParams).quote;
  if (typeof quoteId !== 'string' || !isUuid(quoteId)) notFound();
  // Senza permesso (staff): si torna al preventivo, come «Convertir en pedido».
  if (!hasPermission(ctx, 'subscriptions:write') || !hasPermission(ctx, 'orders:write')) {
    redirect(routes.quotes.detail(quoteId));
  }
  const t = await getTranslations();
  let draft: DeliverySubscriptionDraftDto | null = null;
  let conflict: string | null = null;
  try {
    draft = await previewDeliverySubscription(ctx, quoteId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    if (!(error instanceof ConflictError)) throw error;
    const key = `errors.conflict.${error.reason}`;
    conflict = t.has(key) ? t(key) : t('errors.generic');
  }
  if (draft?.existing) redirect(routes.orders.subscription(draft.existing.id));

  const format = await getFormatter();
  const locale = await getLocale();
  const longDate = (value: string) =>
    format.dateTime(calendarDate(value), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const shortDate = (value: string) =>
    format.dateTime(calendarDate(value), { dateStyle: 'medium', timeZone: 'UTC' });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={routes.quotes.detail(quoteId)}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t('orders.subscriptions.create.backToQuote')}
      </Link>
      <PageHeader
        title={t('orders.subscriptions.create.title')}
        description={
          draft
            ? t('orders.subscriptions.create.subtitle', {
                quote: draft.quote.numberLabel,
                customer: draft.customer.displayName,
              })
            : undefined
        }
      />

      {conflict || !draft ? (
        <Alert variant="warning">
          <Info aria-hidden="true" />
          <AlertDescription>{conflict}</AlertDescription>
        </Alert>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>{t('orders.subscriptions.planTitle')}</CardTitle>
              <CardDescription>
                {[
                  t('orders.subscriptions.every', {
                    weekday: weekdayName(draft.plan.weekday, locale),
                  }),
                  draft.plan.windowStart && draft.plan.windowEnd
                    ? t('orders.window', {
                        start: draft.plan.windowStart,
                        end: draft.plan.windowEnd,
                      })
                    : t('orders.allDay'),
                  t(`orders.modes.${draft.plan.fulfillmentMode}`),
                ].join(' · ')}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <p data-testid="subscription-draft-period">
                {draft.endDate
                  ? t('orders.subscriptions.create.periodEnd', {
                      from: shortDate(draft.startDate),
                      to: shortDate(draft.endDate),
                      count: draft.plan.deliveries ?? 0,
                    })
                  : t('orders.subscriptions.create.periodOpen', {
                      from: shortDate(draft.startDate),
                    })}
              </p>
              <p className="font-medium">
                {t('orders.subscriptions.perDelivery', {
                  amount: money(draft.plan.perDeliveryTotalMinor, ctx.currency),
                })}
              </p>
              <div className="space-y-2">
                <p className="font-medium">{t('orders.subscriptions.create.firstDeliveries')}</p>
                <ul className="grid gap-1.5" data-testid="subscription-draft-deliveries">
                  {draft.deliveries.map((delivery) => (
                    <li
                      key={delivery.date}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="first-letter:uppercase">{longDate(delivery.date)}</span>
                      {delivery.closed ? (
                        <Badge variant="warning">
                          <CalendarX2 aria-hidden="true" />
                          {t('orders.subscriptions.states.CLOSED')}
                        </Badge>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {draft.deliveries.some((delivery) => delivery.closed) ? (
                  <p className="text-xs text-muted-foreground">
                    {t('orders.subscriptions.create.closedHint')}
                  </p>
                ) : null}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('orders.subscriptions.create.howItWorks')}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('orders.subscriptions.create.confirmTitle')}</CardTitle>
            </CardHeader>
            <CardContent>
              <CreateSubscriptionForm
                action={createDeliverySubscriptionAction.bind(null, ctx.tenantSlug, quoteId)}
                delivery={draft.plan.fulfillmentMode === 'DELIVERY'}
                addresses={draft.addresses.map((address) => ({
                  id: address.id,
                  label: [address.label, address.addressLine1, address.neighborhood, address.city]
                    .filter(Boolean)
                    .join(' · '),
                  recipient: address.recipientName,
                }))}
                defaultAddressId={
                  draft.requestAddress
                    ? null
                    : (draft.addresses.find((address) => address.isDefault)?.id ??
                      draft.addresses[0]?.id ??
                      null)
                }
                requestAddressLabel={
                  draft.requestAddress
                    ? [
                        draft.requestAddress.addressLine1,
                        draft.requestAddress.neighborhood,
                        draft.requestAddress.city,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : null
                }
                online={draft.online}
              />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
