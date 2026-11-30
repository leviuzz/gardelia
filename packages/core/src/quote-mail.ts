/**
 * Email del preventivo (ADR-096): al cliente del banco, con il link per vederlo e accettarlo, e a
 * proprietari e gerenti quando il cliente lo accetta dal link. Come le email degli ordini (ADR-067):
 * i dati si leggono DENTRO la transazione che ha bloccato il preventivo, l'invio avviene DOPO il
 * commit. Lingua del mercato (es-MX), come le altre email degli ordini e dei preventivi.
 */
import type { TransactionClient } from '@floral/db';
import { formatMoney, formatQuoteNumber, type CurrencyCode } from '@floral/domain';
import { quoteAcceptedShopEmail, quoteSentEmail, type QuoteEmailLine } from './email-templates';
import { weeklyPlanSentenceEs } from './export/labels-es';
import type { EmailMessage } from './mailer';
import { managerEmailsTx, type OrderMailDeps } from './order-mail';
import { createPublicLinkToken, publicLinkUrl } from './public-links';
import { readQuoteWeeklyPlanTx } from './quote-weekly-plan-internals';

const LOCALE = 'es-MX';

/** Righe mostrate al massimo nell'email (le altre si vedono dal link). */
export const QUOTE_EMAIL_MAX_LINES = 20;

/** «7 de enero de 2027» (una data senza ora, salvata a mezzanotte UTC). */
function longDate(value: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(value);
}

/**
 * L'email del preventivo per il cliente del banco: `to` e il link pubblico già decisi da chi chiama
 * (che ha bloccato il preventivo, controllato i limiti e creato o riusato il link).
 */
export async function quoteCustomerMailTx(
  tx: TransactionClient,
  tenantId: string,
  quoteId: string,
  input: { readonly to: string; readonly linkId: string },
  deps: OrderMailDeps,
): Promise<EmailMessage> {
  const [quote, tenant, lines] = await Promise.all([
    tx.quote.findFirstOrThrow({
      where: { tenantId, id: quoteId },
      select: {
        id: true,
        number: true,
        currency: true,
        subtotalMinor: true,
        discountMinor: true,
        totalMinor: true,
        validUntil: true,
        notes: true,
        customer: { select: { displayName: true } },
      },
    }),
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { displayName: true, contactEmail: true },
    }),
    tx.quoteLine.findMany({
      where: { tenantId, quoteId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { description: true, quantity: true, lineTotalMinor: true },
    }),
  ]);
  const currency = quote.currency as CurrencyCode;
  const money = (minor: number) => formatMoney(minor, currency, LOCALE);
  const weekly = await readQuoteWeeklyPlanTx(tx, tenantId, quote);
  const shown: QuoteEmailLine[] = lines.slice(0, QUOTE_EMAIL_MAX_LINES).map((line) => ({
    description: line.description,
    quantity: line.quantity,
    totalLabel: money(line.lineTotalMinor),
  }));
  return quoteSentEmail({
    to: input.to,
    name: quote.customer.displayName,
    shopName: tenant.displayName,
    numberLabel: formatQuoteNumber(quote.number),
    lines: shown,
    moreLines: Math.max(lines.length - shown.length, 0),
    subtotalLabel: money(quote.subtotalMinor),
    discountLabel: quote.discountMinor > 0 ? money(quote.discountMinor) : null,
    totalLabel: money(quote.totalMinor),
    validUntilLabel: quote.validUntil ? longDate(quote.validUntil) : null,
    notes: quote.notes?.trim() ? quote.notes.trim() : null,
    weekly: weekly
      ? {
          planSentence: weeklyPlanSentenceEs(weekly),
          deliveryFeeLabel: weekly.deliveryFeeMinor > 0 ? money(weekly.deliveryFeeMinor) : null,
          perDeliveryLabel: money(weekly.perDeliveryTotalMinor),
        }
      : null,
    url: publicLinkUrl(
      deps.appUrl,
      'QUOTE',
      createPublicLinkToken(deps.secret, { tenantId, linkId: input.linkId }),
    ),
    replyTo: tenant.contactEmail,
  });
}

/**
 * Le email a proprietari e gerenti quando il cliente accetta dal link un preventivo del banco: solo
 * dalle fiorerie LIVE (mai dalle demo, come le altre email della fioreria), una per indirizzo.
 */
export async function shopQuoteAcceptedMailsTx(
  tx: TransactionClient,
  tenantId: string,
  quoteId: string,
  deps: OrderMailDeps,
): Promise<EmailMessage[]> {
  const [quote, tenant] = await Promise.all([
    tx.quote.findFirstOrThrow({
      where: { tenantId, id: quoteId },
      select: {
        id: true,
        number: true,
        currency: true,
        subtotalMinor: true,
        discountMinor: true,
        totalMinor: true,
        customer: { select: { displayName: true } },
      },
    }),
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { slug: true, displayName: true, mode: true },
    }),
  ]);
  if (tenant.mode !== 'LIVE') return [];
  const weekly = await readQuoteWeeklyPlanTx(tx, tenantId, quote);
  const currency = quote.currency as CurrencyCode;
  const totalLabel = formatMoney(
    weekly ? weekly.perDeliveryTotalMinor : quote.totalMinor,
    currency,
    LOCALE,
  );
  const url = deps.links.quote?.(tenant.slug, quote.id) ?? deps.appUrl;
  const emails = await managerEmailsTx(tx, tenantId);
  return emails.map((to) =>
    quoteAcceptedShopEmail({
      to,
      shopName: tenant.displayName,
      customerName: quote.customer.displayName,
      numberLabel: formatQuoteNumber(quote.number),
      totalLabel,
      weekly: weekly !== null,
      url,
    }),
  );
}
