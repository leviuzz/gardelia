'use client';

import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Input } from '@/components/ui/input';
import { fieldError, idleState, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useActionToast } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * «Cerca per email» (ADR-099): un POST, così l'email non finisce nell'indirizzo; trovata la
 * persona si apre la sua scheda, altrimenti l'errore resta accanto al campo.
 */
export function PersonSearchForm({ action }: { readonly action: Action }) {
  const t = useTranslations('platform.people');
  const [state, formAction] = useActionState(action, idleState);
  useActionToast(state);
  const emailErr = fieldError(state, 'email');
  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-3 rounded-2xl border bg-card p-4"
    >
      <Field
        id="platform-person-email"
        label={t('searchLabel')}
        hint={t('searchHint')}
        error={emailErr}
        required
      >
        <Input
          {...controlProps('platform-person-email', emailErr, true)}
          name="email"
          type="email"
          autoComplete="off"
          maxLength={254}
          required
        />
      </Field>
      <SubmitButton
        icon={<Search aria-hidden="true" />}
        className="w-full sm:w-auto sm:justify-self-start"
      >
        {t('search')}
      </SubmitButton>
    </form>
  );
}
