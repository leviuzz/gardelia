/**
 * Floral Care, blocco 6b (ADR-085) — l'Asistente de plantas, lato fioreria: i crediti.
 *
 *  - L'assistente è per i clienti della fioreria, in Mi Floral Care (`my-plant-assistant.ts`); il
 *    fiorista non lo consulta (founder, 25/11: sa quello che fa).
 *  - La fioreria compra crediti da Gardelia come quelli delle immagini (WhatsApp, poi l'accredito
 *    della piattaforma: `AiCreditGrant` con `PLANT_ASSISTANT`) e li dà ai suoi contratti quando
 *    vuole («Dar créditos»: proprietario e gerente, perché costano soldi alla fioreria). Come li
 *    rivende ai suoi clienti lo decide lei.
 *  - 1 credito = 1 risposta riuscita del cliente. Saldi calcolati, mai contatori: fioreria =
 *    comprati − dati ai contratti (resi compresi); contratto = dati − risposte − riserve in corso.
 *    A fine contratto i crediti non usati tornano alla fioreria (`returnAssistantCreditsTx`).
 *  - La fioreria vede quante risposte usa un contratto, non le domande del cliente: le vede solo se
 *    il cliente le manda con «Enviar a la florería» (un messaggio del filo).
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  assistantContractAvailable,
  assistantCreditGiveSchema,
  assistantShopAvailable,
  addCarePeriods,
  careAssistantMonthDue,
  careAssistantOfferColumns,
  careAssistantOfferOf,
  careAssistantOfferSchema,
  careNoticeSchema,
  carePeriodOf,
  formatSubscriptionNumber,
  isUuid,
  toFieldErrors,
  todayInTimeZone,
  type CareAssistantOffer,
} from '@floral/domain';
import { getPlantAssistants } from '../ai/plant-assistant';
import {
  canDecideAssistantPacks,
  pendingAssistantPackTx,
  type PendingAssistantPackDto,
} from './assistant-packs';
import { notFound, recordAudit } from '../audit';
import { hasPermission, requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { logger } from '../logger';
import { memberScope } from '../scope';
import { requireEntitlement } from './billing';
import { dbDate, loadCareSettings, lockSubscription, requireCareSettings } from './care-internals';
import { dateToParts } from './quote-internals';
import {
  cancelPendingAssistantPacksTx,
  contractAssistantCreditsTx,
  grantMonthlyAssistantCreditsTx,
  lockShopAssistantCredits,
  shopAssistantCreditsTx,
} from './assistant-credits-internals';

export type { AssistantSpeciesDto } from './plant-assistant-internals';

/** L'assistente è configurato: senza, l'interfaccia non lo mostra (niente funzioni finte). */
export function isPlantAssistantAvailable(): boolean {
  return getPlantAssistants() !== null;
}

/**
 * M6-3: l'offerta della fioreria ai clienti (Impostazioni → Floral Care), se c'è e se l'assistente
 * di Gardelia è acceso: senza, non si sceglie nei contratti né in vetrina.
 */
export async function careAssistantOfferTx(
  tx: TransactionClient,
  tenantId: string,
): Promise<CareAssistantOffer | null> {
  if (!isPlantAssistantAvailable()) return null;
  const settings = await loadCareSettings(tx, tenantId);
  return settings ? careAssistantOfferOf(settings) : null;
}

/** Ajustes → Floral Care: i crediti della fioreria. */
export interface AssistantCreditsPanelDto {
  /** L'assistente è configurato (altrimenti la card dice che non è ancora attivo). */
  readonly available: boolean;
  /** Assistente finto di sviluppo e test: l'interfaccia lo dice. */
  readonly simulated: boolean;
  /** Comprati da Gardelia. */
  readonly purchased: number;
  /** Dati ai contratti, meno quelli tornati a fine contratto. */
  readonly allocated: number;
  /** Ancora da dare. */
  readonly remaining: number;
  /** Proprietario e gerente danno i crediti. */
  readonly canGive: boolean;
  /** M6-3: l'offerta ai clienti salvata (anche con l'assistente spento, per cambiarla). */
  readonly offer: CareAssistantOffer | null;
  readonly canEditOffer: boolean;
  /** Contratti attivi con l'assistente. */
  readonly contractsWithAssistant: number;
  /** Di questi, quanti non hanno ancora le domande di questo mese (di solito: saldo finito). */
  readonly monthlyMissing: number;
}

export async function getAssistantCreditsPanel(
  ctx: TenantContext,
): Promise<AssistantCreditsPanelDto> {
  requirePermission(ctx, 'subscriptions:read');
  const assistants = getPlantAssistants();
  return withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const period = carePeriodOf(todayInTimeZone(ctx.timezone));
    const withAssistant = {
      tenantId: ctx.tenantId,
      status: 'ACTIVE',
      assistantEnabled: true,
    } as const;
    const [shop, settings, contractsWithAssistant, monthlyMissing] = await Promise.all([
      shopAssistantCreditsTx(tx, ctx.tenantId),
      loadCareSettings(tx, ctx.tenantId),
      tx.customerSubscription.count({ where: withAssistant }),
      tx.customerSubscription.count({
        where: {
          ...withAssistant,
          // Solo i contratti in corso questo mese (`careAssistantMonthDue`, revisione di M6): uno che
          // parte il mese dopo o è finito prima non aspetta le domande.
          startDate: { lt: dbDate(addCarePeriods(period, 1)) },
          OR: [{ endDate: null }, { endDate: { gte: dbDate(period) } }],
          assistantCreditAllocations: { none: { kind: 'MONTHLY', period: dbDate(period) } },
        },
      }),
    ]);
    return {
      available: assistants !== null,
      simulated: assistants?.main.simulated ?? false,
      purchased: shop.purchased,
      allocated: shop.allocated,
      remaining: assistantShopAvailable(shop.purchased, shop.allocated),
      canGive: hasPermission(ctx, 'care:assistant'),
      offer: settings ? careAssistantOfferOf(settings) : null,
      canEditOffer: hasPermission(ctx, 'subscriptions:write') && settings !== null,
      contractsWithAssistant,
      monthlyMissing: assistants ? monthlyMissing : 0,
    };
  });
}

/**
 * «La tua offerta» (Impostazioni → Floral Care): domande comprese ogni mese, canone, pacchetto.
 * Vale per i contratti nuovi: quelli confermati tengono l'offerta copiata (ADR-082).
 */
export async function updateCareAssistantOffer(
  ctx: TenantContext,
  rawInput: unknown,
): Promise<CareAssistantOffer | null> {
  requirePermission(ctx, 'subscriptions:write');
  const parsed = careAssistantOfferSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const offer = parsed.data;
  await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    await requireCareSettings(tx, ctx.tenantId);
    await tx.careSettings.update({
      where: { tenantId: ctx.tenantId },
      data: careAssistantOfferColumns(offer),
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careAssistantOfferUpdated,
      entityType: 'CareSettings',
      entityId: ctx.tenantId,
      metadata: {
        offered: offer !== null,
        ...(offer
          ? {
              monthlyCredits: offer.monthlyCredits,
              monthlyFeeMinor: offer.monthlyFeeMinor,
              packCredits: offer.pack?.credits ?? null,
              packPriceMinor: offer.pack?.priceMinor ?? null,
            }
          : {}),
      },
    });
  });
  return offer;
}

/**
 * M6-3: le domande di questo mese a un contratto appena acceso (conferma, prenotazione accettata,
 * «Attiva l'assistente»), in una transazione sua dopo quella del contratto: il lock della fioreria
 * viene prima di quello del contratto. Se qualcosa va storto le riprova il lavoro di ogni giorno.
 */
export async function grantAssistantMonthNow(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<void> {
  if (!isPlantAssistantAvailable()) return;
  try {
    await withTenantContext(getDb(), ctx, (tx) =>
      grantMonthlyAssistantCreditsTx(
        tx,
        memberScope(ctx),
        subscriptionId,
        carePeriodOf(todayInTimeZone(ctx.timezone)),
      ),
    );
  } catch (error) {
    logger.warn({ err: error, subscriptionId }, "domande del mese dell'assistente non date");
  }
}

/** La card «Asistente de plantas» della pagina del contratto. */
export interface ContractAssistantCreditsDto {
  readonly available: boolean;
  readonly simulated: boolean;
  /** Dati dalla fioreria. */
  readonly given: number;
  /** Tornati alla fioreria a fine contratto. */
  readonly returned: number;
  /** Risposte riuscite del cliente. */
  readonly used: number;
  /** Ancora usabili dal cliente. */
  readonly remaining: number;
  readonly lastUsedAt: Date | null;
  /** Il contratto è attivo o in pausa: si possono dare crediti. */
  readonly open: boolean;
  /** I crediti della fioreria ancora da dare. */
  readonly shopRemaining: number;
  readonly canGive: boolean;
  /** Qualcuno del cliente entra in Mi Floral Care per questo contratto (senza, i crediti non servono). */
  readonly hasPortalAccess: boolean;
  /** M6-3: i crediti per tipo (regalati, del mese, dei pacchetti). */
  readonly gifts: number;
  readonly monthly: number;
  readonly packs: number;
  /** L'assistente nel contratto, con l'offerta copiata. */
  readonly enabled: boolean;
  readonly offer: CareAssistantOffer | null;
  /**
   * Le domande di questo mese spettano al contratto (attivo, con l'assistente, mese dentro le sue
   * date) ma non sono arrivate: il saldo della fioreria non bastava (il lavoro riprova).
   */
  readonly monthlyMissing: boolean;
  /** L'offerta di oggi delle Impostazioni, che «Attiva l'assistente» copierebbe. */
  readonly shopOffer: CareAssistantOffer | null;
  /** Proprietario e gerente accendono e tolgono l'assistente su un contratto attivo. */
  readonly canToggle: boolean;
  /** M6-3b: il pacchetto chiesto dal cliente, in attesa (al massimo uno). */
  readonly pendingPack: PendingAssistantPackDto | null;
  /** Proprietario e gerente lo approvano o lo rifiutano. */
  readonly canDecidePacks: boolean;
}

export async function getContractAssistantCredits(
  ctx: TenantContext,
  subscriptionId: string,
): Promise<ContractAssistantCreditsDto> {
  requirePermission(ctx, 'subscriptions:read');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const assistants = getPlantAssistants();
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    const contract = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: {
        status: true,
        customerId: true,
        startDate: true,
        endDate: true,
        assistantEnabled: true,
        assistantMonthlyCredits: true,
        assistantMonthlyFeeMinor: true,
        assistantPackCredits: true,
        assistantPackPriceMinor: true,
      },
    });
    if (!contract) return null;
    const period = carePeriodOf(todayInTimeZone(ctx.timezone));
    const startDate = dateToParts(contract.startDate);
    const monthDue =
      startDate !== null &&
      careAssistantMonthDue({ startDate, endDate: dateToParts(contract.endDate) }, period);
    const [credits, shop, accesses, thisMonth, shopOffer, pendingPack] = await Promise.all([
      contractAssistantCreditsTx(tx, ctx.tenantId, subscriptionId),
      shopAssistantCreditsTx(tx, ctx.tenantId),
      tx.carePortalAccess.count({
        where: {
          tenantId: ctx.tenantId,
          customerId: contract.customerId,
          revokedAt: null,
          OR: [{ subscriptionId }, { subscriptionId: null }],
        },
      }),
      tx.assistantCreditAllocation.count({
        where: { tenantId: ctx.tenantId, subscriptionId, kind: 'MONTHLY', period: dbDate(period) },
      }),
      careAssistantOfferTx(tx, ctx.tenantId),
      pendingAssistantPackTx(tx, ctx.tenantId, subscriptionId),
    ]);
    return { contract, credits, shop, accesses, thisMonth, monthDue, shopOffer, pendingPack };
  });
  if (!found) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  const { contract, credits, shop } = found;
  return {
    available: assistants !== null,
    simulated: assistants?.main.simulated ?? false,
    given: credits.given,
    returned: credits.returned,
    used: credits.used,
    remaining: assistantContractAvailable(
      credits.given - credits.returned,
      credits.used,
      credits.held,
    ),
    lastUsedAt: credits.lastUsedAt,
    open: contract.status === 'ACTIVE' || contract.status === 'PAUSED',
    shopRemaining: assistantShopAvailable(shop.purchased, shop.allocated),
    canGive: hasPermission(ctx, 'care:assistant'),
    hasPortalAccess: found.accesses > 0,
    gifts: credits.gifts,
    monthly: credits.monthly,
    packs: credits.packs,
    enabled: contract.assistantEnabled,
    offer: contract.assistantEnabled ? careAssistantOfferOf(contract) : null,
    monthlyMissing:
      assistants !== null &&
      contract.status === 'ACTIVE' &&
      contract.assistantEnabled &&
      found.monthDue &&
      found.thisMonth === 0,
    shopOffer: found.shopOffer,
    canToggle: hasPermission(ctx, 'subscriptions:write') && contract.status === 'ACTIVE',
    pendingPack: found.pendingPack,
    canDecidePacks:
      canDecideAssistantPacks(ctx) &&
      (contract.status === 'ACTIVE' || contract.status === 'PAUSED'),
  };
}

/**
 * M6-3 «Attiva l'assistente» su un contratto confermato: copia l'offerta di oggi; le domande del
 * mese arrivano subito dopo (`grantAssistantMonthNow`). Il cliente pagherà il canone: serve «Sì, ho
 * avvisato il cliente».
 */
export async function enableContractAssistant(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  if (!careNoticeSchema.parse(rawInput ?? {}).customerNotified) {
    throw new ValidationError({ customerNotified: 'care_notice_required' });
  }
  const done = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return false;
    const contract = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: { number: true, status: true, assistantEnabled: true },
    });
    if (!contract) return false;
    if (contract.status !== 'ACTIVE') throw new ConflictError('assistant_contract_closed');
    if (contract.assistantEnabled) return true;
    const offer = await careAssistantOfferTx(tx, ctx.tenantId);
    if (!offer) throw new ConflictError('assistant_not_offered');
    await tx.customerSubscription.update({
      where: { id: subscriptionId, tenantId: ctx.tenantId },
      data: { assistantEnabled: true, ...careAssistantOfferColumns(offer) },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionAssistantEnabled,
      entityType: 'CustomerSubscription',
      entityId: subscriptionId,
      metadata: {
        number: formatSubscriptionNumber(contract.number),
        monthlyCredits: offer.monthlyCredits,
        monthlyFeeMinor: offer.monthlyFeeMinor,
        customerNotified: true,
      },
    });
    return true;
  });
  if (!done) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  await grantAssistantMonthNow(ctx, subscriptionId);
}

/**
 * M6-3 «Togli l'assistente»: dal mese dopo niente domande né canone; i crediti rimasti restano fino
 * alla fine del contratto (poi tornano alla fioreria). Con «Sì, ho avvisato il cliente».
 */
export async function disableContractAssistant(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'subscriptions:write');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  if (!careNoticeSchema.parse(rawInput ?? {}).customerNotified) {
    throw new ValidationError({ customerNotified: 'care_notice_required' });
  }
  const done = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return false;
    const contract = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: { number: true, status: true, assistantEnabled: true },
    });
    if (!contract) return false;
    if (!contract.assistantEnabled) return true;
    if (contract.status !== 'ACTIVE') throw new ConflictError('assistant_contract_closed');
    await tx.customerSubscription.update({
      where: { id: subscriptionId, tenantId: ctx.tenantId },
      data: { assistantEnabled: false, ...careAssistantOfferColumns(null) },
    });
    const number = formatSubscriptionNumber(contract.number);
    // M6-3b: senza l'assistente il pacchetto del contratto non c'è più.
    const packsCancelled = await cancelPendingAssistantPacksTx(
      tx,
      memberScope(ctx),
      subscriptionId,
      number,
    );
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.subscriptionAssistantDisabled,
      entityType: 'CustomerSubscription',
      entityId: subscriptionId,
      metadata: {
        number,
        customerNotified: true,
        ...(packsCancelled > 0 ? { packsCancelled } : {}),
      },
    });
    return true;
  });
  if (!done) return notFound(ctx, 'CustomerSubscription', subscriptionId);
}

/**
 * «Dar créditos»: crediti della fioreria a un contratto attivo o in pausa, fino al saldo della
 * fioreria. Il lock per fioreria mette in fila due «Dar créditos» insieme (mai sotto zero).
 */
export async function giveAssistantCredits(
  ctx: TenantContext,
  subscriptionId: string,
  rawInput: unknown,
): Promise<{ readonly given: number; readonly shopRemaining: number }> {
  requirePermission(ctx, 'care:assistant');
  if (!isUuid(subscriptionId)) throw new NotFoundError('CustomerSubscription');
  const parsed = assistantCreditGiveSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { credits } = parsed.data;
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    await lockShopAssistantCredits(tx, ctx.tenantId);
    if (!(await lockSubscription(tx, ctx.tenantId, subscriptionId))) return null;
    const contract = await tx.customerSubscription.findFirst({
      where: { tenantId: ctx.tenantId, id: subscriptionId, kind: 'CARE' },
      select: { number: true, status: true },
    });
    if (!contract) return null;
    if (contract.status !== 'ACTIVE' && contract.status !== 'PAUSED') {
      throw new ConflictError('assistant_contract_closed');
    }
    const shop = await shopAssistantCreditsTx(tx, ctx.tenantId);
    const available = assistantShopAvailable(shop.purchased, shop.allocated);
    if (credits > available) throw new ConflictError('assistant_shop_credits');
    await tx.assistantCreditAllocation.create({
      data: {
        tenantId: ctx.tenantId,
        subscriptionId,
        kind: 'GIVE',
        credits,
        createdByUserId: ctx.userId,
      },
      select: { id: true },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.careAssistantCreditsGiven,
      entityType: 'CustomerSubscription',
      entityId: subscriptionId,
      metadata: { number: formatSubscriptionNumber(contract.number), count: credits },
    });
    return { given: credits, shopRemaining: available - credits };
  });
  if (!result) return notFound(ctx, 'CustomerSubscription', subscriptionId);
  return result;
}
