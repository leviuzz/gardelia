/**
 * «Ya no quiero este resumen» (ADR-096): ogni riassunto del giorno porta un link personale che lo
 * spegne per quella persona in quella fioreria (la stessa casella di «Le mie notifiche»). Il link
 * contiene fioreria e appartenenza, firmati dal server (HMAC con una chiave derivata dal segreto
 * dell'app, uno scopo suo): nessuno ne costruisce uno per un'altra persona o un'altra fioreria, e
 * non scade (deve valere anche da un'email vecchia).
 *
 * Chi apre il link può non avere una sessione: fioreria e appartenenza vengono SOLO dal link
 * verificato, e i dati si leggono e scrivono nel contesto di quella fioreria senza utente (RLS
 * attiva), mai con un contesto di sistema. Il registro ha la persona come autore (il link è arrivato
 * alla sua email) e `via: 'email_link'`; mai l'email.
 */
import { getDb, withTenantContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  dailySummaryEnabled,
  getMarket,
  resolveLocale,
  type SupportedLocale,
} from '@floral/domain';
import type { RequestMeta } from './context';
import { logger } from './logger';
import { readIdPair, signIdPair } from './signed-ids';

const TOKEN_CONTEXT = 'gardelia:daily-summary-off:v1';

/** Link personale (64 caratteri URL-safe): fioreria + appartenenza + firma. */
export function createDailySummaryOffToken(
  secret: string,
  ids: { readonly tenantId: string; readonly membershipId: string },
): string {
  return signIdPair(secret, TOKEN_CONTEXT, ids.tenantId, ids.membershipId);
}

/** Fioreria e appartenenza di un link valido, o null (formato sbagliato o firma che non torna). */
export function readDailySummaryOffToken(
  secret: string,
  token: unknown,
): { readonly tenantId: string; readonly membershipId: string } | null {
  const ids = readIdPair(secret, TOKEN_CONTEXT, token);
  return ids ? { tenantId: ids[0], membershipId: ids[1] } : null;
}

/** Indirizzi pubblici del link: pagina con conferma e «spegni» con un clic (RFC 8058). */
export function dailySummaryOffUrls(appUrl: string, token: string) {
  const base = appUrl.replace(/\/+$/, '');
  return {
    page: `${base}/avisos/${token}`,
    oneClick: `${base}/api/avisos/${token}`,
  } as const;
}

export interface DailySummaryOffInfo {
  readonly shopName: string;
  /** L'indirizzo della fioreria nel gestionale, per il link a «Le mie notifiche». */
  readonly tenantSlug: string;
  /** Lingua del mercato della fioreria, come l'email (la pagina può usare quella di chi guarda). */
  readonly locale: SupportedLocale;
  /** true se il riassunto è ancora acceso per questa persona. */
  readonly on: boolean;
}

interface LinkedMember {
  readonly tenantId: string;
  readonly membershipId: string;
  readonly userId: string;
  readonly setting: boolean | null;
}

async function withLinkedMember<T>(
  secret: string,
  token: unknown,
  fn: (tx: TransactionClient, member: LinkedMember, info: DailySummaryOffInfo) => Promise<T>,
): Promise<T | null> {
  const ids = readDailySummaryOffToken(secret, token);
  if (!ids) return null;
  return withTenantContext(getDb(), { tenantId: ids.tenantId, userId: null }, async (tx) => {
    const membership = await tx.membership.findFirst({
      where: { tenantId: ids.tenantId, id: ids.membershipId },
      select: {
        userId: true,
        role: true,
        dailySummary: true,
        tenant: { select: { slug: true, displayName: true, marketCountry: true, status: true } },
      },
    });
    if (!membership || membership.tenant.status !== 'ACTIVE') return null;
    const info: DailySummaryOffInfo = {
      shopName: membership.tenant.displayName,
      tenantSlug: membership.tenant.slug,
      locale: resolveLocale(getMarket(membership.tenant.marketCountry).defaultLocale),
      on: dailySummaryEnabled(membership.role, membership.dailySummary),
    };
    return fn(
      tx,
      {
        tenantId: ids.tenantId,
        membershipId: ids.membershipId,
        userId: membership.userId,
        setting: membership.dailySummary,
      },
      info,
    );
  });
}

/** Cosa mostra la pagina del link: fioreria e stato; null se il link non vale. */
export async function describeDailySummaryOff(
  secret: string,
  token: unknown,
): Promise<DailySummaryOffInfo | null> {
  return withLinkedMember(secret, token, async (_tx, _member, info) => info);
}

/**
 * Spegne il riassunto del giorno della persona del link (idempotente: un secondo clic non cambia
 * nulla). Si riaccende da «Le mie notifiche».
 */
export async function turnOffDailySummary(
  secret: string,
  token: unknown,
  request: RequestMeta = {},
): Promise<DailySummaryOffInfo | null> {
  return withLinkedMember(secret, token, async (tx, member, info) => {
    if (!info.on && member.setting === false) return info;
    await tx.membership.updateMany({
      where: { tenantId: member.tenantId, id: member.membershipId },
      data: { dailySummary: false },
    });
    if (info.on) {
      await tx.auditLog.create({
        data: {
          tenantId: member.tenantId,
          actorUserId: member.userId,
          action: AUDIT_ACTIONS.memberDailySummaryChanged,
          entityType: 'Membership',
          entityId: member.membershipId,
          metadata: { on: false, via: 'email_link' },
          requestId: request.requestId ?? null,
          ipAddress: request.ipAddress ?? null,
        },
      });
      logger.info(
        { tenantId: member.tenantId, membershipId: member.membershipId },
        'riassunto del giorno spento dal link',
      );
    }
    return { ...info, on: false };
  });
}
