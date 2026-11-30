import { getTranslations } from 'next-intl/server';
import {
  formatTimeOfDay,
  type SubscriptionTerms,
  type SubscriptionTermsDiff,
} from '@floral/domain';
import { money } from '@/lib/format';

/**
 * Prima e dopo di un cambio di «Fiori ogni settimana» (M7-2), riga per riga: le voci cambiate,
 * nuove e tolte, sconto, costo di consegna, orario, consegna o ritiro, indirizzo e il prezzo di
 * ogni consegna. Lo leggono la fioreria (pagina dell'abbonamento) e chi compra («Tu suscripción»),
 * ognuno nella sua lingua.
 */
export async function SubscriptionChangeDiff({
  before,
  after,
  diff,
  currency,
}: {
  readonly before: SubscriptionTerms;
  readonly after: SubscriptionTerms;
  readonly diff: SubscriptionTermsDiff;
  readonly currency: string;
}) {
  const t = await getTranslations('subscriptionChange');
  const tOrders = await getTranslations('orders');
  const fmt = (minor: number) => money(minor, currency);
  const each = (line: { readonly quantity: number; readonly unitPriceMinor: number }) =>
    t('quantityPrice', { quantity: line.quantity, price: fmt(line.unitPriceMinor) });
  const window = (value: SubscriptionTerms['window']) =>
    value ? `${formatTimeOfDay(value.start)}–${formatTimeOfDay(value.end)}` : t('anyTime');
  const rows: string[] = [];
  for (const line of diff.lines) {
    if (!line.changed) continue;
    if (line.before && line.after) {
      rows.push(
        t('lineChanged', {
          description: line.description,
          before: each(line.before),
          after: each(line.after),
        }),
      );
    } else if (line.after) {
      rows.push(t('lineAdded', { description: line.description, line: each(line.after) }));
    } else {
      rows.push(t('lineRemoved', { description: line.description }));
    }
  }
  if (diff.discountChanged) {
    rows.push(
      t('discount', { before: fmt(before.discountMinor), after: fmt(after.discountMinor) }),
    );
  }
  if (diff.modeChanged) {
    rows.push(
      t('mode', {
        before: tOrders(`modes.${before.mode}`),
        after: tOrders(`modes.${after.mode}`),
      }),
    );
  }
  if (diff.feeChanged && after.mode === 'DELIVERY') {
    rows.push(
      t('fee', { before: fmt(before.deliveryFeeMinor), after: fmt(after.deliveryFeeMinor) }),
    );
  }
  if (diff.windowChanged) {
    rows.push(t('window', { before: window(before.window), after: window(after.window) }));
  }
  if (diff.addressChanged && after.address) {
    rows.push(t('address', { address: after.address.label }));
  }
  return (
    <div className="space-y-2 text-sm" data-testid="subscription-change-diff">
      {rows.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5">
          {rows.map((row, index) => (
            <li key={index} className="break-words">
              {row}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="font-medium" data-testid="subscription-change-total">
        {t('total', { before: fmt(before.totalMinor), after: fmt(after.totalMinor) })}
      </p>
    </div>
  );
}
