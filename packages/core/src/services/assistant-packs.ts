/**
 * Marketplace M6-3b (ADR-085) — i pacchetti dell'Asistente de plantas chiesti dal cliente, lato
 * fioreria.
 *
 *  - Il cliente (chi vede i prezzi in Mi Floral Care) chiede il pacchetto del suo contratto
 *    (`requestMyAssistantPack`, solo con `app_portal_assistant_request`); qui la fioreria lo
 *    approva o lo rifiuta.
 *  - «Approva» (proprietario e gerente, `care:assistant` e `subscriptions:payments`): i crediti `PACK`
 *    escono dal saldo della fioreria (con il saldo che non basta niente cambia) e il prezzo va nel
 *    prossimo addebito come riga «Asistente de plantas». Lock della fioreria, poi del contratto: lo
 *    stesso ordine di «Dar créditos» e delle domande del mese.
 *  - «Rifiuta» con un motivo facoltativo che il cliente legge in Mi Floral Care (mai nell'email né
 *    nel registro).
 *  - Email a chi l'ha chiesto dopo il commit, solo dalle fiorerie LIVE.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  assistantPackDeclineSchema,
  assistantShopAvailable,
  careEmailsAllowed,
  formatMoney,
  formatSubscriptionNumber,
  getMarket,
  isUuid,
  resolveLocale,
  toFieldErrors,
  type CurrencyCode,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import { careAssistantPackAnsweredEmail } from '../care-email';
import type { TenantContext } from '../context';
import { ConflictError, ValidationError } from '../errors';
import { logger } from '../logger';
import type { EmailMessage, Mailer } from '../mailer';
import { requireEntitlement } from './billing';
import { lockShopAssistantCredits, shopAssistantCreditsTx } from './assistant-credits-internals';
import { lockSubscription } from './care-internals';
import { myCareContractUrl } from './care-message-internals';

export interface AssistantPackMailDeps {
  readonly mailer: Mailer;
  /** URL pubblico dell'app (APP_URL), per il link al contratto in Mi Floral Care. */
  readonly appUrl: string;
}

/** La richiesta in attesa nella card del contratto. */
export interface PendingAssistantPackDto {
  readonly id: string;
  readonly credits: number;
  readonly priceMinor: number;
  readonly createdAt: Date;
  /** Chi l'ha chiesta; null se ha eliminato il conto. */
  readonly requestedByName: string | null;
}

/** La richiesta in attesa di un contratto (al massimo una: indice unico parziale). */
export async function pendingAssistantPackTx(
  tx: TransactionClient,
  tenantId: string,
  subscriptionId: string,
): Promise<PendingAssistantPackDto | null> {
  const row = await tx.assistantCreditRequest.findFirst({
    where: { tenantId, subscriptionId, status: 'PENDING' },
    select: {
      id: true,
      credits: true,
      priceMinor: true,
      createdAt: true,
      requestedBy: { select: { name: true } },
    },
  });
  return row
    ? {
        id: row.id,
        credits: row.credits,
        priceMinor: row.priceMinor,
        createdAt: row.createdAt,
        requestedByName: row.requestedBy?.name ?? null,
      }
    : null;
}

/** Chi approva e rifiuta i pacchetti: chi dà i crediti e gestisce i soldi del contratto. */
export function canDecideAssistantPacks(ctx: TenantContext): boolean {
  return hasPermission(ctx, 'care:assistant') && hasPermission(ctx, 'subscriptions:payments');
}

interface DecidedPack {
  readonly subscriptionId: string;
  readonly numberLabel: string;
  readonly credits: number;
  readonly priceMinor: number;
  readonly currency: string;
  readonly customerId: string;
  readonly requestedByUserId: string | null;
}

/** La richiesta sotto i lock (fioreria e contratto), ancora in attesa e su un contratto aperto. */
async function lockPendingPackTx(
  tx: TransactionClient,
  ctx: TenantContext,
  requestId: string,
  options: { readonly shopLock: boolean },
) {
  const found = await tx.assistantCreditRequest.findFirst({
    where: { tenantId: ctx.tenantId, id: requestId },
    select: { subscriptionId: true },
  });
  if (!found) return null;
  if (options.shopLock) await lockShopAssistantCredits(tx, ctx.tenantId);
  await lockSubscription(tx, ctx.tenantId, found.subscriptionId);
  // Riletta dopo i lock: la richiesta del portale e le chiusure prendono lo stesso lock.
  const request = await tx.assistantCreditRequest.findFirstOrThrow({
    where: { tenantId: ctx.tenantId, id: requestId },
    select: {
      id: true,
      status: true,
      credits: true,
      priceMinor: true,
      requestedByUserId: true,
      subscription: {
        select: { id: true, number: true, status: true, currency: true, customerId: true },
      },
    },
  });
  if (request.status !== 'PENDING') throw new ConflictError('assistant_pack_not_pending');
  const contract = request.subscription;
  if (contract.status !== 'ACTIVE' && contract.status !== 'PAUSED') {
    throw new ConflictError('assistant_contract_closed');
  }
  return request;
}

function decidedOf(
  request: NonNullable<Awaited<ReturnType<typeof lockPendingPackTx>>>,
): DecidedPack {
  return {
    subscriptionId: request.subscription.id,
    numberLabel: formatSubscriptionNumber(request.subscription.number),
    credits: request.credits,
    priceMinor: request.priceMinor,
    currency: request.subscription.currency,
    customerId: request.subscription.customerId,
    requestedByUserId: request.requestedByUserId,
  };
}

/**
 * «Approva»: i crediti del pacchetto dal saldo della fioreria a questo contratto (`PACK`, con il
 * prezzo per il cliente: va nel prossimo addebito). Con il saldo che non basta niente cambia.
 */
export async function approveAssistantPack(
  ctx: TenantContext,
  requestId: string,
  deps: AssistantPackMailDeps | null,
): Promise<{ readonly credits: number }> {
  requirePermission(ctx, 'care:assistant');
  requirePermission(ctx, 'subscriptions:payments');
  if (!isUuid(requestId)) return notFound(ctx, 'AssistantCreditRequest', requestId);
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const request = await lockPendingPackTx(tx, ctx, requestId, { shopLock: true });
    if (!request) return null;
    const shop = await shopAssistantCreditsTx(tx, ctx.tenantId);
    if (assistantShopAvailable(shop.purchased, shop.allocated) < request.credits) {
      throw new ConflictError('assistant_shop_credits');
    }
    const allocation = await tx.assistantCreditAllocation.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId: request.subscription.id,
        kind: 'PACK',
        credits: request.credits,
        priceMinor: request.priceMinor,
        createdByUserId: ctx.userId,
      },
      select: { id: true },
    });
    await tx.assistantCreditRequest.update({
      where: { id: request.id, tenantId: ctx.tenantId },
      data: {
        status: 'APPROVED',
        decidedAt: new Date(),
        decidedByUserId: ctx.userId,
        allocationId: allocation.id,
      },
    });
    const decided = decidedOf(request);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careAssistantPackApproved,
      entityType: 'AssistantCreditRequest',
      entityId: request.id,
      metadata: {
        number: decided.numberLabel,
        count: decided.credits,
        priceMinor: decided.priceMinor,
      },
    });
    const mails = deps ? await packAnsweredMailsTx(tx, ctx, decided, true, deps) : [];
    return { decided, mails };
  });
  if (!result) return notFound(ctx, 'AssistantCreditRequest', requestId);
  await sendPackMails(deps?.mailer, result.mails);
  return { credits: result.decided.credits };
}

/** «Rifiuta», con un motivo facoltativo per il cliente (mai nel registro né nell'email). */
export async function declineAssistantPack(
  ctx: TenantContext,
  requestId: string,
  rawInput: unknown,
  deps: AssistantPackMailDeps | null,
): Promise<void> {
  requirePermission(ctx, 'care:assistant');
  // Gli stessi permessi di «Approva» e dei pulsanti (`canDecidePacks`): decide chi gestisce i soldi
  // del contratto (revisione di M6).
  requirePermission(ctx, 'subscriptions:payments');
  if (!isUuid(requestId)) return notFound(ctx, 'AssistantCreditRequest', requestId);
  const parsed = assistantPackDeclineSchema.safeParse(rawInput ?? {});
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { reason } = parsed.data;
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const request = await lockPendingPackTx(tx, ctx, requestId, { shopLock: false });
    if (!request) return null;
    await tx.assistantCreditRequest.update({
      where: { id: request.id, tenantId: ctx.tenantId },
      data: {
        status: 'DECLINED',
        decidedAt: new Date(),
        decidedByUserId: ctx.userId,
        declineReason: reason,
      },
    });
    const decided = decidedOf(request);
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careAssistantPackDeclined,
      entityType: 'AssistantCreditRequest',
      entityId: request.id,
      metadata: {
        number: decided.numberLabel,
        count: decided.credits,
        withReason: reason !== null,
      },
    });
    const mails = deps ? await packAnsweredMailsTx(tx, ctx, decided, false, deps) : [];
    return { mails };
  });
  if (!result) return notFound(ctx, 'AssistantCreditRequest', requestId);
  await sendPackMails(deps?.mailer, result.mails);
}

/** «Da gestire»: le richieste di pacchetti in attesa sui contratti aperti (chi le decide). */
export async function countPendingAssistantPacks(ctx: TenantContext): Promise<number | null> {
  requirePermission(ctx, 'subscriptions:read');
  if (!canDecideAssistantPacks(ctx)) return null;
  return withTenantContext(getDb(), ctx, async (tx) => {
    try {
      await requireEntitlement(ctx, 'floralCare', tx);
    } catch {
      return null;
    }
    return tx.assistantCreditRequest.count({
      where: {
        tenantId: ctx.tenantId,
        status: 'PENDING',
        subscription: { status: { in: ['ACTIVE', 'PAUSED'] } },
      },
    });
  });
}

/**
 * L'email a chi ha chiesto il pacchetto, se ha ancora il conto e l'accesso con i prezzi (la
 * fioreria LIVE). Nella lingua del mercato, come le altre email di Floral Care al cliente.
 */
async function packAnsweredMailsTx(
  tx: TransactionClient,
  ctx: TenantContext,
  pack: DecidedPack,
  approved: boolean,
  deps: AssistantPackMailDeps,
): Promise<EmailMessage[]> {
  if (!pack.requestedByUserId) return [];
  const [tenant, access] = await Promise.all([
    tx.tenant.findUnique({
      where: { id: ctx.tenantId },
      select: {
        displayName: true,
        mode: true,
        status: true,
        marketCountry: true,
        contactEmail: true,
        contactPhone: true,
      },
    }),
    tx.carePortalAccess.findFirst({
      where: {
        tenantId: ctx.tenantId,
        customerId: pack.customerId,
        userId: pack.requestedByUserId,
        revokedAt: null,
        canSeeMoney: true,
        OR: [{ subscriptionId: pack.subscriptionId }, { subscriptionId: null }],
      },
      select: { user: { select: { email: true } } },
    }),
  ]);
  if (!tenant || !careEmailsAllowed(tenant) || !access) return [];
  const locale = resolveLocale(getMarket(tenant.marketCountry).defaultLocale);
  return [
    careAssistantPackAnsweredEmail({
      locale,
      to: access.user.email,
      shop: {
        name: tenant.displayName,
        contactEmail: tenant.contactEmail,
        contactPhone: tenant.contactPhone,
      },
      numberLabel: pack.numberLabel,
      approved,
      credits: pack.credits,
      price: formatMoney(pack.priceMinor, pack.currency as CurrencyCode, locale),
      url: myCareContractUrl(deps.appUrl, pack.subscriptionId),
    }),
  ];
}

/** Dopo il commit: le email non fanno mai fallire la decisione (è già nell'app). */
async function sendPackMails(
  mailer: Mailer | undefined,
  mails: readonly EmailMessage[],
): Promise<void> {
  if (!mailer) return;
  for (const mail of mails) {
    try {
      await mailer.send(mail);
    } catch (error) {
      logger.error({ err: error, category: mail.category }, 'email del pacchetto non inviata');
    }
  }
}
