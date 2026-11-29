'use client';

import { CalendarHeart, Check, X } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { BuyerCareBookingDto } from '@floral/core';
import { CARE_BOOKING_LIMITS, formatMoney, type CurrencyCode } from '@floral/domain';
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
import { Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * La prenotazione di Floral Care nel conto di chi l'ha fatta (M6-1, ADR-090): piante, fasce, primo
 * giorno, il prezzo visto; la proposta della fioreria con «Aceptar» e «No, gracias» (sul giro
 * visto); «Ver mi Floral Care» quando il contratto è partito.
 */
export function BuyerCareBookingCard({
  booking,
  shop,
  accept,
  decline,
  contractHref,
}: {
  readonly booking: BuyerCareBookingDto;
  readonly shop: string;
  readonly accept: Action;
  readonly decline: Action;
  readonly contractHref: string | null;
}) {
  const t = useTranslations('account.requests.booking');
  const tWeek = useTranslations('serviceRequest.weekdays');
  const tFreq = useTranslations('serviceRequest.frequencies');
  const tc = useTranslations('common');
  const format = useFormatter();
  const locale = useLocale();
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [, acceptAction] = useToastActionState(accept, () => setAcceptOpen(false));
  const [declineState, declineAction] = useToastActionState(decline, () => setDeclineOpen(false));
  const reasonErr = fieldError(declineState, 'reason');
  const money = (minor: number) =>
    formatMoney(minor, booking.price.currency as CurrencyCode, locale);
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T12:00:00Z`), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  const plants = [
    booking.plantsSmall > 0 ? t('plantsSmall', { count: booking.plantsSmall }) : null,
    booking.plantsMedium > 0 ? t('plantsMedium', { count: booking.plantsMedium }) : null,
    booking.plantsLarge > 0 ? t('plantsLarge', { count: booking.plantsLarge }) : null,
  ].filter(Boolean);
  const { proposal } = booking;

  return (
    <Card data-testid="buyer-care-booking">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarHeart className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('subtitle', { shop })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {booking.canAnswerProposal && proposal ? (
          <Alert variant="warning" data-testid="buyer-care-proposal">
            <AlertDescription className="space-y-2">
              <p className="font-medium">{t('proposalTitle', { shop })}</p>
              {proposal.message ? <p className="whitespace-pre-line">{proposal.message}</p> : null}
              <p>{t('proposalHint')}</p>
            </AlertDescription>
          </Alert>
        ) : null}
        {proposal?.answer === 'DECLINED' ? (
          <p className="text-muted-foreground">{t('youDeclined')}</p>
        ) : null}
        {proposal?.answer === 'ACCEPTED' && !booking.subscriptionId ? (
          <p className="text-muted-foreground">{t('youAccepted', { shop })}</p>
        ) : null}

        <dl className="grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">{t('plants')}</dt>
            <dd>{plants.join(' · ')}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t('frequency')}</dt>
            <dd>{tFreq(booking.frequency)}</dd>
          </div>
          {booking.frequency === 'CUSTOM' ? (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">{t('dates')}</dt>
              <dd data-testid="buyer-care-dates">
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
              <dd data-testid="buyer-care-slots">
                {booking.slots
                  .map((slot) => `${tWeek(String(slot.weekday))} ${slot.start}–${slot.end}`)
                  .join(' · ')}
              </dd>
            </div>
          )}
          {booking.assistant ? (
            <div className="sm:col-span-2">
              <dt className="text-muted-foreground">{t('assistant')}</dt>
              <dd data-testid="buyer-care-assistant">
                {t('assistantSeen', {
                  count: booking.assistant.monthlyCredits,
                  amount: money(booking.assistant.monthlyFeeMinor),
                })}
              </dd>
            </div>
          ) : null}
          <div>
            <dt className="text-muted-foreground">{t('firstVisit')}</dt>
            <dd>{booking.firstVisit ? day(booking.firstVisit) : day(booking.startDate)}</dd>
          </div>
        </dl>
        <div className="rounded-lg border bg-muted/40 p-3">
          <p className="text-base font-semibold tabular-nums" data-testid="buyer-care-price">
            {t('perVisit', { amount: money(booking.price.perVisitMinor) })}
          </p>
          <p className="text-muted-foreground tabular-nums">
            {booking.price.monthMinMinor === null || booking.price.monthMaxMinor === null
              ? // M6-2b: con le date scelte a mano, il totale delle date.
                t('datesTotal', {
                  count: booking.dates.length,
                  amount: money(booking.price.datesTotalMinor ?? 0),
                })
              : booking.price.monthMinMinor === booking.price.monthMaxMinor
                ? t('perMonth', { amount: money(booking.price.monthMinMinor) })
                : t('perMonthRange', {
                    min: money(booking.price.monthMinMinor),
                    max: money(booking.price.monthMaxMinor),
                  })}
          </p>
          <p className="text-muted-foreground">
            {booking.distanceKm === null
              ? t('travelUnknown')
              : t('travel', {
                  amount: money(booking.price.travelSurchargeMinor),
                  km: booking.distanceKm,
                })}
          </p>
        </div>

        {contractHref ? (
          <Button asChild>
            <Link href={contractHref} data-testid="buyer-care-contract">
              {t('openContract')}
            </Link>
          </Button>
        ) : null}

        {booking.canAnswerProposal && proposal ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Dialog open={acceptOpen} onOpenChange={setAcceptOpen}>
              <DialogTrigger asChild>
                <Button className="w-full sm:w-auto" data-testid="buyer-care-accept">
                  <Check />
                  {t('accept')}
                </Button>
              </DialogTrigger>
              <DialogContent closeLabel={tc('close')}>
                <DialogHeader>
                  <DialogTitle>{t('acceptTitle')}</DialogTitle>
                  <DialogDescription>{t('acceptBody', { shop })}</DialogDescription>
                </DialogHeader>
                <form action={acceptAction} className="grid gap-4">
                  <input type="hidden" name="round" value={proposal.round} />
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button type="button" variant="ghost">
                        {tc('cancel')}
                      </Button>
                    </DialogClose>
                    <SubmitButton className="w-full sm:w-auto">{t('acceptConfirm')}</SubmitButton>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
            <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
              <DialogTrigger asChild>
                <Button
                  variant="outline"
                  className="w-full sm:w-auto"
                  data-testid="buyer-care-decline"
                >
                  <X />
                  {t('decline')}
                </Button>
              </DialogTrigger>
              <DialogContent closeLabel={tc('close')}>
                <DialogHeader>
                  <DialogTitle>{t('declineTitle')}</DialogTitle>
                  <DialogDescription>{t('declineBody', { shop })}</DialogDescription>
                </DialogHeader>
                <form
                  action={declineAction}
                  onSubmit={preserveOnSubmit(declineAction)}
                  className="grid gap-4"
                >
                  <input type="hidden" name="round" value={proposal.round} />
                  <Field id="decline-booking-reason" label={t('declineReason')} error={reasonErr}>
                    <Textarea
                      {...controlProps('decline-booking-reason', reasonErr, false)}
                      name="reason"
                      maxLength={CARE_BOOKING_LIMITS.declineReason}
                      rows={3}
                    />
                  </Field>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button type="button" variant="ghost">
                        {tc('cancel')}
                      </Button>
                    </DialogClose>
                    <SubmitButton className="w-full sm:w-auto">{t('declineConfirm')}</SubmitButton>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
