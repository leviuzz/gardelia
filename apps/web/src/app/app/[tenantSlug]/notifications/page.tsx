import { Bell } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { getMyNotificationSettings } from '@floral/core';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getTenantContext } from '@/lib/tenant';
import { updateNotificationsAction } from './actions';
import { NotificationsForm } from './notifications-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notifications');
  return { title: t('title') };
}

/**
 * «Le mie notifiche» (ADR-096), dal menu della persona: le email che chi è collegato riceve da
 * questa fioreria. Oggi il riassunto del giorno: cosa contiene (solo quello che il suo ruolo può
 * vedere), quando arriva, e la casella per accenderlo o spegnerlo. Ogni ruolo ci entra.
 */
export default async function NotificationsPage({
  params,
}: PageProps<'/app/[tenantSlug]/notifications'>) {
  const { tenantSlug } = await params;
  const ctx = await getTenantContext(tenantSlug);
  const settings = await getMyNotificationSettings(ctx);
  const t = await getTranslations('notifications');
  const { sections } = settings.dailySummary;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={t('title')} description={t('description', { shop: ctx.tenantName })} />
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="size-5 text-primary" aria-hidden="true" />
            {t('dailySummary.title')}
          </CardTitle>
          <CardDescription>{t('dailySummary.when')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {settings.emailsSent ? null : (
            <Alert>
              <AlertDescription>{t('dailySummary.demo')}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-1 text-sm">
            <p>{t('dailySummary.contains')}</p>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              {sections.orders ? <li>{t('dailySummary.orders')}</li> : null}
              {sections.visits ? <li>{t('dailySummary.visits')}</li> : null}
              {sections.occasions ? <li>{t('dailySummary.occasions')}</li> : null}
            </ul>
          </div>
          <NotificationsForm
            action={updateNotificationsAction.bind(null, tenantSlug)}
            dailySummary={settings.dailySummary.on}
          />
          <p className="text-xs text-muted-foreground">{t('dailySummary.defaultOn')}</p>
        </CardContent>
      </Card>
    </div>
  );
}
