'use client';

import { Star } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * Le stelle da scegliere (M8-2): cinque radio veri (frecce della tastiera, lettore di schermo), con
 * le icone accese fino a quella scelta o sotto il puntatore. `labels[i]` è il nome della stella i+1
 * («1 estrella», «2 estrellas»…).
 */
export function StarRatingInput({
  name,
  legend,
  labels,
  error,
  errorId,
  defaultValue = 0,
}: {
  readonly name: string;
  readonly legend: string;
  readonly labels: readonly string[];
  readonly error?: string | undefined;
  readonly errorId: string;
  readonly defaultValue?: number;
}) {
  const [value, setValue] = useState(defaultValue);
  const [hover, setHover] = useState(0);
  const shown = hover || value;
  return (
    <fieldset
      className="space-y-2"
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errorId : undefined}
      data-testid="star-rating"
    >
      <legend className="text-sm font-semibold">
        {legend}
        <span aria-hidden="true" className="text-destructive">
          {' '}
          *
        </span>
      </legend>
      <div className="flex gap-1" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((star) => (
          <label
            key={star}
            className="flex size-11 cursor-pointer items-center justify-center rounded-lg has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/30"
            onMouseEnter={() => setHover(star)}
          >
            <input
              type="radio"
              name={name}
              value={star}
              checked={value === star}
              onChange={() => setValue(star)}
              className="sr-only"
              aria-label={labels[star - 1]}
            />
            <Star
              aria-hidden="true"
              className={cn(
                'size-8 transition-colors',
                star <= shown ? 'fill-warning text-warning' : 'fill-none text-muted-foreground/50',
              )}
            />
          </label>
        ))}
      </div>
      {error ? (
        <p id={errorId} className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
