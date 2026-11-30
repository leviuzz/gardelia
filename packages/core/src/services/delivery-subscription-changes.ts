/**
 * «Cambia l'abbonamento» (marketplace M7-2, ADR-095), lato fioreria: il cambio di un abbonamento
 * «Fiori ogni settimana» (voci, quantità, prezzi, sconto, costo di consegna, fascia dello stesso
 * giorno, consegna o ritiro con l'indirizzo della rubrica). Il giorno della settimana non si cambia
 * (PROPOSTO): si termina l'abbonamento e se ne crea un altro.
 *
 *  - **Chi ha il conto:** il cambio aspetta il suo sì (`PENDING`, email dopo il commit) e vale solo
 *    se lo accetta, dalla prima consegna che non ha ancora il suo ordine (PROPOSTO 5); la fioreria lo
 *    può ritirare. Un cambio in attesa alla volta.
 *  - **Il cliente del banco** (o un conto che non c'è più): vale subito, con «Sì, ho avvisato il
 *    cliente» (PROPOSTO 6), senza email.
 *  - **Il «no»** resta in «Da gestire» finché la fioreria tiene com'era o manda un altro cambio
 *    (PROPOSTO 7): lo stesso conto del filtro «No al cambio» dell'elenco.
 *  - **Permessi:** `subscriptions:write` (proprietario e gerente), come salti, pausa e fine; niente
 *    controllo del piano: un cambio di piano non ferma gli abbonamenti attivi (PROPOSTO 15 di M7-1).
 *  - Il lock dell'abbonamento prima di tutto; un ID di un'altra fioreria risponde 404 con l'evento.
 *    Nel registro numeri, totali e cosa cambia: mai messaggi, motivi o indirizzi.
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  formatSubscriptionNumber,
  formatTimeOfDay,
  isUuid,
  parseSubscriptionChangeForm,
  subscriptionChangeAfter,
  subscriptionChangeEffectiveDate,
  subscriptionTermsDiff,
  toIsoDate,
  todayInTimeZone,
  windowsOnWeekday,
  type CurrencyCode,
  type SubscriptionTerms,
  type SubscriptionTermsDiff,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import {
  applySubscriptionChangeTx,
  changeProposedMailTx,
  isDeliverySubscriptionOpen,
  lockDeliverySubscriptionTx,
  readDeliverySubscriptionTx,
  subscriptionAddressLabel,
  subscriptionAddressSelect,
  subscriptionBuyerTx,
  subscriptionTermsTx,
  upcomingDeliveriesTx,
  type DeliverySubscriptionRow,
} from '../delivery-subscription-internals';
import { loadWeeklyRulesTx } from '../delivery-calendar';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { sendOrderMails, type OrderMailDeps } from '../order-mail';

/** Le parti che cambiano, per il registro (mai i valori: niente testi né indirizzi). */
function changedParts(diff: SubscriptionTermsDiff): string[] {
  return [
    ...(diff.lines.some((line) => line.changed) ? ['lines'] : []),
    ...(diff.discountChanged ? ['discount'] : []),
    ...(diff.feeChanged ? ['fee'] : []),
    ...(diff.windowChanged ? ['window'] : []),
    ...(diff.modeChanged ? ['mode'] : []),
    ...(diff.addressChanged ? ['address'] : []),
  ];
}

/** L'abbonamento aperto bloccato, o null (404 con l'evento per un ID di un'altra fioreria). */
async function lockOpenTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscriptionId: string,
): Promise<DeliverySubscriptionRow | null> {
  const row = await lockDeliverySubscriptionTx(tx, ctx.tenantId, subscriptionId);
  if (!row) return null;
  if (!isDeliverySubscriptionOpen(row.status))
    throw new ConflictError('delivery_subscription_closed');
  return row;
}

async function hasPendingChangeTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<boolean> {
  const pending = await tx.customerSubscriptionChange.count({
    where: { tenantId, subscriptionId, status: 'PENDING' },
  });
  return pending > 0;
}

/** Un «no» ancora da gestire diventa gestito (tenuto com'era o superato da un altro cambio). */
async function handleDeclinedTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscriptionId: string,
): Promise<number> {
  const handled = await tx.customerSubscriptionChange.updateMany({
    where: { tenantId: ctx.tenantId, subscriptionId, status: 'DECLINED', handledAt: null },
    data: { handledAt: new Date(), handledById: ctx.userId },
  });
  return handled.count;
}

// -----------------------------------------------------------------------------
// Il modulo
// -----------------------------------------------------------------------------

export interface DeliverySubscriptionChangeFormDto {
  readonly id: string;
  readonly numberLabel: string;
  readonly customer: { readonly id: string; readonly displayName: string };
  /** Chi l'ha chiesto ha il conto: il cambio aspetta il suo sì (altrimenti vale subito). */
  readonly online: boolean;
  readonly currency: string;
  /** 0 = domenica … 6 = sabato: il giorno non si cambia. */
  readonly weekday: number;
  /** Le condizioni di adesso (le voci con il loro ID: `qty.<id>`, `price.<id>`, `remove.<id>`). */
  readonly terms: SubscriptionTerms;
  /** Le fasce che la fioreria offre quel giorno ("HH:MM-HH:MM"), più quella di adesso. */
  readonly windows: readonly {
    readonly value: string;
    readonly start: string;
    readonly end: string;
  }[];
  /** Gli indirizzi attivi della rubrica del cliente. */
  readonly addresses: readonly { readonly id: string; readonly label: string }[];
  /** "AAAA-MM-GG": da quale consegna varrebbe il cambio applicato oggi (o null). */
  readonly effectiveFrom: string | null;
  /** C'è già un cambio che aspetta la risposta: se ne manda un altro dopo averlo ritirato. */
  readonly pending: boolean;
}

function windowValue(start: number, end: number): string {
  return `${formatTimeOfDay(start)}-${formatTimeOfDay(end)}`;
}

/** «Cambia l'abbonamento»: quello che serve al modulo (solo per chi può cambiarlo). */
export async function getDeliverySubscriptionChangeForm(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<DeliverySubscriptionChangeFormDto> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const today = todayInTimeZone(ctx.timezone);
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await readDeliverySubscriptionTx(tx, ctx.tenantId, subscriptionId);
    if (!row) return null;
    if (!isDeliverySubscriptionOpen(row.status)) {
      throw new ConflictError('delivery_subscription_closed');
    }
    const customer = await tx.customer.findFirstOrThrow({
      where: { tenantId: ctx.tenantId, id: row.customerId },
      select: { id: true, displayName: true },
    });
    const addresses = await tx.customerAddress.findMany({
      where: { tenantId: ctx.tenantId, customerId: row.customerId, status: 'ACTIVE' },
      orderBy: [{ createdAt: 'asc' }],
      select: subscriptionAddressSelect,
    });
    const rules = await loadWeeklyRulesTx(tx, ctx.tenantId, today, today);
    const terms = await subscriptionTermsTx(tx, ctx.tenantId, row);
    const upcoming = await upcomingDeliveriesTx(tx, ctx.tenantId, row, today);
    const buyer = await subscriptionBuyerTx(tx, ctx.tenantId, row);
    const pending = await hasPendingChangeTx(tx, ctx.tenantId, row.id);
    return { row, customer, addresses, rules, terms, upcoming, buyer, pending };
  });
  if (!found) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  const { row, customer, addresses, rules, terms, upcoming, buyer, pending } = found;
  const offered = windowsOnWeekday(rules.windows, row.weekday).map((window) => ({
    start: window.startMinutes,
    end: window.endMinutes,
  }));
  // La fascia di adesso resta fra le scelte anche se la fioreria non la offre più quel giorno.
  const current = terms.window;
  const windows =
    current && !offered.some((w) => w.start === current.start && w.end === current.end)
      ? [current, ...offered]
      : offered;
  const effectiveFrom = subscriptionChangeEffectiveDate(
    upcoming.map((delivery) => ({ date: delivery.date, ordered: delivery.state === 'ORDERED' })),
  );
  return {
    id: row.id,
    numberLabel: formatSubscriptionNumber(row.number),
    customer,
    online: buyer !== null,
    currency: row.currency,
    weekday: row.weekday,
    terms,
    windows: windows.map((window) => ({
      value: windowValue(window.start, window.end),
      start: formatTimeOfDay(window.start),
      end: formatTimeOfDay(window.end),
    })),
    addresses: addresses.map((address) => ({
      id: address.id,
      label: subscriptionAddressLabel(address),
    })),
    effectiveFrom: effectiveFrom ? toIsoDate(effectiveFrom) : null,
    pending,
  };
}

// -----------------------------------------------------------------------------
// «Manda al cliente» / «Applica il cambio»
// -----------------------------------------------------------------------------

export interface ProposedDeliverySubscriptionChange {
  /** `PENDING`: mandato a chi ha il conto; `APPLIED`: cliente del banco, vale già. */
  readonly status: 'PENDING' | 'APPLIED';
}

/**
 * Manda il cambio a chi ha il conto (aspetta il suo sì) o, per un cliente del banco, lo applica
 * subito con «Sì, ho avvisato il cliente». Le condizioni nuove si calcolano qui dal modulo e da
 * quelle di adesso: prezzi e totali mai dal browser.
 */
export async function proposeDeliverySubscriptionChange(
  ctx: TenantContext,
  subscriptionId: string,
  rawValues: unknown,
  mail: OrderMailDeps | null = null,
): Promise<ProposedDeliverySubscriptionChange> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const values =
    rawValues && typeof rawValues === 'object' ? (rawValues as Record<string, unknown>) : {};
  const today = todayInTimeZone(ctx.timezone);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenTx(tx, ctx, subscriptionId);
    if (!row) return null;
    if (await hasPendingChangeTx(tx, ctx.tenantId, row.id)) {
      throw new ConflictError('subscription_change_pending');
    }
    const before = await subscriptionTermsTx(tx, ctx.tenantId, row);
    const parsed = parseSubscriptionChangeForm(values, {
      lineRefs: before.lines.flatMap((line) => (line.ref ? [line.ref] : [])),
      currency: row.currency as CurrencyCode,
    });
    if (!parsed.ok) throw new ValidationError(parsed.fieldErrors);
    const input = parsed.value;
    let address: SubscriptionTerms['address'] = null;
    if (input.mode === 'DELIVERY' && input.customerAddressId) {
      const found = await tx.customerAddress.findFirst({
        where: {
          tenantId: ctx.tenantId,
          id: input.customerAddressId,
          customerId: row.customerId,
          status: 'ACTIVE',
        },
        select: subscriptionAddressSelect,
      });
      if (!found) throw new ValidationError({ customerAddressId: 'invalid_option' });
      address = { id: found.id, label: subscriptionAddressLabel(found) };
    }
    const rules = await loadWeeklyRulesTx(tx, ctx.tenantId, today, today);
    const computed = subscriptionChangeAfter(before, input, {
      weekday: row.weekday,
      windows: rules.windows,
      address,
    });
    if (!computed.ok) {
      const { problem } = computed;
      if (problem.field === null) throw new ConflictError(problem.code);
      throw new ValidationError({ [problem.field]: problem.code });
    }
    const after = computed.terms;
    const buyer = await subscriptionBuyerTx(tx, ctx.tenantId, row);
    if (!buyer && !input.customerNotified) {
      throw new ValidationError({ customerNotified: 'required' });
    }
    const handledDeclines = await handleDeclinedTx(tx, ctx, row.id);
    const change = await tx.customerSubscriptionChange.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: row.id,
        status: 'PENDING',
        fromVersion: row.priceVersion,
        before: before as unknown as Prisma.InputJsonValue,
        after: after as unknown as Prisma.InputJsonValue,
        message: input.message,
        sentById: ctx.userId,
      },
      select: { id: true },
    });
    const metadata = {
      number: formatSubscriptionNumber(row.number),
      totalBefore: before.totalMinor,
      totalAfter: after.totalMinor,
      changed: changedParts(subscriptionTermsDiff(before, after)),
      withMessage: input.message !== null,
      ...(handledDeclines > 0 ? { declineHandled: true } : {}),
    };
    if (buyer) {
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.deliverySubscriptionChangeSent,
        entityType: 'CustomerSubscription',
        entityId: row.id,
        metadata,
      });
      const message = mail ? await changeProposedMailTx(tx, ctx.tenantId, row, after, mail) : null;
      return { status: 'PENDING' as const, mails: message ? [message] : [] };
    }
    // Il cliente del banco: vale subito (la fioreria l'ha avvisato).
    const applied = await applySubscriptionChangeTx(
      tx,
      ctx.tenantId,
      row,
      { id: change.id, after },
      today,
      null,
    );
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionChangeApplied,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: {
        ...metadata,
        effectiveFrom: applied.effectiveFrom ? toIsoDate(applied.effectiveFrom) : null,
        customerNotified: true,
      },
    });
    return { status: 'APPLIED' as const, mails: [] };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  if (mail && result.mails.length > 0) await sendOrderMails(mail.mailer, result.mails);
  return { status: result.status };
}

// -----------------------------------------------------------------------------
// «Ritira» e «Tieni com'era»
// -----------------------------------------------------------------------------

/** «Ritira»: il cambio in attesa non vale più (chi compra non lo può più accettare). */
export async function withdrawDeliverySubscriptionChange(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenTx(tx, ctx, subscriptionId);
    if (!row) return false;
    const withdrawn = await tx.customerSubscriptionChange.updateMany({
      where: { tenantId: ctx.tenantId, subscriptionId: row.id, status: 'PENDING' },
      data: { status: 'WITHDRAWN' },
    });
    if (withdrawn.count === 0) throw new ConflictError('subscription_change_not_pending');
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionChangeWithdrawn,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: { number: formatSubscriptionNumber(row.number) },
    });
    return true;
  });
  if (!found) return notFound(ctx, 'CustomerSubscription', subscriptionId);
}

/** «Tieni com'era»: il «no» di chi compra è gestito e esce da «Da gestire». */
export async function keepDeliverySubscriptionAfterDecline(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    const row = await lockOpenTx(tx, ctx, subscriptionId);
    if (!row) return false;
    if ((await handleDeclinedTx(tx, ctx, row.id)) === 0) {
      throw new ConflictError('subscription_change_not_declined');
    }
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.deliverySubscriptionChangeKept,
      entityType: 'CustomerSubscription',
      entityId: row.id,
      metadata: { number: formatSubscriptionNumber(row.number) },
    });
    return true;
  });
  if (!found) return notFound(ctx, 'CustomerSubscription', subscriptionId);
}

// -----------------------------------------------------------------------------
// «Da gestire»
// -----------------------------------------------------------------------------

/**
 * Gli abbonamenti aperti con un «no» a un cambio ancora da gestire: lo stesso insieme del filtro
 * «No al cambio» dell'elenco (`change=declined`).
 */
export function declinedChangeWhere(tenantId: string): Prisma.CustomerSubscriptionWhereInput {
  return {
    tenantId,
    kind: 'DELIVERY',
    status: { in: ['ACTIVE', 'PAUSED'] },
    deliveryChanges: { some: { status: 'DECLINED', handledAt: null } },
  };
}

/**
 * «N clienti hanno detto no a un cambio dell'abbonamento» (Home → «Da gestire»): solo per chi può
 * rispondere (`subscriptions:write`), se no null.
 */
export async function countDeclinedDeliverySubscriptionChanges(
  ctx: TenantContext,
): Promise<number | null> {
  requirePermission(ctx, 'subscriptions:read');
  if (!hasPermission(ctx, 'subscriptions:write')) return null;
  return withTenantContext(getDb(), ctx, (tx) =>
    tx.customerSubscription.count({ where: declinedChangeWhere(ctx.tenantId) }),
  );
}
