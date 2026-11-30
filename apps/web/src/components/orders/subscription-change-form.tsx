'use client';

import { CheckCheck, Plus, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  QUOTE_LIMITS,
  SUBSCRIPTION_CHANGE_LIMITS,
  formatTimeOfDay,
  isCurrencyCode,
  minorToDecimalString,
  parseMoneyInput,
  type FulfillmentMode,
  type SubscriptionTerms,
} from '@floral/domain';
import { CustomerNoticeCheckbox } from '@/components/care/customer-notice';
import { Field, controlProps } from '@/components/form/field';
import { SubmitButton } from '@/components/form/submit-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, NativeSelect, Textarea } from '@/components/ui/input';
import { fieldError, type ActionState } from '@/lib/action-state';
import { money } from '@/lib/format';
import { preserveOnSubmit } from '@/lib/preserve-on-submit';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const choice =
  'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5';

/** Un prezzo del modulo in unità minime, o null se non si legge. */
function minorOf(value: string, currency: string): number | null {
  if (!isCurrencyCode(currency)) return null;
  const parsed = parseMoneyInput(value, currency);
  return parsed.ok ? parsed.minor : null;
}

/**
 * «Cambia l'abbonamento» (M7-2): le voci di ogni consegna (quantità, prezzo, «Togli»), fino a 10
 * voci nuove, lo sconto, consegna o ritiro con l'indirizzo della rubrica e il costo, la fascia del
 * giorno, un messaggio per chi ha il conto o, per un cliente del banco, «Sì, ho avvisato il
 * cliente». Il totale qui sotto è solo un'anteprima: prezzi e totali li calcola il servizio.
 */
export function SubscriptionChangeForm({
  action,
  terms,
  currency,
  online,
  windows,
  addresses,
  weekdayLabel,
  effectiveLabel,
}: {
  readonly action: Action;
  readonly terms: SubscriptionTerms;
  readonly currency: string;
  readonly online: boolean;
  readonly windows: readonly {
    readonly value: string;
    readonly start: string;
    readonly end: string;
  }[];
  readonly addresses: readonly { readonly id: string; readonly label: string }[];
  /** «giovedì». */
  readonly weekdayLabel: string;
  /** La prima consegna senza ordine, già scritta, o null. */
  readonly effectiveLabel: string | null;
}) {
  const t = useTranslations('orders.subscriptions.changeForm');
  const tOrders = useTranslations('orders');
  const [state, formAction] = useToastActionState(action);
  const err = (field: string) => fieldError(state, field);
  const decimal = (minor: number) =>
    isCurrencyCode(currency) ? minorToDecimalString(minor, currency) : String(minor / 100);

  const [lines, setLines] = useState(
    terms.lines.map((line) => ({
      ref: line.ref ?? '',
      quantity: String(line.quantity),
      price: decimal(line.unitPriceMinor),
      remove: false,
    })),
  );
  const [extra, setExtra] = useState<{ description: string; quantity: string; price: string }[]>(
    [],
  );
  const [discount, setDiscount] = useState(decimal(terms.discountMinor));
  const [mode, setMode] = useState<FulfillmentMode>(terms.mode);
  const [fee, setFee] = useState(decimal(terms.deliveryFeeMinor));
  const currentWindow = terms.window
    ? `${formatTimeOfDay(terms.window.start)}-${formatTimeOfDay(terms.window.end)}`
    : '';

  // L'anteprima del totale di ogni consegna (il servizio ricalcola tutto).
  const amounts = [
    ...lines
      .filter((line) => !line.remove)
      .map((line) => ({ quantity: Number(line.quantity), price: minorOf(line.price, currency) })),
    ...extra
      .filter((line) => line.description.trim() || line.quantity || line.price)
      .map((line) => ({ quantity: Number(line.quantity), price: minorOf(line.price, currency) })),
  ];
  const readable = amounts.every(
    (line) => Number.isInteger(line.quantity) && line.quantity > 0 && line.price !== null,
  );
  const subtotal = amounts.reduce((sum, line) => sum + line.quantity * (line.price ?? 0), 0);
  const discountMinor = discount.trim() === '' ? 0 : minorOf(discount, currency);
  const feeMinor = mode === 'PICKUP' || fee.trim() === '' ? 0 : minorOf(fee, currency);
  const total =
    readable && discountMinor !== null && feeMinor !== null
      ? subtotal - discountMinor + feeMinor
      : null;

  return (
    <form action={formAction} onSubmit={preserveOnSubmit(formAction)} className="grid gap-6">
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-sm font-medium">{t('linesTitle')}</legend>
        <ul className="grid gap-3">
          {lines.map((line, index) => {
            const original = terms.lines[index];
            return (
              <li
                key={line.ref}
                className="grid gap-3 rounded-xl border p-3"
                data-testid={`change-line-${index}`}
              >
                <p className="text-sm font-medium break-words">{original?.description}</p>
                <div className="grid grid-cols-2 gap-3">
                  <Field
                    id={`qty-${line.ref}`}
                    label={t('quantity')}
                    error={err(`qty.${line.ref}`)}
                  >
                    <Input
                      {...controlProps(`qty-${line.ref}`, err(`qty.${line.ref}`))}
                      name={`qty.${line.ref}`}
                      inputMode="numeric"
                      value={line.quantity}
                      disabled={line.remove}
                      onChange={(event) =>
                        setLines((all) =>
                          all.map((item, i) =>
                            i === index ? { ...item, quantity: event.target.value } : item,
                          ),
                        )
                      }
                    />
                  </Field>
                  <Field
                    id={`price-${line.ref}`}
                    label={t('unitPrice')}
                    error={err(`price.${line.ref}`)}
                  >
                    <Input
                      {...controlProps(`price-${line.ref}`, err(`price.${line.ref}`))}
                      name={`price.${line.ref}`}
                      inputMode="decimal"
                      value={line.price}
                      disabled={line.remove}
                      onChange={(event) =>
                        setLines((all) =>
                          all.map((item, i) =>
                            i === index ? { ...item, price: event.target.value } : item,
                          ),
                        )
                      }
                    />
                  </Field>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    name={`remove.${line.ref}`}
                    value="on"
                    checked={line.remove}
                    onChange={(event) =>
                      setLines((all) =>
                        all.map((item, i) =>
                          i === index ? { ...item, remove: event.target.checked } : item,
                        ),
                      )
                    }
                  />
                  {t('remove')}
                </label>
              </li>
            );
          })}
          {extra.map((line, index) => (
            <li
              key={`new-${index}`}
              className="grid gap-3 rounded-xl border border-dashed p-3"
              data-testid={`change-new-line-${index}`}
            >
              <Field
                id={`new-description-${index}`}
                label={t('newDescription')}
                error={err(`newDescription.${index}`)}
              >
                <Input
                  {...controlProps(`new-description-${index}`, err(`newDescription.${index}`))}
                  name={`newDescription.${index}`}
                  maxLength={QUOTE_LIMITS.description}
                  value={line.description}
                  onChange={(event) =>
                    setExtra((all) =>
                      all.map((item, i) =>
                        i === index ? { ...item, description: event.target.value } : item,
                      ),
                    )
                  }
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field
                  id={`new-quantity-${index}`}
                  label={t('quantity')}
                  error={err(`newQuantity.${index}`)}
                >
                  <Input
                    {...controlProps(`new-quantity-${index}`, err(`newQuantity.${index}`))}
                    name={`newQuantity.${index}`}
                    inputMode="numeric"
                    value={line.quantity}
                    onChange={(event) =>
                      setExtra((all) =>
                        all.map((item, i) =>
                          i === index ? { ...item, quantity: event.target.value } : item,
                        ),
                      )
                    }
                  />
                </Field>
                <Field
                  id={`new-price-${index}`}
                  label={t('unitPrice')}
                  error={err(`newPrice.${index}`)}
                >
                  <Input
                    {...controlProps(`new-price-${index}`, err(`newPrice.${index}`))}
                    name={`newPrice.${index}`}
                    inputMode="decimal"
                    value={line.price}
                    onChange={(event) =>
                      setExtra((all) =>
                        all.map((item, i) =>
                          i === index ? { ...item, price: event.target.value } : item,
                        ),
                      )
                    }
                  />
                </Field>
              </div>
            </li>
          ))}
        </ul>
        {extra.length < SUBSCRIPTION_CHANGE_LIMITS.newLines ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            data-testid="change-add-line"
            onClick={() =>
              setExtra((all) => [...all, { description: '', quantity: '1', price: '' }])
            }
          >
            <Plus />
            {t('addLine')}
          </Button>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t('newLinesHint', { max: SUBSCRIPTION_CHANGE_LIMITS.newLines })}
        </p>
      </fieldset>

      <Field id="change-discount" label={t('discount')} error={err('discount')}>
        <Input
          {...controlProps('change-discount', err('discount'))}
          name="discount"
          inputMode="decimal"
          value={discount}
          onChange={(event) => setDiscount(event.target.value)}
        />
      </Field>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t('mode')}</legend>
        {(['DELIVERY', 'PICKUP'] as const).map((value) => (
          <label key={value} className={choice}>
            <input
              type="radio"
              name="mode"
              value={value}
              checked={mode === value}
              onChange={() => setMode(value)}
              className="mt-1"
            />
            <span>{tOrders(`modes.${value}`)}</span>
          </label>
        ))}
      </fieldset>

      {mode === 'DELIVERY' ? (
        <>
          <Field id="change-address" label={t('address')} error={err('customerAddressId')}>
            {addresses.length === 0 ? (
              <Alert variant="warning">
                <AlertDescription>{t('noAddress')}</AlertDescription>
              </Alert>
            ) : (
              <NativeSelect
                {...controlProps('change-address', err('customerAddressId'))}
                name="customerAddressId"
                defaultValue={terms.address?.id ?? addresses[0]?.id ?? ''}
              >
                {addresses.map((address) => (
                  <option key={address.id} value={address.id}>
                    {address.label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <Field id="change-fee" label={t('deliveryFee')} error={err('deliveryFee')}>
            <Input
              {...controlProps('change-fee', err('deliveryFee'))}
              name="deliveryFee"
              inputMode="decimal"
              value={fee}
              onChange={(event) => setFee(event.target.value)}
            />
          </Field>
        </>
      ) : null}

      <Field
        id="change-window"
        label={t('window')}
        hint={t('windowHint', { weekday: weekdayLabel })}
        error={err('window')}
      >
        <NativeSelect
          {...controlProps('change-window', err('window'), true)}
          name="window"
          defaultValue={currentWindow}
        >
          <option value="">{t('anyTime')}</option>
          {windows.map((window) => (
            <option key={window.value} value={window.value}>
              {tOrders('window', { start: window.start, end: window.end })}
            </option>
          ))}
        </NativeSelect>
      </Field>

      {online ? (
        <Field
          id="change-message"
          label={t('message')}
          hint={t('messageHint', { max: SUBSCRIPTION_CHANGE_LIMITS.message })}
          error={err('message')}
        >
          <Textarea
            {...controlProps('change-message', err('message'), true)}
            name="message"
            rows={3}
            maxLength={SUBSCRIPTION_CHANGE_LIMITS.message}
          />
        </Field>
      ) : null}

      <div className="space-y-1 rounded-xl border bg-muted/30 p-3 text-sm">
        <p className="font-medium" data-testid="change-preview-total">
          {t('totals', {
            before: money(terms.totalMinor, currency),
            after: total === null || total < 0 ? '—' : money(total, currency),
          })}
        </p>
        <p className="text-muted-foreground">
          {effectiveLabel
            ? online
              ? t('effectiveOnline', { date: effectiveLabel })
              : t('effectiveCounter', { date: effectiveLabel })
            : t('effectiveNone')}
        </p>
      </div>

      {online ? null : (
        <CustomerNoticeCheckbox id="change-notice" error={err('customerNotified')} />
      )}

      <SubmitButton className="w-full sm:w-fit" data-testid="change-submit">
        {online ? <Send /> : <CheckCheck />}
        {online ? t('submitOnline') : t('submitCounter')}
      </SubmitButton>
    </form>
  );
}
