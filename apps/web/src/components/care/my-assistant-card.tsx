import 'server-only';
import { Leaf, MessageSquarePlus, Pause, Plus } from 'lucide-react';
import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { getMyAssistant, type BuyerContext } from '@floral/core';
import type { SupportedLocale } from '@floral/domain';
import {
  askMoreAssistantCreditsAction,
  requestMyAssistantPackAction,
} from '@/app/cuenta/floral-care/[subscriptionId]/asistente/actions';
import { ActionButton } from '@/components/form/action-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { money } from '@/lib/format';
import { accountRoutes } from '@/lib/routes';
import { MyAssistantPackDialog } from './my-assistant-pack-dialog';

/**
 * «Asistente de plantas» nella pagina del contratto di Mi Floral Care (ADR-085, blocco 6b): le
 * consultas che restano, «Nueva consulta» e le ultime della persona; senza crediti, «Pedir
 * consultas» alla fioreria. Non c'è se l'assistente non è configurato, né a contratto finito senza
 * consultas da rileggere. Con l'assistente in pausa (ADR-099) un avviso e niente «Nueva
 * consulta»; crediti, domande del mese e pacchetti si vedono come sempre.
 */
export async function MyAssistantCard({
  ctx,
  subscriptionId,
  locale,
}: {
  readonly ctx: BuyerContext;
  readonly subscriptionId: string;
  readonly locale: SupportedLocale;
}) {
  const data = await getMyAssistant(ctx, subscriptionId, locale);
  if (!data.available || (!data.open && data.cases.length === 0)) return null;
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const routes = accountRoutes.care;
  const when = (date: Date) =>
    format.dateTime(date, { dateStyle: 'medium', timeZone: data.shopTimeZone });
  const first = data.credits.allocated === 0;
  // M6-3b: il pacchetto (solo chi vede i prezzi) e l'ultima richiesta del contratto.
  const request = data.packRequest;
  const pending = request?.status === 'PENDING';
  // La risposta della fioreria (il servizio la dà per 30 giorni).
  const answered = request?.status === 'APPROVED' || request?.status === 'DECLINED';
  const packSummary = data.pack
    ? t('assistant.pack.summary', {
        count: data.pack.credits,
        amount: money(data.pack.priceMinor, data.currency),
      })
    : null;

  return (
    <Card data-testid="my-assistant">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Leaf className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('assistant.title')}
          {data.simulated ? <Badge variant="warning">{t('assistant.simulatedBadge')}</Badge> : null}
        </CardTitle>
        <CardDescription>{t('assistant.sectionDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {data.open && data.paused ? (
          <Alert variant="warning" data-testid="my-assistant-paused">
            <Pause aria-hidden="true" />
            <AlertDescription>{t('assistant.paused')}</AlertDescription>
          </Alert>
        ) : null}
        {data.open ? (
          <p className="font-medium" data-testid="my-assistant-credits">
            {t('assistant.credits', { count: data.credits.remaining })}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t('assistant.closed')}</p>
        )}
        {/* M6-3: le domande che arrivano ogni mese; il canone solo a chi vede i prezzi. */}
        {data.open && data.monthly ? (
          <p className="text-sm text-muted-foreground" data-testid="my-assistant-monthly">
            {data.monthly.feeMinor === null
              ? t('assistant.monthly', { count: data.monthly.credits })
              : t('assistant.monthlyFee', {
                  count: data.monthly.credits,
                  amount: money(data.monthly.feeMinor, data.currency),
                })}
          </p>
        ) : null}
        {data.open && request && pending ? (
          <p className="rounded-xl bg-muted/60 p-3 text-sm" data-testid="my-assistant-pack-pending">
            {t('assistant.pack.pending', {
              count: request.credits,
              date: when(request.createdAt),
            })}
          </p>
        ) : null}
        {data.open && request && answered ? (
          <div
            className="rounded-xl bg-muted/60 p-3 text-sm"
            data-testid="my-assistant-pack-answer"
          >
            <p>
              {request.status === 'APPROVED'
                ? t('assistant.pack.approved', { count: request.credits })
                : t('assistant.pack.declined', { count: request.credits })}
            </p>
            {request.status === 'DECLINED' && request.declineReason ? (
              <p className="mt-1 text-muted-foreground">
                {t('assistant.pack.reason', { reason: request.declineReason })}
              </p>
            ) : null}
          </div>
        ) : null}
        {data.open && data.pack && packSummary && !pending ? (
          <div className="grid gap-2" data-testid="my-assistant-pack">
            <p className="text-sm text-muted-foreground">
              {t('assistant.pack.offer', { summary: packSummary })}
            </p>
            <MyAssistantPackDialog
              action={requestMyAssistantPackAction.bind(null, subscriptionId)}
              summary={packSummary}
            />
          </div>
        ) : null}
        {data.open && data.credits.remaining === 0 ? (
          <div className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              {first
                ? t('assistant.none', { shop: data.shopName })
                : t('assistant.noCredits', { shop: data.shopName })}
            </p>
            <ActionButton
              action={askMoreAssistantCreditsAction.bind(null, subscriptionId)}
              variant="outline"
              className="w-full sm:w-auto sm:justify-self-start"
              icon={<MessageSquarePlus aria-hidden="true" />}
            >
              {first ? t('assistant.more.first') : t('assistant.more.action')}
            </ActionButton>
          </div>
        ) : null}
        {data.open && data.credits.remaining > 0 && !data.paused ? (
          <Button asChild className="w-full sm:w-auto">
            <Link href={routes.assistant(subscriptionId)}>
              <Plus aria-hidden="true" />
              {t('assistant.new.title')}
            </Link>
          </Button>
        ) : null}
        {data.cases.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('assistant.new.recentTitle')}</p>
            <ul className="divide-y rounded-xl border text-sm">
              {data.cases.map((item) => (
                <li key={item.id}>
                  <Link
                    href={routes.assistant(subscriptionId, { caso: item.id })}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-muted"
                  >
                    <span className="min-w-0 font-medium break-words">
                      {item.speciesName ?? t('assistant.new.unknownSpecies')}
                      <span className="font-normal text-muted-foreground">
                        {' '}
                        · {t('assistant.new.answers', { count: item.answers })}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">{when(item.createdAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              href={routes.assistant(subscriptionId)}
              className="inline-block text-sm font-medium text-primary hover:underline"
            >
              {t('assistant.seeAll')}
            </Link>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
