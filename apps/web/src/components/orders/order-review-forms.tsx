'use client';

import { Flag, MessageSquareReply } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ORDER_REVIEW_LIMITS, ORDER_REVIEW_REPORT_REASONS } from '@floral/domain';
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

/** «Rispondi» / «Cambia risposta» (M8-2): la risposta pubblica, fino a 500 caratteri. */
export function OrderReviewReplyDialog({
  action,
  defaultReply,
  label,
}: {
  readonly action: Action;
  readonly defaultReply: string;
  readonly label: string;
}) {
  const t = useTranslations('orders.review');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const replyErr = fieldError(state, 'reply');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <MessageSquareReply />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('replyDialogTitle')}</DialogTitle>
          <DialogDescription>{t('replyDialogBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <Field
            id="review-reply"
            label={t('replyLabel')}
            hint={t('replyHint')}
            error={replyErr}
            required
          >
            <Textarea
              {...controlProps('review-reply', replyErr, true)}
              name="reply"
              defaultValue={defaultReply}
              maxLength={ORDER_REVIEW_LIMITS.reply}
              rows={4}
              required
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('replySave')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Segnala a Gardelia» (M8-2): un motivo pronto; con «Altro motivo» la nota è obbligatoria. La nota
 * la legge solo Gardelia.
 */
export function OrderReviewReportDialog({ action }: { readonly action: Action }) {
  const t = useTranslations('orders.review');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>('');
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const reasonErr = fieldError(state, 'reason');
  const noteErr = fieldError(state, 'note');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Flag />
          {t('report')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('reportTitle')}</DialogTitle>
          <DialogDescription>{t('reportBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <fieldset
            className="space-y-2"
            aria-invalid={reasonErr ? true : undefined}
            aria-describedby={reasonErr ? 'review-report-reason-error' : undefined}
          >
            <legend className="text-sm font-semibold">{t('reportReason')}</legend>
            {ORDER_REVIEW_REPORT_REASONS.map((value) => (
              <label key={value} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="reason"
                  value={value}
                  checked={reason === value}
                  onChange={() => setReason(value)}
                  className="size-4 accent-primary"
                />
                {t(`reasons.${value}`)}
              </label>
            ))}
            {reasonErr ? (
              <p id="review-report-reason-error" className="text-sm text-destructive" role="alert">
                {reasonErr}
              </p>
            ) : null}
          </fieldset>
          <Field
            id="review-report-note"
            label={t('reportNote')}
            hint={t('reportNoteHint')}
            error={noteErr}
            required={reason === 'OTHER'}
          >
            <Textarea
              {...controlProps('review-report-note', noteErr, true)}
              name="note"
              maxLength={ORDER_REVIEW_LIMITS.reportNote}
              rows={3}
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('reportSend')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
