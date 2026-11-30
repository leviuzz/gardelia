'use client';

import { BellOff, BellRing, CalendarHeart, Pencil, Plus, ShoppingBag, Trash } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  BUYER_OCCASION_LIMITS,
  CUSTOMER_LIMITS,
  OCCASION_TYPES,
  type OccasionType,
} from '@floral/domain';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, NativeSelect } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

export interface BuyerOccasionView {
  readonly id: string;
  readonly type: OccasionType;
  readonly label: string | null;
  readonly personName: string | null;
  readonly month: number;
  readonly day: number;
  readonly year: number | null;
  readonly remind: boolean;
  readonly remindDaysBefore: number;
  /** La fioreria dell'ordine da cui è nata, e la sua vetrina se prende ancora ordini online. */
  readonly shopName: string | null;
  readonly shopHref: string | null;
  readonly updateAction: Action;
  readonly removeAction: Action;
}

function OccasionForm({
  action,
  defaults,
  idPrefix,
  submitLabel,
  onDone,
}: {
  readonly action: Action;
  readonly defaults?: BuyerOccasionView;
  readonly idPrefix: string;
  readonly submitLabel: string;
  readonly onDone: () => void;
}) {
  const t = useTranslations('account.dates');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const [type, setType] = useState<OccasionType>(defaults?.type ?? 'BIRTHDAY');
  const [state, formAction] = useToastActionState(action, onDone);
  const err = (field: string) => fieldError(state, field);
  const id = (name: string) => `${idPrefix}-${name}`;
  const months = Array.from({ length: 12 }, (_, index) =>
    format.dateTime(new Date(Date.UTC(2024, index, 1)), { month: 'long', timeZone: 'UTC' }),
  );

  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-4 rounded-xl border bg-muted/30 p-4 sm:grid-cols-2"
      data-testid={`${idPrefix}-form`}
    >
      <Field id={id('type')} label={t('type')} error={err('type')}>
        <NativeSelect
          {...controlProps(id('type'), err('type'))}
          name="type"
          value={type}
          onChange={(event) => setType(event.target.value as OccasionType)}
        >
          {OCCASION_TYPES.map((value) => (
            <option key={value} value={value}>
              {t(`types.${value}`)}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {type === 'CUSTOM' ? (
        <Field id={id('label')} label={t('label')} error={err('label')} required>
          <Input
            {...controlProps(id('label'), err('label'))}
            name="label"
            defaultValue={defaults?.label ?? ''}
            placeholder={t('labelPlaceholder')}
            maxLength={CUSTOMER_LIMITS.occasionLabel}
            required
          />
        </Field>
      ) : (
        <div className="hidden sm:block" />
      )}
      <Field
        id={id('person')}
        label={t('person')}
        error={err('personName')}
        className="sm:col-span-2"
      >
        <Input
          {...controlProps(id('person'), err('personName'), true)}
          name="personName"
          defaultValue={defaults?.personName ?? ''}
          placeholder={t('personPlaceholder')}
          maxLength={CUSTOMER_LIMITS.recipientName}
          autoComplete="off"
        />
      </Field>
      <div className="grid grid-cols-2 gap-4 sm:col-span-2 sm:grid-cols-3">
        <Field id={id('day')} label={t('day')} error={err('day')} required>
          <Input
            {...controlProps(id('day'), err('day'))}
            name="day"
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            defaultValue={defaults?.day ?? ''}
            required
          />
        </Field>
        <Field id={id('month')} label={t('month')} error={err('month')} required>
          <NativeSelect
            {...controlProps(id('month'), err('month'))}
            name="month"
            defaultValue={defaults ? String(defaults.month) : '1'}
          >
            {months.map((name, index) => (
              <option key={name} value={index + 1}>
                {name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field id={id('year')} label={t('year')} error={err('year')}>
          <Input
            {...controlProps(id('year'), err('year'))}
            name="year"
            type="number"
            inputMode="numeric"
            min={1900}
            max={2100}
            defaultValue={defaults?.year ?? ''}
          />
        </Field>
      </div>
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <Checkbox name="remind" defaultChecked={defaults?.remind ?? true} className="mt-0.5" />
        <span>
          {t('remind')}
          <span className="block text-muted-foreground">{t('remindHint')}</span>
        </span>
      </label>
      <Field
        id={id('days')}
        label={t('remindDaysBefore')}
        error={err('remindDaysBefore')}
        className="sm:max-w-48"
      >
        <Input
          {...controlProps(id('days'), err('remindDaysBefore'))}
          name="remindDaysBefore"
          type="number"
          inputMode="numeric"
          min={0}
          max={BUYER_OCCASION_LIMITS.remindDaysMax}
          defaultValue={defaults?.remindDaysBefore ?? BUYER_OCCASION_LIMITS.remindDaysDefault}
        />
      </Field>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <SubmitButton size="sm">{submitLabel}</SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}

function OccasionRow({ occasion }: { readonly occasion: BuyerOccasionView }) {
  const t = useTranslations('account.dates');
  const format = useFormatter();
  const [editing, setEditing] = useState(false);
  const title =
    occasion.type === 'CUSTOM' && occasion.label ? occasion.label : t(`types.${occasion.type}`);
  const day = format.dateTime(new Date(Date.UTC(2024, occasion.month - 1, occasion.day)), {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

  if (editing) {
    return (
      <li>
        <OccasionForm
          action={occasion.updateAction}
          defaults={occasion}
          idPrefix={`date-${occasion.id}`}
          submitLabel={t('save')}
          onDone={() => setEditing(false)}
        />
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-start gap-3 rounded-xl border p-3" data-testid="buyer-date">
      <CalendarHeart className="mt-0.5 size-4 shrink-0 text-accent-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <p className="font-medium break-words">
          {title}
          {occasion.personName ? (
            <span className="font-normal text-muted-foreground">
              {' '}
              · {t('of', { name: occasion.personName })}
            </span>
          ) : null}
        </p>
        <p className="text-muted-foreground">
          {occasion.year ? t('dateWithYear', { date: day, year: occasion.year }) : day}
        </p>
        <p className="flex flex-wrap items-center gap-2">
          {occasion.remind ? (
            <Badge variant="info">
              <BellRing aria-hidden="true" />
              {occasion.remindDaysBefore === 0
                ? t('remindSameDay')
                : t('remindBefore', { count: occasion.remindDaysBefore })}
            </Badge>
          ) : (
            <Badge variant="muted">
              <BellOff aria-hidden="true" />
              {t('noReminder')}
            </Badge>
          )}
          {occasion.shopName ? (
            <span className="text-xs text-muted-foreground">
              {t('fromShop', { shop: occasion.shopName })}
            </span>
          ) : null}
        </p>
        {occasion.shopHref && occasion.shopName ? (
          <Link
            href={occasion.shopHref}
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
          >
            <ShoppingBag className="size-4" aria-hidden="true" />
            {t('orderAt', { shop: occasion.shopName })}
          </Link>
        ) : null}
      </div>
      <div className="flex gap-1">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t('edit')}
          onClick={() => setEditing(true)}
        >
          <Pencil />
        </Button>
        <ConfirmActionDialog
          action={occasion.removeAction}
          trigger={
            <Button type="button" size="icon-sm" variant="ghost" aria-label={t('remove')}>
              <Trash />
            </Button>
          }
          title={t('removeTitle')}
          description={t('removeBody', { date: title })}
          confirmLabel={t('remove')}
        />
      </div>
    </li>
  );
}

export function BuyerOccasions({
  occasions,
  addAction,
}: {
  readonly occasions: readonly BuyerOccasionView[];
  readonly addAction: Action;
}) {
  const t = useTranslations('account.dates');
  const [adding, setAdding] = useState(false);
  const full = occasions.length >= BUYER_OCCASION_LIMITS.perBuyer;

  return (
    <div className="space-y-3">
      {occasions.length === 0 && !adding ? (
        <p className="text-sm text-muted-foreground" data-testid="buyer-dates-empty">
          {t('empty')}
        </p>
      ) : null}
      <ul className="space-y-2">
        {occasions.map((occasion) => (
          <OccasionRow key={occasion.id} occasion={occasion} />
        ))}
      </ul>
      {adding ? (
        <OccasionForm
          action={addAction}
          idPrefix="date-new"
          submitLabel={t('add')}
          onDone={() => setAdding(false)}
        />
      ) : full ? (
        <p className="text-sm text-muted-foreground">
          {t('full', { count: BUYER_OCCASION_LIMITS.perBuyer })}
        </p>
      ) : (
        <Button type="button" variant="outline" onClick={() => setAdding(true)}>
          <Plus />
          {t('addCta')}
        </Button>
      )}
    </div>
  );
}
