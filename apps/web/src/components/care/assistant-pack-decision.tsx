'use client';

import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ASSISTANT_PACK_LIMITS } from '@floral/domain';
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
 * M6-3b: il pacchetto chiesto dal cliente, nella card dell'assistente del contratto. «Approva» dà i
 * crediti dal saldo della fioreria e mette il prezzo nel prossimo addebito; «Rifiuta» con un motivo
 * facoltativo che il cliente legge in Mi Floral Care. Il server ricontrolla tutto.
 */
export function AssistantPackDecision({
  approve,
  decline,
  summary,
}: {
  readonly approve: Action;
  readonly decline: Action;
  /** «100 consultas por $299.00», già scritto dal server. */
  readonly summary: string;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <ApproveDialog action={approve} summary={summary} />
      <DeclineDialog action={decline} />
    </div>
  );
}

function ApproveDialog({ action, summary }: { readonly action: Action; readonly summary: string }) {
  const t = useTranslations('care.assistant.pack');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [, formAction] = useToastActionState(action, () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="w-full sm:w-auto" data-testid="assistant-pack-approve">
          <Check aria-hidden="true" />
          {t('approve')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('approveTitle')}</DialogTitle>
          <DialogDescription>{t('approveBody', { summary })}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)}>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('approveSubmit')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeclineDialog({ action }: { readonly action: Action }) {
  const t = useTranslations('care.assistant.pack');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = fieldError(state, 'reason');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full sm:w-auto" data-testid="assistant-pack-decline">
          <X aria-hidden="true" />
          {t('decline')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('declineTitle')}</DialogTitle>
          <DialogDescription>{t('declineBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <Field id="assistant-pack-reason" label={t('reason')} hint={t('reasonHint')} error={err}>
            <Textarea
              {...controlProps('assistant-pack-reason', err, true)}
              name="reason"
              rows={3}
              maxLength={ASSISTANT_PACK_LIMITS.declineReason}
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" className="w-full sm:w-auto">
              {t('declineSubmit')}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
