import { CheckCircle2, Clock, Send, X } from 'lucide-react';
import { getFormatter, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import type { CareContractDetailDto } from '@floral/core';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { ActionButton } from '@/components/form/action-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { ActionState } from '@/lib/action-state';
import { money } from '@/lib/format';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * M6-2a «Prezzo nuovo dopo aver corretto le piante» (ADR-090), nella pagina del contratto: il prezzo
 * di adesso diverso da quello salvato con «Manda il prezzo nuovo al cliente» e «Aggiorna prezzo»;
 * poi lo stato del prezzo mandato (in attesa con «Ritira», accettato con il mese da cui vale, il
 * «no» con il motivo, «Tieni il prezzo di prima» e «Manda di nuovo»). Le azioni arrivano già legate
 * al contratto: null per chi non le può usare.
 */
export async function CarePriceChangePanel({
  contract,
  timeZone,
  send,
  withdraw,
  keep,
  reprice,
}: {
  readonly contract: CareContractDetailDto;
  readonly timeZone: string;
  readonly send: Action | null;
  readonly withdraw: Action | null;
  readonly keep: Action | null;
  /** «Aggiorna prezzo» (il dialogo con «Sì, ho avvisato il cliente»), se si può usare. */
  readonly reprice: ReactNode;
}) {
  const t = await getTranslations('care.priceChange');
  const tc = await getTranslations('care.contract');
  const format = await getFormatter();
  const change = contract.priceChange;
  const price = (minor: number) => money(minor, contract.currency);
  const day = (date: Date) => format.dateTime(date, { dateStyle: 'long', timeZone });
  const month = (iso: string | null) =>
    iso
      ? format.dateTime(new Date(`${iso}-01T12:00:00Z`), {
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        })
      : '';
  const sendDialog =
    send && contract.saved && contract.current ? (
      <ConfirmActionDialog
        action={send}
        trigger={
          <Button size="sm" data-testid="care-price-send">
            <Send aria-hidden="true" />
            {change?.status === 'DECLINED' ? t('sendAgain') : t('send')}
          </Button>
        }
        title={t('sendTitle')}
        description={t('sendBody', {
          from: price(contract.saved.perVisitMinor),
          to: price(contract.current.perVisitMinor),
          count: contract.priceRecipients,
        })}
        confirmLabel={t('sendConfirm')}
        confirmVariant="default"
      />
    ) : null;

  if (change?.status === 'PENDING') {
    return (
      <Alert variant="info" data-testid="care-price-change" data-status="PENDING">
        <Clock aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {t('pending', {
              date: day(change.sentAt),
              from: price(change.before?.perVisitMinor ?? 0),
              to: price(change.after?.perVisitMinor ?? 0),
            })}
          </span>
          <span className="flex flex-wrap gap-2">
            {withdraw ? (
              <ConfirmActionDialog
                action={withdraw}
                trigger={
                  <Button size="sm" variant="outline" data-testid="care-price-withdraw">
                    {t('withdraw')}
                  </Button>
                }
                title={t('withdrawTitle')}
                description={t('withdrawBody')}
                confirmLabel={t('withdraw')}
              />
            ) : null}
            {reprice}
          </span>
        </AlertDescription>
      </Alert>
    );
  }
  if (change?.status === 'ACCEPTED' || change?.status === 'APPLIED') {
    return (
      <Alert variant="success" data-testid="care-price-change" data-status={change.status}>
        <CheckCircle2 aria-hidden="true" />
        <AlertDescription>
          {change.status === 'ACCEPTED'
            ? t('accepted', {
                date: change.answeredAt ? day(change.answeredAt) : '',
                to: price(change.after?.perVisitMinor ?? 0),
                month: month(change.effectiveMonth),
              })
            : t('applied', {
                to: price(change.after?.perVisitMinor ?? 0),
                month: month(change.effectiveMonth),
              })}
        </AlertDescription>
      </Alert>
    );
  }
  if (change?.status === 'DECLINED') {
    return (
      <Alert variant="warning" data-testid="care-price-change" data-status="DECLINED">
        <X aria-hidden="true" />
        <AlertDescription className="space-y-3">
          <p>
            {t('declined', {
              date: change.answeredAt ? day(change.answeredAt) : '',
              to: price(change.after?.perVisitMinor ?? 0),
            })}
          </p>
          {change.declineReason ? (
            <p className="whitespace-pre-line" data-testid="care-price-reason">
              {t('declinedReason', { reason: change.declineReason })}
            </p>
          ) : null}
          <span className="flex flex-wrap gap-2">
            {keep ? (
              <ActionButton action={keep} size="sm" variant="outline" data-testid="care-price-keep">
                {t('keep')}
              </ActionButton>
            ) : null}
            {sendDialog}
            {reprice}
          </span>
        </AlertDescription>
      </Alert>
    );
  }
  if (!contract.priceOutdated || !contract.saved || !contract.current) return null;
  return (
    <Alert variant="info" data-testid="care-price-outdated">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span className="space-y-1">
          <span className="block">
            {tc('priceOutdated', {
              saved: price(contract.saved.perVisitMinor),
              current: price(contract.current.perVisitMinor),
            })}
          </span>
          {contract.canWrite && !send && contract.priceRecipients === 0 ? (
            <span className="block text-sm" data-testid="care-price-no-portal">
              {t('noPortal')}
            </span>
          ) : null}
        </span>
        <span className="flex flex-wrap gap-2">
          {sendDialog}
          {reprice}
        </span>
      </AlertDescription>
    </Alert>
  );
}
