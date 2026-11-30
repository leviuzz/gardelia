'use client';

import {
  Ban,
  CalendarClock,
  LoaderCircle,
  Route,
  Send,
  Trash,
  TriangleExclamationPoint,
  Undo2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import {
  ONLINE_REJECT_REASONS,
  ONLINE_REJECT_REASON_TEXTS,
  ORDER_CHANGE_LIMITS,
  ORDER_LIMITS,
  ORDER_PAYMENT_INPUT_KINDS,
  PAYMENT_METHODS,
  capacityWarning,
  isClosedOn,
  isCurrencyCode,
  minorToDecimalString,
  quoteDeliveryFee,
  parseIsoDate,
  parseTimeInput,
  readCoordinates,
  weekdayOf,
  type CapacityState,
  type Coordinates,
  type DeliveryFeeTier,
  type FulfillmentMode,
  type OnlineRejectReason,
  type OrderStatus,
  type SaleUnit,
} from '@floral/domain';
import { ConfirmActionDialog } from '@/components/common/confirm-action-dialog';
import { RadioCard } from '@/components/form/radio-card';
import { AddressFields } from '@/components/form/address-fields';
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
import { Checkbox, Input, NativeSelect, Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { money } from '@/lib/format';
import { isBackStep } from '@/lib/order-ui';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

export interface SavedAddressOption {
  readonly id: string;
  /** Una riga: etichetta, via e colonia. */
  readonly label: string;
  /** Posizione ancora valida (Google Places), per il costo per distanza; o null. */
  readonly coordinates: Coordinates | null;
}

/** Fasce di distanza e posizione della tienda (ADR-069), per "Calcular por distancia". */
export interface DistancePricing {
  readonly origin: Coordinates;
  readonly tiers: readonly DeliveryFeeTier[];
  readonly defaultFeeMinor: number;
}

export interface FulfillmentDefaults {
  readonly fulfillmentMode: FulfillmentMode;
  readonly scheduledDate: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  /** Indirizzo scelto: ID della rubrica, 'new' per uno nuovo. */
  readonly addressChoice: string;
  readonly address: Partial<
    Record<
      | 'addressLine1'
      | 'addressLine2'
      | 'neighborhood'
      | 'postalCode'
      | 'city'
      | 'region'
      | 'placeId',
      string
    >
  >;
  readonly recipientName: string;
  readonly recipientPhone: string;
  readonly deliveryNotes: string;
  readonly cardMessage: string;
  readonly cardSignature: string;
  readonly cardAnonymous: boolean;
  readonly deliveryFee: string;
  readonly notes: string;
}

const NEW_ADDRESS = 'new';
const ALL_DAY = 'all';
const CUSTOM_WINDOW = 'custom';

/** Fascia della fioreria (ADR-055), "HH:MM". */
export interface WindowOption {
  readonly start: string;
  readonly end: string;
  /** Già formattata ("09:00 a 12:00"). */
  readonly label: string;
  /** M4-1: i giorni in cui la fioreria la offre (0 = domenica); al banco solo un avviso. */
  readonly weekdays: readonly number[];
}

/** Conferma per email al cliente, solo creando o confermando un ordine del banco (ADR-072). */
export interface CustomerNotice {
  /** Email della scheda del cliente, o null se non ce l'ha. */
  readonly email: string | null;
  /** Fioreria demo: ai clienti non si invia niente (ADR-016). */
  readonly demo: boolean;
}

/** Una chiusura per data della fioreria (M4-1), "AAAA-MM-GG" comprese. */
export interface ClosureOption {
  readonly startDate: string;
  readonly endDate: string;
}

function windowKey(window: { readonly start: string; readonly end: string }): string {
  return `${window.start}-${window.end}`;
}

/** Giorno e fascia di un ordine: "Cambia consegna e biglietto" e «Proponi un'altra data» (M3-2). */
function ScheduleFields({
  idPrefix,
  dateMin,
  defaults,
  windows,
  closedWeekdays,
  closures,
  load,
  error,
}: {
  readonly idPrefix: string;
  readonly dateMin: string;
  readonly defaults: {
    readonly scheduledDate: string;
    readonly windowStart: string;
    readonly windowEnd: string;
  };
  readonly windows: readonly WindowOption[];
  readonly closedWeekdays: readonly number[];
  readonly closures: readonly ClosureOption[];
  /** M4-2: limiti e conti degli ordini (senza l'ordine che si cambia), per l'avviso. */
  readonly load: CapacityState;
  readonly error: (field: string) => string | undefined;
}) {
  const t = useTranslations('orders');
  const [date, setDate] = useState(defaults.scheduledDate);
  const [windowChoice, setWindowChoice] = useState(() => {
    if (!defaults.windowStart && !defaults.windowEnd) return ALL_DAY;
    const saved = windows.find(
      (window) => window.start === defaults.windowStart && window.end === defaults.windowEnd,
    );
    return saved ? windowKey(saved) : CUSTOM_WINDOW;
  });
  const chosenWindow = windows.find((window) => windowKey(window) === windowChoice);
  const closedDay = isClosedOn(date, closedWeekdays);
  const weekday = weekdayOf(date);
  // M4-1: la fascia scelta quel giorno della settimana di solito non c'è (avviso, non blocco).
  const windowOffDay =
    chosenWindow !== undefined && weekday !== null && !chosenWindow.weekdays.includes(weekday);
  // M4-2: quel giorno (o quella fascia) ha già gli ordini al massimo: solo un avviso.
  const day = parseIsoDate(date);
  const windowMinutes = chosenWindow
    ? {
        startMinutes: parseTimeInput(chosenWindow.start),
        endMinutes: parseTimeInput(chosenWindow.end),
      }
    : null;
  const full = day
    ? capacityWarning(
        load,
        day,
        windowMinutes && windowMinutes.startMinutes !== null && windowMinutes.endMinutes !== null
          ? { startMinutes: windowMinutes.startMinutes, endMinutes: windowMinutes.endMinutes }
          : null,
      )
    : null;
  // M4-1: una chiusura per data (ferie, festivi) vale più del giorno della settimana.
  const closedDate =
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    closures.some((closure) => closure.startDate <= date && date <= closure.endDate);
  return (
    <div className="grid gap-4">
      <Field
        id={`${idPrefix}-date`}
        label={t('form.date')}
        error={error('scheduledDate')}
        required
        className="sm:max-w-56"
      >
        <Input
          {...controlProps(`${idPrefix}-date`, error('scheduledDate'))}
          name="scheduledDate"
          type="date"
          min={dateMin}
          defaultValue={defaults.scheduledDate}
          onChange={(event) => setDate(event.target.value)}
          required
        />
      </Field>
      {closedDate || closedDay ? (
        <Alert variant="warning" data-testid={`${idPrefix}-closed-warning`}>
          <TriangleExclamationPoint aria-hidden="true" />
          <AlertDescription>
            {closedDate ? t('form.closedDate') : t('form.closedDay')}
          </AlertDescription>
        </Alert>
      ) : null}

      {windows.length > 0 ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{t('form.window')}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              { key: ALL_DAY, label: t('allDay') },
              ...windows.map((window) => ({ key: windowKey(window), label: window.label })),
              { key: CUSTOM_WINDOW, label: t('form.customWindow') },
            ].map((option) => (
              <RadioCard
                key={option.key}
                name="windowChoice"
                value={option.key}
                checked={windowChoice === option.key}
                onChange={() => setWindowChoice(option.key)}
              >
                <span className="tabular-nums">{option.label}</span>
              </RadioCard>
            ))}
          </div>
          {windowChoice === CUSTOM_WINDOW ? null : (
            <>
              <input type="hidden" name="windowStart" value={chosenWindow?.start ?? ''} />
              <input type="hidden" name="windowEnd" value={chosenWindow?.end ?? ''} />
            </>
          )}
        </fieldset>
      ) : null}

      {full ? (
        <Alert variant="warning" data-testid={`${idPrefix}-capacity-warning`}>
          <TriangleExclamationPoint aria-hidden="true" />
          <AlertDescription>
            {full.kind === 'day'
              ? t('form.dayFull', { count: full.count, capacity: full.capacity })
              : t('form.windowFull', { count: full.count, capacity: full.capacity })}
          </AlertDescription>
        </Alert>
      ) : null}

      {windowOffDay ? (
        <Alert variant="warning" data-testid={`${idPrefix}-window-warning`}>
          <TriangleExclamationPoint aria-hidden="true" />
          <AlertDescription>{t('form.windowNotThatDay')}</AlertDescription>
        </Alert>
      ) : null}

      {windows.length === 0 || windowChoice === CUSTOM_WINDOW ? (
        // items-start: il suggerimento sotto "Desde" non deve spostare "Hasta".
        <div className="grid grid-cols-2 items-start gap-4 sm:max-w-md">
          <Field
            id={`${idPrefix}-window-start`}
            label={t('form.windowStart')}
            error={error('windowStart')}
            hint={windows.length === 0 ? t('form.windowHint') : undefined}
          >
            <Input
              {...controlProps(
                `${idPrefix}-window-start`,
                error('windowStart'),
                windows.length === 0,
              )}
              name="windowStart"
              type="time"
              step={900}
              defaultValue={defaults.windowStart}
            />
          </Field>
          <Field
            id={`${idPrefix}-window-end`}
            label={t('form.windowEnd')}
            error={error('windowEnd')}
          >
            <Input
              {...controlProps(`${idPrefix}-window-end`, error('windowEnd'))}
              name="windowEnd"
              type="time"
              step={900}
              defaultValue={defaults.windowEnd}
            />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Consegna, destinatario e tarjeta: stessi campi per "Convertir en pedido" e per la modifica.
 * L'indirizzo nuovo compare solo quando serve, così i suoi campi obbligatori non bloccano il form.
 */
export function FulfillmentForm({
  action,
  defaults,
  addresses,
  regions,
  currency,
  dateMin,
  submitLabel,
  formKey,
  windows,
  closedWeekdays,
  closures,
  load,
  distance = null,
  customerNotice = null,
  notifyBuyer = false,
}: {
  readonly action: Action;
  readonly defaults: FulfillmentDefaults;
  readonly addresses: readonly SavedAddressOption[];
  readonly regions: readonly { readonly code: string; readonly name: string }[];
  readonly currency: string;
  readonly dateMin: string;
  readonly submitLabel: string;
  /** Cambia quando il server modifica i valori salvati. */
  readonly formKey?: string;
  /** Fasce della fioreria: scelte rapide (resta "Otro horario"). Vuoto = solo Desde/Hasta. */
  readonly windows: readonly WindowOption[];
  /** Giorni di chiusura (0 = domenica): avviso, non blocco. */
  readonly closedWeekdays: readonly number[];
  /** Chiusure per data (M4-1): avviso, non blocco. */
  readonly closures: readonly ClosureOption[];
  /** Limiti e conti degli ordini (M4-2): avviso, non blocco. */
  readonly load: CapacityState;
  /** Con le fasce di distanza: pulsante che propone il costo (si può sempre cambiare). */
  readonly distance?: DistancePricing | null;
  /** Casella "Enviar la confirmación" (non nella modifica di un ordine già confermato). */
  readonly customerNotice?: CustomerNotice | null;
  /**
   * Ordine online accettato (M3): la casella «Avvisa il cliente per email», già spuntata; il
   * servizio manda «Tu pedido cambió» solo se cambia qualcosa che chi compra vede.
   */
  readonly notifyBuyer?: boolean;
}) {
  const t = useTranslations('orders');
  const [state, formAction] = useToastActionState(action);
  const feeRef = useRef<HTMLInputElement>(null);
  const [distanceNote, setDistanceNote] = useState<string | null>(null);
  const err = (field: string) => fieldError(state, field);
  const [mode, setMode] = useState<FulfillmentMode>(defaults.fulfillmentMode);
  const [addressChoice, setAddressChoice] = useState(
    addresses.length === 0 ? NEW_ADDRESS : defaults.addressChoice,
  );
  const [anonymous, setAnonymous] = useState(defaults.cardAnonymous);
  const newAddress = addressChoice === NEW_ADDRESS;

  return (
    <form
      key={formKey}
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-6"
    >
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">{t('form.mode')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(['DELIVERY', 'PICKUP'] as const).map((option) => (
            <RadioCard
              key={option}
              name="fulfillmentMode"
              value={option}
              checked={mode === option}
              onChange={() => setMode(option)}
            >
              {t(`modes.${option}`)}
            </RadioCard>
          ))}
        </div>
      </fieldset>

      <ScheduleFields
        idPrefix="order"
        dateMin={dateMin}
        defaults={defaults}
        windows={windows}
        closedWeekdays={closedWeekdays}
        closures={closures}
        load={load}
        error={err}
      />

      {mode === 'DELIVERY' ? (
        <div className="grid gap-4">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">{t('form.address')}</legend>
            {addresses.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('form.noAddresses')}</p>
            ) : (
              <div className="grid gap-2">
                {addresses.map((address) => (
                  <RadioCard
                    key={address.id}
                    name="addressChoice"
                    value={address.id}
                    checked={addressChoice === address.id}
                    onChange={() => setAddressChoice(address.id)}
                  >
                    {address.label}
                  </RadioCard>
                ))}
                <RadioCard
                  name="addressChoice"
                  value={NEW_ADDRESS}
                  checked={newAddress}
                  onChange={() => setAddressChoice(NEW_ADDRESS)}
                >
                  {t('form.newAddress')}
                </RadioCard>
              </div>
            )}
            {err('customerAddressId') ? (
              <p className="text-sm text-destructive">{err('customerAddressId')}</p>
            ) : null}
          </fieldset>
          <input type="hidden" name="customerAddressId" value={newAddress ? '' : addressChoice} />
          {newAddress ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <AddressFields
                regions={regions}
                defaults={defaults.address}
                error={err}
                layout="compact"
                idPrefix="order-"
              />
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id="order-recipient"
              label={t('form.recipientName')}
              error={err('recipientName')}
              hint={newAddress ? undefined : t('form.recipientHint')}
            >
              <Input
                {...controlProps('order-recipient', err('recipientName'), !newAddress)}
                name="recipientName"
                defaultValue={defaults.recipientName}
                maxLength={120}
              />
            </Field>
            <Field
              id="order-recipient-phone"
              label={t('form.recipientPhone')}
              error={err('recipientPhone')}
            >
              <Input
                {...controlProps('order-recipient-phone', err('recipientPhone'))}
                name="recipientPhone"
                type="tel"
                inputMode="tel"
                defaultValue={defaults.recipientPhone}
              />
            </Field>
          </div>
          <Field
            id="order-delivery-notes"
            label={t('form.deliveryNotes')}
            error={err('deliveryNotes')}
          >
            <Input
              {...controlProps('order-delivery-notes', err('deliveryNotes'))}
              name="deliveryNotes"
              defaultValue={defaults.deliveryNotes}
              placeholder={t('form.deliveryNotesPlaceholder')}
              maxLength={500}
            />
          </Field>
          <Field
            id="order-delivery-fee"
            label={t('form.deliveryFee', { currency })}
            error={err('deliveryFee')}
            className="max-w-56"
          >
            <Input
              {...controlProps('order-delivery-fee', err('deliveryFee'))}
              ref={feeRef}
              name="deliveryFee"
              inputMode="decimal"
              autoComplete="off"
              defaultValue={defaults.deliveryFee}
              placeholder="0"
            />
          </Field>
          {distance ? (
            <div className="-mt-2 grid gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit"
                onClick={(event) => {
                  const form = event.currentTarget.form;
                  const field = (name: string) =>
                    (form?.elements.namedItem(name) as HTMLInputElement | null)?.value;
                  const to = newAddress
                    ? readCoordinates(field('latitude'), field('longitude'))
                    : (addresses.find((address) => address.id === addressChoice)?.coordinates ??
                      null);
                  const quote = quoteDeliveryFee({
                    tiers: distance.tiers,
                    defaultFeeMinor: distance.defaultFeeMinor,
                    from: distance.origin,
                    to,
                  });
                  if (quote.kind === 'distance') {
                    if (feeRef.current && isCurrencyCode(currency)) {
                      feeRef.current.value = minorToDecimalString(quote.feeMinor, currency);
                    }
                    setDistanceNote(
                      t('form.distanceFee', {
                        km: quote.distanceKm,
                        fee: money(quote.feeMinor, currency),
                      }),
                    );
                  } else if (quote.kind === 'out_of_zone') {
                    setDistanceNote(
                      t('form.distanceOutOfZone', { km: quote.distanceKm, max: quote.maxKm }),
                    );
                  } else {
                    setDistanceNote(t('form.distanceUnknown'));
                  }
                }}
              >
                <Route />
                {t('form.distanceButton')}
              </Button>
              {distanceNote ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {distanceNote}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <fieldset className="grid gap-4">
        <legend className="mb-2 text-sm font-medium">{t('form.card')}</legend>
        <Field id="order-card-message" label={t('form.cardMessage')} error={err('cardMessage')}>
          <Textarea
            {...controlProps('order-card-message', err('cardMessage'))}
            name="cardMessage"
            defaultValue={defaults.cardMessage}
            placeholder={t('form.cardMessagePlaceholder')}
            maxLength={ORDER_LIMITS.cardMessage}
            rows={3}
          />
        </Field>
        <div className="grid items-end gap-4 sm:grid-cols-2">
          <Field
            id="order-card-signature"
            label={t('form.cardSignature')}
            error={err('cardSignature')}
          >
            <Input
              {...controlProps('order-card-signature', err('cardSignature'))}
              name="cardSignature"
              defaultValue={defaults.cardSignature}
              maxLength={ORDER_LIMITS.cardSignature}
              disabled={anonymous}
            />
          </Field>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <Checkbox
              name="cardAnonymous"
              checked={anonymous}
              onChange={(event) => setAnonymous(event.target.checked)}
            />
            {t('form.cardAnonymous')}
          </label>
        </div>
      </fieldset>

      <Field
        id="order-notes"
        label={t('form.notes')}
        error={err('notes')}
        hint={t('form.notesHint')}
      >
        <Textarea
          {...controlProps('order-notes', err('notes'), true)}
          name="notes"
          defaultValue={defaults.notes}
          maxLength={ORDER_LIMITS.notes}
          rows={3}
        />
      </Field>

      {customerNotice ? <CustomerNoticeField notice={customerNotice} /> : null}

      {notifyBuyer ? (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox name="notifyCustomer" defaultChecked className="mt-0.5" />
          <span>
            {t('form.notifyBuyer')}
            <span className="block text-muted-foreground">{t('form.notifyBuyerHint')}</span>
          </span>
        </label>
      ) : null}

      <div>
        <SubmitButton>{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}

/** La casella per la conferma al cliente, o perché non parte (niente email, fioreria demo). */
function CustomerNoticeField({ notice }: { readonly notice: CustomerNotice }) {
  const t = useTranslations('orders.form');
  if (!notice.email) {
    return <p className="text-sm text-muted-foreground">{t('notifyCustomerNoEmail')}</p>;
  }
  if (notice.demo) {
    return <p className="text-sm text-muted-foreground">{t('notifyCustomerDemo')}</p>;
  }
  return (
    <label className="flex items-start gap-2 text-sm">
      <Checkbox name="notifyCustomer" defaultChecked className="mt-0.5" />
      <span>
        {t('notifyCustomer', { email: notice.email })}
        <span className="block text-muted-foreground">{t('notifyCustomerHint')}</span>
      </span>
    </label>
  );
}

/** Pulsante di un form con più invii: l'attesa compare solo sul pulsante premuto. */
function StepButton({
  status,
  back,
  shortage = false,
}: {
  readonly status: OrderStatus;
  readonly back: boolean;
  /** "Listo" con la merce che non basta: il testo dice che si conferma lo stesso. */
  readonly shortage?: boolean;
}) {
  const t = useTranslations('orders.detail');
  const { pending, data } = useFormStatus();
  const mine = pending && data?.get('status') === status;
  return (
    <Button
      type="submit"
      name="status"
      value={status}
      variant={back ? 'ghost' : 'default'}
      disabled={pending}
      aria-busy={mine}
      className="w-full"
    >
      {mine ? (
        <LoaderCircle className="animate-spin" aria-hidden="true" />
      ) : back ? (
        <Undo2 aria-hidden="true" />
      ) : null}
      {back
        ? t(`back.${status as 'CONFIRMED'}`)
        : shortage
          ? t('forwardShortage')
          : t(`forward.${status as 'READY'}`)}
    </Button>
  );
}

/** Un prodotto per cui la merce dell'inventario non basta per l'ordine (ADR-071). */
export interface StepShortage {
  readonly catalogItemId: string;
  readonly name: string;
  readonly saleUnit: SaleUnit;
  readonly missing: number;
}

/**
 * Passi consentiti (calcolati dal servizio, che li riverifica), avanti prima e correzioni dopo.
 * Se per "Listo" la merce non basta (`shortages`, solo sulla scheda dell'ordine), l'avviso dice cosa
 * manca e premere "Listo" conferma lo scarico lo stesso, come negli usi dell'inventario (ADR-060).
 */
export function OrderStepActions({
  action,
  current,
  steps,
  shortages = [],
}: {
  readonly action: Action;
  readonly current: OrderStatus;
  readonly steps: readonly OrderStatus[];
  readonly shortages?: readonly StepShortage[];
}) {
  const t = useTranslations('orders.detail');
  const tInventory = useTranslations('inventory');
  const [, formAction] = useToastActionState(action);
  if (steps.length === 0) return <p className="text-sm text-muted-foreground">{t('noSteps')}</p>;
  const ordered = [...steps].sort(
    (a, b) => Number(isBackStep(current, a)) - Number(isBackStep(current, b)),
  );
  const shortage = shortages.length > 0 && steps.includes('READY');
  return (
    <form action={formAction} className="grid gap-2">
      {shortage ? (
        <>
          <Alert variant="warning" data-testid="order-shortage">
            <TriangleExclamationPoint aria-hidden="true" />
            <AlertDescription>
              <p>{t('shortage')}</p>
              <ul className="mt-1 list-disc pl-5">
                {shortages.map((line) => (
                  <li key={line.catalogItemId}>
                    {t('shortageItem', {
                      name: line.name,
                      missing: tInventory('quantity', { unit: line.saleUnit, count: line.missing }),
                    })}
                  </li>
                ))}
              </ul>
              <p className="mt-1">{t('shortageConfirm')}</p>
            </AlertDescription>
          </Alert>
          <input type="hidden" name="confirmShortage" value="on" />
        </>
      ) : null}
      {ordered.map((status) => (
        <StepButton
          key={status}
          status={status}
          back={isBackStep(current, status)}
          shortage={shortage && status === 'READY'}
        />
      ))}
    </form>
  );
}

/** Annullare chiede il motivo, che resta nella cronologia. */
/**
 * "Cancelar pedido". Per un ordine della tienda en línea il motivo arriva a chi compra per email:
 * `online` lo dice, `reject` è il rifiuto di un ordine ancora da accettare (ADR-067).
 */
export function CancelOrderDialog({
  action,
  variant = 'cancel',
}: {
  readonly action: Action;
  readonly variant?: 'cancel' | 'online';
}) {
  const t = useTranslations('orders.detail');
  const to = useTranslations('orders.online');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = fieldError(state, 'reason');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" className="w-full text-destructive hover:text-destructive">
          <Ban />
          {t('cancel')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('cancelTitle')}</DialogTitle>
          <DialogDescription>
            {variant === 'online' ? `${t('cancelBody')} ${to('cancelNotice')}` : t('cancelBody')}
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <Field
            id="cancel-reason"
            label={variant === 'cancel' ? t('cancelReason') : to('rejectReason')}
            error={err}
            required
          >
            <Textarea
              {...controlProps('cancel-reason', err)}
              name="reason"
              maxLength={ORDER_LIMITS.cancelReason}
              rows={3}
              required
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" className="w-full sm:w-auto">
              {t('cancelConfirm')}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Rifiuta» di un ordine online da accettare (M3): un motivo pronto (o «Altro motivo», con il
 * testo obbligatorio) e un dettaglio facoltativo. Chi compra legge la frase nella lingua del
 * mercato, più il dettaglio come l'ha scritto la fioreria; il registro tiene solo il tipo.
 */
export function RejectOnlineOrderDialog({ action }: { readonly action: Action }) {
  const t = useTranslations('orders.online');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const [reason, setReason] = useState<OnlineRejectReason>('NO_AVAILABILITY');
  const detailErr = fieldError(state, 'detail');
  const reasonErr = fieldError(state, 'reasonCode');
  const other = reason === 'OTHER';
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full text-destructive hover:text-destructive">
          <Ban />
          {t('reject')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('rejectTitle')}</DialogTitle>
          <DialogDescription>{t('rejectBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <fieldset
            className="space-y-2"
            aria-describedby={reasonErr ? 'reject-reason-error' : undefined}
          >
            <legend className="mb-2 text-sm font-medium">{t('rejectReasonLegend')}</legend>
            <div className="grid gap-2">
              {ONLINE_REJECT_REASONS.map((code) => (
                <RadioCard
                  key={code}
                  name="reasonCode"
                  value={code}
                  checked={reason === code}
                  onChange={() => setReason(code)}
                >
                  <span className="block">{t(`rejectReasons.${code}`)}</span>
                  {code === 'OTHER' ? null : (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {t('rejectBuyerReads', { text: ONLINE_REJECT_REASON_TEXTS[code] })}
                    </span>
                  )}
                </RadioCard>
              ))}
            </div>
            {reasonErr ? (
              <p id="reject-reason-error" className="text-sm text-destructive">
                {reasonErr}
              </p>
            ) : null}
          </fieldset>
          <Field
            id="reject-detail"
            label={other ? t('rejectOther') : t('rejectDetail')}
            hint={t('rejectDetailHint')}
            error={detailErr}
            required={other}
          >
            <Textarea
              {...controlProps('reject-detail', detailErr, true)}
              name="detail"
              maxLength={ORDER_LIMITS.cancelReason}
              rows={3}
              required={other}
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" className="w-full sm:w-auto">
              {t('rejectConfirm')}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * M3-2 «Chiedi conferma al cliente»: l'ordine da accettare è cambiato; chi compra vede com'era →
 * com'è nel suo conto (e per email) e conferma o no. Messaggio facoltativo. A domicilio con la
 * consegna a 0, la finestra stessa è la conferma che è gratis (come «Accetta con consegna gratis»).
 */
export function AskOrderChangeDialog({
  action,
  freeDelivery,
}: {
  readonly action: Action;
  /** A domicilio con la consegna a 0. */
  readonly freeDelivery: boolean;
}) {
  const t = useTranslations('orders.changes');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const messageErr = fieldError(state, 'message');
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="w-full sm:w-auto" data-testid="ask-order-change">
          <Send />
          {t('ask')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('askTitle')}</DialogTitle>
          <DialogDescription>{t('askBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          {freeDelivery ? (
            <Alert variant="warning">
              <TriangleExclamationPoint aria-hidden="true" />
              <AlertDescription>{t('freeDelivery')}</AlertDescription>
            </Alert>
          ) : null}
          {freeDelivery ? <input type="hidden" name="freeDeliveryConfirmed" value="on" /> : null}
          <Field
            id="ask-change-message"
            label={t('message')}
            hint={t('messageHint')}
            error={messageErr}
          >
            <Textarea
              {...controlProps('ask-change-message', messageErr, true)}
              name="message"
              maxLength={ORDER_CHANGE_LIMITS.message}
              rows={3}
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <SubmitButton className="w-full sm:w-auto">{t('askConfirm')}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * M3-2 «Proponi un'altra data» invece di rifiutare: giorno, fascia e messaggio in un passo; il
 * servizio cambia l'ordine e chiede conferma a chi compra (come «Chiedi conferma al cliente»).
 */
export function ProposeOrderDateDialog({
  action,
  dateMin,
  defaults,
  windows,
  closedWeekdays,
  closures,
  load,
  freeDelivery,
}: {
  readonly action: Action;
  readonly dateMin: string;
  readonly defaults: {
    readonly scheduledDate: string;
    readonly windowStart: string;
    readonly windowEnd: string;
  };
  readonly windows: readonly WindowOption[];
  readonly closedWeekdays: readonly number[];
  readonly closures: readonly ClosureOption[];
  readonly load: CapacityState;
  readonly freeDelivery: boolean;
}) {
  const t = useTranslations('orders.changes');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const [state, formAction] = useToastActionState(action, () => setOpen(false));
  const err = (field: string) => fieldError(state, field);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full sm:w-auto" data-testid="propose-order-date">
          <CalendarClock />
          {t('propose')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogHeader>
          <DialogTitle>{t('proposeTitle')}</DialogTitle>
          <DialogDescription>{t('proposeBody')}</DialogDescription>
        </DialogHeader>
        <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-4">
          <ScheduleFields
            idPrefix="propose"
            dateMin={dateMin}
            defaults={defaults}
            windows={windows}
            closedWeekdays={closedWeekdays}
            closures={closures}
            load={load}
            error={err}
          />
          {freeDelivery ? (
            <>
              <Alert variant="warning">
                <TriangleExclamationPoint aria-hidden="true" />
                <AlertDescription>{t('freeDelivery')}</AlertDescription>
              </Alert>
              <input type="hidden" name="freeDeliveryConfirmed" value="on" />
            </>
          ) : null}
          <Field
            id="propose-message"
            label={t('message')}
            hint={t('messageHint')}
            error={err('message')}
          >
            <Textarea
              {...controlProps('propose-message', err('message'), true)}
              name="message"
              maxLength={ORDER_CHANGE_LIMITS.message}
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
  );
}

export function PaymentForm({
  action,
  currency,
  today,
  defaultAmount,
  defaultKind,
}: {
  readonly action: Action;
  readonly currency: string;
  /** "AAAA-MM-GG": un pagamento non può essere nel futuro. */
  readonly today: string;
  /** Proposta: quanto manca da incassare. */
  readonly defaultAmount: string;
  readonly defaultKind: 'DEPOSIT' | 'BALANCE';
}) {
  const t = useTranslations('orders');
  // La chiave dell'invio (come i pagamenti di Floral Care): lo stesso modulo arrivato due volte non
  // scrive due movimenti; dopo un invio riuscito ne serve una nuova.
  const [submitKey, setSubmitKey] = useState(() => crypto.randomUUID());
  const [state, formAction] = useToastActionState(action, () => setSubmitKey(crypto.randomUUID()));
  const err = (field: string) => fieldError(state, field);
  return (
    <form
      key={`${defaultAmount}-${defaultKind}`}
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="grid gap-4"
    >
      <input type="hidden" name="submitKey" value={submitKey} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        <Field
          id="payment-amount"
          label={t('detail.amount', { currency })}
          error={err('amount')}
          required
        >
          <Input
            {...controlProps('payment-amount', err('amount'))}
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            defaultValue={defaultAmount}
            required
          />
        </Field>
        <Field id="payment-kind" label={t('detail.kind')} error={err('kind')}>
          <NativeSelect
            {...controlProps('payment-kind', err('kind'))}
            name="kind"
            defaultValue={defaultKind}
          >
            {ORDER_PAYMENT_INPUT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`paymentKinds.${kind}`)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field id="payment-method" label={t('detail.method')} error={err('method')}>
          <NativeSelect
            {...controlProps('payment-method', err('method'))}
            name="method"
            defaultValue="CASH"
          >
            {PAYMENT_METHODS.map((method) => (
              <option key={method} value={method}>
                {t(`methods.${method}`)}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field id="payment-date" label={t('detail.paidOn')} error={err('paidOn')}>
          <Input
            {...controlProps('payment-date', err('paidOn'))}
            name="paidOn"
            type="date"
            max={today}
            defaultValue={today}
          />
        </Field>
      </div>
      <Field id="payment-reference" label={t('detail.reference')} error={err('reference')}>
        <Input
          {...controlProps('payment-reference', err('reference'))}
          name="reference"
          maxLength={ORDER_LIMITS.paymentReference}
          placeholder={t('detail.referencePlaceholder')}
        />
      </Field>
      <div>
        <SubmitButton variant="secondary">{t('detail.addPayment')}</SubmitButton>
      </div>
    </form>
  );
}

export function ReversePaymentButton({
  action,
  label,
}: {
  readonly action: Action;
  /** Nome accessibile con l'importo ("Anular el pago de $200.00"). */
  readonly label: string;
}) {
  const t = useTranslations('orders.detail');
  return (
    <ConfirmActionDialog
      action={action}
      trigger={
        <Button variant="ghost" size="sm" aria-label={label}>
          {t('reverse')}
        </Button>
      }
      title={t('reverseTitle')}
      description={t('reverseBody')}
      confirmLabel={t('reverseConfirm')}
    />
  );
}

/** Sconto sull'ordine: il servizio lo limita al subtotale e non lo lascia sotto il già pagato. */
/**
 * Il codice della promo usato in un ordine online (M8-1): lo sconto lo calcola il codice sui prodotti
 * di adesso; «Togli il codice» lo toglie (il codice torna libero) e si torna allo sconto a mano.
 */
export function OrderPromoCodeBox({
  action,
  code,
  discount,
}: {
  readonly action: Action;
  /** "K7M-4QH". */
  readonly code: string;
  /** "15 %" o "$100.00", già nella lingua di chi guarda. */
  readonly discount: string;
}) {
  const t = useTranslations('orders.promo');
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/30 p-3 text-sm"
      data-testid="order-promo"
    >
      <p className="min-w-0 flex-1">
        <span className="block font-medium">
          {t('title', { code })} · {discount}
        </span>
        <span className="text-muted-foreground">{t('hint')}</span>
      </p>
      <ConfirmActionDialog
        action={action}
        trigger={
          <Button type="button" variant="outline" size="sm">
            {t('remove')}
          </Button>
        }
        title={t('removeTitle', { code })}
        description={t('removeBody')}
        confirmLabel={t('remove')}
      />
    </div>
  );
}

export function OrderDiscountForm({
  action,
  currency,
  defaultValue,
}: {
  readonly action: Action;
  readonly currency: string;
  /** Importo salvato, già in formato decimale ("20.00"); vuoto se non c'è sconto. */
  readonly defaultValue: string;
}) {
  const t = useTranslations('orders.draft');
  const [state, formAction] = useToastActionState(action);
  const err = fieldError(state, 'discount');
  return (
    <form
      key={defaultValue}
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="flex flex-wrap items-end gap-2"
    >
      <Field id="order-discount" label={t('discountField', { currency })} error={err}>
        <Input
          {...controlProps('order-discount', err)}
          name="discount"
          inputMode="decimal"
          autoComplete="off"
          defaultValue={defaultValue}
          className="w-36"
        />
      </Field>
      <SubmitButton variant="secondary">{t('saveDiscount')}</SubmitButton>
    </form>
  );
}

/** "Descartar borrador": con conferma, senza motivo (il borrador non è mai stato un ordine). */
export function DiscardDraftButton({ action }: { readonly action: Action }) {
  const t = useTranslations('orders.draft');
  return (
    <ConfirmActionDialog
      action={action}
      trigger={
        <Button variant="ghost" className="text-destructive hover:text-destructive">
          <Trash aria-hidden="true" />
          {t('discard')}
        </Button>
      }
      title={t('discardTitle')}
      description={t('discardBody')}
      confirmLabel={t('discardConfirm')}
    />
  );
}

/** Repartidor di un ordine a domicilio (ADR-058): un membro della squadra, o nessuno. */
export function AssignForm({
  action,
  options,
  current,
}: {
  readonly action: Action;
  readonly options: readonly { readonly membershipId: string; readonly name: string }[];
  readonly current: string | null;
}) {
  const t = useTranslations('orders.assign');
  const [state, formAction] = useToastActionState(action);
  const err = fieldError(state, 'assignee');
  return (
    <form
      key={current ?? 'none'}
      action={formAction}
      onSubmit={preserveOnSubmit(formAction)}
      className="flex flex-wrap items-end gap-2"
    >
      <Field id="order-assignee" label={t('label')} error={err} className="min-w-48 flex-1">
        <NativeSelect
          {...controlProps('order-assignee', err)}
          name="assignee"
          defaultValue={current ?? ''}
        >
          <option value="">{t('nobody')}</option>
          {options.map((option) => (
            <option key={option.membershipId} value={option.membershipId}>
              {option.name}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <SubmitButton variant="secondary">{t('save')}</SubmitButton>
    </form>
  );
}
