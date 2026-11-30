'use client';

import { Repeat, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { FULFILLMENT_MODES, WEEKLY_DURATIONS, type FulfillmentMode } from '@floral/domain';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { calendarDate } from '@/lib/quote-ui';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

export interface WeeklyWindowOption {
  readonly start: string;
  readonly end: string;
  /** «09:00–12:00», già scritto. */
  readonly label: string;
  /** I giorni in cui la fioreria offre la fascia (0 = domenica). */
  readonly weekdays: readonly number[];
}

export interface WeeklyPlanDefaults {
  readonly weekday: number;
  /** "HH:MM-HH:MM", o '' = a qualsiasi ora. */
  readonly window: string;
  readonly startDate: string;
  readonly duration: (typeof WEEKLY_DURATIONS)[number];
  readonly mode: FulfillmentMode;
  readonly deliveryFee: string;
}

/** La prima data dal giorno `from` ("AAAA-MM-GG") che cade di `weekday`. */
function firstOn(from: string, weekday: number): string | null {
  const date = calendarDate(from);
  if (Number.isNaN(date.getTime())) return null;
  const shift = (weekday - date.getUTCDay() + 7) % 7;
  date.setUTCDate(date.getUTCDate() + shift);
  return date.toISOString().slice(0, 10);
}

/**
 * La scheda «Ogni settimana» del preventivo in bozza (M7-1): giorno, fascia del giorno, da quando,
 * per quanto, consegna o ritiro e il costo di ogni consegna. Le fasce sono quelle che la fioreria
 * offre quel giorno; i giorni chiusi non si scelgono. Il servizio ricontrolla tutto.
 */
export function WeeklyPlanForm({
  action,
  removeAction,
  windows,
  closedWeekdays,
  defaults,
  dateMin,
  dateMax,
  currency,
  startOpen,
}: {
  readonly action: Action;
  /** «Togli»: solo se il piano c'è già. */
  readonly removeAction: Action | null;
  readonly windows: readonly WeeklyWindowOption[];
  readonly closedWeekdays: readonly number[];
  readonly defaults: WeeklyPlanDefaults;
  readonly dateMin: string;
  readonly dateMax: string;
  readonly currency: string;
  /** Il modulo aperto subito (c'è già un piano); se no il pulsante «Si ripete ogni settimana». */
  readonly startOpen: boolean;
}) {
  const t = useTranslations('quotes.weekly');
  const tDays = useTranslations('serviceRequest.weekdays');
  const tDurations = useTranslations('serviceRequest.durations');
  const tModes = useTranslations('orders.modes');
  const format = useFormatter();
  const [open, setOpen] = useState(startOpen);
  const [weekday, setWeekday] = useState(defaults.weekday);
  const [windowValue, setWindowValue] = useState(defaults.window);
  const [startDate, setStartDate] = useState(defaults.startDate);
  const [mode, setMode] = useState<FulfillmentMode>(defaults.mode);
  const [state, formAction] = useToastActionState(action);
  const err = (field: string) => fieldError(state, field);

  if (!open) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t('offerHint')}</p>
        <Button
          type="button"
          variant="outline"
          onClick={() => setOpen(true)}
          data-testid="weekly-open"
        >
          <Repeat />
          {t('offer')}
        </Button>
      </div>
    );
  }

  const dayWindows = windows.filter((window) => window.weekdays.includes(weekday));
  const windowOk =
    windowValue === '' ||
    dayWindows.some((window) => `${window.start}-${window.end}` === windowValue);
  const first = firstOn(startDate, weekday);

  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-4"
      data-testid="weekly-form"
    >
      <p className="text-sm text-muted-foreground">{t('formHint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="weekly-weekday" label={t('weekday')} error={err('weekday')} required>
          <NativeSelect
            {...controlProps('weekly-weekday', err('weekday'))}
            name="weekday"
            value={String(weekday)}
            onChange={(event) => setWeekday(Number(event.target.value))}
          >
            {[1, 2, 3, 4, 5, 6, 0].map((day) => (
              <option key={day} value={day} disabled={closedWeekdays.includes(day)}>
                {closedWeekdays.includes(day)
                  ? t('closedDay', { day: tDays(String(day)) })
                  : tDays(String(day))}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field
          id="weekly-window"
          label={t('window')}
          error={err('window')}
          hint={dayWindows.length === 0 ? t('noWindows') : undefined}
        >
          <NativeSelect
            {...controlProps('weekly-window', err('window'))}
            name="window"
            value={windowOk ? windowValue : ''}
            onChange={(event) => setWindowValue(event.target.value)}
          >
            <option value="">{t('anyTime')}</option>
            {dayWindows.map((window) => (
              <option key={`${window.start}-${window.end}`} value={`${window.start}-${window.end}`}>
                {window.label}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field
          id="weekly-start"
          label={t('startDate')}
          error={err('startDate')}
          hint={
            first
              ? t('firstDelivery', {
                  date: format.dateTime(calendarDate(first), {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    timeZone: 'UTC',
                  }),
                })
              : undefined
          }
          required
        >
          <Input
            {...controlProps('weekly-start', err('startDate'))}
            type="date"
            name="startDate"
            min={dateMin}
            max={dateMax}
            value={startDate}
            onChange={(event) => setStartDate(event.target.value)}
            required
          />
        </Field>
        <Field id="weekly-duration" label={t('duration')} error={err('duration')} required>
          <NativeSelect
            {...controlProps('weekly-duration', err('duration'))}
            name="duration"
            defaultValue={defaults.duration}
          >
            {WEEKLY_DURATIONS.map((duration) => (
              <option key={duration} value={duration}>
                {tDurations(duration)}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t('mode')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {FULFILLMENT_MODES.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
            >
              <input
                type="radio"
                name="mode"
                value={value}
                checked={mode === value}
                onChange={() => setMode(value)}
              />
              {tModes(value)}
            </label>
          ))}
        </div>
        {err('mode') ? <p className="text-sm text-destructive">{err('mode')}</p> : null}
      </fieldset>
      {mode === 'DELIVERY' ? (
        <Field
          id="weekly-fee"
          label={t('deliveryFee', { currency })}
          hint={t('deliveryFeeHint')}
          error={err('deliveryFee')}
        >
          <Input
            {...controlProps('weekly-fee', err('deliveryFee'))}
            name="deliveryFee"
            inputMode="decimal"
            defaultValue={defaults.deliveryFee}
            className="sm:max-w-40"
          />
        </Field>
      ) : null}
      <p className="text-xs leading-relaxed text-muted-foreground">{t('oneDeliveryNote')}</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <SubmitButton className="w-full sm:w-auto" data-testid="weekly-save">
          {t('save')}
        </SubmitButton>
        {removeAction ? (
          <ConfirmActionDialog
            action={removeAction}
            trigger={
              <Button type="button" variant="ghost" className="w-full sm:w-auto">
                <Trash2 />
                {t('remove')}
              </Button>
            }
            title={t('removeTitle')}
            description={t('removeBody')}
            confirmLabel={t('removeConfirm')}
          />
        ) : (
          <Button
            type="button"
            variant="ghost"
            className="w-full sm:w-auto"
            onClick={() => setOpen(false)}
          >
            {t('cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}
