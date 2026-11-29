'use client';

import { LoaderCircle } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CareBookingFormDto, CareBookingPreviewDto } from '@floral/core';
import {
  CARE_BOOKING_LIMITS,
  CARE_BOOKING_SIZES,
  formatMoney,
  type CareFrequency,
  type CurrencyCode,
} from '@floral/domain';
import { CareDatesField } from '@/components/care/care-dates-field';
import { Field, controlProps } from '@/components/form/field';
import { Input, NativeSelect } from '@/components/ui/input';

const SIZE_FIELD = { SMALL: 'plantsSmall', MEDIUM: 'plantsMedium', LARGE: 'plantsLarge' } as const;

export interface CareBookingFieldsProps {
  readonly care: CareBookingFormDto;
  /** L'anteprima del server (prezzo, fasce «Disponible», prima visita): non scrive niente. */
  readonly preview: (formData: FormData) => Promise<CareBookingPreviewDto | null>;
  readonly fieldError: (field: string) => string | undefined;
}

/**
 * M6-1 «Prenota Floral Care» (ADR-090): le piante per misura, frequenza, fasce e primo giorno, il
 * prezzo che arriva dal server a ogni cambio (anche dell'indirizzo) e i termini della fioreria.
 * Le fasce dicono solo «Disponible» o «Sin lugar», mai i posti. Con «Fechas que tú eliges» (M6-2b)
 * chi compra sceglie le date una per una al posto di fasce e primo giorno, e vede il totale.
 */
export function CareBookingFields({ care, preview, fieldError }: CareBookingFieldsProps) {
  const t = useTranslations('serviceRequest.care');
  const tRoot = useTranslations('serviceRequest');
  const locale = useLocale();
  const format = useFormatter();
  const anchor = useRef<HTMLDivElement>(null);
  const [frequency, setFrequency] = useState<CareFrequency | ''>(care.frequencies[0] ?? '');
  const [result, setResult] = useState<CareBookingPreviewDto | null>(null);
  const [loading, setLoading] = useState(false);
  // M6-3: l'Asistente de plantas scelto (l'offerta può cambiare: conta quella dell'anteprima).
  const [assistant, setAssistant] = useState(false);
  const slots = result?.slots ?? care.slots;
  const weekly = frequency === 'WEEKLY';
  const custom = frequency === 'CUSTOM';
  const money = (minor: number) => formatMoney(minor, care.currency as CurrencyCode, locale);
  // Le fasce di un giorno del calendario delle date: la stessa anteprima, con quel giorno.
  const lookupDay = useCallback(
    async (date: string) => {
      const form = anchor.current?.closest('form');
      if (!form) return null;
      const data = new FormData(form);
      data.delete('photos');
      data.set('pickDate', date);
      const next = await preview(data);
      return next ? { slots: next.daySlots, closed: false, used: false } : null;
    },
    [preview],
  );
  // L'elenco delle date cambia senza un evento del modulo: si chiede di nuovo il prezzo.
  const datesChanged = useCallback(() => {
    anchor.current?.closest('form')?.dispatchEvent(new Event('change', { bubbles: true }));
  }, []);

  // Ogni cambio del modulo (indirizzo compreso) chiede di nuovo il prezzo, con una piccola pausa.
  useEffect(() => {
    const form = anchor.current?.closest('form');
    if (!form) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;
    const load = async () => {
      const call = ++latest;
      setLoading(true);
      try {
        const data = new FormData(form);
        data.delete('photos');
        const next = await preview(data);
        if (call === latest) setResult(next);
      } catch {
        // Senza anteprima il modulo resta usabile: il server ricontrolla tutto all'invio.
      } finally {
        if (call === latest) setLoading(false);
      }
    };
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 400);
    };
    form.addEventListener('change', refresh);
    form.addEventListener('input', refresh);
    refresh();
    return () => {
      clearTimeout(timer);
      form.removeEventListener('change', refresh);
      form.removeEventListener('input', refresh);
    };
  }, [preview]);

  const quote = result?.quote ?? null;
  const problem = result?.problem ?? null;

  return (
    <div ref={anchor} className="grid gap-5" data-testid="care-booking-fields">
      <p className="text-sm font-medium" data-testid="care-booking-from">
        {t('priceFrom', { amount: money(care.priceFromMinor) })}
      </p>
      <fieldset className="grid gap-3">
        <legend className="text-sm font-medium">{t('plantsTitle')}</legend>
        <p className="text-sm text-muted-foreground">{t('plantsHint')}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {CARE_BOOKING_SIZES.map((size) => {
            const name = SIZE_FIELD[size];
            return (
              <Field
                key={size}
                id={`care-${name}`}
                label={t(`sizes.${size}`)}
                hint={t(`sizeHints.${size}`)}
                error={fieldError(name)}
              >
                <Input
                  {...controlProps(`care-${name}`, fieldError(name), false)}
                  name={name}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={CARE_BOOKING_LIMITS.plantsPerSize}
                  defaultValue=""
                  placeholder="0"
                />
              </Field>
            );
          })}
        </div>
      </fieldset>

      <Field
        id="care-frequency"
        label={tRoot('frequency')}
        error={fieldError('frequency')}
        required
      >
        <NativeSelect
          {...controlProps('care-frequency', fieldError('frequency'), true)}
          name="frequency"
          value={frequency}
          onChange={(event) => setFrequency(event.target.value as CareFrequency)}
          required
        >
          {care.frequencies.map((option) => (
            <option key={option} value={option}>
              {tRoot(`frequencies.${option}`)}
            </option>
          ))}
        </NativeSelect>
      </Field>

      {custom ? (
        <fieldset className="grid gap-2" data-testid="care-booking-dates-section">
          <legend className="text-sm font-medium">{t('datesTitle')}</legend>
          <p className="text-sm text-muted-foreground">
            {t('datesHint', { count: care.datesLimit })}
          </p>
          <CareDatesField
            idPrefix="care-booking"
            namespace="serviceRequest.care.dates"
            initial={[]}
            min={care.earliestDate}
            max={care.datesMaxDate}
            limit={care.datesLimit}
            lookup={lookupDay}
            onChange={datesChanged}
            error={fieldError('customDates')}
          />
        </fieldset>
      ) : (
        <fieldset className="grid gap-2" data-testid="care-booking-slots">
          <legend className="text-sm font-medium">{t('slotsTitle')}</legend>
          <p className="text-sm text-muted-foreground">
            {weekly ? t('slotsHintWeekly') : t('slotsHintMonthly')}
          </p>
          {slots.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noSlots')}</p>
          ) : (
            <div className="grid gap-2">
              {slots.map((slot) => (
                <label
                  key={slot.id}
                  className="flex min-h-11 items-center gap-3 rounded-md border px-3 py-2 text-sm has-[:disabled]:opacity-60"
                >
                  <input
                    type={weekly ? 'checkbox' : 'radio'}
                    name="slotIds"
                    value={slot.id}
                    disabled={!slot.available}
                    className="size-4 accent-primary"
                  />
                  <span className="flex-1">
                    {tRoot(`weekdays.${slot.weekday}`)} · {slot.start}–{slot.end}
                  </span>
                  <span
                    className={slot.available ? 'text-primary' : 'text-muted-foreground'}
                    data-testid="care-slot-availability"
                  >
                    {slot.available ? t('available') : t('full')}
                  </span>
                </label>
              ))}
            </div>
          )}
          {fieldError('slotIds') ? (
            <p className="text-sm text-destructive" role="alert">
              {fieldError('slotIds')}
            </p>
          ) : null}
        </fieldset>
      )}

      {custom ? null : (
        <Field
          id="care-start"
          label={t('startDate')}
          hint={t('startHint')}
          error={fieldError('startDate')}
          required
        >
          <Input
            {...controlProps('care-start', fieldError('startDate'), true)}
            name="startDate"
            type="date"
            min={care.earliestDate}
            max={care.maxDate}
            defaultValue={care.earliestDate}
            required
          />
        </Field>
      )}

      {(result?.assistantOffer ?? care.assistantOffer) ? (
        <label
          className="flex min-h-11 items-start gap-3 rounded-md border px-3 py-2 text-sm"
          data-testid="care-booking-assistant"
        >
          <input
            type="checkbox"
            name="assistant"
            checked={assistant}
            onChange={(event) => setAssistant(event.target.checked)}
            className="mt-0.5 size-4 accent-primary"
          />
          <span>
            <span className="block font-medium">{t('assistant')}</span>
            <span className="block text-muted-foreground">
              {t('assistantHint', {
                count: (result?.assistantOffer ?? care.assistantOffer)!.monthlyCredits,
                amount: money((result?.assistantOffer ?? care.assistantOffer)!.monthlyFeeMinor),
              })}
            </span>
          </span>
        </label>
      ) : null}
      {fieldError('assistant') ? (
        <p className="text-sm text-destructive" role="alert">
          {fieldError('assistant')}
        </p>
      ) : null}

      <section
        className="grid gap-1 rounded-lg border bg-muted/40 p-4 text-sm"
        aria-live="polite"
        data-testid="care-booking-price"
      >
        <p className="flex items-center gap-2 font-medium">
          {t('priceTitle')}
          {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : null}
        </p>
        {quote ? (
          <>
            <p className="text-lg font-semibold tabular-nums" data-testid="care-booking-per-visit">
              {t('perVisit', { amount: money(quote.perVisitMinor) })}
            </p>
            <p className="text-muted-foreground tabular-nums">
              {quote.monthMinMinor === null || quote.monthMaxMinor === null
                ? // M6-2b: con le date scelte a mano, il totale delle date.
                  t('datesTotal', {
                    count: quote.dates?.count ?? 0,
                    amount: money(quote.dates?.totalMinor ?? 0),
                  })
                : quote.monthMinMinor === quote.monthMaxMinor
                  ? t('perMonth', { amount: money(quote.monthMinMinor) })
                  : t('perMonthRange', {
                      min: money(quote.monthMinMinor),
                      max: money(quote.monthMaxMinor),
                    })}
            </p>
            <p className="text-muted-foreground">
              {t('breakdown', {
                visit: money(quote.visitFeeMinor),
                care: money(quote.careMinor),
                plants: quote.plantCount,
              })}
            </p>
            <p className="text-muted-foreground">
              {quote.distanceKm === null
                ? t('travelUnknown')
                : t('travel', {
                    amount: money(quote.travelSurchargeMinor),
                    km: quote.distanceKm,
                  })}
            </p>
            {result?.firstVisit ? (
              <p data-testid="care-booking-first-visit">
                {t('firstVisit', {
                  date: format.dateTime(new Date(`${result.firstVisit}T12:00:00Z`), {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    timeZone: 'UTC',
                  }),
                })}
              </p>
            ) : null}
            {assistant && result?.assistantOffer ? (
              <p data-testid="care-booking-assistant-price">
                {t('assistantPrice', {
                  count: result.assistantOffer.monthlyCredits,
                  amount: money(result.assistantOffer.monthlyFeeMinor),
                })}
              </p>
            ) : null}
            <p className="text-muted-foreground">{t('checkAtFirstVisit')}</p>
          </>
        ) : (
          <p className="text-muted-foreground">
            {problem === 'care_out_of_range' ? t('outOfRange') : t('priceHint')}
          </p>
        )}
        {problem === 'care_booking_assistant_unavailable' ? (
          <p className="text-destructive">{t('assistantUnavailable')}</p>
        ) : null}
        {problem === 'care_booking_slot_unavailable' ? (
          <p className="text-destructive">{t('slotUnavailable')}</p>
        ) : null}
        {problem === 'care_booking_date_unavailable' ? (
          <p className="text-destructive">{t('dateUnavailable')}</p>
        ) : null}
        <p className="text-muted-foreground">{t('payShop')}</p>
      </section>

      {care.includedServices.length > 0 ? (
        <div className="grid gap-1 text-sm">
          <p className="font-medium">{t('includedTitle')}</p>
          <ul className="list-inside list-disc text-muted-foreground">
            {care.includedServices.map((service) => (
              <li key={service}>{service}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {care.termsText ? (
        <div className="grid gap-2">
          <p className="text-sm font-medium">{t('termsTitle')}</p>
          <div className="max-h-40 overflow-y-auto rounded-md border p-3 text-sm whitespace-pre-line text-muted-foreground">
            {care.termsText}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="termsAccepted"
              className="mt-0.5 size-4 accent-primary"
              aria-invalid={fieldError('termsAccepted') ? true : undefined}
            />
            {t('termsAccept')}
          </label>
          {fieldError('termsAccepted') ? (
            <p className="text-sm text-destructive" role="alert">
              {fieldError('termsAccepted')}
            </p>
          ) : null}
        </div>
      ) : null}
      <p className="text-sm text-muted-foreground">{t('notHeld')}</p>
    </div>
  );
}
