'use client';

import { CalendarDays, CalendarPlus, Pencil, Plus, Trash } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { DELIVERY_CAPACITY_LIMITS, weekdayOf } from '@floral/domain';
import { ActionButton } from '@/components/form/action-button';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
  readonly defaults: {
    readonly closedWeekdays: readonly number[];
    readonly defaultFee: string;
    /** M4-2: ordini al giorno al massimo; vuoto = senza limite. */
    readonly dailyCapacity: string;
  };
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
      <Field
        id="delivery-daily-capacity"
        label={t('dailyCapacity')}
        hint={t('dailyCapacityHint')}
        error={err('dailyCapacity')}
        className="max-w-xs"
      >
        <Input
          {...controlProps('delivery-daily-capacity', err('dailyCapacity'), true)}
          name="dailyCapacity"
          type="number"
          inputMode="numeric"
          min={1}
          max={DELIVERY_CAPACITY_LIMITS.day}
          step={1}
          autoComplete="off"
          defaultValue={defaults.dailyCapacity}
        />
      </Field>
      <div>
        <SubmitButton variant="secondary">{tc('save')}</SubmitButton>
      </div>
    </form>
  );
}

/** «Ordini al massimo» di una fascia (M4-2): vuoto = senza limite. */
function WindowCapacityField({
  id,
  defaultValue,
  error,
  label,
  hint,
}: {
  readonly id: string;
  readonly defaultValue: string;
  readonly error: string | undefined;
  readonly label: string;
  readonly hint?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error} className="max-w-56">
      <Input
        {...controlProps(id, error, hint !== undefined)}
        name="capacity"
        type="number"
        inputMode="numeric"
        min={1}
        max={DELIVERY_CAPACITY_LIMITS.window}
        step={1}
        autoComplete="off"
        defaultValue={defaultValue}
      />
    </Field>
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
  /** Ordini al massimo in un giorno (M4-2); null = senza limite. */
  readonly capacity: number | null;
  readonly removeAction: Action;
  /** «Cambia»: i giorni e gli ordini al massimo. */
  readonly editAction: Action;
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

/** «Cambia» di una fascia: le caselle dei giorni, gli ordini al massimo (M4-2) e «Salva». */
function WindowEditForm({
  window,
  weekdays,
  onDone,
}: {
  readonly window: DeliveryWindowView;
  readonly weekdays: readonly WeekdayOption[];
  readonly onDone: () => void;
}) {
  const t = useTranslations('settings.delivery');
  const [state, formAction] = useToastActionState(window.editAction, onDone);
  const err = (field: string) => fieldError(state, field);
  return (
    <form
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-3 pb-3"
      aria-label={t('editWindowOf', { window: window.label })}
    >
      <WeekdayChecks
        name="weekdays"
        weekdays={weekdays}
        checked={window.weekdays}
        idPrefix={`window-days-${window.id}`}
      />
      {err('weekdays') ? <p className="text-sm text-destructive">{err('weekdays')}</p> : null}
      <WindowCapacityField
        id={`window-capacity-${window.id}`}
        label={t('windowCapacity')}
        hint={t('windowCapacityHint')}
        defaultValue={window.capacity === null ? '' : String(window.capacity)}
        error={err('capacity')}
      />
      <div>
        <SubmitButton variant="secondary" size="sm">
          {t('saveWindow')}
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
                  {window.capacity !== null ? (
                    <span className="text-sm text-muted-foreground">
                      {t('windowCapacityLabel', { count: window.capacity })}
                    </span>
                  ) : null}
                </span>
                <span className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-expanded={editing === window.id}
                    aria-label={t('editWindowOf', { window: window.label })}
                    onClick={() => setEditing(editing === window.id ? null : window.id)}
                  >
                    <CalendarDays />
                    <span className="hidden sm:inline">{t('editWindow')}</span>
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
                <WindowEditForm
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
          <WindowCapacityField
            id="window-capacity"
            label={t('windowCapacity')}
            hint={t('windowCapacityHint')}
            defaultValue=""
            error={err('capacity')}
          />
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
  /** M7-1: consegne degli abbonamenti in quei giorni, che salteranno. */
  readonly subscriptionDeliveries: number;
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
                  <span className="text-sm text-warning-foreground">
                    {t('closureOrders', { count: closure.openOrders })}
                  </span>
                ) : null}
                {closure.subscriptionDeliveries > 0 ? (
                  <span
                    className="text-sm text-warning-foreground"
                    data-testid="closure-subscriptions"
                  >
                    {t('closureSubscriptions', { count: closure.subscriptionDeliveries })}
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

export interface DeliveryDayPlanView {
  readonly id: string;
  /** "AAAA-MM-GG". */
  readonly date: string;
  /** «sábado 14 de febrero», già formattato. */
  readonly dateLabel: string;
  /** Il nome del giorno di punta, se lo è («San Valentino»). */
  readonly peakLabel: string | null;
  readonly dailyCapacity: number | null;
  readonly windows: readonly { readonly windowId: string; readonly capacity: number }[];
  /** Ordini che quel giorno occupano già un posto. */
  readonly orders: number;
  readonly removeAction: Action;
}

export interface PeakDayView {
  readonly date: string;
  readonly dateLabel: string;
  readonly label: string;
}

export interface PlanWindowOption {
  readonly id: string;
  readonly label: string;
  /** 0 = domenica … 6 = sabato. */
  readonly weekdays: readonly number[];
  /** Il limite di sempre: si propone nel modulo. */
  readonly capacity: number | null;
}

interface DayPlanDraft {
  /** "AAAA-MM-GG", o vuoto per «Prepara un altro giorno». */
  readonly date: string;
  readonly title: string;
  readonly daily: string;
  readonly windows: Readonly<Record<string, string>>;
}

/**
 * «Giorni speciali» (M4-2): i giorni preparati con i loro limiti, i prossimi giorni di punta da
 * preparare e «Prepara un altro giorno». Il modulo parte dai limiti di sempre (o da quelli del
 * giorno, se è già preparato) e mostra solo le fasce offerte in quel giorno della settimana.
 */
export function DeliveryDayPlansEditor({
  plans,
  peaks,
  windows,
  usualDaily,
  saveAction,
  today,
  lastDay,
  max,
}: {
  readonly plans: readonly DeliveryDayPlanView[];
  readonly peaks: readonly PeakDayView[];
  readonly windows: readonly PlanWindowOption[];
  readonly usualDaily: number | null;
  readonly saveAction: Action;
  /** "AAAA-MM-GG": il primo e l'ultimo giorno che si possono preparare. */
  readonly today: string;
  readonly lastDay: string;
  readonly max: number;
}) {
  const t = useTranslations('settings.delivery');
  const tc = useTranslations('common');
  const [draft, setDraft] = useState<DayPlanDraft | null>(null);
  const [freeDate, setFreeDate] = useState('');
  const [state, formAction] = useToastActionState(saveAction, () => setDraft(null));
  const err = (field: string) => fieldError(state, field);
  const asText = (value: number | null) => (value === null ? '' : String(value));
  const usualWindows = Object.fromEntries(
    windows.map((window) => [window.id, asText(window.capacity)]),
  );

  const open = (next: DayPlanDraft) => {
    setFreeDate('');
    setDraft(next);
  };
  const date = draft ? draft.date || freeDate : '';
  const weekday = weekdayOf(date);
  const shownWindows =
    weekday === null ? windows : windows.filter((window) => window.weekdays.includes(weekday));

  return (
    <div className="grid gap-4">
      {plans.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noDayPlans')}</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {plans.map((plan) => (
            <li key={plan.id} className="flex items-start justify-between gap-3 px-4 py-2">
              <span className="grid min-w-0 gap-0.5">
                <span className="font-medium first-letter:uppercase">
                  {plan.peakLabel ? `${plan.dateLabel} · ${plan.peakLabel}` : plan.dateLabel}
                </span>
                <span className="text-sm text-muted-foreground">
                  {plan.dailyCapacity === null
                    ? t('dayPlanNoLimit')
                    : t('dayPlanDailyLabel', { count: plan.dailyCapacity })}
                  {plan.windows.length > 0
                    ? ` · ${t('dayPlanWindowsLabel', { count: plan.windows.length })}`
                    : ''}
                </span>
                {plan.orders > 0 ? (
                  <span className="text-sm text-muted-foreground">
                    {t('dayPlanOrders', { count: plan.orders })}
                  </span>
                ) : null}
              </span>
              <span className="flex items-center gap-1">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('editDayPlanOf', { date: plan.dateLabel })}
                  onClick={() =>
                    open({
                      date: plan.date,
                      title: t('dayPlanTitle', { date: plan.dateLabel }),
                      daily: asText(plan.dailyCapacity),
                      windows: Object.fromEntries(
                        plan.windows.map((entry) => [entry.windowId, String(entry.capacity)]),
                      ),
                    })
                  }
                >
                  <Pencil />
                </Button>
                <ActionButton
                  action={plan.removeAction}
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('removeDayPlan', { date: plan.dateLabel })}
                  icon={<Trash />}
                />
              </span>
            </li>
          ))}
        </ul>
      )}

      {peaks.length > 0 ? (
        <div className="grid gap-2">
          <p className="text-sm font-medium">{t('peaksTitle')}</p>
          <ul className="grid gap-2">
            {peaks.map((peak) => (
              <li
                key={peak.date}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed px-4 py-2"
              >
                <span className="text-sm">
                  <span className="font-medium">{peak.label}</span>
                  <span className="text-muted-foreground first-letter:uppercase">
                    {' · '}
                    {peak.dateLabel}
                  </span>
                </span>
                {plans.length < max ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={t('prepareDayOf', { date: peak.dateLabel })}
                    onClick={() =>
                      open({
                        date: peak.date,
                        title: t('dayPlanTitle', { date: peak.dateLabel }),
                        daily: asText(usualDaily),
                        windows: usualWindows,
                      })
                    }
                  >
                    {t('prepareDay')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {plans.length < max ? (
        <div>
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            onClick={() =>
              open({
                date: '',
                title: t('dayPlanTitleFree'),
                daily: asText(usualDaily),
                windows: usualWindows,
              })
            }
          >
            <CalendarPlus />
            {t('prepareOtherDay')}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('dayPlanLimit', { max })}</p>
      )}

      <Dialog open={draft !== null} onOpenChange={(next) => (next ? null : setDraft(null))}>
        <DialogContent closeLabel={tc('close')}>
          <DialogHeader>
            <DialogTitle>{draft?.title}</DialogTitle>
            <DialogDescription>{t('dayPlanBody')}</DialogDescription>
          </DialogHeader>
          {draft ? (
            <form
              key={draft.date || 'free'}
              action={formAction}
              onSubmit={preserveOnSubmit(formAction)}
              className="grid gap-4"
            >
              {draft.date ? (
                <input type="hidden" name="date" value={draft.date} />
              ) : (
                <Field id="day-plan-date" label={t('dayPlanDate')} error={err('date')} required>
                  <Input
                    {...controlProps('day-plan-date', err('date'))}
                    name="date"
                    type="date"
                    min={today}
                    max={lastDay}
                    value={freeDate}
                    onChange={(event) => setFreeDate(event.target.value)}
                    required
                  />
                </Field>
              )}
              {draft.date && err('date') ? (
                <p className="text-sm text-destructive">{err('date')}</p>
              ) : null}
              <Field
                id="day-plan-daily"
                label={t('dayPlanDaily')}
                error={err('dailyCapacity')}
                className="max-w-56"
              >
                <Input
                  {...controlProps('day-plan-daily', err('dailyCapacity'))}
                  name="dailyCapacity"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={DELIVERY_CAPACITY_LIMITS.day}
                  step={1}
                  autoComplete="off"
                  defaultValue={draft.daily}
                />
              </Field>
              <fieldset className="grid gap-3">
                <legend className="mb-1 text-sm font-medium">{t('dayPlanWindows')}</legend>
                {shownWindows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('dayPlanNoWindows')}</p>
                ) : (
                  shownWindows.map((window) => (
                    <Field
                      key={window.id}
                      id={`day-plan-window-${window.id}`}
                      label={window.label}
                      className="max-w-56"
                      error={err(`capacity.${window.id}`)}
                    >
                      <Input
                        {...controlProps(
                          `day-plan-window-${window.id}`,
                          err(`capacity.${window.id}`),
                        )}
                        name={`capacity.${window.id}`}
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={DELIVERY_CAPACITY_LIMITS.window}
                        step={1}
                        autoComplete="off"
                        defaultValue={draft.windows[window.id] ?? ''}
                      />
                    </Field>
                  ))
                )}
                {err('windows') ? (
                  <p className="text-sm text-destructive">{err('windows')}</p>
                ) : null}
              </fieldset>
              <div>
                <SubmitButton className="w-full sm:w-auto">{t('saveDayPlan')}</SubmitButton>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
