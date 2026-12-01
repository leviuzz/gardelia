'use client';

import { CalendarPlus, LoaderCircle, X } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** Una fascia del giorno guardato, con il posto di adesso. */
export interface CareDateSlotOption {
  readonly id: string;
  readonly start: string;
  readonly end: string;
  readonly available: boolean;
}

/** Il giorno guardato: le sue fasce, se è chiuso, se il contratto lo ha già o è in pausa. */
export interface CareDayLookup {
  readonly slots: readonly CareDateSlotOption[];
  readonly closed: boolean;
  readonly used: boolean;
  /** ADR-097: quel giorno il contratto è in pausa (solo «Aggiungi date»). */
  readonly paused?: boolean;
}

/** Una data scelta, con l'orario della sua fascia da mostrare. */
export interface CareChosenDate {
  /** `AAAA-MM-GG`. */
  readonly date: string;
  readonly slotId: string;
  readonly start: string;
  readonly end: string;
}

/**
 * Le fasce di un giorno da un percorso JSON della fioreria (`subscriptions.dateSlots`). Null se il
 * giorno non va o la risposta non arriva: il calendario lo dice e il server ricontrolla comunque.
 */
export async function fetchCareDay(url: string): Promise<CareDayLookup | null> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) return null;
  const data = (await response.json()) as CareDayLookup | null;
  return data
    ? { slots: data.slots, closed: data.closed, used: data.used, paused: data.paused ?? false }
    : null;
}

/**
 * M6-2b «Date scelte a mano»: si sceglie un giorno, si vedono le sue fasce con il posto («C'è
 * posto» o «Piena», mai quanti), si aggiunge la data; l'elenco ha «Togli» su ogni riga e manda le
 * date come `AAAA-MM-GG|fascia` (campi nascosti `name`). Il server ricontrolla tutto: qui si
 * aiuta solo a scegliere. I testi vengono da `namespace` (fioreria o chi compra).
 */
export function CareDatesField({
  idPrefix,
  namespace,
  name = 'customDates',
  initial,
  min,
  max,
  limit,
  lookup,
  error,
  onChange,
}: {
  readonly idPrefix: string;
  readonly namespace: 'care.dates' | 'serviceRequest.care.dates';
  readonly name?: string;
  readonly initial: readonly CareChosenDate[];
  readonly min: string;
  readonly max: string;
  readonly limit: number;
  /** Le fasce del giorno; null se la data non va (fuori dai limiti). */
  readonly lookup: (date: string) => Promise<CareDayLookup | null>;
  readonly error?: string | undefined;
  /** Dopo ogni cambio dell'elenco (i campi nascosti sono già nel modulo). */
  readonly onChange?: (dates: readonly CareChosenDate[]) => void;
}) {
  const t = useTranslations(namespace);
  const format = useFormatter();
  const [dates, setDates] = useState<readonly CareChosenDate[]>(() =>
    [...initial].sort((a, b) => a.date.localeCompare(b.date)),
  );
  const [day, setDay] = useState('');
  const [found, setFound] = useState<CareDayLookup | null>(null);
  const [slotId, setSlotId] = useState('');
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);
  const first = useRef(true);

  useEffect(() => {
    // Non alla prima apertura: solo quando l'elenco cambia.
    if (first.current) {
      first.current = false;
      return;
    }
    onChange?.(dates);
  }, [dates, onChange]);

  const look = async (value: string) => {
    setDay(value);
    setSlotId('');
    setFound(null);
    if (!value) return;
    const call = ++latest.current;
    setLoading(true);
    try {
      const result = await lookup(value);
      if (call === latest.current) setFound(result);
    } catch {
      if (call === latest.current) setFound(null);
    } finally {
      if (call === latest.current) setLoading(false);
    }
  };

  const already = day !== '' && dates.some((item) => item.date === day);
  const full = dates.length >= limit;
  const chosenSlot = found?.slots.find((slot) => slot.id === slotId) ?? null;
  const canAdd =
    chosenSlot !== null &&
    chosenSlot.available &&
    !already &&
    !full &&
    !found?.used &&
    !found?.paused;
  const add = () => {
    if (!canAdd || !chosenSlot) return;
    setDates((list) =>
      [
        ...list,
        { date: day, slotId: chosenSlot.id, start: chosenSlot.start, end: chosenSlot.end },
      ].sort((a, b) => a.date.localeCompare(b.date)),
    );
    setDay('');
    setFound(null);
    setSlotId('');
  };
  const remove = (date: string) => setDates((list) => list.filter((item) => item.date !== date));
  const label = (iso: string) =>
    format.dateTime(new Date(`${iso}T12:00:00Z`), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const months = new Map<string, number>();
  for (const item of dates) {
    const key = item.date.slice(0, 7);
    months.set(key, (months.get(key) ?? 0) + 1);
  }

  return (
    <div className="grid gap-3" data-testid={`${idPrefix}-dates`}>
      <div className="grid gap-3 rounded-xl border p-3">
        <label className="grid gap-1.5 text-sm font-medium" htmlFor={`${idPrefix}-day`}>
          {t('day')}
          <Input
            id={`${idPrefix}-day`}
            type="date"
            min={min}
            max={max}
            value={day}
            onChange={(event) => void look(event.target.value)}
            data-testid={`${idPrefix}-day`}
          />
        </label>
        {day === '' ? (
          <p className="text-sm text-muted-foreground">{t('pickFirst')}</p>
        ) : loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            {t('loading')}
          </p>
        ) : !found ? (
          <p className="text-sm text-muted-foreground">{t('outOfRange')}</p>
        ) : (
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">{t('slots')}</legend>
            {found.closed ? <p className="text-sm text-warning-foreground">{t('closed')}</p> : null}
            {found.used ? <p className="text-sm text-warning-foreground">{t('used')}</p> : null}
            {found.paused ? <p className="text-sm text-warning-foreground">{t('paused')}</p> : null}
            {found.slots.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noSlots')}</p>
            ) : (
              found.slots.map((slot) => (
                <label
                  key={slot.id}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
                >
                  <input
                    type="radio"
                    name={`${idPrefix}-slot`}
                    value={slot.id}
                    checked={slotId === slot.id}
                    disabled={!slot.available}
                    onChange={() => setSlotId(slot.id)}
                    className="size-4 accent-primary"
                    form="__care-dates-none"
                  />
                  <span className="flex-1 tabular-nums">
                    {slot.start}–{slot.end}
                  </span>
                  <span
                    className={slot.available ? 'text-primary' : 'text-muted-foreground'}
                    data-testid={`${idPrefix}-slot-availability`}
                  >
                    {slot.available ? t('available') : t('full')}
                  </span>
                </label>
              ))
            )}
            {already ? <p className="text-sm text-muted-foreground">{t('already')}</p> : null}
            {full ? (
              <p className="text-sm text-muted-foreground">{t('limit', { count: limit })}</p>
            ) : null}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canAdd}
                onClick={add}
                data-testid={`${idPrefix}-add`}
              >
                <CalendarPlus aria-hidden="true" />
                {t('add')}
              </Button>
            </div>
          </fieldset>
        )}
      </div>

      <div className="grid gap-2" aria-live="polite">
        <p className="text-sm font-medium" data-testid={`${idPrefix}-count`}>
          {dates.length === 0 ? t('empty') : t('list', { count: dates.length })}
        </p>
        {dates.length > 0 ? (
          <ul className="grid gap-1.5">
            {dates.map((item) => (
              <li
                key={item.date}
                className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm"
                data-testid={`${idPrefix}-date`}
              >
                <span>
                  <span className="font-medium first-letter:uppercase">{label(item.date)}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {' · '}
                    {item.start}–{item.end}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => remove(item.date)}
                  aria-label={t('removeLabel', { date: label(item.date) })}
                >
                  <X aria-hidden="true" />
                  {t('remove')}
                </Button>
                <input type="hidden" name={name} value={`${item.date}|${item.slotId}`} />
              </li>
            ))}
          </ul>
        ) : null}
        {months.size > 0 ? (
          <p className="text-xs text-muted-foreground">
            {[...months.entries()]
              .map(([month, count]) =>
                t('month', {
                  month: format.dateTime(new Date(`${month}-01T12:00:00Z`), {
                    month: 'long',
                    timeZone: 'UTC',
                  }),
                  count,
                }),
              )
              .join(' · ')}
          </p>
        ) : null}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
