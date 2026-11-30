'use client';

import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { SubmitButton } from '@/components/form/submit-button';
import { Checkbox } from '@/components/ui/input';
import { idleState, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useActionToast } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** La casella del riassunto del giorno (ADR-096): la scelta di chi è collegato, per sé. */
export function NotificationsForm({
  action,
  dailySummary,
}: {
  readonly action: Action;
  readonly dailySummary: boolean;
}) {
  const t = useTranslations('notifications');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4">
        <Checkbox
          name="dailySummary"
          defaultChecked={dailySummary}
          className="mt-0.5"
          data-testid="notifications-daily-summary"
        />
        <span className="text-sm font-medium">{t('dailySummary.label')}</span>
      </label>
      <SubmitButton className="w-fit">{t('save')}</SubmitButton>
    </form>
  );
}
