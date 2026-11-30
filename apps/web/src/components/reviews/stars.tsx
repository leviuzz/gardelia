import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Le stelle di un'opinione o della media (M8-2): piene fino al voto arrotondato. `label` è il testo
 * per il lettore di schermo («4,8 de 5 estrellas»), che legge il voto vero e non le icone.
 */
export function Stars({
  rating,
  label,
  size = 'sm',
  className,
}: {
  readonly rating: number;
  readonly label: string;
  readonly size?: 'xs' | 'sm' | 'md';
  readonly className?: string;
}) {
  const full = Math.round(rating);
  const iconSize = size === 'xs' ? 'size-3.5' : size === 'sm' ? 'size-4' : 'size-5';
  return (
    <span
      role="img"
      aria-label={label}
      className={cn('inline-flex shrink-0 items-center gap-0.5', className)}
    >
      {[1, 2, 3, 4, 5].map((value) => (
        <Star
          key={value}
          aria-hidden="true"
          className={cn(
            iconSize,
            value <= full ? 'fill-warning text-warning' : 'fill-none text-muted-foreground/40',
          )}
        />
      ))}
    </span>
  );
}
