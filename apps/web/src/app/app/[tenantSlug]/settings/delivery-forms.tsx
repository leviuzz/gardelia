'use client';

import { CalendarDays, Plus, Trash } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ActionButton } from '@/components/form/action-button';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Button } from '@/components/ui/button';
import { Checkbox, Input } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** Giorni di chiusura e costo di consegna proposto (ADR-055). */
export function DeliveryDefaultsForm({
  action,
  currency,
  weekdays,
  defaults,
}: {
  readonly action: Action;
  readonly currency: string;
  /** Da lunedì a domenica, con il nome già tradotto. */
  readonly weekdays: readonly { readonly value: number; readonly label: string }[];
  readonly defaults: { readonly closedWeekdays: readonly number[]; readonly defaultFee: string };
}) {
  const t = useTranslations('settings.delivery');
  const tc = useTranslations('common');
  const [state, formAction] = useToastActionState(action);
  const err = (field: string) => fieldError(state, field);
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      <fieldset>
        <legend className="text-sm font-medium">{t('closedDays')}</legend>
        <p className="mt-1 mb-3 text-sm text-muted-foreground">{t('closedDaysHint')}</p>
        <div className="flex flex-wrap gap-2">
          {weekdays.map((day) => (
            <label
              key={day.value}
              className="flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
            >
              <Checkbox
                name="closedWeekdays"
                value={String(day.value)}
                defaultChecked={defaults.closedWeekdays.includes(day.value)}
              />
              {day.label}
            </label>
          ))}
        </div>
        {err('closedWeekdays') ? (
          <p className="mt-2 text-sm text-destructive">{err('closedWeekdays')}</p>
        ) : null}
      </fieldset>
      <Field
        id="delivery-default-fee"
        label={t('defaultFee', { currency })}
        hint={t('defaultFeeHint')}
        error={err('defaultFee')}
        className="max-w-xs"
      >
        <Input
          {...controlProps('delivery-default-fee', err('defaultFee'), true)}
          name="defaultFee"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          defaultValue={defaults.defaultFee}
        />
      </Field>
      <div>
        <SubmitButton variant="secondary">{tc('save')}</SubmitButton>
      </div>
    </form>
  );
}

export interface DeliveryFeeTierView {
  readonly id: string;
  /** "Hasta 3 km" già formattato. */
  readonly distanceLabel: string;
  /** "$80.00" già formattato. */
  readonly feeLabel: string;
  readonly removeAction: Action;
}

/** Costo per distanza (ADR-069): fasce "hasta X km" con il loro costo e form per aggiungerne. */
export function DeliveryFeeTiersEditor({
  tiers,
  addAction,
  max,
  currency,
}: {
  readonly tiers: readonly DeliveryFeeTierView[];
  readonly addAction: Action;
  readonly max: number;
  readonly currency: string;
}) {
  const t = useTranslations('settings.delivery');
  const [formKey, setFormKey] = useState(0);
  const [state, formAction] = useToastActionState(addAction, () => setFormKey((key) => key + 1));
  const err = (field: string) => fieldError(state, field);

  return (
    <div className="grid gap-4">
      {tiers.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noTiers')}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {tiers.map((tier) => (
            <li key={tier.id} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="flex flex-wrap gap-x-3">
                <span className="font-medium">{tier.distanceLabel}</span>
                <span className="tabular-nums">{tier.feeLabel}</span>
              </span>
              <ActionButton
                action={tier.removeAction}
                size="icon-sm"
                variant="ghost"
                aria-label={t('removeTier', { tier: tier.distanceLabel })}
                icon={<Trash />}
              />
            </li>
          ))}
        </ul>
      )}
      {tiers.length < max ? (
        <form
          key={formKey}
          action={formAction}
          onSubmit={preserveOnSubmit(formAction)}
          className="grid grid-cols-2 gap-3 sm:grid-cols-[12rem_9rem_auto] sm:items-start"
        >
          <Field id="tier-km" label={t('tierKm')} error={err('upToKm')} required>
            <Input
              {...controlProps('tier-km', err('upToKm'))}
              name="upToKm"
              type="number"
              inputMode="decimal"
              min={0.1}
              max={100}
              step={0.1}
              required
            />
          </Field>
          <Field id="tier-fee" label={t('tierFee', { currency })} error={err('fee')} required>
            <Input
              {...controlProps('tier-fee', err('fee'))}
              name="fee"
              inputMode="decimal"
              autoComplete="off"
              required
            />
          </Field>
          <div className="col-span-2 sm:col-span-1 sm:pt-7">
            <SubmitButton variant="secondary" className="w-full sm:w-auto">
              <Plus />
              {t('addTier')}
            </SubmitButton>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">{t('tierLimit', { max })}</p>
      )}
    </div>
  );
}

export interface DeliveryWindowView {
  readonly id: string;
  /** "9:00 – 12:00" già formattato. */
  readonly label: string;
  /** I giorni in cui vale (M4-1): 0 = domenica … 6 = sabato. */
  readonly weekdays: readonly number[];
  /** «Tutti i giorni» o «lun, mar, sáb», già tradotto. */
  readonly daysLabel: string;
  readonly removeAction: Action;
  readonly daysAction: Action;
}

type WeekdayOption = { readonly value: number; readonly label: string };

/** Le caselle dei giorni della settimana (da lunedì), tutte scelte di default. */
function WeekdayChecks({
  name,
  weekdays,
  checked,
  idPrefix,
}: {
  readonly name: string;
  readonly weekdays: readonly WeekdayOption[];
  readonly checked: readonly number[];
  readonly idPrefix: string;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {weekdays.map((day) => (
        <label
          key={day.value}
          htmlFor={`${idPrefix}-${day.value}`}
          className="flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
        >
          <Checkbox
            id={`${idPrefix}-${day.value}`}
            name={name}
            value={String(day.value)}
            defaultChecked={checked.includes(day.value)}
          />
          {day.label}
        </label>
      ))}
    </div>
  );
}

/** «Cambia giorni» di una fascia: le caselle dei giorni e «Salva i giorni». */
function WindowDaysForm({
  window,
  weekdays,
  onDone,
}: {
  readonly window: DeliveryWindowView;
  readonly weekdays: readonly WeekdayOption[];
  readonly onDone: () => void;
}) {
  const t = useTranslations('settings.delivery');
  const [state, formAction] = useToastActionState(window.daysAction, onDone);
  const err = fieldError(state, 'weekdays');
  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-3 pb-3"
      aria-label={t('changeDaysOf', { window: window.label })}
    >
      <WeekdayChecks
        name="weekdays"
        weekdays={weekdays}
        checked={window.weekdays}
        idPrefix={`window-days-${window.id}`}
      />
      {err ? <p className="text-sm text-destructive">{err}</p> : null}
      <div>
        <SubmitButton variant="secondary" size="sm">
          {t('saveDays')}
        </SubmitButton>
      </div>
    </form>
  );
}

/** Fasce orarie: elenco con i giorni, «Cambia giorni» e «Quitar», e form per aggiungerne una. */
export function DeliveryWindowsEditor({
  windows,
  weekdays,
  addAction,
  max,
}: {
  readonly windows: readonly DeliveryWindowView[];
  /** Da lunedì a domenica, con il nome breve già tradotto. */
  readonly weekdays: readonly WeekdayOption[];
  readonly addAction: Action;
  readonly max: number;
}) {
  const t = useTranslations('settings.delivery');
  // Dopo un'aggiunta riuscita si rimonta il form per svuotarlo.
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [state, formAction] = useToastActionState(addAction, () => setFormKey((key) => key + 1));
  const err = (field: string) => fieldError(state, field);
  const allDays = weekdays.map((day) => day.value);

  return (
    <div className="grid gap-4">
      {windows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noWindows')}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {windows.map((window) => (
            <li key={window.id} className="px-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="flex min-w-0 flex-wrap gap-x-3">
                  <span className="font-medium tabular-nums">{window.label}</span>
                  <span className="text-sm text-muted-foreground">{window.daysLabel}</span>
                </span>
                <span className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-expanded={editing === window.id}
                    aria-label={t('changeDaysOf', { window: window.label })}
                    onClick={() => setEditing(editing === window.id ? null : window.id)}
                  >
                    <CalendarDays />
                    <span className="hidden sm:inline">{t('changeDays')}</span>
                  </Button>
                  <ActionButton
                    action={window.removeAction}
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t('removeWindow', { window: window.label })}
                    icon={<Trash />}
                  />
                </span>
              </div>
              {editing === window.id ? (
                <WindowDaysForm
                  window={window}
                  weekdays={weekdays}
                  onDone={() => setEditing(null)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {windows.length < max ? (
        <form
          key={formKey}
          action={formAction}
          onSubmit={preserveOnSubmit(formAction)}
          className="grid gap-3"
        >
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[9rem_9rem] sm:items-start">
            <Field id="window-start" label={t('windowStart')} error={err('start')} required>
              <Input
                {...controlProps('window-start', err('start'))}
                name="start"
                type="time"
                step={900}
                required
              />
            </Field>
            <Field id="window-end" label={t('windowEnd')} error={err('end')} required>
              <Input
                {...controlProps('window-end', err('end'))}
                name="end"
                type="time"
                step={900}
                required
              />
            </Field>
          </div>
          <fieldset>
            <legend className="text-sm font-medium">{t('windowDays')}</legend>
            <p className="mt-1 mb-2 text-sm text-muted-foreground">{t('windowDaysHint')}</p>
            <WeekdayChecks
              name="weekdays"
              weekdays={weekdays}
              checked={allDays}
              idPrefix="window-new-day"
            />
            {err('weekdays') ? (
              <p className="mt-2 text-sm text-destructive">{err('weekdays')}</p>
            ) : null}
          </fieldset>
          <div>
            <SubmitButton variant="secondary" className="w-full sm:w-auto">
              <Plus />
              {t('addWindow')}
            </SubmitButton>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">{t('windowLimit', { max })}</p>
      )}
    </div>
  );
}

export interface DeliveryClosureView {
  readonly id: string;
  /** «del 24 al 26 dic» già formattato. */
  readonly rangeLabel: string;
  readonly note: string;
  /** Ordini ancora da fare in quei giorni. */
  readonly openOrders: number;
  readonly removeAction: Action;
}

/** Chiusure per data (M4-1): elenco con «Togli» e form per aggiungerne una. */
export function DeliveryClosuresEditor({
  closures,
  addAction,
  max,
  today,
}: {
  readonly closures: readonly DeliveryClosureView[];
  readonly addAction: Action;
  readonly max: number;
  /** "AAAA-MM-GG" nell'ora della fioreria: il primo giorno che si può scegliere. */
  readonly today: string;
}) {
  const t = useTranslations('settings.delivery');
  const [formKey, setFormKey] = useState(0);
  const [state, formAction] = useToastActionState(addAction, () => setFormKey((key) => key + 1));
  const err = (field: string) => fieldError(state, field);

  return (
    <div className="grid gap-4">
      {closures.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noClosures')}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {closures.map((closure) => (
            <li key={closure.id} className="flex items-start justify-between gap-3 px-4 py-2">
              <span className="grid min-w-0 gap-0.5">
                <span className="font-medium">{closure.rangeLabel}</span>
                <span className="text-sm break-words text-muted-foreground">{closure.note}</span>
                {closure.openOrders > 0 ? (
                  <span className="text-sm text-warning">
                    {t('closureOrders', { count: closure.openOrders })}
                  </span>
                ) : null}
              </span>
              <ActionButton
                action={closure.removeAction}
                size="icon-sm"
                variant="ghost"
                aria-label={t('removeClosure', { range: closure.rangeLabel })}
                icon={<Trash />}
              />
            </li>
          ))}
        </ul>
      )}
      {closures.length < max ? (
        <form
          key={formKey}
          action={formAction}
          onSubmit={preserveOnSubmit(formAction)}
          className="grid gap-3"
        >
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[11rem_11rem] sm:items-start">
            <Field id="closure-from" label={t('closureFrom')} error={err('startDate')} required>
              <Input
                {...controlProps('closure-from', err('startDate'))}
                name="startDate"
                type="date"
                min={today}
                required
              />
            </Field>
            <Field id="closure-to" label={t('closureTo')} error={err('endDate')} required>
              <Input
                {...controlProps('closure-to', err('endDate'))}
                name="endDate"
                type="date"
                min={today}
                required
              />
            </Field>
          </div>
          <p className="text-sm text-muted-foreground">{t('closureRangeHint')}</p>
          <Field
            id="closure-note"
            label={t('closureNote')}
            hint={t('closureNoteHint')}
            error={err('note')}
            required
            className="max-w-md"
          >
            <Input
              {...controlProps('closure-note', err('note'), true)}
              name="note"
              maxLength={80}
              autoComplete="off"
              required
            />
          </Field>
          <div>
            <SubmitButton variant="secondary" className="w-full sm:w-auto">
              <Plus />
              {t('addClosure')}
            </SubmitButton>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">{t('closureLimit', { max })}</p>
      )}
    </div>
  );
}
