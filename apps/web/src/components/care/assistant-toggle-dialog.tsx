'use client';

import { Leaf } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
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
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';
import { CustomerNoticeCheckbox } from './customer-notice';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * M6-3 «Attiva l'assistente» o «Togli l'assistente» su un contratto confermato: il cliente pagherà
 * (o non pagherà più) il canone, quindi serve «Sì, ho avvisato il cliente». Il server ricontrolla.
 */
export function AssistantToggleDialog({
  action,
  mode,
  description,
}: {
  readonly action: Action;
  readonly mode: 'enable' | 'disable';
  /** Cosa cambia per il cliente (domande al mese e canone, o quando si fermano). */
  readonly description: string;
}) {
  const t = useTranslations('care.assistant.toggle');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant={mode === 'enable' ? 'default' : 'outline'}
          className="w-full sm:w-auto"
          data-testid={`assistant-${mode}`}
        >
          <Leaf aria-hidden="true" />
          {t(mode)}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t(`${mode}Title`)}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <CustomerNoticeCheckbox
            id={`assistant-${mode}-notice`}
            error={fieldError(state, 'customerNotified')}
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t(`${mode}Submit`)}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
