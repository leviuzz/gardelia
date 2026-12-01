/**
 * Chi agisce per la piattaforma (ADR-021, ADR-099): l'amministratore (SUPER_ADMIN e attivo), dalla
 * CLI di GitHub (riconosciuto dall'email) o dal pannello (dalla sessione, ricontrollato dentro la
 * transazione della modifica). I nuclei `…Tx` delle operazioni ricevono un `PlatformActor` e
 * lavorano nella transazione già aperta di chi li chiama (contesto di sistema).
 */
import { isUuid, normalizeEmail, type AuditAction, type PlatformVia } from '@floral/domain';
import type { Prisma, TransactionClient } from '@floral/db';
import { userIdWithEmailTx } from '../customer-email';
import { ForbiddenError } from '../errors';

/** L'amministratore che agisce e da dove: `via` va nei metadati del registro. */
export interface PlatformActor {
  readonly userId: string;
  readonly via: PlatformVia;
  /** Solo dal pannello: la richiesta HTTP, per il registro. */
  readonly requestId?: string | null;
  readonly ip?: string | null;
}

async function requireAdminTx(tx: TransactionClient, userId: string | null): Promise<string> {
  const user = userId
    ? await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, platformRole: true, status: true },
      })
    : null;
  if (!user || user.platformRole !== 'SUPER_ADMIN' || user.status !== 'ACTIVE') {
    throw new ForbiddenError('platform_admin_required');
  }
  return user.id;
}

/** La CLI: l'amministratore dalla sua email (senza badare alle maiuscole, mai un ILIKE). */
export async function operatorByEmailTx(
  tx: TransactionClient,
  email: string,
): Promise<{ readonly id: string }> {
  const normalized = normalizeEmail(email);
  const id = await requireAdminTx(tx, normalized ? await userIdWithEmailTx(tx, normalized) : null);
  return { id };
}

/** Il pannello: l'amministratore della sessione, ricontrollato nella transazione della modifica. */
export async function operatorByIdTx(
  tx: TransactionClient,
  userId: string,
): Promise<{ readonly id: string }> {
  const id = await requireAdminTx(tx, isUuid(userId) ? userId : null);
  return { id };
}

/** La CLI dopo aver riconosciuto l'operatore. */
export function cliActor(operator: { readonly id: string }): PlatformActor {
  return { userId: operator.id, via: 'platform-cli' };
}

export interface PlatformAuditEntry {
  /** null = evento di piattaforma (si legge solo nel contesto di sistema). */
  readonly tenantId: string | null;
  readonly action: AuditAction;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly metadata?: Prisma.InputJsonObject;
}

/** I campi del registro di chi agisce per la piattaforma: autore, `via`, richiesta e IP. */
export function platformAuditFields(
  actor: PlatformActor,
  metadata: Prisma.InputJsonObject = {},
): {
  readonly actorUserId: string;
  readonly metadata: Prisma.InputJsonObject;
  readonly requestId: string | null;
  readonly ipAddress: string | null;
} {
  return {
    actorUserId: actor.userId,
    // `via` per ultimo: nessun metadato lo sostituisce.
    metadata: { ...metadata, via: actor.via },
    requestId: actor.requestId ?? null,
    ipAddress: actor.ip ?? null,
  };
}

/** Una riga del registro scritta dalla piattaforma, nella stessa transazione della modifica. */
export async function recordPlatformAuditTx(
  tx: TransactionClient,
  actor: PlatformActor,
  entry: PlatformAuditEntry,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenantId: entry.tenantId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      ...platformAuditFields(actor, entry.metadata),
    },
  });
}
