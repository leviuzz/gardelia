/**
 * Aiuti interni del pannello della piattaforma (ADR-099), senza controlli: li chiamano solo i servizi
 * di `src/admin/**` dopo `assertPlatformContext`. Non escono da `@floral/core/admin`.
 */
import { Prisma, type TransactionClient } from '@floral/db';
import {
  PLATFORM_LIMITS,
  PLATFORM_VIA,
  isUuid,
  type AuditAction,
  type PlatformVia,
} from '@floral/domain';
import { operatorByIdTx, recordPlatformAuditTx, type PlatformActor } from '../platform/operator';
import { panelActor, type PlatformContext } from './context';

/**
 * Chi modifica dal pannello: l'amministratore della sessione ricontrollato nella transazione della
 * modifica (SUPER_ADMIN e attivo anche adesso), con `via: 'platform-panel'`.
 */
export async function panelOperatorTx(
  tx: TransactionClient,
  pctx: PlatformContext,
): Promise<PlatformActor> {
  await operatorByIdTx(tx, pctx.userId);
  return panelActor(pctx);
}

export interface PlatformPage<T> {
  readonly items: readonly T[];
  readonly total: number;
  /** Da 1. */
  readonly page: number;
  readonly pageCount: number;
}

/** La pagina chiesta e quante righe saltare (una pagina oltre l'ultima resta vuota). */
export function pageWindow(page: number): { readonly skip: number; readonly take: number } {
  return { skip: (page - 1) * PLATFORM_LIMITS.pageSize, take: PLATFORM_LIMITS.pageSize };
}

export function pageOf<T>(items: readonly T[], total: number, page: number): PlatformPage<T> {
  return {
    items,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / PLATFORM_LIMITS.pageSize)),
  };
}

/** Una riga del registro della piattaforma, con chi e quale fioreria già risolti. */
export interface PlatformLogRowDto {
  readonly id: string;
  readonly createdAt: Date;
  readonly action: string;
  readonly actor: { readonly userId: string; readonly email: string | null } | null;
  readonly shop: { readonly id: string; readonly slug: string; readonly name: string } | null;
  readonly entityType: string;
  readonly entityId: string | null;
  /** Da dove: la CLI di GitHub o il pannello; null per gli eventi senza operatore. */
  readonly via: PlatformVia | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AuditRowForLog {
  readonly id: string;
  readonly createdAt: Date;
  readonly action: string;
  readonly actorUserId: string | null;
  readonly tenantId: string | null;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly metadata: Prisma.JsonValue | null;
}

function metadataObject(value: Prisma.JsonValue | null): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function viaOf(metadata: Readonly<Record<string, unknown>>): PlatformVia | null {
  return PLATFORM_VIA.find((via) => via === metadata.via) ?? null;
}

/**
 * Le righe del registro con l'email di chi ha agito e la fioreria (quella della riga, o quella di
 * cui parla un evento senza fioreria). Nella transazione di chi chiama: le persone non hanno RLS, le
 * fiorerie sì (il pannello passa la sua transazione di sistema, la scheda quella della fioreria).
 */
export async function resolveLogRowsTx(
  tx: TransactionClient,
  rows: readonly AuditRowForLog[],
): Promise<PlatformLogRowDto[]> {
  const shopIdOf = (row: AuditRowForLog) =>
    row.tenantId ??
    (row.entityType === 'Tenant' && row.entityId && isUuid(row.entityId) ? row.entityId : null);
  const actorIds = [...new Set(rows.flatMap((row) => (row.actorUserId ? [row.actorUserId] : [])))];
  const shopIds = [...new Set(rows.flatMap((row) => shopIdOf(row) ?? []))];
  // In fila: una transazione usa una connessione sola (ADR-053).
  const actors =
    actorIds.length > 0
      ? await tx.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, email: true },
        })
      : [];
  const shops =
    shopIds.length > 0
      ? await tx.tenant.findMany({
          where: { id: { in: shopIds } },
          select: { id: true, slug: true, displayName: true },
        })
      : [];
  const emailById = new Map(actors.map((actor) => [actor.id, actor.email]));
  const shopById = new Map(shops.map((shop) => [shop.id, shop]));
  return rows.map((row) => {
    const metadata = metadataObject(row.metadata);
    const shopId = shopIdOf(row);
    const shop = shopId ? shopById.get(shopId) : undefined;
    return {
      id: row.id,
      createdAt: row.createdAt,
      action: row.action,
      actor: row.actorUserId
        ? { userId: row.actorUserId, email: emailById.get(row.actorUserId) ?? null }
        : null,
      shop: shop ? { id: shop.id, slug: shop.slug, name: shop.displayName } : null,
      entityType: row.entityType,
      entityId: row.entityId,
      via: viaOf(metadata),
      metadata,
    };
  });
}

/** Il filtro SQL delle righe della piattaforma (lo stesso dell'indice parziale della migrazione). */
export const PLATFORM_LOG_ROWS = Prisma.sql`("tenantId" IS NULL OR ("metadata" ->> 'via') IN ('platform-cli', 'platform-panel'))`;

/**
 * Aprire la scheda di una fioreria o di una persona va nel registro (accesso ai dati tracciato), al
 * massimo una volta ogni 10 minuti per amministratore e scheda. Nella transazione di sistema.
 */
export async function recordPlatformViewTx(
  tx: TransactionClient,
  pctx: PlatformContext,
  view: {
    readonly action: AuditAction;
    readonly entityType: 'Tenant' | 'User';
    readonly entityId: string;
  },
  now: Date = new Date(),
): Promise<boolean> {
  // Due schede aperte insieme non scrivono due righe.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:platform-view'), hashtext(${`${pctx.userId}:${view.entityId}`}))`;
  const since = new Date(now.getTime() - PLATFORM_LIMITS.viewLogMinutes * 60_000);
  const recent = await tx.auditLog.count({
    where: {
      tenantId: null,
      actorUserId: pctx.userId,
      action: view.action,
      entityId: view.entityId,
      createdAt: { gte: since },
    },
  });
  if (recent > 0) return false;
  await recordPlatformAuditTx(tx, panelActor(pctx), {
    tenantId: null,
    action: view.action,
    entityType: view.entityType,
    entityId: view.entityId,
  });
  return true;
}
