/**
 * Marketplace M6-2a «Prezzo nuovo dopo aver corretto le piante» (ADR-090), dalla parte della
 * fioreria: mandare al cliente il prezzo di adesso (piante, servizi e tariffe di oggi), ritirarlo,
 * tenere il prezzo di prima dopo un «no»; e il passo del lavoro di ogni giorno che applica il prezzo
 * accettato, dal mese dopo la risposta. La risposta del cliente sta in `my-floral-care.ts`.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CARE_PRICE_CHANGE_OPEN_STATUSES,
  carePriceChangeCatchUpFirst,
  carePriceChangeEffectiveMonth,
  carePriceChangeProblem,
  careEmailsAllowed,
  formatMoney,
  formatSubscriptionNumber,
  getMarket,
  isUuid,
  parseCarePriceSnapshot,
  resolveLocale,
  todayInTimeZone,
  type CurrencyCode,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import { carePriceChangeProposedEmail } from '../care-email';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError } from '../errors';
import { logger } from '../logger';
import type { EmailMessage, Mailer } from '../mailer';
import { jobWriteScope, memberScope, recordJobAudit, type JobScope } from '../scope';
import { requireEntitlement } from './billing';
import { lockSubscription, priceContractNow, requireCareSettings } from './care-internals';
import { myCareContractUrl, portalMoneyEmailsTx } from './care-message-internals';
import {
  activePlantsBySizeTx,
  currentPriceSnapshot,
  handleDeclinedPriceChangesTx,
  savedPriceSelect,
  savedPriceSnapshot,
  withdrawOpenPriceChangesTx,
  withdrawPendingPriceChangeTx,
  writeContractPriceTx,
} from './care-price-internals';

export interface CarePriceMailDeps {
  readonly mailer: Mailer;
  /** URL pubblico dell'app (APP_URL), per il link al contratto in Mi Floral Care. */
  readonly appUrl: string;
}

/** Dopo il commit: le email non fanno mai fallire niente (il prezzo è già nell'app). */
export async function sendCarePriceMails(
  mailer: Mailer | undefined,
  mails: readonly EmailMessage[],
): Promise<void> {
  if (!mailer) return;
  for (const mail of mails) {
    try {
      await mailer.send(mail);
    } catch (error) {
      logger.error({ err: error, category: mail.category }, 'email del prezzo nuovo non inviata');
    }
  }
}

const contractSelect = {
  ...savedPriceSelect,
  customerId: true,
  customerAddressId: true,
  currency: true,
  _count: { select: { slots: true } },
  careBooking: { select: { plantsSmall: true, plantsMedium: true, plantsLarge: true } },
} as const;

/**
 * «Manda il prezzo nuovo al cliente» (proprietario e gerente). Il prezzo di adesso va in Mi Floral
 * Care e per email a chi vede i prezzi; il contratto resta al prezzo salvato finché il cliente
 * accetta e il lavoro di ogni giorno lo applica. Solo con il prezzo diverso, nessun altro aperto
 * e almeno una persona che può rispondere.
 */
export async function sendCarePriceChange(
  ctx: TenantContext,
  subscriptionId: string,
  deps: CarePriceMailDeps | null,
): Promise<{ readonly id: string; readonly recipients: number }> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    const subscription = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: contractSelect,
    });
    if (!subscription) return null;
    if (subscription.status !== 'ACTIVE' && subscription.status !== 'PAUSED') {
      throw new ConflictError('care_contract_not_editable');
    }
    const settings = await requireCareSettings(tx, ctx.tenantId);
    const rows = await tx.carePlant.count({
      where: { tenantId: ctx.tenantId, subscriptionId: subscription.id, status: 'ACTIVE' },
    });
    if (rows === 0) throw new ConflictError('care_no_plants');
    const pricing = await priceContractNow(tx, ctx.tenantId, subscription, settings);
    const slotCount = subscription._count.slots;
    const plants = await activePlantsBySizeTx(tx, ctx.tenantId, subscription.id);
    const after = currentPriceSnapshot(
      pricing,
      settings,
      subscription.frequency,
      slotCount,
      plants,
    );
    const open = await tx.carePriceChange.count({
      where: {
        tenantId: ctx.tenantId,
        subscriptionId: subscription.id,
        status: { in: [...CARE_PRICE_CHANGE_OPEN_STATUSES] },
      },
    });
    const problem = carePriceChangeProblem({
      contractStatus: subscription.status,
      savedPerVisitMinor: subscription.perVisitMinor,
      nowPerVisitMinor: after.perVisitMinor,
      pending: open > 0,
    });
    if (problem) throw new ConflictError(problem);
    const recipients = await portalMoneyEmailsTx(
      tx,
      ctx.tenantId,
      subscription.id,
      subscription.customerId,
    );
    if (recipients.length === 0) throw new ConflictError('care_price_change_no_portal');
    // Le piante del prezzo salvato si sanno solo per un contratto nato da una prenotazione, finché
    // il prezzo è quello nato con lei (prima versione).
    const booking = subscription.priceVersion === 1 ? subscription.careBooking : null;
    const before = savedPriceSnapshot(
      subscription,
      slotCount,
      booking
        ? { SMALL: booking.plantsSmall, MEDIUM: booking.plantsMedium, LARGE: booking.plantsLarge }
        : null,
    );
    const scope = memberScope(ctx);
    // Un «no» di prima è gestito: la fioreria manda un altro prezzo.
    await handleDeclinedPriceChangesTx(tx, scope, subscription.id);
    const change = await tx.carePriceChange.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: subscription.id,
        fromPriceVersion: subscription.priceVersion,
        before,
        after,
        sentById: ctx.userId,
      },
      select: { id: true },
    });
    const numberLabel = formatSubscriptionNumber(subscription.number);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.carePriceChangeSent,
      entityType: 'CarePriceChange',
      entityId: change.id,
      metadata: {
        number: numberLabel,
        priceVersion: subscription.priceVersion,
        perVisitMinor: { from: before.perVisitMinor, to: after.perVisitMinor },
        recipients: recipients.length,
      },
    });
    const tenant = await tx.tenant.findFirst({
      where: { id: ctx.tenantId },
      select: {
        mode: true,
        status: true,
        displayName: true,
        contactEmail: true,
        contactPhone: true,
        marketCountry: true,
      },
    });
    const mails: EmailMessage[] = [];
    if (deps && tenant && careEmailsAllowed(tenant)) {
      const locale = resolveLocale(getMarket(tenant.marketCountry).defaultLocale);
      const currency = subscription.currency as CurrencyCode;
      const shop = {
        name: tenant.displayName,
        contactEmail: tenant.contactEmail,
        contactPhone: tenant.contactPhone,
      };
      const url = myCareContractUrl(deps.appUrl, subscription.id);
      for (const to of recipients) {
        mails.push(
          carePriceChangeProposedEmail({
            locale,
            to,
            shop,
            numberLabel,
            before: formatMoney(before.perVisitMinor, currency, locale),
            after: formatMoney(after.perVisitMinor, currency, locale),
            url,
          }),
        );
      }
    }
    return { id: change.id, recipients: recipients.length, mails };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  await sendCarePriceMails(deps?.mailer, result.mails);
  return { id: result.id, recipients: result.recipients };
}

/** Il prezzo nuovo indicato, del contratto indicato, sotto il lock del contratto. */
async function lockedChangeTx(
  tx: TransactionClient,
  ctx: TenantContext,
  subscriptionId: string,
  changeId: string,
) {
  if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
  const [subscription, change] = await Promise.all([
    tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: { id: true, number: true, status: true },
    }),
    tx.carePriceChange.findFirst({
      where: { tenantId: ctx.tenantId, id: changeId, subscriptionId },
      select: { id: true, status: true, handledAt: true },
    }),
  ]);
  return subscription && change ? { subscription, change } : null;
}

/** «Ritira»: il prezzo mandato e non ancora deciso dal cliente non vale più. */
export async function withdrawCarePriceChange(
  ctx: TenantContext,
  subscriptionId: string,
  changeId: string,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId) || !isUuid(changeId)) throw new NotFoundError('CarePriceChange');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const locked = await lockedChangeTx(tx, ctx, subscriptionId, changeId);
    if (!locked) return false;
    if (locked.change.status !== 'PENDING') {
      throw new ConflictError('care_price_change_not_pending');
    }
    await withdrawPendingPriceChangeTx(tx, memberScope(ctx), locked.subscription, 'manual');
    return true;
  });
  if (!found) await notFound(ctx, 'CarePriceChange', changeId);
}

/** «Tieni il prezzo di prima»: il «no» del cliente è gestito; il contratto resta com'è. */
export async function keepCarePriceAfterDecline(
  ctx: TenantContext,
  subscriptionId: string,
  changeId: string,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId) || !isUuid(changeId)) throw new NotFoundError('CarePriceChange');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const locked = await lockedChangeTx(tx, ctx, subscriptionId, changeId);
    if (!locked) return false;
    if (locked.change.status !== 'DECLINED' || locked.change.handledAt !== null) {
      throw new ConflictError('care_price_change_not_declined');
    }
    await tx.carePriceChange.update({
      where: { id: locked.change.id, tenantId: ctx.tenantId },
      data: { handledAt: new Date(), handledById: ctx.userId },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.carePriceChangeKept,
      entityType: 'CarePriceChange',
      entityId: locked.change.id,
      metadata: { number: formatSubscriptionNumber(locked.subscription.number) },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'CarePriceChange', changeId);
}

/**
 * «Da gestire»: i contratti aperti con un «no» al prezzo nuovo ancora da gestire. Null per chi non
 * può fare niente (lo staff, senza `subscriptions:write`) o senza Floral Care nel piano.
 */
export async function countDeclinedCarePriceChanges(ctx: TenantContext): Promise<number | null> {
  requirePermission(ctx, 'subscriptions:read');
  if (!hasPermission(ctx, 'subscriptions:write')) return null;
  return withTenantContext(getDb(), ctx, async (tx) => {
    try {
      await requireEntitlement(ctx, 'floralCare', tx);
    } catch {
      return null;
    }
    return tx.carePriceChange.count({
      where: {
        tenantId: ctx.tenantId,
        status: 'DECLINED',
        handledAt: null,
        subscription: { status: { in: ['ACTIVE', 'PAUSED'] } },
      },
    });
  });
}

/**
 * Il lavoro di ogni giorno: applica un prezzo accettato dal cliente. Prima l'addebito del mese in
 * corso al prezzo vecchio, se la risposta è di questo mese (il prezzo vale dal mese dopo); poi il
 * prezzo esattamente come accettato, con una versione nuova. Un contratto chiuso o un prezzo
 * superato da «Aggiorna prezzo» non si applicano: il prezzo si ritira.
 */
export async function applyCarePriceChangeTx(
  tx: TransactionClient,
  job: JobScope,
  changeId: string,
): Promise<boolean> {
  const tenantId = job.tenantId;
  const scope = jobWriteScope(job);
  const target = await tx.carePriceChange.findFirst({
    where: { tenantId, id: changeId },
    select: { subscriptionId: true },
  });
  if (!target) return false;
  if (!(await lockSubscription(tx, tenantId, target.subscriptionId))) return false;
  const change = await tx.carePriceChange.findFirst({
    where: { tenantId, id: changeId, status: 'ACCEPTED' },
    select: { id: true, fromPriceVersion: true, answeredAt: true, after: true },
  });
  const subscription = await tx.customerSubscription.findFirst({
    where: { tenantId, id: target.subscriptionId, kind: 'CARE' },
    select: { id: true, number: true, status: true, priceVersion: true, perVisitMinor: true },
  });
  if (!change?.answeredAt || !subscription) return false;
  if (subscription.status !== 'ACTIVE' && subscription.status !== 'PAUSED') {
    await withdrawOpenPriceChangesTx(tx, scope, subscription);
    return false;
  }
  const after = parseCarePriceSnapshot(change.after);
  if (!after || subscription.priceVersion !== change.fromPriceVersion) {
    // Non dovrebbe succedere («Aggiorna prezzo» si ferma su un prezzo accettato): non si applica un
    // prezzo partito da un'altra versione.
    logger.warn({ changeId, subscriptionId: subscription.id }, 'prezzo accettato superato');
    await tx.carePriceChange.update({
      where: { id: change.id, tenantId },
      data: { status: 'WITHDRAWN' },
    });
    await recordJobAudit(tx, job, {
      action: AUDIT_ACTIONS.carePriceChangeWithdrawn,
      entityType: 'CarePriceChange',
      entityId: change.id,
      metadata: { number: formatSubscriptionNumber(subscription.number), reason: 'outdated' },
    });
    return false;
  }
  const answered = todayInTimeZone(job.timezone, change.answeredAt);
  const effective = carePriceChangeEffectiveMonth(answered);
  const catchUp = carePriceChangeCatchUpFirst(todayInTimeZone(job.timezone), effective);
  await writeContractPriceTx(tx, scope, subscription, after, { catchUp });
  await tx.carePriceChange.update({
    where: { id: change.id, tenantId },
    data: { status: 'APPLIED', appliedAt: new Date() },
  });
  await recordJobAudit(tx, job, {
    action: AUDIT_ACTIONS.carePriceChangeApplied,
    entityType: 'CarePriceChange',
    entityId: change.id,
    metadata: {
      number: formatSubscriptionNumber(subscription.number),
      priceVersion: subscription.priceVersion + 1,
      perVisitMinor: { from: subscription.perVisitMinor, to: after.perVisitMinor },
      effectiveMonth: `${effective.year}-${String(effective.month).padStart(2, '0')}`,
    },
  });
  return true;
}
