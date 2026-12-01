'use client';

import { useTranslations } from 'next-intl';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { CheckboxField } from '@/components/form/checkbox-field';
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
import { Input, NativeSelect, Textarea } from '@/components/ui/input';
import { fieldError, idleState, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** Lo stato dell'ultima risposta, per gli errori accanto ai campi dell'azione. */
const StepUpStateContext = createContext<ActionState>(idleState);

function useStepUpError(name: string): string | undefined {
  return fieldError(useContext(StepUpStateContext), name);
}

/**
 * Il dialogo di ogni modifica del pannello della piattaforma (ADR-099): il riepilogo di cosa
 * cambia, i campi dell'azione (i figli: `StepUpTextField`, `StepUpSelect`, …) e «Codice dell'app di
 * autenticazione». La server action passa da `runPlatformAction`, che controlla il codice prima di
 * cambiare qualcosa. Il dialogo si chiude solo se l'azione riesce; con un errore resta aperto con
 * i campi come li si è scritti e l'errore accanto al campo (codice sbagliato, modifiche bloccate).
 */
export function StepUpDialog({
  action,
  trigger,
  title,
  summary,
  confirmLabel,
  confirmVariant = 'default',
  hidden,
  children,
  testId,
}: {
  readonly action: Action;
  /** Il pulsante che apre il dialogo. */
  readonly trigger: ReactNode;
  readonly title: string;
  /** Cosa cambia, in parole semplici. */
  readonly summary: ReactNode;
  readonly confirmLabel: string;
  /** Rosso per sospendere; normale per il resto. */
  readonly confirmVariant?: 'default' | 'destructive';
  /** Valori nascosti inviati con il modulo (es. quale interruttore). */
  readonly hidden?: Readonly<Record<string, string>>;
  /** I campi dell'azione. */
  readonly children?: ReactNode;
  readonly testId?: string;
}) {
  const t = useTranslations('common');
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={t('close')} data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="grid gap-2">{summary}</div>
          </DialogDescription>
        </DialogHeader>
        {/* Il modulo nasce a ogni apertura: niente errori rimasti da un tentativo di prima. */}
        <StepUpForm
          action={action}
          confirmLabel={confirmLabel}
          confirmVariant={confirmVariant}
          hidden={hidden}
          onDone={() => setOpen(false)}
        >
          {children}
        </StepUpForm>
      </DialogContent>
    </Dialog>
  );
}

function StepUpForm({
  action,
  confirmLabel,
  confirmVariant,
  hidden,
  onDone,
  children,
}: {
  readonly action: Action;
  readonly confirmLabel: string;
  readonly confirmVariant: 'default' | 'destructive';
  readonly hidden?: Readonly<Record<string, string>>;
  readonly onDone: () => void;
  readonly children?: ReactNode;
}) {
  const t = useTranslations('platform.stepUp');
  const tc = useTranslations('common');
  // Il toast parte appena l'azione risponde: arriva anche quando la pagina ricaricata toglie il
  // pulsante che ha aperto il dialogo (es. «Sospendi» diventa «Riattiva»).
  const [state, formAction] = useToastActionState(action, onDone);
  const codeId = `${useId()}-code`;
  const codeErr = fieldError(state, 'code');
  return (
    <StepUpStateContext.Provider value={state}>
      <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
        {Object.entries(hidden ?? {}).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {children}
        <div className="grid gap-3 rounded-xl border bg-muted/30 p-3">
          <Field id={codeId} label={t('codeLabel')} hint={t('codeHint')} error={codeErr} required>
            <Input
              {...controlProps(codeId, codeErr, true)}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              title={t('codeHint')}
              className="font-mono tracking-widest"
              required
            />
          </Field>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              {tc('cancel')}
            </Button>
          </DialogClose>
          <SubmitButton variant={confirmVariant} className="w-full sm:w-auto">
            {confirmLabel}
          </SubmitButton>
        </DialogFooter>
      </form>
    </StepUpStateContext.Provider>
  );
}

/** Un campo di testo (o di data) dell'azione, con il suo errore. */
export function StepUpTextField({
  name,
  label,
  hint,
  required,
  type = 'text',
  defaultValue,
  maxLength,
  min,
  max,
  inputMode,
  autoComplete,
  placeholder,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly required?: boolean;
  readonly type?: 'text' | 'date' | 'number' | 'email';
  readonly defaultValue?: string;
  readonly maxLength?: number;
  readonly min?: string | number;
  readonly max?: string | number;
  readonly inputMode?: 'text' | 'numeric' | 'email';
  readonly autoComplete?: string;
  readonly placeholder?: string;
}) {
  const id = `${useId()}-${name}`;
  const error = useStepUpError(name);
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required}>
      <Input
        {...controlProps(id, error, Boolean(hint))}
        name={name}
        type={type}
        defaultValue={defaultValue}
        maxLength={maxLength}
        min={min}
        max={max}
        inputMode={inputMode}
        autoComplete={autoComplete ?? 'off'}
        placeholder={placeholder}
        required={required}
      />
    </Field>
  );
}

/** Una nota o un motivo dell'azione (finisce nel registro). */
export function StepUpTextarea({
  name,
  label,
  hint,
  required,
  maxLength,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly required?: boolean;
  readonly maxLength: number;
}) {
  const id = `${useId()}-${name}`;
  const error = useStepUpError(name);
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required}>
      <Textarea
        {...controlProps(id, error, Boolean(hint))}
        name={name}
        maxLength={maxLength}
        rows={3}
        required={required}
      />
    </Field>
  );
}

/** Una scelta dell'azione (piano, stato, ruolo…). */
export function StepUpSelect({
  name,
  label,
  hint,
  options,
  defaultValue,
  required,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly defaultValue?: string;
  readonly required?: boolean;
}) {
  const id = `${useId()}-${name}`;
  const error = useStepUpError(name);
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required}>
      <NativeSelect
        {...controlProps(id, error, Boolean(hint))}
        name={name}
        defaultValue={defaultValue}
        required={required}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

/** Una conferma da spuntare (es. «Ho verificato chi è»). */
export function StepUpCheckbox({
  name,
  label,
  hint,
  required,
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly required?: boolean;
}) {
  const id = `${useId()}-${name}`;
  const error = useStepUpError(name);
  return (
    <div className="grid gap-1">
      <CheckboxField
        id={id}
        name={name}
        label={label}
        hint={hint}
        required={required}
        aria-invalid={error ? true : undefined}
      />
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
