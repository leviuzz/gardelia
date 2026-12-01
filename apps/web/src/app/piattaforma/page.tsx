import {
  Activity,
  ArrowRight,
  Bug,
  KeyRound,
  Pause,
  Play,
  ShieldAlert,
  ShieldCheck,
  Star,
  Store,
  Wallet,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { getPlatformOverview, type PlatformSpendDto } from '@floral/core/admin';
import {
  PLATFORM_SWITCHES,
  PLATFORM_TENANT_MODES,
  PLATFORM_TENANT_STATUSES,
  platformQueueAlert,
  type PlatformSwitch,
} from '@floral/domain';
import { ActionButton } from '@/components/form/action-button';
import { PageHeader } from '@/components/page-header';
import { StepUpDialog } from '@/components/platform/step-up-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getPlatformAccess, platformMetadata } from '@/lib/platform';
import { BUDGET_TIME_ZONE, formatUsdFromMicros, spendPercent } from '@/lib/platform-ui';
import { platformRoutes, securityRoutes } from '@/lib/routes';
import { sendTestErrorAction, setPlatformSwitchAction } from './actions';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.title');
}

/** L'interruttore di ogni funzione: la colonna della panoramica. */
const SWITCH_FIELD = {
  AI_IMAGES: 'aiImagesPaused',
  PLANT_ASSISTANT: 'plantAssistantPaused',
} as const satisfies Record<PlatformSwitch, string>;

/**
 * Il pannello della piattaforma (ADR-099), panoramica. Senza la verifica in due passaggi spiega
 * come attivarla (con un conto solo Google, prima la password); chi non è l'amministratore riceve
 * 404. Per l'amministratore: fiorerie per stato e per modo, spesa del mese dell'IA contro il tetto,
 * gli interruttori, la coda delle immagini e l'errore di prova per Sentry (ADR-100), le opinioni da
 * decidere e gli eventi di sicurezza della settimana.
 */
export default async function PlatformOverviewPage() {
  const access = await getPlatformAccess();
  if (access.kind === 'denied') notFound();
  const t = await getTranslations('platform');
  if (access.kind === 'needs_two_factor') {
    return <NeedsTwoFactor hasPassword={access.hasPassword} />;
  }
  const [overview, format, locale] = await Promise.all([
    getPlatformOverview(access.ctx),
    getFormatter(),
    getLocale(),
  ]);
  const { shops, spend, switches, queue } = overview;
  // La coda ferma come la vede l'avviso della manutenzione; con le immagini in pausa aspetta apposta.
  const queueState = switches.aiImagesPaused
    ? 'paused'
    : platformQueueAlert({
          paused: false,
          oldestQueuedMinutes: queue.oldestQueuedMinutes,
          stalledRunning: queue.stalledRunning,
          day: '',
        })
      ? 'stuck'
      : 'ok';

  return (
    <div className="space-y-6">
      <PageHeader title={t('overview.title')} description={t('overview.subtitle')} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4 text-primary" aria-hidden="true" />
            {t('switches.title')}
          </CardTitle>
          <CardDescription>{t('switches.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y rounded-xl border">
            {PLATFORM_SWITCHES.map((name) => {
              const paused = switches[SWITCH_FIELD[name]];
              const label = t(`switches.names.${name}`);
              return (
                <li
                  key={name}
                  className="flex flex-wrap items-center gap-3 p-3 sm:p-4"
                  data-testid={`switch-${name}`}
                >
                  <span className="min-w-48 flex-1">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {label}
                      <Badge variant={paused ? 'warning' : 'success'}>
                        {paused ? t('switches.paused') : t('switches.on')}
                      </Badge>
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      {t(`switches.describe.${name}`)}
                    </span>
                  </span>
                  <StepUpDialog
                    action={setPlatformSwitchAction}
                    hidden={{ switchName: name, paused: paused ? 'false' : 'true' }}
                    trigger={
                      <Button variant="outline" size="sm">
                        {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                        {paused ? t('switches.resume') : t('switches.pause')}
                      </Button>
                    }
                    title={
                      paused ? t(`switches.resumeTitle.${name}`) : t(`switches.pauseTitle.${name}`)
                    }
                    summary={
                      <p>
                        {paused
                          ? t(`switches.resumeSummary.${name}`)
                          : t(`switches.pauseSummary.${name}`)}
                      </p>
                    }
                    confirmLabel={paused ? t('switches.resume') : t('switches.pause')}
                  />
                </li>
              );
            })}
          </ul>
          {switches.updatedAt ? (
            <p className="mt-3 text-xs text-muted-foreground">
              {t('switches.updatedAt', {
                date: format.dateTime(switches.updatedAt, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }),
              })}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Store className="size-4 text-primary" aria-hidden="true" />
              {t('overview.shops.title')}
            </CardTitle>
            <CardDescription>{t('overview.shops.total', { count: shops.total })}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3" data-testid="overview-shops">
              {PLATFORM_TENANT_STATUSES.map((status) => (
                <Stat
                  key={status}
                  label={t(`overview.shops.byStatus.${status}`)}
                  value={shops.byStatus[status]}
                  href={platformRoutes.shops({ stato: status })}
                />
              ))}
              {PLATFORM_TENANT_MODES.map((mode) => (
                <Stat
                  key={mode}
                  label={t(`overview.shops.byMode.${mode}`)}
                  value={shops.byMode[mode]}
                  href={platformRoutes.shops({ modo: mode })}
                />
              ))}
              <Stat label={t('overview.shops.newLast30Days')} value={shops.newLast30Days} />
              <Stat label={t('overview.shops.deletionPending')} value={shops.deletionPending} />
            </dl>
            <Link
              href={platformRoutes.shops()}
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              {t('overview.shops.seeAll')}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wallet className="size-4 text-primary" aria-hidden="true" />
              {t('overview.spend.title')}
            </CardTitle>
            <CardDescription>
              {t('overview.spend.subtitle', {
                date: format.dateTime(spend.monthStart, {
                  day: 'numeric',
                  month: 'long',
                  timeZone: BUDGET_TIME_ZONE,
                }),
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <SpendRow label={t('switches.names.AI_IMAGES')} spend={spend.images} locale={locale} />
            <SpendRow
              label={t('switches.names.PLANT_ASSISTANT')}
              spend={spend.assistant}
              locale={locale}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Activity className="size-4 text-primary" aria-hidden="true" />
            {t('monitoring.title')}
          </CardTitle>
          <CardDescription>{t('monitoring.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <div className="grid gap-1" data-testid="overview-queue">
            <span className="flex flex-wrap items-center gap-2 font-medium">
              {t('monitoring.queue.title')}
              <Badge
                variant={
                  queueState === 'stuck' ? 'warning' : queueState === 'ok' ? 'success' : 'secondary'
                }
              >
                {t(`monitoring.queue.state.${queueState}`)}
              </Badge>
            </span>
            <span className="text-muted-foreground">
              {t('monitoring.queue.counts', {
                queued: queue.queued,
                running: queue.running,
                stalled: queue.stalledRunning,
              })}
            </span>
            {queue.oldestQueuedMinutes === null ? null : (
              <span className="text-muted-foreground">
                {t('monitoring.queue.oldest', { minutes: queue.oldestQueuedMinutes })}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ActionButton
              action={sendTestErrorAction}
              variant="outline"
              size="sm"
              icon={<Bug aria-hidden="true" />}
            >
              {t('monitoring.test.button')}
            </ActionButton>
            <span className="min-w-48 flex-1 text-muted-foreground">
              {t('monitoring.test.hint')}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('overview.attention.title')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y rounded-xl border text-sm">
            <li>
              <Link
                href={platformRoutes.reviews}
                className="flex items-center gap-3 p-3 hover:bg-muted/50 sm:p-4"
              >
                <Star className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  {t('overview.attention.reviews', { count: overview.reportedReviews })}
                </span>
                <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
            <li>
              <Link
                href={platformRoutes.log({ tipo: 'security' })}
                className="flex items-center gap-3 p-3 hover:bg-muted/50 sm:p-4"
              >
                <ShieldAlert className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  {t('overview.attention.security', { count: overview.securityEventsLast7Days })}
                </span>
                <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

/** Un numero della panoramica, con il link all'elenco filtrato se c'è. */
function Stat({
  label,
  value,
  href,
}: {
  readonly label: string;
  readonly value: number;
  readonly href?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">
        {href ? (
          <Link href={href} className="hover:underline">
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

/** La spesa del mese di una funzione contro il suo tetto, con la barra. */
async function SpendRow({
  label,
  spend,
  locale,
}: {
  readonly label: string;
  readonly spend: PlatformSpendDto;
  readonly locale: string;
}) {
  const t = await getTranslations('platform');
  const spent = formatUsdFromMicros(spend.spentMicros, locale);
  const percent = spendPercent(spend.spentMicros, spend.budgetMicros);
  return (
    <div className="grid gap-1.5 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums">
          {percent === null
            ? t('overview.spend.noBudget', { spent })
            : t('overview.spend.ofBudget', {
                spent,
                budget: formatUsdFromMicros(spend.budgetMicros, locale),
              })}
        </span>
      </div>
      {percent === null ? null : (
        <div
          className="h-2 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={t('overview.spend.percent', { percent })}
        >
          <div
            className={percent >= 90 ? 'h-full bg-destructive' : 'h-full bg-primary'}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * L'amministratore senza la verifica in due passaggi: il pannello non si apre. Con un conto solo
 * Google serve prima una password («Hai dimenticato la password?» la crea), poi la verifica da
 * «Sicurezza dell'account».
 */
async function NeedsTwoFactor({ hasPassword }: { readonly hasPassword: boolean }) {
  const t = await getTranslations('platform');
  return (
    <div className="mx-auto max-w-2xl space-y-6" data-testid="platform-needs-two-factor">
      <PageHeader title={t('needsTwoFactor.title')} description={t('needsTwoFactor.subtitle')} />
      <Card>
        <CardContent className="grid gap-5 pt-6">
          <ol className="grid list-decimal gap-2 pl-5 text-sm">
            {hasPassword ? null : (
              <li>
                {t('needsTwoFactor.passwordStep')}{' '}
                <Link href="/forgot-password" className="font-medium text-primary hover:underline">
                  {t('needsTwoFactor.forgotPassword')}
                </Link>
              </li>
            )}
            <li>{t('needsTwoFactor.activateStep')}</li>
            <li>{t('needsTwoFactor.returnStep')}</li>
          </ol>
          <Button asChild className="w-full sm:w-auto sm:justify-self-start">
            <Link href={securityRoutes.home({ volver: platformRoutes.home })}>
              <ShieldCheck aria-hidden="true" />
              {t('needsTwoFactor.action')}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
