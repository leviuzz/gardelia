/**
 * «Fiori ogni settimana» nel preventivo (marketplace M7-1, ADR-095): la scheda «Ogni settimana» con
 * giorno, fascia, da quando, per quanto, consegna o ritiro e il costo di ogni consegna. Chi compra
 * accetta voci e piano insieme; il preventivo vale per una consegna e si ripete uguale ogni
 * settimana (PROPOSTO). Accettato, diventa un abbonamento («Crea l'abbonamento»), mai un ordine.
 *
 *  - Si cambia solo in bozza (`quotes:write`), con Floral Care nel piano: gli abbonamenti dei
 *    clienti sono nel Profesional (D-23; nella fase di prova tutto acceso, D-29).
 *  - Il piano si controlla con le regole di oggi della fioreria (giorni chiusi, chiusure, fasce del
 *    giorno) quando si salva e di nuovo quando si invia.
 *  - Un preventivo di una richiesta blocca prima la richiesta, poi il preventivo (ordine dei lock di
 *    M5-2). Nel registro numeri e scelte, mai indirizzi o testi.
 */
import { getDb, withTenantContext } from '@floral/db';
import {
  AUDIT_ACTIONS,
  formatQuoteNumber,
  isQuoteEditable,
  isUuid,
  toFieldErrors,
  todayInTimeZone,
  weeklyPlanSchema,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { weeklyPlanProblemTx } from '../quote-weekly-plan-internals';
import { lockRequestOfQuoteTx } from '../service-request-thread-internals';
import { requireEntitlement } from './billing';
import { lockQuote, partsToDate } from './quote-internals';

/**
 * «Si ripete ogni settimana» / la scheda «Ogni settimana»: salva (o cambia) il piano di un
 * preventivo in bozza. Un problema con le regole di oggi torna sul campo giusto del modulo.
 */
export async function saveQuoteWeeklyPlan(
  ctx: TenantContext,
  quoteId: string,
  rawInput: unknown,
): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const parsed = weeklyPlanSchema(ctx.currency).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const plan = parsed.data;

  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'floralCare', tx);
    await lockRequestOfQuoteTx(tx, ctx.tenantId, quoteId);
    const quote = await lockQuote(tx, ctx, quoteId);
    if (!quote) return false;
    if (!isQuoteEditable(quote.status)) throw new ConflictError('quote_not_editable');
    // Un preventivo di Floral Care (un extra del contratto, ADR-078) non si ripete ogni settimana.
    if (quote.subscriptionId) throw new ConflictError('quote_weekly_care_quote');
    const problem = await weeklyPlanProblemTx(
      tx,
      ctx.tenantId,
      plan,
      todayInTimeZone(ctx.timezone),
    );
    if (problem) throw new ValidationError({ [problem.field]: problem.code });
    const data = {
      weekday: plan.weekday,
      windowStartMinutes: plan.window?.start ?? null,
      windowEndMinutes: plan.window?.end ?? null,
      startDate: partsToDate(plan.startDate),
      duration: plan.duration,
      fulfillmentMode: plan.mode,
      deliveryFeeMinor: plan.deliveryFeeMinor,
    };
    const existing = await tx.quoteWeeklyPlan.findUnique({
      where: { tenantId_quoteId: { tenantId: ctx.tenantId, quoteId: quote.id } },
      select: { quoteId: true },
    });
    await tx.quoteWeeklyPlan.upsert({
      where: { tenantId_quoteId: { tenantId: ctx.tenantId, quoteId: quote.id } },
      create: { tenantId: ctx.tenantId, quoteId: quote.id, ...data },
      update: data,
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.quoteWeeklyPlanSaved,
      entityType: 'Quote',
      entityId: quote.id,
      metadata: {
        number: formatQuoteNumber(quote.number),
        weekday: plan.weekday,
        duration: plan.duration,
        mode: plan.mode,
        deliveryFeeMinor: plan.deliveryFeeMinor,
        created: existing === null,
      },
    });
    return true;
  });
  if (!found) await notFound(ctx, 'Quote', quoteId);
}

/** Toglie il piano: il preventivo torna a valere per un ordine solo. */
export async function removeQuoteWeeklyPlan(ctx: TenantContext, quoteId: string): Promise<void> {
  requirePermission(ctx, 'quotes:write');
  if (!isUuid(quoteId)) throw new NotFoundError('Quote');
  const found = await withTenantContext(getDb(), ctx, async (tx) => {
    await lockRequestOfQuoteTx(tx, ctx.tenantId, quoteId);
    const quote = await lockQuote(tx, ctx, quoteId);
    if (!quote) return false;
    if (!isQuoteEditable(quote.status)) throw new ConflictError('quote_not_editable');
    const removed = await tx.quoteWeeklyPlan.deleteMany({
      where: { tenantId: ctx.tenantId, quoteId: quote.id },
    });
    if (removed.count > 0) {
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.quoteWeeklyPlanRemoved,
        entityType: 'Quote',
        entityId: quote.id,
        metadata: { number: formatQuoteNumber(quote.number) },
      });
    }
    return true;
  });
  if (!found) await notFound(ctx, 'Quote', quoteId);
}
