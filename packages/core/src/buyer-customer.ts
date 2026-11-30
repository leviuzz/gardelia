/**
 * Il cliente del CRM della fioreria per chi compra dal marketplace (ordini online, ADR-067;
 * richieste dei servizi, M5): quello con la stessa email, o uno nuovo con il canale «online_store».
 * Il telefono di chi compra si scrive sul cliente che non ne aveva uno (M0); quello che il fiorista
 * ha già salvato non si tocca. Da chiamare nel contesto della fioreria, sotto il lock del giro.
 *
 * M8-1 (ADR-094): con la casella «Quiero recibir promociones» accesa il consenso del cliente si
 * accende, con la fonte `ONLINE` e la voce del registro (da dove e la versione del testo); spenta
 * non toglie mai un consenso già registrato.
 */
import type { TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  CUSTOMER_LIMITS,
  MARKETING_CONSENT_TEXT_VERSION,
  isSameOccasion,
  type OccasionIdentity,
  type OnlineConsentVia,
} from '@floral/domain';
import { activeCustomerIdsWithEmailTx } from './customer-email';

export interface BuyerCustomerLink {
  readonly customerId: string;
  /** Origine (fee D-24): portato da Gardelia solo dalla ricerca e se non era già un cliente. */
  readonly acquisitionSource: 'MARKETPLACE_B2C' | 'MERCHANT_DIRECT';
  /** Il telefono di chi compra è stato aggiunto a un cliente che non ne aveva. */
  readonly phoneAdded: boolean;
  /** Il cliente è nuovo (non c'era nessuno con quell'email). */
  readonly created: boolean;
  /** Il consenso alle promozioni è stato acceso adesso (M8-1). */
  readonly consentGiven: boolean;
}

export async function linkBuyerCustomerTx(
  tx: TransactionClient,
  input: {
    readonly tenantId: string;
    readonly user: { readonly id: string; readonly name: string; readonly email: string };
    readonly contactPhone: string;
    readonly fromSearch: boolean;
    /** «Quiero recibir promociones de {florería}» (M8-1), con da dove arriva. */
    readonly marketingConsent?: { readonly via: OnlineConsentVia } | null;
    readonly request?: { readonly requestId?: string; readonly ipAddress?: string };
  },
): Promise<BuyerCustomerLink> {
  const { tenantId, user } = input;
  // La stessa email e solo quella: niente ILIKE, dove «_» e «%» troverebbero altri clienti.
  const [existingId] = await activeCustomerIdsWithEmailTx(tx, tenantId, user.email);
  const existing = existingId
    ? await tx.customer.findFirst({
        where: { tenantId, id: existingId },
        select: { id: true, acquisitionSource: true, phone: true, marketingConsent: true },
      })
    : null;
  const acquisitionSource =
    input.fromSearch && (!existing || existing.acquisitionSource === 'MARKETPLACE_B2C')
      ? 'MARKETPLACE_B2C'
      : 'MERCHANT_DIRECT';
  const now = new Date();
  const consent = input.marketingConsent ?? null;
  const customer =
    existing ??
    (await tx.customer.create({
      data: {
        tenantId,
        type: 'PERSON',
        displayName: user.name,
        email: user.email.toLowerCase(),
        phone: input.contactPhone,
        acquisitionSource,
        acquisitionChannel: 'online_store',
        ...(consent
          ? { marketingConsent: true, marketingConsentAt: now, marketingConsentSource: 'ONLINE' }
          : {}),
      },
      select: { id: true },
    }));
  const phoneAdded = existing !== null && !existing.phone;
  // Il consenso si accende solo se non c'era: quello già registrato (anche dalla fioreria) resta
  // con la sua data e la sua fonte.
  const consentGiven = consent !== null && (existing === null || !existing.marketingConsent);
  if (existing && (phoneAdded || consentGiven)) {
    await tx.customer.update({
      where: { tenantId_id: { tenantId, id: existing.id } },
      data: {
        ...(phoneAdded ? { phone: input.contactPhone } : {}),
        ...(consentGiven
          ? { marketingConsent: true, marketingConsentAt: now, marketingConsentSource: 'ONLINE' }
          : {}),
      },
    });
  }
  if (consent && consentGiven) {
    // La prova del consenso: chi (la persona), quando, da dove e con quale testo; mai l'email.
    await tx.auditLog.create({
      data: {
        tenantId,
        actorUserId: user.id,
        action: AUDIT_ACTIONS.customerConsentGiven,
        entityType: 'Customer',
        entityId: customer.id,
        metadata: { via: consent.via, textVersion: MARKETING_CONSENT_TEXT_VERSION },
        requestId: input.request?.requestId ?? null,
        ipAddress: input.request?.ipAddress ?? null,
      },
    });
  }
  return {
    customerId: customer.id,
    acquisitionSource,
    phoneAdded,
    created: existing === null,
    consentGiven,
  };
}

/**
 * «Y que {florería} me mande una promoción para esa fecha» (M8-1): la data dell'ordine entra nelle
 * ricorrenze del cliente della fioreria, con il segno «dal cliente online» (`fromBuyerAt`). Solo
 * tipo, nome, di chi e giorno: mai il telefono o l'indirizzo di chi riceve (spec §5.2). La stessa
 * data già nelle ricorrenze, o le ricorrenze piene, non sono errori: la data non si copia (`false`).
 * Da chiamare nel contesto della fioreria, nella transazione dell'ordine.
 */
export async function shareBuyerOccasionTx(
  tx: TransactionClient,
  input: {
    readonly tenantId: string;
    readonly customerId: string;
    readonly occasion: OccasionIdentity;
  },
): Promise<boolean> {
  const { tenantId, customerId, occasion } = input;
  const existing = await tx.customerOccasion.findMany({
    where: { tenantId, customerId },
    select: { type: true, label: true, personName: true, month: true, day: true },
  });
  if (existing.some((saved) => isSameOccasion(saved, occasion))) return false;
  if (existing.length >= CUSTOMER_LIMITS.occasionsPerCustomer) return false;
  await tx.customerOccasion.create({
    data: {
      tenantId,
      customerId,
      type: occasion.type,
      label: occasion.type === 'CUSTOM' ? occasion.label : null,
      personName: occasion.personName,
      month: occasion.month,
      day: occasion.day,
      fromBuyerAt: new Date(),
    },
  });
  return true;
}
