'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  daysInMonth,
  parseIsoDate,
  resolveLocale,
  toIsoDate,
  weekStartsOn,
  type OrderDayStatus,
} from '@floral/domain';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Un giorno del calendario come lo manda il server (M4-1). */
export interface CalendarDayView {
  /** "AAAA-MM-GG". */
  readonly date: string;
  readonly status: OrderDayStatus;
}

/** Mezzogiorno UTC: il giorno di calendario senza che il fuso lo sposti. */
function asUtcNoon(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`);
}

/**
 * Il calendario del modulo d'ordine (marketplace M4-1, ADR-093): i 60 giorni che si possono
 * scegliere, un mese alla volta con le frecce. Ogni giorno è un pulsante con l'etichetta del giorno
 * e del suo stato; quelli che non si scelgono (troppo presto, chiusi, dopo l'ora limite) sono spenti.
 * Il giorno scelto va nel campo nascosto `name`; il server ricontrolla tutto all'invio.
 */
export function DeliveryCalendar({
  id,
  name,
  days,
  value,
  onChange,
  locale,
  labelledBy,
  describedBy,
}: {
  readonly id: string;
  readonly name: string;
  readonly days: readonly CalendarDayView[];
  readonly value: string;
  readonly onChange: (date: string) => void;
  readonly locale: string;
  readonly labelledBy: string;
  readonly describedBy?: string;
}) {
  const t = useTranslations('checkout.calendar');
  const format = useFormatter();
  const byDate = new Map(days.map((day) => [day.date, day]));
  // I mesi toccati dai 60 giorni, in ordine ("AAAA-MM").
  const months = [...new Set(days.map((day) => day.date.slice(0, 7)))];
  const firstOpen = days.find((day) => day.status === 'open')?.date ?? '';
  const [month, setMonth] = useState(
    () => (value || firstOpen || days[0]?.date || '').slice(0, 7) || months[0] || '',
  );
  const index = Math.max(0, months.indexOf(month));
  const shown = months[index] ?? month;
  const [year, monthNumber] = shown.split('-').map(Number) as [number, number];
  const firstDay = weekStartsOn(resolveLocale(locale));
  const startWeekday = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const leading = (startWeekday - firstDay + 7) % 7;
  const total = daysInMonth(year, monthNumber);
  // I nomi dei giorni da quello con cui comincia la settimana (22/11/2026 è una domenica).
  const weekdayNames = Array.from({ length: 7 }, (_, offset) => {
    const weekday = (firstDay + offset) % 7;
    const date = new Date(Date.UTC(2026, 10, 22 + weekday, 12));
    return {
      short: format.dateTime(date, { weekday: 'narrow', timeZone: 'UTC' }),
      long: format.dateTime(date, { weekday: 'long', timeZone: 'UTC' }),
    };
  });
  const title = format.dateTime(asUtcNoon(`${shown}-01`), {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

  return (
    <div id={id} className="grid w-full max-w-sm gap-2" role="group" aria-labelledby={labelledBy}>
      <input type="hidden" name={name} value={value} />
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t('previous')}
          disabled={index <= 0}
          onClick={() => setMonth(months[index - 1] ?? shown)}
        >
          <ChevronLeft />
        </Button>
        <p className="text-sm font-medium capitalize" aria-live="polite">
          {title}
        </p>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t('next')}
          disabled={index >= months.length - 1}
          onClick={() => setMonth(months[index + 1] ?? shown)}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center" aria-describedby={describedBy}>
        {weekdayNames.map((weekday) => (
          <abbr
            key={weekday.long}
            title={weekday.long}
            className="py-1 text-xs font-medium text-muted-foreground no-underline"
          >
            {weekday.short}
          </abbr>
        ))}
        {Array.from({ length: leading }, (_, blank) => (
          <span key={`blank-${blank}`} aria-hidden="true" />
        ))}
        {Array.from({ length: total }, (_, offset) => {
          const date = toIsoDate({ year, month: monthNumber, day: offset + 1 });
          const day = byDate.get(date);
          const open = day?.status === 'open';
          const selected = value === date;
          const label = format.dateTime(asUtcNoon(date), {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            timeZone: 'UTC',
          });
          const status = day ? t(`status.${day.status}`) : t('status.out_of_range');
          return (
            <button
              key={date}
              type="button"
              data-date={date}
              data-status={day?.status ?? 'out_of_range'}
              disabled={!open}
              aria-pressed={selected}
              aria-label={t('dayLabel', { date: label, status })}
              title={open ? undefined : status}
              onClick={() => onChange(date)}
              className={cn(
                'flex aspect-square min-h-9 items-center justify-center rounded-lg text-sm tabular-nums transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none',
                open
                  ? 'border hover:border-primary hover:bg-primary/5'
                  : 'cursor-not-allowed text-muted-foreground/60 line-through decoration-muted-foreground/40',
                // Il primo giorno che si può scegliere, finché non se ne sceglie uno.
                open && !value && date === firstOpen && 'border-primary font-semibold text-primary',
                selected && 'border-primary bg-primary text-primary-foreground hover:bg-primary',
              )}
            >
              {offset + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Il giorno scelto per una frase («martes 2 de diciembre»), o null. */
export function useChosenDayLabel(value: string): string | null {
  const format = useFormatter();
  if (!value || !parseIsoDate(value)) return null;
  return format.dateTime(asUtcNoon(value), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}
