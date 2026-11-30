import type * as React from 'react';
import { Checkbox } from '@/components/ui/input';
import { cn } from '@/lib/utils';

type CheckboxFieldProps = Omit<React.ComponentProps<typeof Checkbox>, 'id' | 'className'> & {
  readonly id: string;
  /** Il testo breve accanto alla casella: è il suo nome per i lettori di schermo. */
  readonly label: React.ReactNode;
  /** La spiegazione sotto, collegata come descrizione: fuori dall'etichetta, così il nome resta breve. */
  readonly hint?: React.ReactNode;
  readonly className?: string;
  readonly testId?: string;
};

/**
 * Una casella con la sua etichetta e l'aiuto sotto (M8-1). L'aiuto non sta dentro `<label>`:
 * altrimenti diventerebbe parte del nome della casella (lungo da ascoltare e facile da confondere
 * con altri campi).
 */
export function CheckboxField({
  id,
  label,
  hint,
  className,
  testId,
  ...input
}: CheckboxFieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className={cn('grid gap-1 text-sm', className)} data-testid={testId}>
      <label htmlFor={id} className="flex items-start gap-2">
        <Checkbox id={id} className="mt-0.5" aria-describedby={hintId} {...input} />
        <span>{label}</span>
      </label>
      {hint ? (
        <p id={hintId} className="pl-6 text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
