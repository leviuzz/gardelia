import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import {
  ConflictError,
  NotFoundError,
  getDeliverySubscriptionChangeForm,
  hasPermission,
} from '@floral/core';
import { Forbidden } from '@/components/forbidden';
import { SubscriptionChangeForm } from '@/components/orders/subscription-change-form';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import { calendarDate } from '@/lib/quote-ui';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { weekdayName } from '@/lib/weekly-ui';
import { proposeDeliverySubscriptionChangeAction } from '../../actions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('orders.subscriptions.changeForm');
  return { title: t('metaTitle') };
}

/**
 * «Cambia l'abbonamento» (M7-2, ADR-095): voci, prezzi, sconto, consegna o ritiro, fascia dello
 * stesso giorno. A chi ha il conto il cambio arriva da accettare; al banco vale subito con «Sì, ho
 * avvisato il cliente». Solo chi può cambiare l'abbonamento (proprietario e gerente).
 */
export default async function DeliverySubscriptionChangePage({
  params,
}: PageProps<'/app/[tenantSlug]/orders/subscriptions/[subscriptionId]/change'>) {
  const { tenantSlug, subscriptionId } = await params;
  const ctx = await getTenantContext(tenantSlug);
  if (!hasPermission(ctx, 'subscriptions:write')) return <Forbidden />;
  const routes = tenantRoutes(ctx.tenantSlug);
  let form;
  try {
    form = await getDeliverySubscriptionChangeForm(ctx, subscriptionId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    // Finito nel frattempo: si torna alla sua pagina, che lo dice.
    if (error instanceof ConflictError) redirect(routes.orders.subscription(subscriptionId));
    throw error;
  }
  const t = await getTranslations('orders.subscriptions.changeForm');
  const format = await getFormatter();
  const locale = await getLocale();
  const weekday = weekdayName(form.weekday, locale);
  const effectiveLabel = form.effectiveFrom
    ? format.dateTime(calendarDate(form.effectiveFrom), {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC',
      })
    : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={routes.orders.subscription(form.id)}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        {t('back', { number: form.numberLabel })}
      </Link>
      <PageHeader
        title={t('title', { number: form.numberLabel })}
        description={t('description', { customer: form.customer.displayName, weekday })}
      />
      {form.pending ? (
        <Alert variant="info" data-testid="change-pending">
          <AlertDescription>{t('pending')}</AlertDescription>
        </Alert>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <SubscriptionChangeForm
              action={proposeDeliverySubscriptionChangeAction.bind(null, ctx.tenantSlug, form.id)}
              terms={form.terms}
              currency={form.currency}
              online={form.online}
              windows={form.windows}
              addresses={form.addresses}
              weekdayLabel={weekday}
              effectiveLabel={effectiveLabel}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
