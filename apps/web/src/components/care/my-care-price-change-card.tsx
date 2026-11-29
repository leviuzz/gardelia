'use client';

import { Check, Tag, X } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { MyCarePriceChangeDto, MyCarePriceViewDto } from '@floral/core';
import { CARE_PRICE_CHANGE_LIMITS, formatMoney, type CurrencyCode } from '@floral/domain';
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
 * M6-2a (ADR-090): il prezzo nuovo proposto dalla fioreria in Mi Floral Care, solo per chi vede i
 * soldi. Prima e dopo (a visita, al mese, le piante); «Aceptar precio nuevo» e «No, gracias» con un
 * motivo facoltativo finché aspetta; poi la risposta data e il mese da cui vale.
 */
export function MyCarePriceChangeCard({
  change,
  shop,
  accept,
  decline,
}: {
  readonly change: MyCarePriceChangeDto;
  readonly shop: string;
  /** Null se la persona non può rispondere (sola lettura o già risposto). */
  readonly accept: Action | null;
  readonly decline: Action | null;
}) {
  const t = useTranslations('account.care.priceChange');
  const tc = useTranslations('common');
  const format = useFormatter();
  const locale = useLocale();
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [, acceptAction] = useToastActionState(accept ?? (async (prev: ActionState) => prev), () =>
    setAcceptOpen(false),
  );
  const [declineState, declineAction] = useToastActionState(
    decline ?? (async (prev: ActionState) => prev),
    () => setDeclineOpen(false),
  );
  const reasonErr = fieldError(declineState, 'reason');
  const money = (minor: number) => formatMoney(minor, change.currency as CurrencyCode, locale);
  const month = change.effectiveMonth
    ? format.dateTime(new Date(`${change.effectiveMonth}-01T12:00:00Z`), {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : '';
  const plants = (view: MyCarePriceViewDto) =>
    view.plants
      ? [
          view.plants.SMALL > 0 ? t('plantsSmall', { count: view.plants.SMALL }) : null,
          view.plants.MEDIUM > 0 ? t('plantsMedium', { count: view.plants.MEDIUM }) : null,
          view.plants.LARGE > 0 ? t('plantsLarge', { count: view.plants.LARGE }) : null,
        ]
          .filter(Boolean)
          .join(', ')
      : null;
  const column = (label: string, view: MyCarePriceViewDto | null, counted: boolean) =>
    view ? (
      <div className="rounded-lg border bg-muted/40 p-3">
        <p className="text-muted-foreground">{label}</p>
        <p className="text-base font-semibold tabular-nums">
          {t('perVisit', { amount: money(view.perVisitMinor) })}
        </p>
        {view.monthMinMinor !== null && view.monthMaxMinor !== null ? (
          <p className="text-muted-foreground tabular-nums">
            {view.monthMinMinor === view.monthMaxMinor
              ? t('perMonth', { amount: money(view.monthMinMinor) })
              : t('perMonthRange', {
                  min: money(view.monthMinMinor),
                  max: money(view.monthMaxMinor),
                })}
          </p>
        ) : null}
        {plants(view) ? (
          <p className="mt-1">
            {counted
              ? t('counted', { plants: plants(view) ?? '' })
              : t('declared', { plants: plants(view) ?? '' })}
          </p>
        ) : null}
      </div>
    ) : null;
  const waiting = change.status === 'PENDING';

  return (
    <Card data-testid="my-care-price-change" data-status={change.status}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Tag className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('body', { shop })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {change.status === 'ACCEPTED' || change.status === 'APPLIED' ? (
          <Alert variant="success">
            <AlertDescription>{t('accepted', { month })}</AlertDescription>
          </Alert>
        ) : null}
        {change.status === 'DECLINED' ? (
          <Alert variant="info">
            <AlertDescription>{t('declined', { shop })}</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {column(t('before'), change.before, false)}
          {column(t('now'), change.after, true)}
        </div>
        {waiting && accept && decline && change.after ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Dialog open={acceptOpen} onOpenChange={setAcceptOpen}>
              <DialogTrigger asChild>
                <Button className="w-full sm:w-auto" data-testid="my-care-price-accept">
                  <Check />
                  {t('accept')}
                </Button>
              </DialogTrigger>
              <DialogContent closeLabel={tc('close')}>
                <DialogHeader>
                  <DialogTitle>{t('acceptTitle')}</DialogTitle>
                  <DialogDescription>
                    {t('acceptBody', { amount: money(change.after.perVisitMinor) })}
                  </DialogDescription>
                </DialogHeader>
                <form action={acceptAction} className="grid gap-4">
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
                  data-testid="my-care-price-decline"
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
                  <Field id="decline-price-reason" label={t('declineReason')} error={reasonErr}>
                    <Textarea
                      {...controlProps('decline-price-reason', reasonErr, false)}
                      name="reason"
                      maxLength={CARE_PRICE_CHANGE_LIMITS.declineReason}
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
