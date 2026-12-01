/**
 * Il codice dell'app di autenticazione a ogni modifica del pannello (ADR-099). Il controllo del codice
 * lo fa il web (Better Auth); qui il contatore dei codici sbagliati: righe del registro senza
 * fioreria (`security.platform_step_up_failed`), 5 in 15 minuti bloccano le modifiche per 15 minuti
 * (`stepUpLockedUntil`, PROPOSTO). Durante il blocco il codice non si controlla.
 */
import { getDb, withSystemContext } from '@floral/db';
import { AUDIT_ACTIONS, stepUpLockedUntil, stepUpLookbackStart } from '@floral/domain';
import { recordPlatformSecurityEvent } from '../audit';
import { assertPlatformContext, type PlatformContext } from './context';

/** Fino a quando le modifiche sono bloccate per i codici sbagliati; null se non lo sono. */
export async function platformStepUpLockedUntil(
  pctx: PlatformContext,
  now: Date = new Date(),
): Promise<Date | null> {
  assertPlatformContext(pctx);
  const failures = await withSystemContext(
    getDb(),
    { reason: 'platform: codici sbagliati del pannello' },
    (tx) =>
      tx.auditLog.findMany({
        where: {
          tenantId: null,
          actorUserId: pctx.userId,
          action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
          createdAt: { gte: stepUpLookbackStart(now) },
        },
        select: { createdAt: true },
      }),
  );
  return stepUpLockedUntil(
    failures.map((row) => row.createdAt),
    now,
  );
}

/** Un codice sbagliato: conta per il blocco ed è un evento di sicurezza (solo ID, mai il codice). */
export async function recordPlatformStepUpFailure(pctx: PlatformContext): Promise<void> {
  assertPlatformContext(pctx);
  await recordPlatformSecurityEvent({
    action: AUDIT_ACTIONS.securityPlatformStepUpFailed,
    actorUserId: pctx.userId,
    entityType: 'User',
    entityId: pctx.userId,
    request: { requestId: pctx.requestId ?? undefined, ipAddress: pctx.ip ?? undefined },
  });
}
