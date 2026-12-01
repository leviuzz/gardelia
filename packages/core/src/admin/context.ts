/**
 * Il pannello della piattaforma (ADR-099): chi entra. Solo l'amministratore della piattaforma
 * (SUPER_ADMIN, attivo, email confermata) con la verifica in due passaggi attiva.
 *
 * Un `PlatformContext` nasce SOLO da `resolvePlatformAccess` e resta in un WeakSet del modulo:
 * `assertPlatformContext` (la prima istruzione di ogni servizio del pannello) rifiuta un oggetto
 * costruito altrove, anche se ha la stessa forma. Il contesto è congelato: nessuno ne cambia l'utente.
 * Un test delle convenzioni vieta `as PlatformContext` fuori da questo file.
 */
import { getDb, withUserContext } from '@floral/db';
import { AUDIT_ACTIONS, isUuid } from '@floral/domain';
import { recordPlatformSecurityEvent } from '../audit';
import { ForbiddenError } from '../errors';
import { logger } from '../logger';
import type { PlatformActor } from '../platform/operator';

declare const platformContextBrand: unique symbol;

export interface PlatformContext {
  readonly [platformContextBrand]: true;
  readonly userId: string;
  readonly requestId: string | null;
  readonly ip: string | null;
}

export type PlatformAccess =
  /** L'amministratore: il contesto per i servizi del pannello. */
  | { readonly kind: 'admin'; readonly ctx: PlatformContext }
  /**
   * L'amministratore senza la verifica in due passaggi: la pagina spiega come attivarla; con un
   * conto solo Google (`hasPassword` false) prima serve una password.
   */
  | { readonly kind: 'needs_two_factor'; readonly hasPassword: boolean }
  /** Chiunque altro: 404 (l'evento di sicurezza è già scritto). */
  | { readonly kind: 'denied' };

const issued = new WeakSet<object>();

export interface ResolvePlatformAccessInput {
  /** Solo dalla sessione. */
  readonly userId: string;
  readonly requestId?: string | null;
  readonly ip?: string | null;
}

export async function resolvePlatformAccess(
  input: ResolvePlatformAccessInput,
): Promise<PlatformAccess> {
  if (!isUuid(input.userId)) return { kind: 'denied' };
  const user = await withUserContext(getDb(), input.userId, (tx) =>
    tx.user.findUnique({
      where: { id: input.userId },
      select: {
        platformRole: true,
        status: true,
        emailVerified: true,
        twoFactorEnabled: true,
        accounts: { where: { providerId: 'credential' }, select: { id: true }, take: 1 },
      },
    }),
  );
  const admin =
    user?.platformRole === 'SUPER_ADMIN' && user.status === 'ACTIVE' && user.emailVerified;
  if (!admin) {
    await reportDeniedPlatformAccess(input);
    return { kind: 'denied' };
  }
  if (!user.twoFactorEnabled) {
    return { kind: 'needs_two_factor', hasPassword: user.accounts.length > 0 };
  }
  const ctx = Object.freeze({
    userId: input.userId,
    requestId: input.requestId ?? null,
    ip: input.ip ?? null,
  }) as PlatformContext;
  issued.add(ctx);
  return { kind: 'admin', ctx };
}

async function reportDeniedPlatformAccess(input: ResolvePlatformAccessInput): Promise<void> {
  try {
    await recordPlatformSecurityEvent({
      action: AUDIT_ACTIONS.securityPlatformAccessDenied,
      actorUserId: input.userId,
      entityType: 'User',
      entityId: input.userId,
      request: {
        requestId: input.requestId ?? undefined,
        ipAddress: input.ip ?? undefined,
      },
    });
  } catch (error) {
    // L'evento non deve trasformare un 404 in un 500.
    logger.error({ err: error }, 'impossibile registrare l’accesso negato al pannello');
  }
}

/** La prima istruzione di ogni servizio del pannello: solo un contesto nato qui. */
export function assertPlatformContext(pctx: PlatformContext): void {
  if (typeof pctx !== 'object' || pctx === null || !issued.has(pctx)) {
    throw new ForbiddenError('platform_admin_required');
  }
}

/** Chi agisce dal pannello, per i nuclei `…Tx` condivisi con la CLI. */
export function panelActor(pctx: PlatformContext): PlatformActor {
  return { userId: pctx.userId, via: 'platform-panel', requestId: pctx.requestId, ip: pctx.ip };
}
