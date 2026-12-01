/**
 * Aiuti dei test del pannello della piattaforma (ADR-099): amministratori con la verifica in due
 * passaggi, il loro contesto (dalla vera `resolvePlatformAccess`) e le righe del registro.
 */
import { getDb, withSystemContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import { resolvePlatformAccess, type PlatformContext } from '../../src/admin';

/** Un amministratore della piattaforma pronto per il pannello (SUPER_ADMIN, verifica attiva). */
export async function createPanelAdmin(name = 'Admin del Panel'): Promise<TestUser> {
  const db = getDb();
  const user = await createTestUser(db, { name });
  await db.user.update({
    where: { id: user.id },
    data: { platformRole: 'SUPER_ADMIN', twoFactorEnabled: true },
  });
  return user;
}

/** Il contesto del pannello, con la vera risoluzione (come la pagina). */
export async function panelContext(
  user: { readonly id: string },
  request: { readonly requestId?: string; readonly ip?: string } = {},
): Promise<PlatformContext> {
  const access = await resolvePlatformAccess({
    userId: user.id,
    requestId: request.requestId ?? 'test-panel-request',
    ip: request.ip ?? '203.0.113.7',
  });
  if (access.kind !== 'admin') throw new Error(`Accesso al pannello: ${access.kind}`);
  return access.ctx;
}

/** Le righe del registro (anche senza fioreria) di un'entità, dalla più vecchia. */
export async function auditRows(where: {
  readonly entityId?: string;
  readonly tenantId?: string | null;
  readonly action?: string;
  readonly actorUserId?: string;
}) {
  return withSystemContext(getDb(), { reason: 'test: registro del pannello' }, (tx) =>
    tx.auditLog.findMany({
      where: {
        ...(where.entityId !== undefined ? { entityId: where.entityId } : {}),
        ...(where.tenantId !== undefined ? { tenantId: where.tenantId } : {}),
        ...(where.action !== undefined ? { action: where.action } : {}),
        ...(where.actorUserId !== undefined ? { actorUserId: where.actorUserId } : {}),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  );
}
