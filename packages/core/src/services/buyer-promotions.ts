/**
 * «Promociones de tus florerías» in «Mi cuenta» (M8-1, ADR-094): le fiorerie che possono mandare
 * promozioni alla persona (un loro cliente attivo con la sua email verificata ha il consenso) e
 * «Ya no quiero promociones de {florería}».
 *
 * L'elenco viene da `app_buyer_shop_consents()` (DEFINER: la persona solo dal contesto, solo la
 * fioreria, mai i dati del cliente). Il «no» passa prima da lì (la fioreria deve esserci), poi si
 * scrive nel contesto di quella fioreria con la persona come autore, con i filtri espliciti, solo
 * sui clienti attivi con la sua email: come il link dell'email (ADR-047), ma dal conto. Non si
 * riaccende da qui: il consenso torna con la casella di un ordine o dalla fioreria.
 */
import { getDb, withTenantContext, withUserContext } from '@floral/db';
import { AUDIT_ACTIONS, isUuid } from '@floral/domain';
import type { RequestMeta } from '../context';
import { activeCustomerIdsWithEmailTx } from '../customer-email';
import { logger } from '../logger';
import type { BuyerContext } from './buyer-account';

export interface BuyerShopPromotionDto {
  /** L'indirizzo della vetrina (`/f/<slug>`) e il nome della fioreria. */
  readonly shopSlug: string;
  readonly shopName: string;
  /** Da quando la fioreria ha il consenso ("AAAA-MM-GGTHH:MM:SSZ"), il più vecchio. */
  readonly since: string | null;
}

interface ConsentRow {
  readonly tenant_id: string;
  readonly shop_slug: string;
  readonly shop_name: string;
  readonly consent_at: Date | null;
}

function assertBuyer(ctx: BuyerContext): void {
  if (!isUuid(ctx.userId)) throw new TypeError('BuyerContext senza un utente valido');
}

async function consentRows(userId: string): Promise<ConsentRow[]> {
  return withUserContext(
    getDb(),
    userId,
    (tx) =>
      tx.$queryRaw<ConsentRow[]>`
      SELECT tenant_id, shop_slug, shop_name, consent_at FROM app_buyer_shop_consents()`,
  );
}

/** Le fiorerie che possono mandare promozioni alla persona, per nome. */
export async function listBuyerShopPromotions(
  ctx: BuyerContext,
): Promise<readonly BuyerShopPromotionDto[]> {
  assertBuyer(ctx);
  const rows = await consentRows(ctx.userId);
  return rows.map((row) => ({
    shopSlug: row.shop_slug,
    shopName: row.shop_name,
    since: row.consent_at ? row.consent_at.toISOString() : null,
  }));
}

/**
 * «Ya no quiero promociones de {florería}»: il consenso si spegne su tutti i clienti attivi della
 * fioreria con l'email della persona. Idempotente: una fioreria che non c'è (o non più) non è un
 * errore e non rivela niente (`false`).
 */
export async function stopBuyerShopPromotions(
  ctx: BuyerContext,
  rawSlug: unknown,
  options: { readonly request?: RequestMeta } = {},
): Promise<boolean> {
  assertBuyer(ctx);
  const slug = typeof rawSlug === 'string' ? rawSlug.trim() : '';
  if (!slug) return false;
  const shop = (await consentRows(ctx.userId)).find((row) => row.shop_slug === slug);
  if (!shop) return false;
  const tenantId = shop.tenant_id;
  const stopped = await withTenantContext(getDb(), { tenantId, userId: ctx.userId }, async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: ctx.userId },
      select: { email: true, emailVerified: true },
    });
    if (!user?.emailVerified) return 0;
    // La stessa email e solo quella (niente ILIKE: «_» e «%» spegnerebbero il consenso di altri).
    const customers = (
      await activeCustomerIdsWithEmailTx(tx, tenantId, user.email, { withMarketingConsent: true })
    ).map((id) => ({ id }));
    for (const customer of customers) {
      await tx.customer.update({
        where: { tenantId_id: { tenantId, id: customer.id } },
        data: { marketingConsent: false, marketingConsentAt: null, marketingConsentSource: null },
      });
      // Nell'attività della fioreria, come il link dell'email: chi (la persona) e da dove.
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: ctx.userId,
          action: AUDIT_ACTIONS.customerUnsubscribed,
          entityType: 'Customer',
          entityId: customer.id,
          metadata: { via: 'buyer_account' },
          requestId: options.request?.requestId ?? null,
          ipAddress: options.request?.ipAddress ?? null,
        },
      });
    }
    return customers.length;
  });
  if (stopped > 0) logger.info({ tenantId, customers: stopped }, 'promozioni tolte dal conto');
  return stopped > 0;
}
