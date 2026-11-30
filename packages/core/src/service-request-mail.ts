/**
 * Email delle richieste di servizi della vetrina (M5, ADR-089), nella lingua del mercato (ADR-042):
 * a chi compra (ricevuta, la fioreria non può) e a proprietari e gerenti (nuova, annullata da chi
 * l'ha fatta). Come per gli ordini online, i dati si raccolgono DENTRO la transazione e l'invio
 * avviene DOPO il commit (`sendOrderMails`), senza mai far fallire l'operazione. Mai il messaggio di
 * chi compra né l'indirizzo intero: si leggono nell'app.
 */
import type { TransactionClient } from '@floral/db';
import {
  formatMoney,
  formatQuoteNumber,
  formatServiceRequestNumber,
  storefrontServiceDisplayName,
  type CurrencyCode,
  type StorefrontServiceKind,
} from '@floral/domain';
import {
  careBookingAcceptedEmail,
  careBookingProposalAnsweredShopEmail,
  careBookingProposalEmail,
  newServiceRequestShopEmail,
  serviceQuoteAnsweredShopEmail,
  serviceQuoteSentEmail,
  serviceRequestCancelledShopEmail,
  serviceRequestDeclinedEmail,
  serviceRequestMessageForBuyerEmail,
  serviceRequestMessageForShopEmail,
  serviceRequestReceivedEmail,
  type ServiceRequestEmailFacts,
} from './email-templates';
import type { EmailMessage } from './mailer';
import { buyerNameTx, managerEmailsTx, type OrderMailDeps } from './order-mail';
import { weeklyPlanSentenceEs } from './export/labels-es';
import { readQuoteWeeklyPlanTx } from './quote-weekly-plan-internals';

const LOCALE = 'es-MX';

async function requestFactsTx(tx: TransactionClient, tenantId: string, requestId: string) {
  const [request, tenant] = await Promise.all([
    tx.serviceRequest.findFirst({
      where: { tenantId, id: requestId },
      select: {
        id: true,
        number: true,
        kind: true,
        buyerUserId: true,
        preferredDate: true,
        neighborhood: true,
        city: true,
        declineReason: true,
        service: { select: { kind: true, name: true } },
      },
    }),
    tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { displayName: true, slug: true, contactEmail: true },
    }),
  ]);
  if (!request) return null;
  const facts: ServiceRequestEmailFacts = {
    shopName: tenant.displayName,
    numberLabel: formatServiceRequestNumber(request.number),
    serviceName: storefrontServiceDisplayName({
      kind: request.service.kind as StorefrontServiceKind,
      name: request.service.name,
    }),
  };
  return { request, tenant, facts };
}

/** La pagina della richiesta nel conto di chi compra, o «Mi cuenta» se il web non la passa. */
function buyerRequestUrl(requestId: string, deps: OrderMailDeps): string {
  return deps.links.buyerServiceRequest?.(requestId) ?? deps.links.account;
}

function shopRequestUrl(tenantSlug: string, requestId: string, deps: OrderMailDeps): string {
  return deps.links.serviceRequest?.(tenantSlug, requestId) ?? deps.appUrl;
}

/** «sábado 20 de diciembre» (la data è un giorno del calendario, senza ora). */
function dateLabel(date: Date | null): string | null {
  if (!date) return null;
  return new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(date);
}

/** L'email per chi ha fatto la richiesta, o null se ha eliminato il conto. */
export async function buyerServiceRequestMailTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  kind: 'received' | 'declined',
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found?.request.buyerUserId) return null;
  const buyer = await tx.user.findUnique({
    where: { id: found.request.buyerUserId },
    select: { name: true, email: true },
  });
  if (!buyer) return null;
  const common = {
    to: buyer.email,
    name: buyer.name,
    facts: found.facts,
    url: buyerRequestUrl(requestId, deps),
    replyTo: found.tenant.contactEmail,
  };
  if (kind === 'received') return serviceRequestReceivedEmail(common);
  if (!found.request.declineReason) return null;
  return serviceRequestDeclinedEmail({ ...common, reason: found.request.declineReason });
}

/** Le email per proprietari e gerenti attivi: una richiesta nuova o annullata da chi l'ha fatta. */
export async function shopServiceRequestMailsTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  kind: 'new' | 'cancelled',
  deps: OrderMailDeps,
): Promise<EmailMessage[]> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found) return [];
  const [emails, buyerName] = await Promise.all([
    managerEmailsTx(tx, tenantId),
    buyerNameTx(tx, found.request.buyerUserId),
  ]);
  const url = shopRequestUrl(found.tenant.slug, requestId, deps);
  return emails.map((to) =>
    kind === 'new'
      ? newServiceRequestShopEmail({
          to,
          buyerName,
          facts: found.facts,
          dateLabel: dateLabel(found.request.preferredDate),
          zone: [found.request.neighborhood, found.request.city].filter(Boolean).join(', ') || null,
          url,
        })
      : serviceRequestCancelledShopEmail({ to, buyerName, facts: found.facts, url }),
  );
}

/** Chi ha fatto la richiesta, se ha ancora il conto. */
async function requestBuyerTx(tx: TransactionClient, buyerUserId: string | null) {
  if (!buyerUserId) return null;
  return tx.user.findUnique({ where: { id: buyerUserId }, select: { name: true, email: true } });
}

/** M5-2: a chi compra, quando la fioreria invia il preventivo della richiesta. */
export async function buyerServiceQuoteSentMailTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  quoteId: string,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found) return null;
  const [buyer, quote] = await Promise.all([
    requestBuyerTx(tx, found.request.buyerUserId),
    tx.quote.findFirst({
      where: { tenantId, id: quoteId, serviceRequestId: requestId },
      select: {
        id: true,
        number: true,
        subtotalMinor: true,
        discountMinor: true,
        totalMinor: true,
        currency: true,
        validUntil: true,
      },
    }),
  ]);
  if (!buyer || !quote) return null;
  const plan = await readQuoteWeeklyPlanTx(tx, tenantId, quote);
  return serviceQuoteSentEmail({
    to: buyer.email,
    name: buyer.name,
    facts: found.facts,
    quoteNumber: formatQuoteNumber(quote.number),
    totalLabel: formatMoney(quote.totalMinor, quote.currency as CurrencyCode, LOCALE),
    validUntilLabel: dateLabel(quote.validUntil),
    url: buyerRequestUrl(requestId, deps),
    replyTo: found.tenant.contactEmail,
    weekly: plan
      ? {
          perDeliveryLabel: formatMoney(
            plan.perDeliveryTotalMinor,
            quote.currency as CurrencyCode,
            LOCALE,
          ),
          planSentence: weeklyPlanSentenceEs(plan),
        }
      : null,
  });
}

/** M5-2: a proprietari e gerenti, quando chi compra accetta il preventivo o dice di no. */
export async function shopServiceQuoteAnsweredMailsTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  quoteId: string,
  accepted: boolean,
  deps: OrderMailDeps,
): Promise<EmailMessage[]> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found) return [];
  const [emails, buyerName, quote] = await Promise.all([
    managerEmailsTx(tx, tenantId),
    buyerNameTx(tx, found.request.buyerUserId),
    tx.quote.findFirst({ where: { tenantId, id: quoteId }, select: { number: true } }),
  ]);
  if (!quote) return [];
  const url = shopRequestUrl(found.tenant.slug, requestId, deps);
  return emails.map((to) =>
    serviceQuoteAnsweredShopEmail({
      to,
      buyerName,
      facts: found.facts,
      quoteNumber: formatQuoteNumber(quote.number),
      accepted,
      url,
    }),
  );
}

/** M5-2: a chi compra, quando la fioreria scrive sulla richiesta (mai il testo). */
export async function buyerServiceRequestMessageMailTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found) return null;
  const buyer = await requestBuyerTx(tx, found.request.buyerUserId);
  if (!buyer) return null;
  return serviceRequestMessageForBuyerEmail({
    to: buyer.email,
    name: buyer.name,
    facts: found.facts,
    url: `${buyerRequestUrl(requestId, deps)}#mensajes`,
    replyTo: found.tenant.contactEmail,
  });
}

/** M5-2: a proprietari e gerenti, quando chi ha fatto la richiesta scrive (mai il testo). */
export async function shopServiceRequestMessageMailsTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  deps: OrderMailDeps,
): Promise<EmailMessage[]> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found) return [];
  const [emails, buyerName] = await Promise.all([
    managerEmailsTx(tx, tenantId),
    buyerNameTx(tx, found.request.buyerUserId),
  ]);
  const url = `${shopRequestUrl(found.tenant.slug, requestId, deps)}#mensajes`;
  return emails.map((to) =>
    serviceRequestMessageForShopEmail({ to, buyerName, facts: found.facts, url }),
  );
}

/** M6-1: a chi ha prenotato, quando la fioreria accetta o propone un altro orario. */
export async function buyerCareBookingMailTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  input:
    | {
        readonly kind: 'accepted';
        readonly firstVisitLabel: string | null;
        readonly priceLabel: string;
      }
    | { readonly kind: 'proposal'; readonly priceLabel: string },
  deps: OrderMailDeps,
): Promise<EmailMessage | null> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  const buyer = await requestBuyerTx(tx, found?.request.buyerUserId ?? null);
  if (!found || !buyer) return null;
  const common = {
    to: buyer.email,
    name: buyer.name,
    facts: found.facts,
    url: buyerRequestUrl(requestId, deps),
    replyTo: found.tenant.contactEmail,
    priceLabel: input.priceLabel,
  };
  return input.kind === 'accepted'
    ? careBookingAcceptedEmail({ ...common, firstVisitLabel: input.firstVisitLabel })
    : careBookingProposalEmail(common);
}

/** M6-1: a proprietari e gerenti, la risposta di chi compra alla proposta. */
export async function shopCareBookingAnsweredMailsTx(
  tx: TransactionClient,
  tenantId: string,
  requestId: string,
  accepted: boolean,
  deps: OrderMailDeps,
): Promise<EmailMessage[]> {
  const found = await requestFactsTx(tx, tenantId, requestId);
  if (!found) return [];
  const [emails, buyerName] = await Promise.all([
    managerEmailsTx(tx, tenantId),
    buyerNameTx(tx, found.request.buyerUserId),
  ]);
  const url = shopRequestUrl(found.tenant.slug, requestId, deps);
  return emails.map((to) =>
    careBookingProposalAnsweredShopEmail({ to, buyerName, facts: found.facts, accepted, url }),
  );
}
