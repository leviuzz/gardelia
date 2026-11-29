'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Checkbox, Input } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** I valori del modulo, già come testo dei campi (importi in decimali della valuta). */
export interface AssistantOfferDefaults {
  readonly offered: boolean;
  readonly monthlyCredits: string;
  readonly monthlyFee: string;
  readonly packCredits: string;
  readonly packPrice: string;
}

/**
 * M6-3 «La tua offerta» (Impostazioni → Floral Care): le domande comprese ogni mese, il canone e
 * il pacchetto che il cliente può chiedere. Con «Lo offro» spento i campi si nascondono e il
 * server non salva niente; i prezzi li decide la fioreria.
 */
export function AssistantOfferForm({
  action,
  defaults,
  currency,
}: {
  readonly action: Action;
  readonly defaults: AssistantOfferDefaults;
  readonly currency: string;
}) {
  const t = useTranslations('care.assistant.offer');
  const [state, formAction] = useToastActionState(action);
  const [offered, setOffered] = useState(defaults.offered);
  const err = (field: string) => fieldError(state, field);
  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-4 rounded-xl border p-4"
      data-testid="assistant-offer-form"
    >
      <div className="grid gap-1">
        <h3 className="font-semibold">{t('title')}</h3>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </div>
      <label className="flex items-start gap-3 text-sm">
        <Checkbox
          name="offered"
          checked={offered}
          onChange={(event) => setOffered(event.target.checked)}
          className="mt-0.5"
          data-testid="assistant-offer-offered"
        />
        <span>
          <span className="font-medium">{t('offered')}</span>
          <span className="block text-muted-foreground">{t('offeredHint')}</span>
        </span>
      </label>
      {offered ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="assistant-offer-monthly"
            label={t('monthlyCredits')}
            hint={t('monthlyCreditsHint')}
            error={err('monthlyCredits')}
            required
          >
            <Input
              {...controlProps('assistant-offer-monthly', err('monthlyCredits'), true)}
              name="monthlyCredits"
              inputMode="numeric"
              defaultValue={defaults.monthlyCredits}
            />
          </Field>
          <Field
            id="assistant-offer-fee"
            label={t('monthlyFee', { currency })}
            hint={t('monthlyFeeHint')}
            error={err('monthlyFee')}
          >
            <Input
              {...controlProps('assistant-offer-fee', err('monthlyFee'))}
              name="monthlyFee"
              inputMode="decimal"
              defaultValue={defaults.monthlyFee}
            />
          </Field>
          <Field
            id="assistant-offer-pack"
            label={t('packCredits')}
            hint={t('packHint')}
            error={err('packCredits')}
          >
            <Input
              {...controlProps('assistant-offer-pack', err('packCredits'))}
              name="packCredits"
              inputMode="numeric"
              defaultValue={defaults.packCredits}
            />
          </Field>
          <Field
            id="assistant-offer-pack-price"
            label={t('packPrice', { currency })}
            error={err('packPrice')}
          >
            <Input
              {...controlProps('assistant-offer-pack-price', err('packPrice'))}
              name="packPrice"
              inputMode="decimal"
              defaultValue={defaults.packPrice}
            />
          </Field>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{t('note')}</p>
      <div>
        <SubmitButton className="w-full sm:w-auto">{t('save')}</SubmitButton>
      </div>
    </form>
  );
}
