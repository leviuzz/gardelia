'use client';

import { CalendarClock, CalendarHeart, CircleCheck, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { ShopCareBookingDto } from '@floral/core';
import { CARE_BOOKING_LIMITS, formatMoney, type CurrencyCode } from '@floral/domain';
import { CareDatesField, fetchCareDay } from '@/components/care/care-dates-field';
import { ActionButton } from '@/components/form/action-button';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Input, Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * La scheda «Prenotazione» di una richiesta di Floral Care (M6-1, ADR-090): quello che ha scelto
 * chi compra e il prezzo che ha visto, con i posti e il prezzo di adesso; «Accetta la
 * prenotazione» (il contratto parte da solo) o «Proponi un'altra fascia». Con le date scelte a mano
 * (M6-2b) le date e «Proponi altre date».
 */
export function CareBookingCard({
  booking,
  accept,
  propose,
  contractHref,
  datesLookupPath,
}: {
  readonly booking: ShopCareBookingDto;
  readonly accept: Action;
  readonly propose: Action;
  readonly contractHref: string | null;
  /** Il percorso JSON delle fasce di un giorno (`subscriptions.dateSlots`). */
  readonly datesLookupPath: string;
}) {
  const t = useTranslations('requests.booking');
  const tWeek = useTranslations('serviceRequest.weekdays');
  const tFreq = useTranslations('care.offer.frequencyNames');
  const tc = useTranslations('common');
  const format = useFormatter();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [proposeState, proposeAction] = useToastActionState(propose, () => setOpen(false));
  const money = (minor: number) =>
    formatMoney(minor, booking.price.currency as CurrencyCode, locale);
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T12:00:00Z`), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const weekly = booking.frequency === 'WEEKLY';
  const custom = booking.frequency === 'CUSTOM';
  const chosen = new Set(booking.slots.map((slot) => slot.id));
  const slotsErr = fieldError(proposeState, 'slotIds');
  const datesErr = fieldError(proposeState, 'customDates');
  // Una visita prende un posto: le fasce del giorno con un posto libero.
  const lookupDay = (date: string) =>
    fetchCareDay(`${datesLookupPath}?${new URLSearchParams({ date, seats: '1' }).toString()}`);
  const startErr = fieldError(proposeState, 'startDate');
  const messageErr = fieldError(proposeState, 'message');
  const { proposal } = booking;

  return (
    <Card data-testid="request-care-booking">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarHeart className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('subtitle')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {proposal && proposal.answer === null ? (
          <Alert variant="info" data-testid="request-care-waiting">
            <CalendarClock aria-hidden="true" />
            <AlertDescription>{t('waitingBuyer', { round: proposal.round })}</AlertDescription>
          </Alert>
        ) : null}
        {proposal?.answer === 'ACCEPTED' && !booking.subscription ? (
          <Alert variant="success" data-testid="request-care-proposal-accepted">
            <CircleCheck aria-hidden="true" />
            <AlertDescription>{t('proposalAccepted')}</AlertDescription>
          </Alert>
        ) : null}
        {proposal?.answer === 'DECLINED' ? (
          <Alert variant="warning" data-testid="request-care-proposal-declined">
            <AlertDescription className="space-y-1">
              <p className="font-medium">{t('proposalDeclined')}</p>
              <p className="whitespace-pre-line">
                {proposal.declineReason ?? t('proposalDeclinedNoReason')}
              </p>
              {!booking.subscription ? <p>{t('proposalDeclinedNext')}</p> : null}
            </AlertDescription>
          </Alert>
        ) : null}

        <dl className="grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">{t('plants')}</dt>
            <dd>
              {t('plantsValue', {
                small: booking.plantsSmall,
                medium: booking.plantsMedium,
                large: booking.plantsLarge,
              })}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('frequency')}</dt>
            <dd>{tFreq(booking.frequency)}</dd>
          </div>
          {custom ? (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">{t('dates')}</dt>
              <dd data-testid="request-care-dates">
                <ul className="grid gap-0.5">
                  {booking.dates.map((item) => (
                    <li key={item.date}>
                      <span className="first-letter:uppercase">{day(item.date)}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {' · '}
                        {item.start}–{item.end}
                      </span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          ) : (
            <div>
              <dt className="text-muted-foreground">{t('slots')}</dt>
              <dd data-testid="request-care-slots">
                {booking.slots
                  .map((slot) => `${tWeek(String(slot.weekday))} ${slot.start}–${slot.end}`)
                  .join(' · ')}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-muted-foreground">{t('firstVisit')}</dt>
            <dd>{day(booking.firstVisit ?? booking.startDate)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('distance')}</dt>
            <dd>
              {booking.distanceKm === null
                ? t('distanceUnknown')
                : t('distanceValue', {
                    km: booking.distanceKm,
                    amount: money(booking.price.travelSurchargeMinor),
                  })}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('seenPrice')}</dt>
            <dd className="tabular-nums" data-testid="request-care-price">
              {t('perVisit', { amount: money(booking.price.perVisitMinor) })}
              {booking.price.datesTotalMinor !== null ? (
                <span className="block text-muted-foreground">
                  {t('datesTotal', {
                    count: booking.dates.length,
                    amount: money(booking.price.datesTotalMinor),
                  })}
                </span>
              ) : null}
            </dd>
          </div>
          {booking.assistant ? (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">{t('assistant')}</dt>
              <dd data-testid="request-care-assistant">
                {t('assistantSeen', {
                  count: booking.assistant.monthlyCredits,
                  amount: money(booking.assistant.monthlyFeeMinor),
                })}
              </dd>
            </div>
          ) : null}
        </dl>
        {booking.termsAcceptedAt ? (
          <p className="text-muted-foreground">
            {t('termsAccepted', {
              date: format.dateTime(booking.termsAcceptedAt, { day: 'numeric', month: 'long' }),
            })}
          </p>
        ) : null}

        {!booking.subscription && booking.now.problem === 'care_booking_slot_unavailable' ? (
          <Alert variant="warning" data-testid="request-care-full">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{t('slotFullNow')}</AlertDescription>
          </Alert>
        ) : null}
        {!booking.subscription && booking.now.problem === 'care_booking_date_unavailable' ? (
          <Alert variant="warning" data-testid="request-care-date-full">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{t('dateFullNow')}</AlertDescription>
          </Alert>
        ) : null}
        {!booking.subscription && booking.now.problem === 'care_booking_assistant_unavailable' ? (
          <Alert variant="warning" data-testid="request-care-assistant-gone">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{t('assistantGone')}</AlertDescription>
          </Alert>
        ) : null}
        {!booking.subscription &&
        booking.now.priceChanged &&
        booking.now.quote &&
        booking.now.problem !== 'care_booking_assistant_unavailable' ? (
          <Alert variant="warning" data-testid="request-care-price-changed">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              {t('priceChanged', { amount: money(booking.now.quote.perVisitMinor) })}
            </AlertDescription>
          </Alert>
        ) : null}

        {booking.subscription && contractHref ? (
          <Alert variant="success" data-testid="request-care-contract">
            <CircleCheck aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center gap-2">
              {t('contractStarted', { number: booking.subscription.numberLabel })}
              <Link href={contractHref} className="font-medium underline-offset-4 hover:underline">
                {t('openContract')}
              </Link>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row">
          {booking.canAccept ? (
            <ActionButton action={accept} icon={<CircleCheck />} data-testid="request-care-accept">
              {t('accept')}
            </ActionButton>
          ) : null}
          {booking.canPropose ? (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" data-testid="request-care-propose">
                  <CalendarClock />
                  {custom ? t('proposeDates') : t('propose')}
                </Button>
              </DialogTrigger>
              <DialogContent closeLabel={tc('close')}>
                <DialogHeader>
                  <DialogTitle>{custom ? t('proposeDatesTitle') : t('proposeTitle')}</DialogTitle>
                  <DialogDescription>
                    {custom ? t('proposeDatesBody') : t('proposeBody')}
                  </DialogDescription>
                </DialogHeader>
                <form
                  action={proposeAction}
                  onSubmit={preserveOnSubmit(proposeAction)}
                  className="grid gap-4"
                >
                  {custom ? (
                    open ? (
                      <CareDatesField
                        idPrefix="propose-dates"
                        namespace="care.dates"
                        // Si propongono di nuovo solo le date ancora possibili, nelle fasce attive.
                        initial={booking.dates.filter(
                          (item) => item.date >= booking.earliestDate && item.start !== '',
                        )}
                        min={booking.earliestDate}
                        max={booking.datesMaxDate}
                        limit={CARE_BOOKING_LIMITS.datesMax}
                        lookup={lookupDay}
                        error={datesErr}
                      />
                    ) : null
                  ) : (
                    <>
                      <fieldset className="grid gap-2">
                        <legend className="text-sm font-medium">{t('slots')}</legend>
                        {booking.options.map((slot) => (
                          <label
                            key={slot.id}
                            className="flex min-h-11 items-center gap-3 rounded-md border px-3 py-2"
                          >
                            <input
                              type={weekly ? 'checkbox' : 'radio'}
                              name="slotIds"
                              value={slot.id}
                              defaultChecked={chosen.has(slot.id)}
                              className="size-4 accent-primary"
                            />
                            <span className="flex-1">
                              {tWeek(String(slot.weekday))} · {slot.start}–{slot.end}
                            </span>
                            <span
                              className={slot.available ? 'text-primary' : 'text-muted-foreground'}
                            >
                              {slot.available ? t('available') : t('full')}
                            </span>
                          </label>
                        ))}
                        {slotsErr ? (
                          <p className="text-sm text-destructive" role="alert">
                            {slotsErr}
                          </p>
                        ) : null}
                      </fieldset>
                      <Field id="propose-start" label={t('startDate')} error={startErr} required>
                        <Input
                          {...controlProps('propose-start', startErr, true)}
                          name="startDate"
                          type="date"
                          min={booking.earliestDate}
                          max={booking.maxDate}
                          defaultValue={
                            booking.startDate < booking.earliestDate
                              ? booking.earliestDate
                              : booking.startDate
                          }
                          required
                        />
                      </Field>
                    </>
                  )}
                  <Field
                    id="propose-message"
                    label={t('message')}
                    hint={t('messageHint')}
                    error={messageErr}
                  >
                    <Textarea
                      {...controlProps('propose-message', messageErr, true)}
                      name="message"
                      maxLength={CARE_BOOKING_LIMITS.proposalMessage}
                      rows={3}
                    />
                  </Field>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button type="button" variant="ghost">
                        {tc('cancel')}
                      </Button>
                    </DialogClose>
                    <SubmitButton className="w-full sm:w-auto">{t('proposeConfirm')}</SubmitButton>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
