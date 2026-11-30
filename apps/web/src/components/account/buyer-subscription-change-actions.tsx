'use client';

import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { SUBSCRIPTION_CHANGE_LIMITS } from '@floral/domain';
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
 * «Aceptar cambio» e «No, gracias» del cambio di «Flores cada semana» (M7-2, ADR-095). Al server va
 * solo il cambio visto: se la fioreria l'ha ritirato o ne ha applicato un altro nel frattempo, il
 * servizio rifiuta e il toast lo dice. Il motivo del «no» è facoltativo e lo legge solo la fioreria.
 */
export function BuyerSubscriptionChangeActions({
  accept,
  decline,
  changeId,
  shop,
  total,
}: {
  readonly accept: Action;
  readonly decline: Action;
  readonly changeId: string;
  readonly shop: string;
  /** Il prezzo di ogni consegna dopo il cambio, già formattato. */
  readonly total: string;
}) {
  const t = useTranslations('account.subscription.change');
  const tc = useTranslations('common');
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [, acceptAction] = useToastActionState(accept, () => setAcceptOpen(false));
  const [declineState, declineAction] = useToastActionState(decline, () => setDeclineOpen(false));
  const reasonErr = fieldError(declineState, 'reason');
  return (
    <div className="flex flex-col gap-2 sm:flex-row" data-testid="buyer-change-actions">
      <Dialog open={acceptOpen} onOpenChange={setAcceptOpen}>
        <DialogTrigger asChild>
          <Button className="w-full sm:w-auto" data-testid="buyer-change-accept">
            <Check />
            {t('accept')}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={tc('close')}>
          <DialogHeader>
            <DialogTitle>{t('acceptTitle', { total })}</DialogTitle>
            <DialogDescription>{t('acceptBody', { shop })}</DialogDescription>
          </DialogHeader>
          <form action={acceptAction} className="grid gap-4">
            <input type="hidden" name="changeId" value={changeId} />
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {tc('cancel')}
                </Button>
              </DialogClose>
              <SubmitButton className="w-full sm:w-auto" data-testid="buyer-change-accept-submit">
                {t('acceptConfirm')}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" className="w-full sm:w-auto" data-testid="buyer-change-decline">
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
            <input type="hidden" name="changeId" value={changeId} />
            <Field
              id="decline-change-reason"
              label={t('declineReason')}
              hint={t('declineReasonHint')}
              error={reasonErr}
            >
              <Textarea
                {...controlProps('decline-change-reason', reasonErr, true)}
                name="reason"
                maxLength={SUBSCRIPTION_CHANGE_LIMITS.declineReason}
                rows={3}
              />
            </Field>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  {tc('cancel')}
                </Button>
              </DialogClose>
              <SubmitButton className="w-full sm:w-auto" data-testid="buyer-change-decline-submit">
                {t('declineConfirm')}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
