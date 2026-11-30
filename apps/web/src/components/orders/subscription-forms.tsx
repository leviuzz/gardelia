'use client';

import { CalendarX2, CirclePause, CirclePlay, CircleStop, Repeat } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { DELIVERY_SUBSCRIPTION_LIMITS } from '@floral/domain';
import { CustomerNoticeCheckbox } from '@/components/care/customer-notice';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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
import { NativeSelect, Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const choice =
  'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5';

/**
 * «Salta questa consegna» (M7-1): una nota per la fioreria (chi compra non la legge) e, per un
 * cliente del banco, «Sì, ho avvisato il cliente». Chi ha il conto riceve l'email «Sin entrega».
 */
export function SkipDeliveryDialog({
  action,
  date,
  dateLabel,
  online,
}: {
  readonly action: Action;
  /** "AAAA-MM-GG". */
  readonly date: string;
  /** «giovedì 7 gennaio», già scritto. */
  readonly dateLabel: string;
  readonly online: boolean;
}) {
  const t = useTranslations('orders.subscriptions.skipDialog');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = (field: string) => fieldError(state, field);
  const id = `skip-${date}`;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid={`subscription-skip-${date}`}>
          <CalendarX2 />
          {t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('title', { date: dateLabel })}</DialogTitle>
          <DialogDescription>{online ? t('bodyOnline') : t('bodyCounter')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <input type="hidden" name="date" value={date} />
          <Field
            id={`${id}-note`}
            label={t('note')}
            hint={t('noteHint', { max: DELIVERY_SUBSCRIPTION_LIMITS.skipNote })}
            error={err('note')}
          >
            <Textarea
              {...controlProps(`${id}-note`, err('note'))}
              name="note"
              rows={2}
              maxLength={DELIVERY_SUBSCRIPTION_LIMITS.skipNote}
            />
          </Field>
          {online ? null : (
            <CustomerNoticeCheckbox id={`${id}-notice`} error={err('customerNotified')} />
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('submit')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Termina l'abbonamento»: non nascono più ordini, quelli già nati restano. Chi ha il conto legge
 * il messaggio facoltativo nell'email; per un cliente del banco serve «Sì, ho avvisato il cliente».
 */
export function EndSubscriptionDialog({
  action,
  online,
}: {
  readonly action: Action;
  readonly online: boolean;
}) {
  const t = useTranslations('orders.subscriptions.endDialog');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = (field: string) => fieldError(state, field);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          className="w-full text-muted-foreground sm:w-auto"
          data-testid="subscription-end"
        >
          <CircleStop />
          {t('open')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          {online ? (
            <Field
              id="end-message"
              label={t('message')}
              hint={t('messageHint', { max: DELIVERY_SUBSCRIPTION_LIMITS.endMessage })}
              error={err('message')}
            >
              <Textarea
                {...controlProps('end-message', err('message'))}
                name="message"
                rows={3}
                maxLength={DELIVERY_SUBSCRIPTION_LIMITS.endMessage}
              />
            </Field>
          ) : (
            <CustomerNoticeCheckbox id="end-notice" error={err('customerNotified')} />
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" className="w-full sm:w-auto">
              {t('submit')}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export interface SubscriptionAddressOption {
  readonly id: string;
  /** «Casa · Av. Universidad 100 · Centro», già scritto. */
  readonly label: string;
  readonly recipient: string | null;
}

/**
 * «Conferma l'abbonamento»: per la consegna l'indirizzo della rubrica (quello della richiesta entra
 * nella rubrica se manca), e per un cliente del banco «Sì, ho avvisato il cliente».
 */
export function CreateSubscriptionForm({
  action,
  delivery,
  addresses,
  defaultAddressId,
  requestAddressLabel,
  online,
}: {
  readonly action: Action;
  /** A domicilio: serve un indirizzo; al ritiro no. */
  readonly delivery: boolean;
  readonly addresses: readonly SubscriptionAddressOption[];
  readonly defaultAddressId: string | null;
  /** L'indirizzo della richiesta, che entra nella rubrica (la prima scelta), o null. */
  readonly requestAddressLabel: string | null;
  readonly online: boolean;
}) {
  const t = useTranslations('orders.subscriptions.create');
  const [state, formAction] = useToastActionState(action);
  const err = (field: string) => fieldError(state, field);
  const noAddress = delivery && addresses.length === 0 && !requestAddressLabel;
  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-5">
      {delivery ? (
        <fieldset
          className="grid gap-2"
          aria-describedby={err('customerAddressId') ? 'address-error' : undefined}
        >
          <legend className="mb-1 text-sm font-medium">{t('address')}</legend>
          {requestAddressLabel ? (
            <label className={choice}>
              <input
                type="radio"
                name="customerAddressId"
                value=""
                defaultChecked={!defaultAddressId}
                className="mt-1"
              />
              <span className="min-w-0">
                <span className="block font-medium break-words">{requestAddressLabel}</span>
                <span className="block text-xs text-muted-foreground">
                  {t('requestAddressHint')}
                </span>
              </span>
            </label>
          ) : null}
          {addresses.map((address) => (
            <label key={address.id} className={choice}>
              <input
                type="radio"
                name="customerAddressId"
                value={address.id}
                defaultChecked={address.id === defaultAddressId}
                className="mt-1"
              />
              <span className="min-w-0">
                <span className="block font-medium break-words">{address.label}</span>
                {address.recipient ? (
                  <span className="block text-xs text-muted-foreground">
                    {t('recipient', { name: address.recipient })}
                  </span>
                ) : null}
              </span>
            </label>
          ))}
          {noAddress ? (
            <Alert variant="warning">
              <AlertDescription>{t('noAddress')}</AlertDescription>
            </Alert>
          ) : (
            <p className="text-xs text-muted-foreground">{t('addressHint')}</p>
          )}
          {err('customerAddressId') ? (
            <p id="address-error" className="text-sm text-destructive">
              {err('customerAddressId')}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      {online ? (
        <p className="text-sm text-muted-foreground">{t('onlineHint')}</p>
      ) : (
        <CustomerNoticeCheckbox
          id="create-notice"
          error={err('customerNotified')}
          hint={t('counterHint')}
        />
      )}
      <SubmitButton
        className="w-full sm:w-fit"
        disabled={noAddress}
        data-testid="subscription-confirm"
      >
        <Repeat />
        {t('submit')}
      </SubmitButton>
    </form>
  );
}

/** Un giorno di consegna fra le scelte della pausa ("AAAA-MM-GG" e la data già scritta). */
export interface PauseDateOption {
  readonly value: string;
  readonly label: string;
}

/**
 * «Metti in pausa» della fioreria e «Pausar mis entregas» di chi compra (M7-2): dalla consegna
 * del… (solo quelle che il servizio permette: `canPauseFrom`) e il ritorno, una consegna dopo o
 * finché non la si riprende; per un cliente del banco «Sì, ho avvisato il cliente». I testi li dà
 * la pagina (lingua di chi guarda); il servizio ricontrolla tutto.
 */
export function PauseSubscriptionDialog({
  action,
  starts,
  dates,
  notice,
  labels,
  testId,
}: {
  readonly action: Action;
  /** Le consegne da cui può partire la pausa. */
  readonly starts: readonly PauseDateOption[];
  /** Tutte le prossime consegne (per il ritorno: quelle dopo l'inizio scelto). */
  readonly dates: readonly PauseDateOption[];
  /** Cliente del banco: «Sì, ho avvisato il cliente». */
  readonly notice: boolean;
  readonly labels: {
    readonly open: string;
    readonly title: string;
    readonly body: string;
    readonly from: string;
    readonly back: string;
    readonly backOpen: string;
    readonly submit: string;
  };
  readonly testId: string;
}) {
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(starts[0]?.value ?? '');
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = (field: string) => fieldError(state, field);
  const backOptions = dates.filter((date) => date.value > start);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid={testId}>
          <CirclePause />
          {labels.open}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <Field id={`${testId}-from`} label={labels.from} error={err('startDate')}>
            <NativeSelect
              {...controlProps(`${testId}-from`, err('startDate'))}
              name="startDate"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            >
              {starts.map((date) => (
                <option key={date.value} value={date.value}>
                  {date.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field id={`${testId}-back`} label={labels.back} error={err('resumeDate')}>
            <NativeSelect
              {...controlProps(`${testId}-back`, err('resumeDate'))}
              name="resumeDate"
              defaultValue=""
              key={start}
            >
              <option value="">{labels.backOpen}</option>
              {backOptions.map((date) => (
                <option key={date.value} value={date.value}>
                  {date.label}
                </option>
              ))}
            </NativeSelect>
          </Field>
          {notice ? (
            <CustomerNoticeCheckbox id={`${testId}-notice`} error={err('customerNotified')} />
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto" data-testid={`${testId}-submit`}>
              {labels.submit}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Riprendi» (o «Annulla la pausa» in programma) della fioreria e «Reanudar» di chi compra
 * (M7-2); per un cliente del banco «Sì, ho avvisato il cliente».
 */
export function ResumeSubscriptionDialog({
  action,
  notice,
  labels,
  testId,
}: {
  readonly action: Action;
  readonly notice: boolean;
  readonly labels: {
    readonly open: string;
    readonly title: string;
    readonly body: string;
    readonly submit: string;
  };
  readonly testId: string;
}) {
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid={testId}>
          <CirclePlay />
          {labels.open}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.body}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          {notice ? (
            <CustomerNoticeCheckbox
              id={`${testId}-notice`}
              error={fieldError(state, 'customerNotified')}
            />
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto" data-testid={`${testId}-submit`}>
              {labels.submit}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
