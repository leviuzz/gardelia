'use client';

import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SERVICE_QUOTE_LIMITS } from '@floral/domain';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * «Aceptar cotización» e «No, gracias» (M5-2, ADR-089). Il preventivo e la versione vista vanno al
 * server: se la fioreria l'ha ritirato o cambiato nel frattempo, il servizio rifiuta e il toast lo
 * dice. Il motivo del «no» è facoltativo e lo legge solo la fioreria nell'app.
 */
export function BuyerServiceQuoteActions({
  accept,
  decline,
  quoteId,
  version,
  shop,
  total,
  weekly = false,
}: {
  readonly accept: Action;
  readonly decline: Action;
  readonly quoteId: string;
  readonly version: string;
  readonly shop: string;
  readonly total: string;
  /** M7-1: si ripete ogni settimana (il prezzo è a consegna; accettata nasce la suscripción). */
  readonly weekly?: boolean;
}) {
  const t = useTranslations('account.requests.quote');
  const tc = useTranslations('common');
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [, acceptAction] = useToastActionState(accept, () => setAcceptOpen(false));
  const [declineState, declineAction] = useToastActionState(decline, () => setDeclineOpen(false));
  const reasonErr = fieldError(declineState, 'reason');
  return (
    <div className="flex flex-col gap-2 sm:flex-row" data-testid="request-quote-actions">
      <Dialog open={acceptOpen} onOpenChange={setAcceptOpen}>
        <DialogTrigger asChild>
          <Button className="w-full sm:w-auto" data-testid="request-quote-accept">
            <Check />
            {t('accept')}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={tc('close')}>
          <DialogHeader>
            <DialogTitle>
              {weekly ? t('acceptTitleWeekly', { total }) : t('acceptTitle', { total })}
            </DialogTitle>
            <DialogDescription>
              {weekly ? t('acceptBodyWeekly', { shop }) : t('acceptBody', { shop })}
            </DialogDescription>
          </DialogHeader>
          <form action={acceptAction} className="grid gap-4">
            <input type="hidden" name="quoteId" value={quoteId} />
            <input type="hidden" name="version" value={version} />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {tc('cancel')}
                </Button>
              </DialogClose>
              <SubmitButton className="w-full sm:w-auto">{t('acceptConfirm')}</SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
        <DialogTrigger asChild>
          <Button
            variant="outline"
            className="w-full sm:w-auto"
            data-testid="request-quote-decline"
          >
            <X />
            {t('decline')}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={tc('close')}>
          <DialogHeader>
            <DialogTitle>{t('declineTitle')}</DialogTitle>
            <DialogDescription>{t('declineBody', { shop })}</DialogDescription>
          </DialogHeader>
          <form
            action={declineAction}
            onSubmit={preserveOnSubmit(declineAction)}
            className="grid gap-4"
          >
            <input type="hidden" name="quoteId" value={quoteId} />
            <input type="hidden" name="version" value={version} />
            <Field
              id="decline-quote-reason"
              label={t('declineReason')}
              hint={t('declineReasonHint')}
              error={reasonErr}
            >
              <Textarea
                {...controlProps('decline-quote-reason', reasonErr, true)}
                name="reason"
                maxLength={SERVICE_QUOTE_LIMITS.declineReason}
                rows={3}
              />
            </Field>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {tc('cancel')}
                </Button>
              </DialogClose>
              <SubmitButton className="w-full sm:w-auto">{t('declineConfirm')}</SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
