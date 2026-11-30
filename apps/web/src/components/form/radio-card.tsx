'use client';

import { cn } from '@/lib/utils';

/** Scelta fra poche opzioni come schede cliccabili (modo di consegna, fascia, indirizzo). */
export function RadioCard({
  name,
  value,
  checked,
  onChange,
  children,
  className,
  disabled = false,
}: {
  readonly name: string;
  readonly value: string;
  readonly checked: boolean;
  readonly onChange: () => void;
  readonly children: React.ReactNode;
  readonly className?: string;
  /** Una scelta che c'è ma non si può prendere (M4-2: una fascia piena). */
  readonly disabled?: boolean;
}) {
  return (
    <label
      className={cn(
        'flex items-center gap-3 rounded-xl border bg-card px-4 py-3 text-sm transition-colors has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40',
        disabled
          ? 'cursor-not-allowed text-muted-foreground opacity-70'
          : checked
            ? 'cursor-pointer border-primary bg-secondary/70 font-medium'
            : 'cursor-pointer hover:bg-muted',
        className,
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        className="size-4 shrink-0 accent-primary"
      />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
